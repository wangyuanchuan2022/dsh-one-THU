import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

const signal = () => AbortSignal.timeout(20000)
async function setup(t) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: false })
  const page = await context.newPage()
  const visits = []
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    visits.push(url.pathname)
    return route.fulfill({ contentType: 'text/html;charset=utf-8', body: '<html></html>' })
  })
  return { context, page, visits }
}

test('real Chrome recognizes the selected empty table only after library SSO and stable school markers', async (t) => {
  const { context, page, visits } = await setup(t)
  const grid =
    '<a class="my-lib-tab-item on">当前借阅</a><div class="el-table"><table><tr><th>题名</th><th>借阅日期</th><th>到期日期</th></tr></table><span class="el-table__empty-text">暂无数据</span></div>'
  await context.route('**/loans', (r) => r.fulfill({ contentType: 'text/html;charset=utf-8', body: grid }))
  await page.goto('https://discover.lib.tsinghua.edu.cn/login')
  await page.setContent(
    '<div class="login_btn unify"><button onclick="location.href=\'/loans\'">统一认证</button></div><button onclick="location.href=\'/never\'">其他登录</button>',
  )
  const loans = await lib.visibleSheet(page, '当前借阅', signal(), 1800)
  assert.deepEqual(loans.rows, [])
  assert.equal(new URL(page.url()).pathname, '/loans')
  assert.ok(!visits.includes('/never'))
  await page.setContent(grid.replace('暂无数据', '加载中'))
  await assert.rejects(lib.visibleSheet(page, '当前借阅', signal(), 500), lib.UnverifiedList)
  await page.setContent(grid.replace('当前借阅', '历史借阅'))
  await assert.rejects(lib.visibleSheet(page, '当前借阅', signal(), 500), lib.UnverifiedList)
  await page
    .locator('table')
    .evaluate(
      (table) => (table.insertRow().innerHTML = '<td>往期</td><td>2026-11-01</td><td>2026-12-01</td>'),
    )
  await assert.rejects(lib.visibleSheet(page, '当前借阅', signal(), 500), lib.UnverifiedList)
  await page.goto('https://zhjw.cic.tsinghua.edu.cn/student')
  const lectures =
    '<table><thead><tr><th>讲座题目</th><th>讲座日期</th></tr></thead><tbody class="yui-dt-message"><tr><td class="yui-dt-empty" colspan="2">空</td></tr></tbody><tbody class="yui-dt-data"></tbody></table>'
  await page.setContent(lectures)
  assert.deepEqual((await lib.visibleSheet(page, '文素讲座', signal(), 1300)).rows, [])
  await page.setContent(lectures.replace('yui-dt-empty', 'yui-dt-loading'))
  await assert.rejects(lib.visibleSheet(page, '文素讲座', signal(), 500), lib.UnverifiedList)
  await page.setContent(
    '<table><tr><th>讲座题目</th><th>讲座日期</th><th>姓名</th></tr>' +
      '<tr><td>校园示例</td><td>2026-12-16</td><td>private</td></tr></table>',
  )
  const attended = await lib.visibleSheet(page, '文素讲座', signal(), 500)
  assert.deepEqual(attended.rows, [['校园示例', '2026-12-16']])
})

test('INFO reads source counts, SRT navigates to current projects and excludes hidden cells and controls', async (t) => {
  const { page, context, visits } = await setup(t)
  await page.goto('https://info.tsinghua.edu.cn/')
  await page.setContent(
    '<section class="dbsx"><div class="hdrc">待办事项</div><ul class="todolist"><a><span>系统</span><span>12</span></a></ul></section><div class="dbsx news"><div class="hdrc">待办事项</div><ul class="todolist"><a><span>新闻</span><span>34</span></a></ul></div>',
  )
  const counts = await lib.visibleSheet(page, '门户待办', signal(), 500)
  assert.deepEqual(counts.rows, [['系统', '12']])
  assert.equal(counts.countsOnly, true)
  assert.deepEqual(counts.incompleteSources, ['门户待办'])
  await context.route('**/s_srt.v_srt_xslx_dqxx.do?*', (r) =>
    r.fulfill({
      contentType: 'text/html;charset=utf-8',
      body: '<div class="student-project-list"><table class="project sqlx"><tr><th>项目名称</th><th>操作</th><th>项目状态</th></tr><tr><td hidden>private</td><td>测试项目</td><td><button onclick="location.href=\'/never\'">报名</button></td><td>立项</td></tr></table></div>',
    }),
  )
  await page.goto('https://zhjw.cic.tsinghua.edu.cn/')
  await page.setContent(
    '<div class="menu"><a href="/s_srt.v_srt_xslx_dqxx.do?m=current">当前项目</a><a href="/never">报名</a></div>',
  )
  const result = await lib.visibleSheet(page, 'SRT', signal(), 1800)
  assert.deepEqual(result.rows, [['测试项目', '立项']])
  assert.ok(!visits.includes('/never'))
})

test('large official program is projected inside the browser and never loads markup resources', async (t) => {
  const { context, page, visits } = await setup(t)
  const p = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 17000 })
  p.context = context
  p.tab = async () => page
  await page.goto('https://zhjw.cic.tsinghua.edu.cn/')
  const body =
    ' '.repeat(8 * 1024 * 1024) +
    '<div id="content_1"><table><tr class="trr2"><td>课组</td><td>必修</td><td>00000001</td><td>数学<img src="/never"><script>fetch("/never")</script></td><td>2</td></tr></table></div><p>private</p>'
  await context.route('**/jhBks.*', (r) => r.fulfill({ contentType: 'text/html;charset=utf-8', body }))
  const path = '/jhBks.vjhBksPyfakcbBs.do?m=index2&theModule=pyfa&p_fajhh=300'
  const result = await p.text('academic', path, signal(), { gbk: true })
  assert.ok(result.length < 500)
  assert.deepEqual(lib.programCatalog(result), [['必修', '课组', '00000001', '数学', '2']])
  assert.doesNotMatch(result, /private|never/)
  assert.ok(!visits.includes('/never'))
  await assert.rejects(p.text('academic', path + '&unexpected=1', signal()), /413|过大/)
})

test('first seat snapshot retries only the interrupted GET after CAS navigates on the same origin', async (t) => {
  const { context, page } = await setup(t)
  const p = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 7000 })
  p.context = context
  p.tab = async () => page
  let reads = 0
  await page.goto('https://seat.lib.tsinghua.edu.cn/cas/')
  await context.route('**/api.php/v3areas/35', async (r) => {
    assert.equal(r.request().method(), 'GET')
    if (++reads === 1) {
      await page.goto('https://seat.lib.tsinghua.edu.cn/home/web/f_second')
      return r.abort().catch(() => {})
    }
    return r.fulfill({ json: { status: 1 } })
  })
  assert.deepEqual(await p.json('seat', '/api.php/v3areas/35', signal()), { status: 1 })
  assert.equal(reads, 2)
})
test('invoice scope excludes unrelated items and counts only authenticated, classifiable rows', async (t) => {
  const { context, page } = await setup(t)
  await page.goto('https://dzpj.tsinghua.edu.cn/')
  let response = {
    code: 0,
    data: [
      { financial_item_name: '其他项目', inv_date: 'bad', inv_amount: null },
      {
        inv_date: '20261215',
        inv_amount: 20,
        financial_item_name: '',
        payment_item_type_name: '住宿费',
        cust_name: 'private',
      },
      { financial_item_name: '学费', inv_date: '2026-02-30', inv_amount: 30 },
    ],
  }
  await context.route('**/invoiceSys/getList.do', (r) => r.fulfill({ json: response }))
  const read = () => lib.visibleSheet(page, '学费发票', signal(), 250)
  const result = await read()
  assert.deepEqual(result.rows, [['2026-12-15', '住宿费', '', '20']])
  assert.deepEqual(result.incompleteSources, ['学费发票'])
  assert.doesNotMatch(JSON.stringify(result), /private/)
  response = { code: 0, data: [] }
  await assert.rejects(read(), lib.UnverifiedList)
  response = { code: 0, data: [], count: 0 }
  assert.deepEqual((await read()).rows, [])
  response = { code: 500, data: [] }
  await page.setContent(
    '<table><tbody><tr><td data-field="financial_item_name">学费</td><td data-field="inv_date">2026-12-14</td><td data-field="cust_name">secret</td><td data-field="inv_amount">24</td></tr></tbody></table>',
  )
  const visible = await read()
  assert.deepEqual(visible.rows, [['2026-12-14', '学费', '', '24']])
  assert.ok(visible.incompleteSources)
  response = { code: 403, data: [] }
  await assert.rejects(read(), lib.ServiceVerification)
  assert.equal(lib.pageTarget('学费发票').name, '电子发票(票据)下载')
})
test('network waits for an asynchronously rendered account grid without triggering a login', async (t) => {
  const { context, page } = await setup(t)
  const p = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 8000 })
  p.context = context
  p.tab = async () => page
  await context.route('**/home', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<div>private</div><div id="w3-container"></div><script>setTimeout(()=>document.querySelector("#w3-container").innerHTML=\'<table><tr><td data-col-seq="7">42</td></tr></table>\',200)</script>',
    }),
  )
  const grid = await p.network(signal())
  assert.match(grid, /42/)
  assert.doesNotMatch(grid, /private/)
})
