import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

test('every audited INFO position has a unique read route or existing native feature', () => {
  const menu = lib.serviceList().filter((item) => item.category !== '校方网站')
  assert.equal(menu.length, 306)
  assert.equal(lib.groupServices(menu).size, 14)
  assert.equal(new Set(menu.map((item) => JSON.stringify(item))).size, menu.length)
  const extra = new Set()
  for (const service of menu) {
    if (lib.nativePath(service)) continue
    const key = lib.infoLookup(service)
    const name = lib.validateRecord({ topic: 'records', keyword: lib.recordKey(service) })
    assert.ok(lib.recordNames.includes(name))
    if (!key) continue
    extra.add(key)
    assert.deepEqual(lib.pageTarget(name), service)
    assert.ok(lib.infoGroups['INFO · ' + service.category].includes(name))
    const rule = lib.serviceRule(name)
    assert.ok(rule.subject.length && rule.evidence.length && rule.note)
    assert.deepEqual(rule.tabs, [])
    assert.doesNotMatch(rule.fields.join(' '), /姓名|账号|银行|证件|工作证|住址|身份证|密码|病历|明细|手机号/)
  }
  assert.equal(extra.size, 243)
  assert.equal(lib.recordNames.length, 309)
  assert.equal(new Set(lib.recordNames).size, lib.recordNames.length)
  assert.equal(
    Object.values(lib.recordIndex.info).reduce((sum, n) => sum + n, 0),
    extra.size,
  )
  assert.throws(() => lib.resolveRecord('汇款认领'), /科研·汇款认领.*财务·汇款认领/)
  assert.equal(lib.infoLookup({ category: '科研', name: '课程库信息' }), undefined)
  assert.throws(() => lib.resolveRecord('__proto__'))
  assert.throws(() => lib.validateRecord({ topic: 'records', keyword: '课程库信息', date: '2026-12-19' }))
  assert.equal(lib.resolveRecord('阳光长跑成绩查询'), '阳光长跑')
  assert.equal(lib.resolveRecord('体测成绩查询'), '体测成绩')
})
test('INFO discovery returns usable query keys without visiting another system', async () => {
  const directory = new lib.Directory({ sessionSignal: (s) => s })
  const search = (keyword) => directory.search({}, { keyword }, AbortSignal.timeout(2000))
  const match = await search('汇款认领')
  assert.ok(match.records.includes('财务·汇款认领') && match.records.includes('科研·汇款认领'))
  assert.equal(match.ref, undefined)
  const course = await search('课程库信息')
  assert.deepEqual(course.records, ['课程库信息'])
  assert.doesNotMatch(JSON.stringify(course), /https?:/)
})
test('all additional INFO routes project only the declared fields from synthetic grids', async (t) => {
  const page = await fixture(t)
  await page.goto('https://zhjw.cic.tsinghua.edu.cn/')
  const families = new Set()
  for (const key of lib.infoNames) {
    const [, family] = lib.infoTargets[key]
    families.add(family)
    const { subject, evidence } = lib.serviceRule(key)
    const cols =
      family === 'catalog'
        ? ['课程号', '课程名', '开课单位']
        : [subject[0], evidence.find((v) => v !== subject[0])]
    await page.setContent(
      '<h1>' +
        lib.infoTarget(key).name +
        '</h1><table><tr><th>姓名</th>' +
        cols.map((c) => '<th>' + c + '</th>').join('') +
        '</tr><tr><td>private</td>' +
        cols.map((_, i) => '<td>示例' + i + '</td>').join('') +
        '</tr></table>',
    )
    const sheet = await lib.visibleSheet(page, key, AbortSignal.timeout(3000), 120)
    assert.deepEqual(sheet.columns, cols, key)
    assert.deepEqual(sheet.rows, [cols.map((_, i) => '示例' + i)], key)
    if (family === 'guide') assert.deepEqual(sheet.incompleteSources, [key])
  }
  assert.equal(families.size, 38)
  await page.setContent(
    '<h1>另一业务</h1><table><tr><th>合同类别</th><th>办理状态</th></tr><tr><td>示例</td><td>审核中</td></tr></table>',
  )
  await assert.rejects(
    lib.visibleSheet(page, '演出类合同审批/备案', AbortSignal.timeout(2000), 120),
    /未显示/,
  )
})
test('offline Chrome reads INFO course and status grids, never controls or identity columns', async (t) => {
  const page = await fixture(t)
  const read = async (name, html, host = 'zhjw.cic') => {
    await page.goto('https://' + host + '.tsinghua.edu.cn/')
    await page.setContent(html)
    return lib.visibleSheet(page, name, AbortSignal.timeout(5000), 120)
  }
  const list =
    '<form><table class="table table-striped"><tr><td><input type="checkbox"></td><td>课程号</td><td>课程名</td><td>开课单位</td><td>课程负责人工作证号</td></tr>' +
    '<tr><td><input type="checkbox"></td><td>12345678</td><td><a href="/secret">数学</a></td><td>示例系</td><td>private</td></tr></table>下一页</form>'
  const course = await read('课程库信息', list)
  assert.deepEqual(course.rows, [['12345678', '数学', '示例系']])
  assert.deepEqual(course.incompleteSources, ['课程库信息'])
  await assert.rejects(read('课程库信息', list.replace('checkbox', 'text')), /未显示/)
  await assert.rejects(read('课程库信息', list, 'other'), /未显示/)
  const split =
    '<div class="ui-jqgrid-view"><table><tr><th>课题名称</th><th>开课院系</th><th>手机号</th></tr></table>' +
    '<table><tr><td>课题一</td><td>示例系</td><td>private</td></tr></table></div>'
  const thesis = await read('综合论文训练', split, 'zhlwxlgl')
  assert.deepEqual(thesis.rows, [['课题一', '示例系']])
  const grade = await read(
    '英语分级三四级学生免修申请',
    '<table><tr><th>学号</th><th>姓名</th><th>课程名</th><th>办理情况</th></tr>' +
      '<tr><td>private</td><td>private</td><td>英语</td><td>已受理</td></tr></table>',
    'jxgl.cic',
  )
  assert.deepEqual(grade.rows, [['英语', '已受理']])
  assert.doesNotMatch(JSON.stringify([course, thesis, grade]), /secret|private/)
})
async function fixture(t) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  await ctx.route('**/*', (r) => r.fulfill({ contentType: 'text/html;charset=utf-8', body: '<html></html>' }))
  return ctx.newPage()
}
test('unit portals distinguish role restrictions, public indexes, consultation and survey structure', async (t) => {
  const page = await fixture(t)
  const read = async (host, name, html) => {
    await page.goto('https://' + host + '.tsinghua.edu.cn/')
    await page.setContent(html)
    return lib.visibleSheet(page, name, AbortSignal.timeout(5000), 540)
  }
  const denied = '<p>当前身份无权限</p><p>如有疑问请联系管理员</p>'
  await assert.rejects(
    read('thos', '网站上线内容审核备案', denied),
    (e) => lib.failureKind(e) === 'permission',
  )
  await assert.rejects(
    read('thos', '网站上线内容审核备案', '<p>说明文档提到无权限</p>'),
    (e) => lib.failureKind(e) === 'unverified',
  )
  await assert.rejects(
    read('other', '网站上线内容审核备案', denied),
    (e) => lib.failureKind(e) === 'unverified',
  )
  const notices =
    '<ul class="textlist"><li><a href="/private">试验设备采购公告</a><span>12-15</span></li>' +
    '<li><a>采购合同 private</a></li><li hidden><a>private</a></li></ul>'
  const purchase = await read('sbcgczxxfb.sysc', '采购信息公开', notices)
  assert.deepEqual(purchase.rows, [['试验设备采购公告', '12-15']])
  assert.deepEqual(purchase.incompleteSources, ['采购信息公开'])
  const docs = await read(
    'kyybgxx.cic',
    '科研表格下载',
    '<table class="MsoNormalTable"><tr><td><a href="/private">标准申请表</a><a>财务资料</a></td></tr></table>',
  )
  assert.deepEqual(docs.rows, [['标准申请表']])
  const office = await read(
    'kyybgxx.cic',
    '科研办公网',
    '<table><tr><td><a>科研平台开放通知</a></td><td>12-19</td></tr><tr><td><a>合同签订</a></td><td>12-12</td></tr></table>',
  )
  assert.deepEqual(office.rows, [['科研平台开放通知', '12-19']])
  const services = await read(
    '84859',
    '信息化业务在线咨询',
    '<div class="menu-item"><div class="menu-name">账号服务</div><p>private</p></div>',
  )
  assert.deepEqual(services.rows, [['账号服务']])
  const survey = await read(
    'dygl.cic',
    '校机关服务满意度调查',
    '<table><tr><td>private<input type="radio" checked value="private"><input type="radio"></td></tr></table>',
  )
  assert.deepEqual(survey.rows, [['单选项', '1']])
  assert.doesNotMatch(JSON.stringify([docs, office, services, purchase, survey]), /private/)
})
test('workflow diagrams and service directories stay partial and distinct from personal status', async (t) => {
  const page = await fixture(t)
  const read = async (host, name, html) => {
    await page.goto('https://' + host + '.tsinghua.edu.cn/')
    await page.setContent(html)
    return lib.visibleSheet(page, name, AbortSignal.timeout(4000), 540)
  }
  const flow =
    '<div class="pmui-layer np-node-manual">院系审核</div>' +
    '<div class="pmui-layer np-node-manual">private</div><div class="pmui-connection"></div>'
  const sheet = await read('thos', '招生志愿者申报', flow)
  assert.deepEqual(sheet.rows, [['院系审核']])
  assert.deepEqual(sheet.incompleteSources, ['招生志愿者申报'])
  assert.match(sheet.note, /未核实本人/)
  assert.equal(lib.pageSheet(sheet, '招生志愿者申报').quality.needsVerification, true)
  await assert.rejects(read('other', '招生志愿者申报', flow), /未显示/)
  const guide = '<h1>健康体检查询</h1><dl><dt>服务对象</dt><dd>在校生</dd><dt>诊断</dt><dd>private</dd></dl>'
  const result = await read('example', '健康体检查询', guide)
  assert.deepEqual(result.rows, [['服务对象', '在校生']])
  assert.doesNotMatch(JSON.stringify(result), /private/)
  await assert.rejects(read('example', '健康体检查询', guide.replace('健康体检查询', '无关页面')), /未显示/)
  const map = await read(
    'hqview.zwb',
    '后勤服务地图',
    '<div class="mf-desktop-cat-name">餐饮</div><div hidden class="mf-desktop-cat-name">private</div>',
  )
  assert.deepEqual(map.rows, [['餐饮']])
  const policy = await read(
    'gzzdjs',
    '清华大学规章制度检索',
    '<div class="gs-radio"><span class="gs-radio-label">标题</span></div>' +
      '<div class="gs-radio is-disabled"><span class="gs-radio-label">private</span></div>',
  )
  assert.deepEqual(policy.rows, [['标题']])
  const resources = await read(
    'ecollection.lib',
    '电子资源导航服务',
    '<ul><li class="catItem"><a class="el-popover__reference"><span>&gt; 期刊</span></a></li></ul>',
  )
  assert.deepEqual(resources.rows, [['期刊']])
  const diagram = await read(
    'thos',
    '校史馆预约服务',
    '<div class="pmui-layer np-node-manual"></div><div class="pmui-label"><span>预约单位审批</span><input value="private"></div>',
  )
  assert.deepEqual(diagram.rows, [['预约单位审批']])
  const directory = await read(
    'thos',
    '在线服务系统',
    '<div class="box"><div class="title">收藏</div><div class="right-block"><p>学生服务</p><p>private</p></div></div>',
  )
  assert.deepEqual(directory.rows, [['学生服务']])
  const warning =
    '<div class="page-panel"><div class="panel-banner warn">选题未开放</div></div>' +
    '<table class="ui-jqgrid-htable"><tr><th>课题名称</th><th>开课院系</th></tr></table>'
  await page.goto('https://zhlwxlgl.tsinghua.edu.cn/')
  await page.setContent(warning)
  await assert.rejects(lib.visibleSheet(page, '综合论文训练', AbortSignal.timeout(5000), 1600), /未开放/)
  await assert.rejects(read('other', '综合论文训练', warning), /已识别表头/)
})

test('registrar search is scoped to the official catalogue and waits for the new list', async (t) => {
  const page = await fixture(t)
  const url = 'https://zhjw.cic.tsinghua.edu.cn/kc.kcKcb.do'
  const html = (title) =>
    '<form method="post"><input type="text" name="p_kcm"><input name="bt" type="button" value="查询" onclick="this.form.submit()">' +
    '<table class="table-striped"><tr><th>课程号</th><th>课程名</th><th>开课单位</th></tr><tr><td>12345678</td><td>' +
    title +
    '</td><td>示例院系</td></tr></table></form>'
  const queries = []
  await page.route(url, (route) => {
    const data = route.request().postData()
    if (data) queries.push(new URLSearchParams(data).get('p_kcm'))
    return route.fulfill({ contentType: 'text/html;charset=utf-8', body: html(data ? '微积分' : '默认列表') })
  })
  const search = () => lib.visibleSheet(page, '课程库信息', AbortSignal.timeout(5000), 2000, '微积分')
  await page.goto(url)
  // The legacy catalogue replaces Array.from with a single-argument implementation.
  await page.evaluate(() => {
    const copy = Array.from
    Array.from = (items) => copy(items)
  })
  const course = await search()
  assert.deepEqual(course.rows, [['12345678', '微积分', '示例院系']])
  await page.setContent(html('默认').replace('value="查询"', 'value="申请"'))
  await assert.rejects(search(), /控件/)
  await page.goto(url + '-other')
  await page.setContent(html('默认'))
  await assert.rejects(search(), /未定位/)
  assert.deepEqual(queries, ['微积分'])
})
