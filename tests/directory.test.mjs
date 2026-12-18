import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

test('service search includes student aliases, native routes and only fixed campus websites', () => {
  const rows = lib.serviceList()
  assert.equal(new Set(rows.map((s) => s.category + s.name)).size, rows.length)
  for (const [word, name] of [
    ['考试时间', '考试安排'],
    ['缴费记录', '交费信息'],
    ['overleaf', '在线协作LaTeX编辑'],
    ['续借', '清华大学图书馆'],
    ['访客预约', '亲友来访人员报备'],
    ['学分缺口', '培养方案完成情况'],
  ]) {
    assert.equal(lib.findServices(rows, word)[0]?.name, name)
  }
  assert.equal(lib.findServices(rows, '考试', '科研').length, 0)
  assert.equal(lib.findServices(rows, '课程', '不存在').length, 0)
  assert.equal(lib.nativePath(lib.findServices(rows, '教学楼研讨间')[0]), undefined)
  assert.equal(lib.nativePath(lib.findServices(rows, '图书馆研讨间')[0]), '研讨间')
  assert.equal(lib.schoolAddress({ category: '伪造', name: '清华云盘' }), undefined)
  for (const s of rows) {
    const url = lib.schoolAddress(s)
    if (url) assert.match(url, /^https:\/\/[\w.]+\.tsinghua\.edu\.cn\//)
  }
  assert.ok(lib.serviceList([]).every((s) => s.category === '校方网站'))
})
test('DSH services are read-only, paged and require an owner-bound, single-use guide approval to open', async () => {
  const opened = [],
    tools = {},
    approval = []
  let route,
    allow = 'deny'
  const portal = {
    hold: () => () => {},
    readWindow: async () => {
      throw new lib.ServicePermission('当前身份无权限')
    },
    directory: async (signal, target) => {
      if (target) {
        opened.push(target)
        return { message: 'opened' }
      }
      return { services: [{ category: '学习', name: '测试入口' }] }
    },
  }
  const board = new lib.Board({ portal }, {})
  lib.register(
    {
      effect() {},
      tools: { register: (t) => (tools[t.name] = t) },
      connection: { fetch: { register: (r) => (route = r) } },
      approval: {
        request: async ({ reason }) => {
          approval.push(reason)
          return allow
        },
      },
    },
    board,
    {},
  )
  const exec = { agent: {}, signal: AbortSignal.timeout(15000), callId: 'dir' }
  const search = async (params) =>
    JSON.parse(await tools.one_thu_campus.execute({ topic: 'services', ...params }, exec))
  const visit = (ref, who = exec) =>
    tools.one_thu_action.execute({ operation: 'guide', items: [{ ref }] }, who)
  const page = await search({})
  const limited = JSON.parse(
    await tools.one_thu_campus.execute({ topic: 'records', keyword: '网站上线内容审核备案' }, exec),
  )
  assert.equal(limited.status, 'unverified')
  assert.equal(limited.kind, 'permission')
  assert.ok(limited.quality.needsVerification)
  assert.equal(limited.rows, undefined)
  assert.match(limited.hint, /不要自动重登/)
  assert.equal(
    Object.values(page.categories).reduce((n, value) => n + value, 0),
    lib.serviceList().length,
  )
  assert.ok(!page.groups && !page.ref)
  const first = await search({ keyword: '学习' })
  assert.equal(first.groups.学习.length, 10)
  assert.equal(first.next, 2)
  assert.ok(!first.ref)
  assert.ok(!JSON.stringify(first).includes('https://'))
  assert.equal((await search({ keyword: '学习', page: 2 })).groups.学习.length, 10)
  assert.equal((await search({ keyword: '考场' })).groups.学习[0], '考试安排')
  assert.deepEqual((await search({ keyword: '课程库信息' })).records, ['课程库信息'])
  assert.deepEqual(
    (await search({ keyword: '汇款认领' })).records.sort(),
    ['科研·汇款认领', '财务·汇款认领', '机构汇款认领'].sort(),
  )
  assert.equal((await search({ keyword: '测试入口' })).total, 0)
  await assert.rejects(search({ url: 'https://invalid/' }), /核对/)
  await assert.rejects(search({ date: '2026-12-16' }), /核对/)
  const ref = (await search({ sync: true, keyword: '测试入口' })).ref
  assert.equal(opened.length, 0)
  await assert.rejects(visit(ref, { ...exec, agent: {} }), /目标不存在/)
  assert.equal(approval.length, 0)
  assert.match(await visit(ref), /未获得/)
  allow = 'allowed-once'
  await assert.rejects(visit(ref), /过期/)
  assert.equal(opened.length, 0)
  const lookup = async () => (await search({ keyword: '云盘' })).ref
  let next = await lookup()
  board.invalidate()
  await assert.rejects(visit(next), /过期/)
  next = await lookup()
  assert.match(await visit(next), /opened/)
  assert.match(approval.at(-1), /cloud.tsinghua.edu.cn/)
  assert.deepEqual(opened, [{ name: '清华云盘', category: '公共服务' }])
  await assert.rejects(visit(next), /过期/)
  const panel = async (method, params) =>
    route.fetch(
      new Request('http://localhost' + route.path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-one-thu': 'panel' },
        body: JSON.stringify({ method, params }),
      }),
    )
  assert.equal(
    (await panel('visit', { category: '校方网站', name: '清华大学图书馆', url: 'arbitrary' })).status,
    400,
  )
  assert.equal(opened.length, 1)
  assert.equal((await (await panel('directory', {})).json())[0].name, '测试入口')
  assert.doesNotMatch(JSON.stringify(await (await panel('diagnostics', {})).json()), /测试入口|云盘/)
})

test('real Chrome follows INFO route changes, same-tab and popup entries without collecting favorites or reading records', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 5000 })
  portal.browser = browser
  portal.context = ctx
  const signal = AbortSignal.timeout(30000)
  const visits = []
  const base = 'https://info.tsinghua.edu.cn'
  const path = '/f/info/portal_fg/student/yyfwxxindex'
  const entry = (text, code) =>
    '<a href="javascript:void(0)" onclick="' +
    code +
    '"><span>' +
    text +
    '</span><button onclick="location.href=\'/collect\'">收藏</button></a>'
  const group = (label, html) =>
    '<li class="alllist"><dt class="title"><span>' + label + '</span></dt><dd>' + html + '</dd></li>'
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url())
    const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
    if (url.pathname === '/' && url.origin === base) return html('<a href="/logout">退出</a>')
    if (url.pathname === '/f/info/gxfw_fg/common/index')
      return html(
        '<ul class="nav-tabs"><li class="after_first"><a href="' + path + '">应用导航</a></li></ul>',
      )
    if (url.pathname === path)
      return html(
        '<p>个人记录</p><ul>' +
          group(
            '学习',
            entry('测试(一)', "location.href='/study'") +
              entry('测试(一)扩展', "location.href='/wrong'") +
              entry('12345678', ''),
          ) +
          group(
            '科研',
            entry('测试(一)', "window.open('/science')") + entry('重名', '') + entry('重名', ''),
          ) +
          '</ul>',
      )
    visits.push(url.hostname + url.pathname)
    return html('<p>业务页面</p>')
  })
  const home = await ctx.newPage()
  await home.goto(base)
  portal.tabs.set('home', Promise.resolve(home))
  const { services } = await portal.directory(signal)
  assert.deepEqual(
    services.map((s) => s.name),
    ['测试(一)', '测试(一)扩展', '测试(一)', '重名', '重名'],
  )
  assert.doesNotMatch(JSON.stringify(services), /个人记录|收藏|javascript|12345678/)
  assert.equal(ctx.pages().length, 1)
  for (const target of [
    { category: '校方网站', name: 'https://invalid/' },
    { category: '科研', name: '重名' },
    { category: '学习', name: '测试' },
  ])
    await assert.rejects(portal.directory(signal, target), /唯一对应/)
  assert.equal(ctx.pages().length, 1)
  const open = async (category, name = '测试(一)') =>
    assert.match((await portal.directory(signal, { category, name })).message, /未提交业务/)
  await open('学习')
  await open('科研')
  await open('公共服务', '清华云盘')
  assert.deepEqual(visits, [
    'info.tsinghua.edu.cn/study',
    'info.tsinghua.edu.cn/science',
    'cloud.tsinghua.edu.cn/',
  ])
  assert.equal(ctx.pages().length, 4)
  assert.equal(home.url(), base + '/')
})
