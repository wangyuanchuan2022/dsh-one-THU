import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

const signal = () => AbortSignal.timeout(18000)
const table = (rows, extra = '') =>
  '<table ' +
  extra +
  '>' +
  rows
    .map((cells) => '<tr class="trr2">' + cells.map((cell) => '<td>' + cell + '</td>').join('') + '</tr>')
    .join('') +
  '</table>'
const sample =
  '<strong>方案内实际完成总学分：7.5</strong>其中必修完成总学分：<b>4</b>限选完成总学分：3.5 任选（方案内）完成总学分：0' +
  table(
    [
      ['属性', '课组', '课号'],
      ['必修', '数学', '00000001', '微积分', '4', 'A-', '3.71', '4', '4', '1', '1', '是'],
      ['00000002', '微积分延伸', '2', '未修', ''],
      ['<span>计算</span>', '00000003', '算法', '2.5', '选课', '', '4.5', '3.25', '2', '1', '否'],
      ['00000004', '程序设计', '2', 'F', '0'],
      ['限选', '组合', '00000001', '微积分', '4', 'A-', '3.71', '3', '4', '2', '1', '否'],
      ['任选', '通识', '00000005', '<b>音乐</b>', '1', '其他', '', '', '0', '', '0', '未知'],
      ['12345678', '', '课外选修', '1', '', '90', '4', '', '', ''],
    ],
    'class="table-striped"',
  )
test('curriculum keeps institutional totals, decimals, count constraints and missing values independent', () => {
  const summary = lib.progress(sample, '学分进度')
  assert.equal(summary.summary.方案内, 7.5)
  assert.equal(summary.summary.任选, 0)
  assert.equal(summary.rows.length, 4)
  const gaps = lib.progress(sample, '未完成课组')
  assert.deepEqual(
    gaps.rows.map((r) => [r[1], r[2], r[5], r[8]]),
    [
      ['计算', '未完成', '1.25', '1'],
      ['组合', '未完成', '0', '1'],
      ['通识', '待核对', '', ''],
    ],
  )
  const rows = lib.progress(sample, '方案课程').rows
  assert.deepEqual(
    rows.map((r) => [r[1], r[5]]),
    [
      ['数学', '已通过'],
      ['数学', '未完成'],
      ['计算', '在修'],
      ['计算', '未完成'],
      ['组合', '已通过'],
      ['通识', '待核对'],
      ['方案外课程', '已通过'],
    ],
  )
  assert.doesNotMatch(JSON.stringify(rows), /3\.71|A-|90/)
  assert.equal(rows[0][2], '00000001')
  assert.throws(() => lib.progress('<html>过期</html>', '学分进度'), /未识别/)
})
test('term and program retain merged fields and ignore supplemental columns', () => {
  const term =
    '<table id="kcTable"><tr><th>课组</th><th>课程名称</th><th>课号</th><th>学分</th></tr><tr><td rowspan="2">基础</td><td>数学</td><td>00000001</td><td>2.5</td></tr><tr><td>物理</td><td>00000002</td><td>1</td></tr></table>'
  const sheet = lib.termPlan(term, '2026-2027-1')
  assert.deepEqual(sheet.rows[1].slice(2), ['基础', '00000002', '物理', '1'])
  const catalog = lib.programCatalog(
    '<div id="content_1">' +
      table([
        ['核心课组', '必修', '00000001', '测试课', '1', '其他', '', '', ''],
        ['00000002', '示例课', '2', '', '', '', ''],
      ]) +
      '</div>',
  )
  assert.deepEqual(catalog[1], ['必修', '核心课组', '00000002', '示例课', '2'])
})
test('distinct personal programs use only the IDs returned by the school', async () => {
  const calls = []
  const portal = {
    async text(site, path) {
      assert.equal(site, 'academic')
      calls.push(path)
      if (calls.length === 1)
        return (
          '<a href="/?m=pyfakzFrame&amp;fajhh=1234&amp;x"></a>'.repeat(2) +
          '<a href="/?m=pyfakzFrame&fajhh=5678&x"></a>'
        )
      return (
        '<div id="content_1">' +
        table([
          ['课组一', '必修', '00000001', '课程甲', '2.5'],
          ['00000002', '课程乙', '2'],
        ]) +
        '</div>'
      )
    },
  }
  const result = await lib.personalProgram(portal, signal())
  assert.equal(calls.length, 3)
  assert.deepEqual(
    result.rows.map((row) => row[0]),
    ['1', '1', '2', '2'],
  )
  assert.doesNotMatch(JSON.stringify(result), /1234|5678/)
  await assert.rejects(
    lib.personalProgram({ text: async () => '?m=pyfakzFrame&fajhh=1evil&' }, signal()),
    /未能确认/,
  )
})
test('programs keep verified rows and original version numbers, fall back only to in-plan courses', async () => {
  const requests = []
  const portal = {
    hold: () => () => {},
    async text(_site, path) {
      requests.push(path)
      if (path.includes('grPyfabks'))
        return '?fajhh=0012&amp;other=x&amp;m=pyfakzFrame "?m=pyfakzFrame&fajhh=13"'
      if (path.endsWith('=0012')) throw new Error('sensitive')
      return (
        '<div id="content_1">' +
        table([
          ['专业', '必修', '00000001', '示例', '1'],
          ['00000002', '', ''],
        ]) +
        '</div>'
      )
    },
  }
  const read = () =>
    lib.queryRecords(
      { courses: { portal }, sessionSignal: (s) => s },
      { topic: 'records', keyword: '个人培养方案' },
      signal(),
    )
  const result = await read()
  assert.deepEqual(result.rows, [['2', '必修', '专业', '00000001', '示例', '1']])
  assert.deepEqual(result.incompleteSources, ['方案1', '个人培养方案'])
  assert.doesNotMatch(JSON.stringify(result), /sensitive|0012/)
  assert.equal(requests.length, 3)
  portal.text = async (_s, path) => (path.includes('grPyfabks') ? 'no recognized link' : sample)
  const partial = await read()
  assert.match(partial.source, /完成情况/)
  assert.ok(partial.rows.length && partial.rows.every((r) => !r[0] && r[1] !== '方案外' && r.length === 6))
  assert.doesNotMatch(JSON.stringify(partial), /3\.71|A-|课外选修/)
  let denied = 0
  portal.text = async () => {
    denied++
    throw new lib.ServiceVerification('请验证')
  }
  await assert.rejects(read(), lib.ServiceVerification)
  assert.equal(denied, 1)
})
test('public jobs read only the fixed list and do not require the campus browser', async (t) => {
  let body =
    '<ul id="todayList"><li><span>2026-12-16</span><a href="/private">校园招聘</a></li><li><span>2026-02-31</span><a>bad</a></li></ul>'
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).hostname, 'career.cic.tsinghua.edu.cn')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.doesNotMatch(url, /校园招聘/)
    return new Response(body)
  })
  const read = () =>
    lib.queryRecords(
      { courses: {}, sessionSignal: (s) => s },
      { topic: 'records', keyword: '招聘信息', filter: '校园招聘' },
      signal(),
    )
  const jobs = await read()
  assert.deepEqual(jobs.rows, [['2026-12-16', '校园招聘']])
  assert.deepEqual(jobs.incompleteSources, ['招聘信息'])
  body = '<a href="/login">用户登录</a>'
  await assert.rejects(read(), lib.UnverifiedList)
})
test('term plan joins selected sections by code, surviving failure of the second read', async () => {
  const calls = []
  const portal = {
    hold() {
      return () => {}
    },
    async text(site, path) {
      assert.equal(site, 'course')
      calls.push(path)
      return table(
        [
          ['课程名称', '课号', '学分', '课组', '课程属性', '学年', '学期'],
          ['微积分', '00000001', '2.5', '基础', '必修', '2026-2027学年', '秋'],
        ],
        'id="kcTable"',
      )
    },
  }
  const courses = {
    portal,
    query: async () => ({
      rows: [{ course: { code: '00000001', seq: '03' } }, { course: { code: '00000002', seq: '02' } }],
    }),
  }
  const board = new lib.Board(courses, {})
  const q = { topic: 'records', keyword: '学期计划', semester: '2026-2027-1' }
  const result = await lib.queryRecords(board, q, signal())
  assert.match(calls[0], /p_xnxq=2026-2027-1$/)
  assert.deepEqual(result.rows[0].slice(-4), ['00000001', '微积分', '2.5', '03'])
  courses.query = async () => {
    throw Error('private')
  }
  const partial = await lib.queryRecords(board, q, signal())
  assert.equal(partial.rows.length, 1)
  assert.match(partial.note, /未能对照/)
  assert.deepEqual(partial.incompleteSources, ['已选课程'])
  assert.doesNotMatch(partial.note, /private/)
})
test('grades are requested separately, no identity fields, readable assignments only after narrowing', async () => {
  const grades = lib.transcript(
    table([
      ['学号', '示例姓名', '3', '99', '4', '2025-秋'],
      ['00000001', '测试课', '1.5', 'A', '4', '2025-秋'],
    ]),
  )
  assert.deepEqual(grades.rows, [['2025-秋', '测试课', '1.5', 'A', '4']])
  const detail = []
  const portal = {
    async json(site, path, _, options) {
      assert.equal(site, 'learn')
      if (path.endsWith('detail')) {
        detail.push(options.form)
        return { msg: '<p>课程要求</p><a href="?wjid=secret">附件.pdf</a><script>bad()</script>' }
      }
      assert.match(path, /zyList(Ypg|Yjwg|Wj)$/)
      const item = {
        bt: '第一单元',
        xszyid: 'student-id',
        zyid: 'lesson',
        cj: '87',
        pynr: 'private',
        scsj: '2026-11-01 18:00',
      }
      return { object: { aaData: path.endsWith('Yjwg') ? [] : [item] } }
    },
  }
  const all = await lib.homework(portal, 'example', signal())
  assert.equal(all.rows[0][1], '已批改')
  assert.deepEqual(detail, [])
  const one = await lib.homework(portal, 'example', signal(), '第一')
  assert.deepEqual(detail, [{ id: 'lesson' }])
  assert.match(JSON.stringify(one), /课程要求/)
  assert.match(JSON.stringify(one), /附件.pdf/)
  assert.doesNotMatch(JSON.stringify(one), /secret|bad\(|private|student-id|87/)
})
test('a daily exam query accepts a wider school response but returns only that day with one read', async () => {
  const windows = []
  const exam = { fl: '考试', nq: '20270109', kssj: '09:00', jssj: '11:00', nr: '示例甲' }
  const events = [
    { ...exam, nq: '20270108', nr: '前一天' },
    exam,
    { ...exam, fl: '课程', nr: '普通课' },
    { ...exam, nq: '20270110', nr: '后一天' },
    exam,
  ]
  const portal = {
    text: async (_, path) => {
      const query = new URL(path, 'https://example.test').searchParams
      windows.push([query.get('p_start_date'), query.get('p_end_date')])
      return 'm(' + JSON.stringify(events) + ');'
    },
  }
  const daily = await lib.exams(portal, signal(), '2027-01-09')
  assert.deepEqual(windows, [['20270109', '20270109']])
  assert.deepEqual(daily.rows, [['2027-01-09', '示例甲', '09:00', '11:00', '', '']])
  const semester = await lib.exams(portal, signal(), undefined, '2026-2027-1')
  const [single] = lib.pageSheet(daily, '考试安排').events
  const page = lib.pageSheet(semester, '考试安排', 1, '2027-01-09')
  assert.equal(page.events.length, page.rows.length)
  assert.equal(single.id, page.events[0].id)
  assert.equal(single.sourceHash, page.events[0].sourceHash)
  assert.match(single.sourceHash, /^[a-f0-9]{64}$/)
  assert.equal(single.identity.needsVerification, true)
  assert.equal(single.sourceId, undefined)
  assert.equal(single.interval.start, '09:00')
  assert.equal(single.id, lib.eventFacts('考试', '2027-01-09', '示例甲', '09:00', '11:00', '').id)
  assert.deepEqual(
    daily.rows,
    semester.rows.filter(([day]) => day === '2027-01-09'),
  )
  assert.deepEqual((await lib.exams(portal, signal(), '2027-01-11')).rows, [])
  events.push({ ...exam, nq: '20270230' })
  await assert.rejects(lib.exams(portal, signal(), '2027-01-09'), /字段不完整/)
  events.pop()
  events.push({ ...exam, nq: '20270710' })
  await assert.rejects(lib.exams(portal, signal(), undefined, '2026-2027-1'), /未知的考试日期/)
})
test('exam chunks respect school limits, only explicit exams qualify, no duplicate conflict', async () => {
  const windows = []
  const event = { fl: '考试', nq: '20261216', kssj: '09:00', jssj: '11:00', dd: '示例教室', nr: '课程甲' }
  const portal = {
    text: async (_, path) => {
      const query = new URL(path, 'https://example.test').searchParams
      const from = query.get('p_start_date'),
        end = query.get('p_end_date')
      windows.push([from, end])
      return JSON.stringify(
        from <= event.nq && end >= event.nq
          ? [event, event, { ...event, fl: '课程' }, { ...event, nr: '课程乙', kssj: '10:00' }]
          : [],
      )
    },
  }
  const sheet = await lib.exams(portal, signal(), undefined, '2026-2027-1')
  assert.ok(windows.length >= 3)
  assert.equal(sheet.rows.length, 2)
  assert.equal(sheet.rows[0].at(-1), '与其他考试重叠')
  assert.equal((await lib.exams(portal, signal(), '2026-12-15')).rows.length, 0)
  assert.deepEqual(windows.at(-1), ['20261215', '20261215'])
})
test('deadlines, discussion titles, fitness and dorm reads avoid addresses, health data, answers and agreement', async () => {
  const list = lib.countdown({
    object: [{ djsbt: '倒计时', djskssj: 1704067200000, djsjzsj: 1704067200, djsurl: 'private' }],
  })
  assert.deepEqual(list.rows, [['倒计时', '2024-01-01 08:00', '2024-01-01 08:00']])
  const forum = await lib.discussions(
    {
      json: async (_, path) =>
        path.includes('bqList')
          ? [{ bqid: 'group', bqmc: '课程答疑' }]
          : { object: { aaData: [{ bt: '问题', hfcs: 3, nr: 'private' }] } },
    },
    'test',
    signal(),
  )
  assert.deepEqual(forum.rows, [['课程答疑', '问题', '', '3']])
  assert.deepEqual(lib.fitness("({'zf': '85','sg':'private','tz':'private'})").rows, [['总分', '85']])
  assert.throws(() => lib.fitness("({'success':'false'})"), /体测/)
  assert.throws(() => lib.dormSpace('<form>同意协议</form>', false), /协议/)
  const rooms = lib.dormSpace(
    table([
      ['公共空间', '预约时间', '状态', '操作'],
      ['活动室', '2026-12-15 12:00', '已结束', 'private'],
    ]),
    true,
  )
  assert.deepEqual(rooms.rows, [['活动室', '2026-12-15 12:00', '已结束']])
})
test('all advertised queries resolve, chat and panel use the same constrained contract', async () => {
  const tools = {}
  let route,
    calls = 0
  const board = new lib.Board(
    {
      portal: {
        hold: () => () => {},
        text: async () => {
          calls++
          return sample
        },
      },
    },
    {},
  )
  lib.register(
    {
      effect() {},
      tools: {
        register: (t) => {
          tools[t.name] = t
        },
      },
      connection: {
        fetch: {
          register: (r) => {
            route = r
          },
        },
      },
    },
    board,
    {},
  )
  const chat = async (params) =>
    JSON.parse(
      await tools.one_thu_campus.execute({ topic: 'records', ...params }, { agent: {}, signal: signal() }),
    )
  const index = await chat({})
  const names = Object.values(index.groups).flat()
  assert.equal(names.length, new Set(names).size)
  const dedicated = [
    '学分进度',
    '未完成课组',
    '方案课程',
    '个人培养方案',
    '学期计划',
    '考试安排',
    '全部成绩',
    '倒计时',
    '体测成绩',
    '作业详情',
    '课程讨论',
    '宿舍公共空间',
    '我的空间预约',
    '馆藏检索',
    '当前借阅',
    '预约到书',
    '门户待办',
  ]
  for (const name of names) if (!dedicated.includes(name)) assert.ok(lib.pageTarget(name), name)
  for (const invalid of [
    { keyword: '作业详情' },
    { keyword: '课程讨论', courseId: '../bad' },
    { keyword: '馆藏检索' },
    { keyword: '学分进度', url: 'private' },
    { keyword: 'constructor' },
    { keyword: '网上报修', semester: '2026-2027-1' },
    { keyword: '考试安排', date: '2026-12-16', semester: '2026-2027-1' },
  ])
    await assert.rejects(chat(invalid), /one_thu_campus records/)
  assert.equal(calls, 0)
  const q = { keyword: '培养方案', filter: '数学' }
  const result = await chat(q)
  assert.equal(result.matches, 1)
  assert.equal(result.name, '学分进度')
  assert.ok(!result.ref)
  const res = await route.fetch(
    new Request('http://localhost/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-one-thu': 'panel' },
      body: JSON.stringify({ method: 'records', params: { topic: 'records', ...q } }),
    }),
  )
  assert.deepEqual((await res.json()).rows, result.rows)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const page = lib.pageSheet({ ...result, rows: Array(13).fill(['a']) }, '学分进度')
  assert.equal(page.rows.length, 12)
  assert.equal(page.next, 2)
})
test('Chrome confines projections to visible recognized fields and the actual destination', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const page = await context.newPage()
  const data = table([
    ['姓名', '报修时间', '处理状态', '联系电话', '维修类型', '地址'],
    ['private', '2026-12-16', '已受理', '13800000000', '电灯', 'private'],
  ])
  await context.route('**/*', (r) => r.fulfill({ body: data, contentType: 'text/html;charset=utf-8' }))
  await page.goto('https://example.tsinghua.edu.cn/')
  const result = await lib.visibleSheet(page, '网上报修', signal(), 300)
  assert.deepEqual(result.rows, [['2026-12-16', '已受理', '电灯']])
  await assert.rejects(lib.visibleSheet(page, '当前借阅', signal(), 100), (error) => {
    assert.match(error.message, /未显示.*不能据此判断没有记录/)
    assert.equal(lib.failureKind(error), 'unverified')
    return true
  })
  await page.goto('https://example.tsinghua.edu.cn.invalid/')
  await assert.rejects(lib.visibleSheet(page, '网上报修', signal(), 100), /未显示/)
  await page.goto('https://discover.lib.tsinghua.edu.cn/')
  await page.setContent(
    '<div role="tab" onclick="document.querySelector(\'section\').hidden=false">当前借阅</div><section hidden>' +
      table([
        ['题名', '应还日期', '是否可续借', '姓名'],
        ['示例书', '2026-12-23', '否', 'private'],
      ]) +
      '</section>',
  )
  assert.deepEqual((await lib.visibleSheet(page, '当前借阅', signal(), 2000)).rows, [
    ['示例书', '2026-12-23', '否'],
  ])
  await assert.rejects(lib.visibleSheet(page, '预约到书', signal(), 100), /未显示/)
  await page.goto('https://dzpj.tsinghua.edu.cn/')
  await context.route('**/invoiceSys/getList.do', (r) => {
    assert.equal(r.request().method(), 'POST')
    return r.fulfill({
      json: {
        count: 1,
        data: [
          {
            inv_date: '2026-09-12',
            financial_item_name: '学费',
            inv_amount: 20,
            inv_typeStr: '示例',
            cust_name: 'private',
            uuid: 'sensitive',
          },
        ],
      },
    })
  })
  const bills = await lib.visibleSheet(page, '学费发票', signal(), 1000)
  assert.deepEqual(bills.rows, [['2026-09-12', '学费', '示例', '20']])
  assert.doesNotMatch(JSON.stringify(bills), /private|sensitive/)
})
test('INFO lookup reads only the selected service and reclaims the temporary popup', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const home = await ctx.newPage()
  const visits = []
  await ctx.route('**/*', (r) => {
    const url = new URL(r.request().url())
    const html = (body) => r.fulfill({ contentType: 'text/html;charset=utf-8', body })
    visits.push(url.pathname)
    if (url.pathname.endsWith('/common/index'))
      return html(
        '<ul class="nav-tabs"><li><a href="/f/info/portal_fg/student/yyfwxxindex">应用导航</a></li></ul>',
      )
    if (url.pathname.endsWith('/yyfwxxindex'))
      return html(
        '<li class="alllist"><dt class="title">校园生活</dt><dd><a target="_blank" href="/repair"><span>网上报修</span></a><a href="/ignore"><span>住宿服务</span></a></dd></li>',
      )
    return html(
      table([
        ['维修类型', '处理状态', '姓名'],
        ['电灯', '已完成', 'private'],
      ]),
    )
  })
  const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 5000 })
  portal.tab = async () => home
  const result = await lib.readService(portal, '网上报修', signal())
  assert.deepEqual(result.rows, [['电灯', '已完成']])
  assert.equal(ctx.pages().length, 1)
  assert.ok(!home.isClosed() && !visits.includes('/ignore'))
})
