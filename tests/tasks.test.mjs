import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lib } from './runtime.mjs'
import { fixture } from './read-fixture.mjs'

const task = (sources, params = {}) => ({ topic: 'task', sources, ...params })
const date = '2026-12-20'
const courses = {
  rows: [
    { id: 'aa', name: '数学' },
    { id: 'bb', name: '音乐' },
  ],
}
test('reject an invalid plan in full before accessing any business or asking for approval', async () => {
  let calls = 0
  const access = () => {
    calls++
    throw new Error('unexpected')
  }
  const { ask } = fixture({ portal: { hold: access }, query: access, read: access, request: access })
  for (const q of [
    task([]),
    task(['体育预约', '全部']),
    task(['校园卡', '财务·汇款认领']),
    task(['校园卡', '__proto__']),
    task(['校园卡'], { exclude: ['校园卡'] }),
    task(['校园卡'], { exclude: ['未知'] }),
    task(['学堂公告']),
    task(['清华新闻'], { depth: 'body' }),
    task(['课表'], { days: 8 }),
    task(['学堂待交'], { scope: 'directory' }),
    task(['体育预约'], { action: 'cancel' }),
    task(['研讨间预约'], { date }),
    task(['课表'], { depth: 'body', keyword: '课程' }),
    { topic: 'services', sources: ['学分进度'] },
    { topic: 'records', sources: ['当前借阅'] },
  ])
    await assert.rejects(ask(q), /input/)
  assert.equal(calls, 0)
})
test('exclusions precede dependencies and duplicates never start a second read', async () => {
  const calls = []
  const { ask } = fixture({
    read: async (op, args) => {
      calls.push([op, ...args])
      return {
        rows: [
          { title: op, deadline: date, submitted: false },
          { title: 'old', deadline: '2026-12-19', submitted: false },
          { title: 'done', deadline: date, submitted: true },
        ],
      }
    },
  })
  const result = await ask(
    task(['雨课堂', '学堂待交', 'OJ', 'OJ', '课表'], { exclude: ['学堂待交', '课表'], date, days: 1 }),
  )
  assert.deepEqual(calls, [['rain', date, date], ['oj']])
  assert.deepEqual(result.completed, ['雨课堂', 'OJ'])
  assert.equal(result.complete, true)
  assert.deepEqual(
    result.results.OJ.map((e) => e.title),
    ['oj'],
  )
  assert.equal(result.results.雨课堂.length, 1)
})
test('schedule-only window never reads Learn and filters adjacent calendar data', async () => {
  const calls = []
  const { ask } = fixture({
    read: async (op, args) => {
      calls.push([op, ...args])
      return [date, '2026-12-21'].map((date) => ({
        date,
        courseName: '数学',
        startTime: '09:00',
        endTime: '10:00',
      }))
    },
  })
  const q = await ask(task(['课表'], { date, days: 1 }))
  assert.deepEqual(calls, [['schedule', date, date]])
  assert.equal(q.results.课表.length, 1)
  assert.equal(q.results.课表[0].title, '数学')
})
test('course dependency shared across tasks, skips no zero-count course, strips bodies in lists', async () => {
  const calls = []
  const { ask } = fixture({
    read: async (op, [id]) => {
      calls.push(op + (id ?? ''))
      if (op === 'courses')
        return { rows: [...courses.rows, { id: 'aa', name: '数学', summary: { pendingHomework: 0 } }] }
      if (op === 'pending') return { rows: [{ title: '作业', deadline: date, submitted: false }] }
      if (op === 'notices')
        return { rows: [{ title: '公告', noticeId: 'abcdef0123456789', body: 'PRIVATE' }] }
      return { rows: [{ title: '讲义' }] }
    },
  })
  const result = await ask(task(['学堂待交', '学堂公告', '课件'], { filter: '全部课程', date }))
  assert.deepEqual(calls, [
    'courses',
    'pendingaa',
    'pendingbb',
    'noticesaa',
    'noticesbb',
    'filesaa',
    'filesbb',
  ])
  assert.equal(result.complete, true)
  assert.equal(result.progress.课件.checked, 2)
  assert.equal(result.results.学堂待交.length, 2)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  const detail = await ask(task(['学堂公告'], { filter: '数学', keyword: '公告', depth: 'body' }))
  assert.deepEqual(calls.slice(-2), ['courses', 'noticesaa'])
  assert.equal(detail.results.学堂公告[0].body, 'PRIVATE')
})
test('ambiguous course name is not expanded and one failure preserves other sources', async () => {
  const calls = []
  const { ask } = fixture({
    read: async (op) => {
      calls.push(op)
      if (op === 'courses')
        return {
          rows: [
            { id: 'aa', name: '数学' },
            { id: 'bb', name: '数学' },
          ],
        }
      if (op === 'network') throw new Error('PRIVATE')
      return { balance: 25 }
    },
  })
  const result = await ask(task(['学堂公告', '校园网', '校园卡'], { filter: '数学' }))
  assert.deepEqual(calls, ['courses', 'network', 'card'])
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.missing, ['学堂公告', '校园网'])
  assert.equal(result.progress.校园网.status, 'unverified')
  assert.equal(result.progress.校园卡.meta.balanceReading.value, 25)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
})
test('a failed course and undated pending work remain visibly incomplete', async () => {
  const { ask } = fixture({
    read: async (op, [id]) => {
      if (op === 'courses') return courses
      if (id === 'aa') throw new Error('PRIVATE')
      return { rows: [{ title: '待核对', submitted: false }] }
    },
  })
  const result = await ask(task(['学堂待交'], { date }))
  assert.equal(result.status, 'partial')
  assert.equal(result.results.学堂待交.length, 1)
  assert.match(result.progress.学堂待交.notes.join(), /截止日期不明/)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
})
test('title lookup walks requested news pages, deduplicates pinned items and splits only matched bodies', async () => {
  const calls = []
  const body = '📝'.repeat(6400)
  const { ask } = fixture({
    read: async (op, [key]) => {
      calls.push([op, key])
      if (op === 'newsDetail') return { body }
      const pin = { id: 'pin', name: '置顶' }
      if (key === 1)
        return [pin, ...Array.from({ length: 19 }, (_, i) => ({ name: '活动' + i, id: 's' + i }))]
      return [pin, { name: '热水管道', id: 'original' }]
    },
  })
  const first = await ask(task(['清华新闻'], { keyword: '热水', depth: 'body', newsPages: 4 }))
  assert.deepEqual(calls, [
    ['news', 1],
    ['news', 2],
    ['newsDetail', 'original'],
  ])
  assert.equal(first.complete, false)
  assert.equal(first.progress.清华新闻.count, 1)
  const second = await ask(first.resume)
  assert.equal(second.nextPage, undefined)
  assert.equal([...first.results.清华新闻, ...second.results.清华新闻].map((r) => r.body).join(''), body)
  assert.equal(calls.length, 3)
})
test('detail caps do not turn omitted bodies into complete results', async () => {
  let details = 0
  const { ask } = fixture({
    read: async (op) => {
      if (op === 'news') return Array.from({ length: 7 }, (_, i) => ({ id: 'news' + i, name: '讲座' + i }))
      details++
      return { body: '内容' }
    },
  })
  const result = await ask(task(['清华新闻'], { keyword: '讲座', depth: 'body' }))
  assert.equal(details, 5)
  assert.equal(result.status, 'partial')
  assert.equal(result.results.清华新闻.length, 7)
  assert.match(result.results.清华新闻[6].bodyIssue, /newsId/)
})
test('reservations are read without capabilities, continuation is local and fenced by identity', async () => {
  let calls = 0
  const { ask, board } = fixture({
    query: async (q) => {
      calls++
      assert.equal(q.action, 'mine')
      return {
        options: Array.from({ length: 70 }, (_, i) => ({
          id: String(i),
          row: { title: '台' + i, detail: '记录', info: '', actions: ['cancel'] },
        })),
      }
    },
  })
  const result = await ask(task(['体育预约', '座位预约'], { exclude: ['座位预约'] }))
  assert.equal(result.results.体育预约.length, 60)
  assert.doesNotMatch(JSON.stringify(result), /cancel|actions|ref"/)
  await assert.rejects(ask(result.resume, {}))
  await assert.rejects(ask({ ...result.resume, sources: ['体育预约'] }))
  const last = await ask(result.resume)
  assert.equal(last.results.体育预约.length, 10)
  assert.equal(last.complete, false)
  board.invalidate()
  await assert.rejects(ask(result.resume))
  assert.equal(calls, 1)
})
test('a shared academic report serves multiple views and the tail beyond 12 rows', async () => {
  let reads = 0
  const table =
    '<table class="table-striped">' +
    Array.from(
      { length: 16 },
      (_, i) =>
        '<tr><td>必修</td><td>样例课组' +
        i +
        '</td><td>00000001</td><td>测试课程</td><td>2</td><td>选课</td><td></td><td>5</td><td>3</td><td>2</td><td>1</td><td>否</td></tr>',
    ).join('') +
    '</table>'
  const { ask } = fixture({
    portal: {
      hold: () => () => {},
      text: async () => {
        reads++
        return table
      },
    },
  })
  const result = await ask(task(['学分进度', '未完成课组']))
  assert.equal(reads, 1)
  assert.equal(result.results.未完成课组.length, 16)
  assert.equal(result.complete, true)
})
test('stop reading on portal expiry or cancellation, preserving verified siblings only on expiry', async () => {
  const calls = []
  const { ask } = fixture({
    read: async (op) => {
      calls.push(op)
      if (op === 'card') return { balance: 2 }
      throw new lib.LoginRequired('需要登录')
    },
  })
  const result = await ask(task(['校园卡', '宿舍电费', '校园网']))
  assert.deepEqual(calls, ['card', 'electricity'])
  assert.deepEqual(result.completed, ['校园卡'])
  assert.deepEqual(result.missing, ['宿舍电费', '校园网'])
  const controller = new AbortController()
  const other = fixture({
    read: async (op) => {
      calls.push(op)
      controller.abort()
      return { balance: 4 }
    },
  })
  await assert.rejects(other.ask(task(['校园卡', '校园网']), {}, controller.signal))
  assert.deepEqual(calls, ['card', 'electricity', 'card'])
})

test('all declared task sources are discoverable locally and invented action references never request approval', async () => {
  let access = 0
  const count = () => {
    access++
  }
  const { ask, tools } = fixture({ read: count, request: count, query: count, portal: { hold: count } })
  const names = tools.one_thu_campus.parameters.properties.sources.items.enum
  assert.equal(names.length, 31)
  for (const source of names) {
    const data = await ask({ topic: 'services', scope: 'directory', keyword: source })
    assert.ok(
      data.candidates.some((c) => c.taskSource === source),
      source,
    )
  }
  await assert.rejects(
    tools.one_thu_action.execute(
      { operation: 'sport', items: [{ ref: '北体乒乓球' }] },
      { agent: {}, callId: 'test', signal: AbortSignal.timeout(3000) },
    ),
    /ref/,
  )
  assert.equal(access, 0)
})
test('course, time and authentication boundaries prevent invalid continuations', async (t) => {
  const { ask } = fixture({
    read: async (op) =>
      op === 'courses' ? courses : { rows: Array.from({ length: 65 }, (_, i) => ({ title: '课件' + i })) },
  })
  const first = await ask(task(['课件'], { filter: '音乐' }))
  assert.equal(first.progress.课件.count, 65)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 120001)
  await assert.rejects(ask(first.resume), /快照失效/)
})
test('a repeated news page never produces a complete empty title search', async () => {
  let count = 0
  const { ask } = fixture({
    read: async () => {
      count++
      return Array.from({ length: 20 }, (_, i) => ({ id: 's' + i, name: '置顶' + i }))
    },
  })
  const result = await ask(task(['清华新闻'], { newsPages: 5, keyword: '未匹配' }))
  assert.equal(count, 2)
  assert.equal(result.status, 'partial')
  assert.equal(result.progress.清华新闻.count, undefined)
  assert.equal(result.complete, false)
})
