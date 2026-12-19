import assert from 'node:assert/strict'
import { test } from 'node:test'
import iconv from 'iconv-lite'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

const origin = 'https://info.tsinghua.edu.cn'
const route = '/f/info/route?id=item'
const notice = 'http://myhome.tsinghua.edu.cn/Netweb_List/News_notice_Detail.aspx?code=1234'
const article = (body) => `<form><input type="password" value="secret"><table><tr><td>
  <span id="News_notice_DetailCtrl1_lblTitle">示例通知</span>
  <span id="News_notice_DetailCtrl1_lbladd_time">2026年12月17日 18:59</span>
  <div id="News_notice_DetailCtrl1_lblquality_content">${body}</div>
</td></tr></table></form>`

async function fixture(t) {
  const portal = new lib.Portal({ queryTimeoutMs: 10000, browser: 'chrome' })
  const f = {
    portal,
    dto: { bt: '示例通知', xxid: 'item', fbsj: '2026-12-17 18:59', zxurl: route, nr: null },
    location: notice,
    status: 302,
    html: article('通知正文'),
    headers: { 'content-type': 'text/html; charset=gb2312' },
    routes: [],
    fetched: [],
    disposed: 0,
  }
  portal.tab = async () => ({
    url: () => origin + '/',
    context: () => ({
      request: {
        get: async (url, options) => {
          f.routes.push([url, options.maxRedirects])
          return {
            status: () => f.status,
            headers: () => ({ location: f.location }),
            dispose: async () => f.disposed++,
          }
        },
      },
    }),
  })
  portal.json = async (_, path) =>
    path.includes('/more?')
      ? { object: { dataList: [{ bt: '示例通知', xxid: 'item', time: f.dto.fbsj }] } }
      : { object: { xxDto: f.dto } }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    f.fetched.push([url, options.credentials, options.redirect, options.headers])
    return new Response(iconv.encode(f.html, 'gb18030'), { headers: f.headers })
  })
  let tool
  lib.register(
    {
      effect() {},
      tools: {
        register(t) {
          if (t.name === 'one_thu_campus') tool = t
        },
      },
      connection: { fetch: { register() {} } },
    },
    { courses: { portal: {} } },
    new lib.Campus(lib.schoolReader(portal)),
  )
  const ask = async (args) =>
    JSON.parse(
      await tool.execute({ topic: 'news', ...args }, { agent: {}, signal: AbortSignal.timeout(15000) }),
    )
  const { newsId } = (await ask({})).entries[0]
  assert.ok(newsId)
  f.read = (page = 1) => ask({ newsId, page })
  return f
}

test('news uses the exact INFO route once, without forwarding cookies, login sidebar or script text', async (t) => {
  const f = await fixture(t)
  f.dto.zxurl = origin + route
  f.html = article('<p>校园通知</p><div style="display:none">secret</div><script>secret</script>')
  const result = await f.read()
  assert.deepEqual(f.routes, [[origin + route, 0]])
  assert.equal(f.disposed, 1)
  assert.deepEqual(f.fetched, [[notice, 'omit', 'error', undefined]])
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.incompleteSources, ['我们的家园'])
  assert.equal(result.entries[0].body, '校园通知')
  assert.equal(result.entries[0].bodyMethod, 'text')
  assert.match(result.entries[0].bodyIssue, /HTTP/)
  assert.doesNotMatch(JSON.stringify(result), /secret|myhome|code=/)
  f.location = notice.replace('http:', 'https:')
  f.html = article('文'.repeat(4000) + '末页')
  const first = await f.read()
  assert.equal(first.status, 'ok')
  assert.equal(first.nextPage, 2)
  assert.equal((await f.read(2)).entries[0].body, '末页')
  f.html = article('正文<span id="News_notice_DetailCtrl1_lblattachment1"><a href="secret">附件</a></span>')
  assert.match((await f.read()).entries[0].bodyIssue, /附件/)
})

test('news prefers inline text and refuses unrelated routes or destinations', async (t) => {
  const f = await fixture(t)
  f.dto.nr_show = '门户已有原文'
  assert.equal((await f.read()).entries[0].body, f.dto.nr_show)
  f.dto.nr_show = null
  for (const url of [route + '&extra=1', route + '2', 'https://example.org' + route, notice]) {
    f.dto.zxurl = url
    assert.equal((await f.read()).status, 'partial')
  }
  assert.deepEqual(f.routes, [])
  f.dto.zxurl = route
  for (const target of [
    notice + '&next=secret',
    notice.replace('.cn/', '.cn.example.org/'),
    notice.replace('.cn/', '.cn@other.example/'),
    notice.replace('.cn/', '.cn:8080/'),
    notice.replace('1234', '../'),
    origin + route,
  ]) {
    f.location = target
    const response = await f.read()
    assert.equal(response.status, 'partial')
    assert.equal(response.entries[0].body, undefined)
  }
  f.status = 200
  f.location = notice
  await f.read()
  assert.equal(f.disposed, 7)
  assert.deepEqual(f.fetched, [])
})

test('news rejects ambiguous, hidden or mismatched articles, attachments and external images', async (t) => {
  const f = await fixture(t)
  const valid = article('secret')
  let decoded = 0
  f.portal.readWindow = async () => decoded++
  for (const html of [
    valid.replace('示例', '其他'),
    valid.replace('18:59', '18:58'),
    valid + valid,
    valid.replace('<table>', '<table style="display:none">'),
    article('<input type=password>secret'),
    article('<img src="https://example.org/secret.png">'),
    article('<img src="data:image/png;base64,AAAA">'),
    article('<img><img>'),
  ]) {
    f.html = html
    const result = await f.read()
    assert.equal(result.status, 'partial')
    assert.equal(result.entries[0].body, undefined)
    assert.doesNotMatch(JSON.stringify(result), /secret/)
  }
  f.html = valid
  f.headers['content-disposition'] = 'attachment'
  assert.equal((await f.read()).entries[0].body, undefined)
  f.headers = { 'content-type': 'application/pdf' }
  assert.equal((await f.read()).entries[0].body, undefined)
  assert.equal(decoded, 0)
  assert.deepEqual(
    f.fetched.map(([url]) => url),
    Array(10).fill(notice),
  )
})

test('one embedded PNG is read locally or explicitly marked unavailable', async (t) => {
  const f = await fixture(t)
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 650
    canvas.height = 160
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 650, 160)
    ctx.fillStyle = 'black'
    ctx.font = '36px Microsoft YaHei'
    ctx.fillText('学生社区中心测试通知', 22, 66)
    ctx.fillText('12月19日 18:30 至 20:00', 22, 125)
    return canvas.toDataURL()
  })
  f.html = article(`<img src="${png}">`)
  f.portal.readWindow = async (_, read) => read(page, 3000)
  const result = await f.read()
  assert.equal(result.status, 'partial')
  const entry = result.entries[0]
  if (entry.body || process.env.ONE_THU_TEST_OCR === '1') {
    assert.equal(entry.bodyMethod, 'ocr')
    assert.equal(entry.bodySource, '我们的家园')
    assert.match(entry.body, /学生社区中心/)
    assert.match(entry.body, /12月19日.*18:30/)
    assert.match(entry.bodyIssue, /时间、地点和数字/)
  } else assert.match(entry.bodyIssue, /本机未能识别/)
  assert.doesNotMatch(JSON.stringify(result), /base64/)
  f.portal.readWindow = async () => {
    throw Error('secret')
  }
  const unavailable = await f.read()
  assert.equal(unavailable.entries[0].body, undefined)
  assert.match(unavailable.entries[0].bodyIssue, /本机未能识别/)
})
