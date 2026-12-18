import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lib } from './runtime.mjs'
const { Campus, schoolReader, schoolSchedule, buildings, roomTable, cardSummary } = lib
const signal = new AbortController().signal
const campusWith = (portal) => new Campus(schoolReader(portal))

test('the school timetable reads only JSON and the expected callback, preserving personal events', () => {
  const [event] = schoolSchedule(
    'm([{"FL":"个人日程","NR":"<b>小组讨论</b>","NQ":"20261216","KSSJ":"10：20：00","JSSJ":"11:00"}]);',
  )
  assert.equal(event.courseName, '小组讨论')
  assert.equal(event.category, '个人日程')
  assert.equal(event.date, '2026-12-16')
  assert.equal(event.startTime, '10:20')
  assert.throws(() => schoolSchedule('m([]);window.bad()'))
  assert.throws(() => schoolSchedule('<form>重新登录</form>'))
})
test('the classroom grid requires a known week and a full set of periods', async () => {
  const data = buildings('<a href="?classroom=%C1%F9%BD%CC&amp;weeknumber=3">六教</a>')
  assert.equal(data[0].searchName, '六教')
  const html =
    '<select id=weeknumber><option selected value=3>3</option></select><table id=scrollContent><tr><td>6A101</td><td class="occupied"></td><td>排课</td>' +
    '<td> </td>'.repeat(40) +
    '</tr></table>'
  assert.throws(() => roomTable(html.replace('<td>排课</td>', '')))
  const campus = campusWith({
    async text(site, path) {
      assert.equal(site, 'academic')
      assert.match(path, /classroom=%C1%F9%BD%CC/)
      return html
    },
  })
  const q = { topic: 'classrooms', building: '六教', week: 3, weekday: 1 }
  const result = await campus.query(q, signal)
  assert.equal(result.entries[0].detail, '第 3、4、5、6 大节空闲')
  await assert.rejects(campus.query({ ...q, week: 4 }, signal), /教学周/)
})
test('school timetable honors the assigned week and the last period separator', () => {
  const page =
    '<select id="weeknumber"><option value="13">第13周</option><option value="14">第14周</option></select>' +
    '<script>weeknumber.value = "14";</script><table id="scrollContent"><tr><td>六教6A001 : </td>' +
    '<td></td>'.repeat(5) +
    '<td class="colBound"></td>' +
    '<td></td>'.repeat(5) +
    '<td class="onteaching colBound"></td>' +
    '<td></td>'.repeat(30) +
    '</tr></table>'
  const r = roomTable(page)
  assert.equal(r.currentWeekNumber, 14)
  assert.equal(r.classroomStates[0].name, '六教6A001')
  assert.equal(r.classroomStates[0].status[5], 5)
  assert.equal(r.classroomStates[0].status[11], 0)
  assert.throws(() => roomTable(page.replace('= "14"', '= "19"')), /教学周/)
})
test('course files, announcements and homework are read from the same course with a bounded projection', async () => {
  const campus = campusWith({
    async json(site, path, s, options) {
      assert.equal(site, 'learn')
      assert.equal(options.csrf, true)
      if (path.includes('kjxxbByWlkcid'))
        return { resultList: [{ bt: '<b>讲义</b>', scsj: '2026-12-15T12:30:00Z', url: 'private' }] }
      const form = JSON.parse(options.form.aoData)
      assert.deepEqual(form[0], { name: 'wlkcid', value: 'class1' })
      return {
        object: {
          aaData: path.endsWith('Wgq')
            ? [{ bt: '调课', sfqd: 1, text: 'private' }]
            : path.endsWith('Wj')
              ? [{ bt: '练习', xszyid: 'abc', jzsjStr: '2026/12/16 16:00' }]
              : [],
        },
      }
    },
  })
  const ask = async (topic) => (await campus.query({ topic, courseId: 'class1' }, signal)).entries[0]
  const file = await ask('files')
  assert.equal(file.time, '2026-12-15 20:30')
  assert.equal(file.title, '讲义')
  assert.doesNotMatch(JSON.stringify(file), /private/)
  assert.match((await ask('notices')).detail, /重要/)
  const work = await ask('homework')
  assert.equal(work.pending, true)
  assert.equal(work.time, '2026-12-16 16:00')
})
test('homework reconciles bounded pages and uses the same IDs before and after submission', async () => {
  let bucket = 'Wj',
    repeat = false,
    hasTotals = true
  const campus = campusWith({
    async json(site, path, signal, options) {
      const offset = JSON.parse(options.form.aoData).find((p) => p.name === 'iDisplayStart').value
      const active = path.endsWith(bucket)
      const row = { bt: '同名作业', zyid: offset && !repeat ? 'second' : 'first', xszyid: bucket }
      return {
        object: {
          aaData: active ? [row] : [],
          iTotalDisplayRecords: hasTotals ? (active ? 2 : 0) : undefined,
        },
      }
    },
  })
  const read = () => campus.query({ topic: 'homework', courseId: 'class1' }, signal)
  const pending = await read()
  assert.equal(pending.incompleteSources, undefined)
  assert.notEqual(pending.entries[0].id, pending.entries[1].id)
  bucket = 'Ypg'
  const submitted = await read()
  assert.equal(submitted.entries[0].id, pending.entries[0].id)
  assert.equal(submitted.entries[0].completion.value, '已批改')
  repeat = true
  assert.deepEqual((await read()).incompleteSources, ['网络学堂'])
  hasTotals = false
  assert.deepEqual((await read()).incompleteSources, ['网络学堂'])
})
test('news uses only listed IDs, reads one selected body, preserves coverage and expires with the login', async () => {
  const calls = []
  const rows = [
    { bt: '讲座', xxid: 'first', yxzd: '1-0' },
    { bt: '讲座', xxid: 'second', time: '2026-12-18', dwmc_show: '测试系', url: 'secret', nr: 'secret' },
    { bt: '外链', xxid: '../secret', url: 'secret' },
  ]
  const dto = { bt: '讲座', xxid: 'second', nr: '&amp;lt;p&amp;gt;周五 19:00&amp;lt;/p&amp;gt;' }
  const campus = campusWith({
    async json(site, path, signal, options) {
      assert.equal(site, 'home')
      assert.deepEqual(options, { csrf: true })
      calls.push(path)
      if (path.includes('/more?')) return { object: { dataList: rows } }
      assert.equal(path, '/b/info/xxfb_fg/xnzx/template/detail?xxid=second&preview=')
      return { object: { xxDto: dto } }
    },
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
    campus,
  )
  const ask = async (args) =>
    JSON.parse(await tool.execute({ topic: 'news', ...args }, { agent: {}, signal }))
  const list = await ask({ page: 3 })
  assert.equal(calls.length, 1)
  assert.match(calls[0], /currentPage=3$/)
  assert.doesNotMatch(JSON.stringify(list), /secret|second|周五/)
  assert.equal(list.entries[2].newsId, undefined)
  const { newsId } = list.entries[1]
  assert.notEqual(newsId, list.entries[0].newsId)
  rows.reverse()
  const detail = await ask({ newsId })
  assert.equal(calls.length, 2)
  assert.equal(detail.status, 'ok')
  assert.equal(detail.entries.length, 1)
  assert.equal(detail.entries[0].detail, '测试系')
  assert.equal(detail.entries[0].body, '周五 19:00')
  dto.nr = '<p hidden>secret</p><script>secret</script><img src="secret"><a href="secret">报名</a>'
  dto.fjs_template = [{ wjid: 'secret', wjmc: '讲座.pdf' }]
  const limited = await ask({ newsId })
  assert.equal(limited.status, 'partial')
  assert.equal(limited.entries[0].body, '报名')
  assert.match(limited.entries[0].bodyIssue, /图片.*附件/)
  assert.deepEqual(limited.entries[0].attachments, ['讲座.pdf'])
  assert.doesNotMatch(JSON.stringify(limited), /secret/)
  dto.fjs_template = []
  dto.nr = ''
  assert.equal((await ask({ newsId })).status, 'partial')
  dto.nr = '甲'.repeat(3999) + '🎓尾段'
  const head = await ask({ newsId })
  assert.equal(head.nextPage, 2)
  assert.equal(head.entries[0].body + (await ask({ newsId, page: 2 })).entries[0].body, dto.nr)
  await assert.rejects(ask({ newsId, page: 3 }), /页码/)
  dto.xxid = 'first'
  await assert.rejects(ask({ newsId }), /未匹配/)
  dto.xxid = 'second'
  dto.bt = '另一条'
  await assert.rejects(ask({ newsId }), /未匹配/)
  const before = calls.length
  await assert.rejects(ask({ newsId: '../secret' }), /newsId/)
  await assert.rejects(ask({ newsId, topic: 'card' }), /newsId/)
  campus.invalidate()
  await assert.rejects(ask({ newsId }), /失效/)
  assert.equal(calls.length, before)
})
test('null portal news body falls back to visible text without reading redirects or leaking diagnostics', async () => {
  const dto = {
    xxid: 'n1',
    bt: '校园活动',
    nr: null,
    nr_show: '&lt;p&gt;周四在六教&lt;/p&gt;',
    nr_en: 'Thursday',
  }
  const campus = campusWith({
    async json(site, path) {
      assert.equal(site, 'home')
      if (path.includes('/more?')) return { object: { dataList: [{ xxid: 'n1', bt: dto.bt }] } }
      assert.equal(path, '/b/info/xxfb_fg/xnzx/template/detail?xxid=n1&preview=')
      return { object: { xxDto: dto } }
    },
  })
  const { newsId } = (await campus.query({ topic: 'news' }, signal)).entries[0]
  const read = async () => {
    const result = await campus.query({ topic: 'news', newsId }, signal)
    assert.doesNotMatch(JSON.stringify(result), /secret|\[object Object\]|诊断|nrType|nr_show|https?:/)
    return result.entries[0]
  }
  assert.equal((await read()).body, '周四在六教')
  dto.nr = '<p>首选原文</p>'
  assert.equal((await read()).body, '首选原文')
  dto.nr = '<p>&nbsp;</p>'
  dto.nr_show = '<script>secret</script><div hidden>secret</div>'
  assert.equal((await read()).body, 'Thursday')
  dto.nr = { text: 'secret' }
  dto.nr_show = 'null'
  dto.nr_en = null
  dto.zxurl = 'https://example.org/secret'
  assert.equal((await read()).body, undefined)
  assert.match((await read()).bodyIssue, /链接/)
  dto.zxurl = ''
  dto.nr_show = '<img src="secret">'
  assert.match((await read()).bodyIssue, /图片/)
  dto.nr_show = null
  dto.ljs_template = [{ target: 'secret' }]
  assert.match((await read()).bodyIssue, /链接/)
  dto.ljs_template = []
  dto.fjs_template = [{ wjmc: '活动.pdf', wjid: 'secret' }]
  assert.deepEqual((await read()).attachments, ['活动.pdf'])
  dto.nr = '<img src="secret">'
  dto.nr_show = '<p>活动正文</p>'
  const partial = await read()
  assert.equal(partial.body, '活动正文')
  assert.match(partial.bodyIssue, /图片.*附件/)
})
test('notices decode only course-scoped visible text and chat selects one stable notice across pages', async () => {
  const encode = (html) => Buffer.from(html).toString('base64')
  const long = '甲'.repeat(3999) + '🌟尾段'
  const current = [
    {
      ggid: 'a',
      bt: '调课',
      ggnr: encode(
        '<p>周三 &amp; 周五<br>上午</p><script>secret</script><p hidden>secret</p><a href="secret">教室</a>',
      ),
    },
    { ggid: 'b', bt: '图片', ggnr: encode('<img src="secret">') },
    { ggid: 'c', bt: '损坏', ggnr: '/w==' },
    { ggid: 'd', bt: '空公告' },
    { wlkcid: 'another', bt: 'secret', ggnr: encode('secret') },
  ]
  const campus = campusWith({
    async json(site, path) {
      assert.equal(site, 'learn')
      assert.match(path, /pageListXsby[WY]gq$/)
      return {
        object: {
          aaData: path.endsWith('Wgq') ? current : [{ ggid: 'old', bt: '调课', ggnr: encode(long) }],
        },
      }
    },
  })
  const request = { topic: 'notices', courseId: 'class1' }
  const panel = await campus.query(request, signal)
  assert.equal(panel.entries.length, 5)
  assert.equal(panel.entries[0].body, '周三 & 周五\n上午\n教室')
  assert.match(panel.entries[1].bodyIssue, /图片/)
  assert.match(panel.entries[2].bodyIssue, /未取得/)
  assert.match(panel.entries[3].bodyIssue, /未取得/)
  assert.doesNotMatch(JSON.stringify(panel), /secret|ggnr|<script/)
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
    campus,
  )
  const ask = async (args) => JSON.parse(await tool.execute({ ...request, ...args }, { agent: {}, signal }))
  const list = await ask({})
  assert.equal(list.total, 5)
  assert.doesNotMatch(JSON.stringify(list), /周三|尾段|secret/)
  const { noticeId } = list.entries.at(-1)
  assert.notEqual(noticeId, list.entries[0].noticeId)
  current.reverse()
  const first = await ask({ noticeId })
  assert.equal(first.status, 'ok')
  assert.equal(first.nextPage, 2)
  assert.equal(first.entries.length, 1)
  const last = await ask({ noticeId, page: 2 })
  assert.equal(first.entries[0].body + last.entries[0].body, long)
  assert.equal(last.nextPage, undefined)
  assert.equal((await ask({ noticeId: list.entries[1].noticeId })).status, 'partial')
  await assert.rejects(ask({ courseId: 'other', noticeId }), /未唯一匹配/)
  await assert.rejects(ask({ noticeId, page: 3 }), /页码/)
  await assert.rejects(ask({ topic: 'files', noticeId }), /参数/)
})
test('a malformed or oversized notice cannot obscure neighboring notices or leak encoded data', async () => {
  const encoded = Buffer.from('公告正文').toString('base64')
  const items = [
    { ggnr: encoded + '!!' },
    { ggnr: Buffer.from('甲'.repeat(32001)).toString('base64') },
    { ggnr: encoded },
  ]
  const campus = campusWith({
    async json(_, path) {
      return { resultList: path.endsWith('Wgq') ? items : [] }
    },
  })
  const { entries } = await campus.query({ topic: 'notices', courseId: 'class1' }, signal)
  assert.equal(entries[0].body, undefined)
  assert.match(entries[0].bodyIssue, /未取得/)
  assert.equal(entries[1].body.length, 32000)
  assert.match(entries[1].bodyIssue, /超过/)
  assert.equal(entries[2].body, '公告正文')
})
test('optional course systems are queried only when selected and explicit submitted status is respected', async () => {
  const seen = []
  const campus = campusWith({
    async text() {
      return '[]'
    },
    async json(site, path) {
      if (site === 'learn') return path.endsWith('Semester') ? { result: '2026-2027-1' } : { resultList: [] }
      seen.push(site)
      if (site === 'rain')
        return path.includes('/courses/')
          ? { data: { list: [{ classroom_id: 1, name: '代数' }] } }
          : {
              data: {
                activities: [
                  { type: 19, title: '单元测试', content: { score_d: '2026-12-16 20:00', submitted: true } },
                ],
              },
            }
      if (path.endsWith('/list')) return { courses: [{ _id: 'cs', title: '编程' }] }
      if (path.endsWith('/rank')) return { courseRank: { contests: [{ _id: 'a', title: '二分' }] } }
      return { context: { schedule: { endAt: '2026-12-16T08:00:00Z' } } }
    },
  })
  const q = { topic: 'agenda', date: '2026-12-15' }
  await campus.query(q, signal)
  assert.deepEqual(seen, [])
  const result = await campus.query({ ...q, rain: true, oj: true }, signal)
  assert.deepEqual(seen, ['rain', 'rain', 'oj', 'oj', 'oj'])
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].title, '二分')
  assert.equal(result.entries[0].time, '2026-12-16 16:00')
})
test('card reader does not turn missing, non-numeric or malformed balances into zero', () => {
  assert.equal(cardSummary('校园卡余额：¥12.35 元').balance, 12.35)
  assert.equal(cardSummary('余额 0元').balance, 0)
  for (const txt of ['卡号 12345 金额 30', '余额 暂不可用', '校园卡余额：1.234元', '余额提醒 20元'])
    assert.throws(() => cardSummary(txt))
})
test('sign-out interrupts a pending result and fresh queries can run in the next session', async () => {
  const c = new Campus(async () => ({ balance: 5 }))
  const pending = c.query({ topic: 'card' }, signal)
  c.invalidate()
  await assert.rejects(pending)
  assert.equal((await c.query({ topic: 'card' }, signal)).balance, 5)
})

function rainFixture(records, detail) {
  const paths = []
  const campus = campusWith({
    async text() {
      return '[]'
    },
    async json(site, path, signal, options) {
      if (site === 'learn') return path.endsWith('Semester') ? { result: '2026-2027-1' } : { resultList: [] }
      assert.equal(site, 'rain')
      if (path.includes('/courses/')) return { data: { list: [{ classroom_id: 123, name: '课程' }] } }
      if (path.includes('/logs/learn/')) return { data: { activities: records } }
      assert.equal(options?.body, undefined)
      assert.equal(options?.form, undefined)
      paths.push(path)
      return { data: await detail(path) }
    },
  })
  return { campus, paths }
}
const rainTask = (id, type = 19, fields = {}) => ({
  type,
  title: '任务' + id,
  content: { leaf_type_id: id, score_d: '2026-12-16 19:00', ...fields },
})
test('Rain assignments use individual completion and grading evidence without exposing answers or scores', async () => {
  const graded = { user: { status: 4, my_score: '0.00', my_answer: { content: 'private-answer' } } }
  const sent = { user: { status: '3', my_score: -1 } }
  const unanswered = { user: { my_count: 1, my_answer: { content: '<p></p>' } } }
  const records = [
    { answer_count: 2, problems: [graded, graded] },
    { answer_count: 2, problems: [graded, sent] },
    { answer_count: 1, problems: [sent, unanswered] },
    { answer_count: 0, problems: [unanswered] },
    { answer_count: 2, problems: [{}, {}] },
    {
      problems: [
        { submit_time: 1234567890 },
        { user: { my_answer: { attachment: ['private-attachment'] } } },
        { user: { my_answer: { pics: [{ fileUrl: 'https://example.org/private' }] } } },
      ],
    },
    { answer_count: 1, problems: [] },
    { answer_count: 0, problems: [{ user: { status: 4, my_score: '-1.00' } }] },
  ]
  const { campus, paths } = rainFixture(
    records.map((_, index) => rainTask(index + 1)),
    (path) => {
      const match = /get_exercise_list\/(\d+)\/\?classroom_id=123&term=latest&uv_id=2598$/.exec(path)
      return records[Number(match[1]) - 1]
    },
  )
  const result = await campus.query({ topic: 'rain' }, signal)
  assert.equal(paths.length, records.length)
  assert.deepEqual(
    result.entries.map((row) => row.detail.split(' · ').at(-1)),
    ['已批改', '已交', '部分完成', '未交', '已交', '已交', '状态待核对', '已交'],
  )
  assert.deepEqual(
    result.entries.map((row) => row.pending),
    [false, false, true, true, false, false, true, false],
  )
  assert.doesNotMatch(JSON.stringify(result), /private|my_score|0\.00|leaf_type_id|submit_time/)
  assert.deepEqual(result.incompleteSources, ['雨课堂'])
})
test('Rain exams use the cover, preserve incomplete attempts and keep completed work outside agenda', async () => {
  const { campus, paths } = rainFixture(
    [
      rainTask(1, 20, { sku_id: 'abc' }),
      rainTask(2, 20),
      rainTask(3, 20),
      rainTask(4, 20),
      rainTask(5, 19, { score_d: '2027-01-01 23:00' }),
    ],
    (path) => {
      if (path.includes('get_exercise_list')) return { answer_count: 0 }
      const target = new URL(path, 'https://pro.yuketang.cn')
      assert.equal(target.pathname, '/v/exam/cover')
      const id = target.searchParams.get('exam_id')
      if (id === '1') assert.equal(target.searchParams.get('sku_id'), 'abc')
      return {
        problem_count: 10,
        result:
          id === '4' ? null : { unfinished_count: id === '3' ? 1 : 0, score_finish: id === '1', score: 0 },
      }
    },
  )
  const result = await campus.query({ topic: 'rain' }, signal)
  assert.deepEqual(
    result.entries.map((row) => row.detail.split(' · ').at(-1)),
    ['已批改', '已交', '部分完成', '状态待核对', '未交'],
  )
  paths.length = 0
  const agenda = await campus.query({ topic: 'agenda', rain: true, date: '2026-12-15' }, signal)
  assert.deepEqual(
    agenda.entries.map((row) => row.title),
    ['任务3', '任务4'],
  )
  assert.equal(paths.length, 4)
  assert.ok(paths.every((path) => path.startsWith('/v/exam/cover?')))
})
test('Rain status failure is local, duplicate reads are shared, explicit login prompts still propagate', async () => {
  const { campus, paths } = rainFixture(
    [rainTask(8), rainTask(9), rainTask(9), rainTask('../bad')],
    (path) => {
      if (path.includes('/8/')) throw new Error('private')
      return { answer_count: 1, problems: [{ user: { status: 3 } }] }
    },
  )
  const result = await campus.query({ topic: 'rain' }, signal)
  assert.equal(paths.length, 2)
  assert.deepEqual(
    result.entries.map((row) => row.pending),
    [true, false, false, true],
  )
  assert.match(result.notes.join(''), /状态无法核实/)
  assert.doesNotMatch(JSON.stringify(result), /private/)
  const login = rainFixture([rainTask(1)], () => {
    throw new lib.ServiceVerification('扫码')
  })
  await assert.rejects(login.campus.query({ topic: 'rain' }, signal), /扫码/)
})
