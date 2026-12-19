import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, unused } from './read-fixture.mjs'
import { lib } from './runtime.mjs'

function timed(value) {
  assert.ok(Number.isInteger(value.latencyMs) && value.latencyMs >= 0)
}

test('audit corrections identify prerequisites without reading or silently widening scope', async () => {
  const { ask } = fixture({ portal: { hold: unused, directory: unused } })
  for (const [input, topic, hint] of [
    [{ topic: 'records', keyword: '作业' }, 'agenda', /task.*courses.*homework/],
    [{ topic: 'records', keyword: '作业详情' }, 'courses', /courseId/],
    [{ topic: 'buildings', date: '2026-12-20' }, 'buildings', /classrooms.*building.*date/],
    [{ topic: 'services', page: 2 }, 'services', /keyword.*nextPage/],
    [{ topic: 'services', scope: 'directory', sync: true, keyword: 'PRIVATE' }, 'services', /不能同步/],
    [{ topic: 'task', sources: ['学分进度'], semester: '2026-2027-1' }, 'services', /semester/],
    [
      { topic: 'task', sources: ['考试安排'], semester: '2026-2027-1', date: '2027-01-09' },
      'services',
      /二选一/,
    ],
  ]) {
    await assert.rejects(ask(input), (error) => {
      const r = JSON.parse(error.message)
      timed(r)
      assert.equal(r.kind, 'input')
      assert.equal(r.retrySameInput, false)
      assert.equal(r.example.topic, topic)
      assert.match(r.message, hint)
      assert.doesNotMatch(error.message, /PRIVATE/)
      return true
    })
  }
})
test('services sync reads the INFO directory only when requested, not records validation', async () => {
  let calls = 0
  const { ask } = fixture({
    portal: {
      directory: async () => {
        calls++
        return { services: [{ name: '示例', category: '教学' }] }
      },
    },
  })
  const local = await ask({ topic: 'services', scope: 'directory', keyword: '教学计划完成情况' })
  assert.equal(local.candidates[0].taskSource, '教学计划完成情况')
  assert.equal(calls, 0)
  const live = await ask({ topic: 'services', sync: true })
  assert.equal(live.source, 'INFO')
  assert.equal(calls, 1)
  timed(live)
  await assert.rejects(ask({ topic: 'records', keyword: '未完成课组', sync: true }), /提供公开与校内/)
  assert.equal(calls, 1)
})
test('semester plan in a task never fetches enrollments and keeps other failures distinct', async () => {
  let calls = 0
  const { ask, board } = fixture({
    portal: {
      hold: () => () => {},
      text: async (site, path) => {
        calls++
        assert.equal(site, 'course')
        assert.match(path, /p_xnxq=2026-2027-1$/)
        return '<table id="kcTable"><tr><td>课程名称</td><td>课号</td><td>学分</td><td>课组</td><td>课程属性</td><td>学年</td><td>学期</td></tr><tr><td>示例</td><td>00000001</td><td>2</td><td>基础</td><td>必修</td><td>2026-2027学年</td><td>秋</td></tr></table>'
      },
      readWindow: async () => {
        throw new lib.UnverifiedList('缺少可核对的列表。')
      },
    },
  })
  board.courses.query = async () => {
    calls++
    return unused()
  }
  const report = await ask({
    topic: 'task',
    sources: ['学期计划', '教学计划完成情况'],
    semester: '2026-2027-1',
  })
  assert.equal(calls, 1)
  assert.deepEqual(report.completed, ['学期计划'])
  assert.deepEqual(report.missing, ['教学计划完成情况'])
  assert.match(report.progress.学期计划.meta.note, /未对照已选课程/)
  assert.equal(report.progress.教学计划完成情况.status, 'unverified')
  assert.equal(report.scope.semester, '2026-2027-1')
  timed(report)
  for (const state of Object.values(report.progress)) timed(state)
})
test('academic pages reuse projected rows in one agent only, respecting refresh, expiry and identity', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T01:00:00Z') })
  let calls = 0,
    broken = false
  const { ask, board } = fixture({
    portal: {
      hold: () => () => {},
      text: async () => {
        calls++
        if (broken) throw new Error('PRIVATE')
        const items = Array.from({ length: 25 }, (_, i) => ({
          fl: '考试',
          nq: '20270109',
          kssj: '09:00',
          jssj: '11:00',
          nr: '示例' + i,
        }))
        return 'm(' + JSON.stringify(items) + ');'
      },
    },
  })
  const input = { topic: 'records', keyword: '考试安排', date: '2027-01-09' }
  const [first, second] = await Promise.all([ask(input), ask({ ...input, page: 2 })])
  assert.equal(first.nextPage, 2)
  assert.equal(second.cached, true)
  assert.equal(second.observedAt, first.observedAt)
  assert.equal(calls, 1)
  const last = await ask({ ...input, page: second.nextPage })
  assert.equal(last.rows.length, 1)
  assert.equal(last.nextPage, undefined)
  await assert.rejects(ask({ ...input, page: 4 }), /nextPage/)
  assert.equal((await ask({ ...input, filter: '示例23' })).matches, 1)
  assert.equal(calls, 1)
  await ask(input, {})
  assert.equal(calls, 2)
  t.mock.timers.tick(120001)
  await ask(input)
  assert.equal(calls, 3)
  board.invalidate()
  await ask(input)
  assert.equal(calls, 4)
  broken = true
  await assert.rejects(ask({ ...input, refresh: true }), /未返回可验证/)
  broken = false
  await ask(input)
  assert.equal(calls, 6)
  const other = await ask({ ...input, date: '2027-01-10' })
  assert.equal(other.matches, 0)
  assert.equal(calls, 7)
})
test('a lecture outage suppresses repeat reads without hiding the failure or caching verification', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T01:00:00Z') })
  let calls = 0,
    verify = false
  const { ask, board } = fixture({
    portal: {
      hold: () => () => {},
      readWindow: async () => {
        calls++
        if (verify) throw new lib.ServiceVerification('需要验证')
        throw new Error('PRIVATE')
      },
    },
  })
  const q = { topic: 'records', keyword: '文素讲座' }
  for (let i = 0; i < 3; i++)
    await assert.rejects(ask(q), (error) => {
      assert.doesNotMatch(error.message, /PRIVATE/)
      const result = JSON.parse(error.message)
      assert.equal(result.retrySameInput, false)
      assert.match(result.message, i === 0 ? /未返回可验证/ : /未重复访问/)
      return true
    })
  const report = await ask({ topic: 'task', sources: ['文素讲座'] })
  assert.deepEqual(report.missing, ['文素讲座'])
  assert.equal(calls, 1)
  t.mock.timers.tick(30001)
  await assert.rejects(ask(q))
  assert.equal(calls, 2)
  board.invalidate()
  await assert.rejects(ask(q))
  assert.equal(calls, 3)
  verify = true
  for (const input of [{ ...q, refresh: true }, q]) {
    const result = await ask(input)
    assert.equal(result.status, 'unverified')
    assert.equal(result.kind, 'verification')
    timed(result)
  }
  assert.equal(calls, 5)
})
test('similar homework titles keep independent deadlines, IDs and completion on both query paths', async () => {
  const rows = [
    { title: '课文 U1L2', deadline: '2026-10-25 23:59', graded: true, submitted: true },
    { title: '课文 U2L2', deadline: '2027-01-04 23:59', submitted: false },
  ]
  const { ask } = fixture({
    read: async (op) => (op === 'courses' ? { rows: [{ id: 'aa', name: '示例课' }] } : { rows }),
  })
  const { entries } = await ask({ topic: 'homework', courseId: 'aa' })
  assert.notEqual(entries[0].id, entries[1].id)
  assert.deepEqual(
    entries.map((e) => [e.completion.value, e.pending]),
    [
      ['已批改', false],
      ['未交', true],
    ],
  )
  const report = await ask({ topic: 'task', sources: ['学堂待交'], date: '2027-01-01' })
  assert.deepEqual(
    report.results.学堂待交.map((e) => e.id),
    [entries[1].id],
  )
})
