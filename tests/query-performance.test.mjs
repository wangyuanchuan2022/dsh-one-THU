import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { lib } from './runtime.mjs'
import { fixture } from './read-fixture.mjs'

const date = '2026-12-20'
const signal = () => AbortSignal.timeout(5000)
const ids = ['aa', 'bb', 'cc', 'dd']
const courses = { rows: ids.map((id) => ({ id, name: '课' + id })) }
test('a local calendar bypasses a busy school tab but respects cancellation, closure and validation', async () => {
  const blocked = Promise.withResolvers()
  const campus = new lib.Campus(async (op) => {
    assert.equal(op, 'courses')
    await blocked.promise
    return courses
  })
  const pending = campus.query({ topic: 'courses' }, signal())
  const query = { topic: 'calendar', date }
  try {
    assert.ok((await campus.query(query, signal())).calendar)
    await assert.rejects(campus.query(query, AbortSignal.abort()), { name: 'AbortError' })
    await assert.rejects(campus.query({ ...query, week: 5 }, signal()), /不可/)
  } finally {
    blocked.resolve()
    await pending
  }
  campus.close()
  await assert.rejects(campus.query(query, signal()), { name: 'AbortError' })
})
test('agenda keeps completed assignments when a later course requires verification, with no new requests', async () => {
  const calls = []
  const { campus } = fixture({
    read: async (op, [id]) => {
      if (op === 'courses') return courses
      if (op === 'schedule') return []
      calls.push(id)
      if (id === 'bb') throw new lib.ServiceVerification('需要验证')
      await delay(5)
      return { rows: [{ title: id, deadline: date, submitted: false }] }
    },
  })
  const data = await campus.query({ topic: 'agenda', date }, signal())
  assert.deepEqual(calls, ['aa', 'bb'])
  assert.deepEqual(
    data.entries.map((r) => r.title),
    ['aa'],
  )
  assert.deepEqual(data.incompleteSources, ['网络学堂'])
  assert.equal(data.courseScan.checked, 1)
})
test('a task keeps the successful sibling, stops at permission and drains both before another tab read', async () => {
  const calls = []
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const { ask, campus } = fixture({
    read: async (op, [id]) => {
      if (op === 'courses') return courses
      if (op === 'buildings') {
        calls.push('other')
        return []
      }
      calls.push(id)
      if (id === 'aa') {
        started.resolve()
        throw new lib.ServicePermission('无权限')
      }
      await finish.promise
      calls.push('done')
      return { rows: [{ title: id }] }
    },
  })
  const result = ask({ topic: 'task', sources: ['课件'], filter: '全部课程' })
  await started.promise
  const other = campus.query({ topic: 'buildings' }, signal())
  finish.resolve()
  const data = await result
  await other
  assert.deepEqual(calls, ['aa', 'bb', 'done', 'other'])
  assert.equal(data.status, 'partial')
  assert.deepEqual(
    data.results.课件.map((r) => r.title),
    ['bb'],
  )
  assert.equal(data.progress.课件.checked, 1)
})
test('room limits, source order, cancellation and access errors hold when detail reads overlap', async () => {
  for (const mode of ['ok', 'abort', 'auth']) {
    const calls = []
    const stop = new AbortController()
    let active = 0,
      peak = 0
    const venues = new lib.VenueAccess({
      async json(site, path) {
        assert.equal(site, 'room')
        if (path.endsWith('/rooms'))
          return Array.from({ length: 26 }, (_, i) => ({
            id: 'r' + i,
            location: i === 0 ? '胜因院22号' : '示例',
          }))
        const id = path.split('/').at(-2)
        calls.push(id)
        peak = Math.max(++active, peak)
        try {
          if (id === 'r2' && mode === 'abort') stop.abort()
          if (id === 'r2' && mode === 'auth') throw new lib.ServiceVerification('验证')
          await delay(id === 'r1' ? 10 : 1)
          return []
        } finally {
          active--
        }
      },
    })
    const read = venues.read({ area: 'room', action: 'search', date: lib.beijing(1) }, stop.signal)
    if (mode === 'ok') {
      const result = await read
      assert.equal(result.partial, true)
      assert.equal(calls.length, 23)
      assert.deepEqual(
        result.rooms.map((r) => r.id),
        calls,
      )
    } else {
      await assert.rejects(read, mode === 'auth' ? lib.ServiceVerification : { name: 'AbortError' })
      assert.deepEqual(calls, ['r1', 'r2'])
    }
    assert.equal(active, 0)
    assert.equal(peak, 2)
  }
})
test('discussion room groups stay ordered and one unavailable group is counted without losing the rest', async () => {
  const venues = new lib.VenueAccess({
    async json(_, path) {
      if (path.endsWith('roomMenu'))
        return { code: 0, data: ids.map((kindId) => ({ kindId, kindName: kindId })) }
      const id = new URLSearchParams(path.split('?')[1]).get('kindIds')
      if (id === 'aa') await delay(10)
      return {
        code: id === 'bb' ? 500 : 0,
        data: [{ devId: id, openStart: '08:00', openEnd: '16:00', minUser: 2, maxUser: 4 }],
      }
    },
  })
  const result = await venues.read({ area: 'space', action: 'search', date: lib.beijing(1) }, signal())
  assert.deepEqual(
    result.rooms.map((r) => r.devId),
    ['aa', 'cc', 'dd'],
  )
  assert.equal(result.failed, 1)
})
test('rain deduplicates details, accounts for out-of-order failures in source order and respects both limits', async () => {
  for (const mode of ['fail', 'ok', 'auth']) {
    const calls = []
    let active = 0,
      peak = 0
    const activities = [1, 1, ...Array.from({ length: 65 }, (_, i) => i + 2)].map((id) => ({
      type: 19,
      title: '题' + id,
      content: { leaf_type_id: id },
    }))
    const read = lib.schoolReader({
      async json(_, path) {
        if (path.includes('/courses/')) return { data: { list: [{ classroom_id: 1, name: '课' }] } }
        if (path.includes('/logs/')) return { data: { activities } }
        const id = Number(path.split('/').at(-2))
        calls.push(id)
        peak = Math.max(peak, ++active)
        try {
          await delay(id === 1 ? 8 : 1)
          if (mode === 'auth') throw new lib.ServiceVerification('登录')
          if (mode === 'fail' && id !== 2) throw new Error('timeout')
          return { data: { problem_count: 1, answer_count: 1 } }
        } finally {
          active--
        }
      },
    })
    const pending = read('rain', [], signal())
    if (mode === 'auth') {
      await assert.rejects(pending, lib.ServiceVerification)
      assert.deepEqual(calls, [1, 2])
    } else {
      const data = await pending
      assert.equal(data.rows.length, activities.length)
      assert.equal(data.incompleteStatus, true)
      assert.equal(data.rows[2].status, '已交')
      assert.equal(data.rows.at(-1).status, '状态待核对')
      assert.equal(new Set(calls).size, calls.length)
      assert.equal(calls.length, mode === 'fail' ? 5 : 60)
    }
    assert.equal(active, 0)
    assert.equal(peak, 2)
  }
})
test('OJ preserves order and does not fetch extra contest details beyond the forty-row cap', async () => {
  const calls = []
  const read = lib.schoolReader({
    async json(_, path) {
      if (path.endsWith('/list')) return { courses: [{ _id: 'c', title: '课' }] }
      if (path.endsWith('/rank'))
        return {
          courseRank: { contests: Array.from({ length: 42 }, (_, i) => ({ _id: 'k' + i, title: '题' + i })) },
        }
      calls.push(path)
      if (calls.length === 1) await delay(5)
      return { context: { schedule: { endAt: '2026-12-22 12:00' }, status: { submitted: true } } }
    },
  })
  const result = await read('oj', [], signal())
  assert.equal(result.partial, true)
  assert.equal(calls.length, 40)
  assert.deepEqual(
    result.rows.map((r) => r.title),
    Array.from({ length: 40 }, (_, i) => '题' + i),
  )
})
for (const topic of ['news', 'notices']) {
  test(topic + ' long body continuation is scoped, short-lived and refreshed from page one', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let calls = 0
    const noticeId = 'abcdef0123456789'
    let issue
    const { ask, campus } = fixture({
      read: async (op) => {
        if (op === 'news') return [{ id: 'one', name: '示例' }]
        const body = '🔎'.repeat(4000) + '尾段' + ++calls
        if (op === 'newsDetail') return { body, bodyIssue: issue }
        return {
          rows: [
            { title: '公告', noticeId, body, bodyIssue: issue },
            { title: '其他', noticeId: '12345678abcdef00', body: 'excluded' },
          ],
        }
      },
    })
    const q =
      topic === 'news'
        ? { topic, newsId: (await ask({ topic })).entries[0].newsId }
        : { topic, courseId: 'c1', noticeId }
    const more = { ...q, page: 2 }
    const head = await ask(q)
    assert.equal(head.nextPage, 2)
    const last = await ask(more)
    assert.equal(last.cached, true)
    assert.ok(last.observedAt)
    assert.equal(last.entries[0].body, '尾段1')
    assert.doesNotMatch(JSON.stringify(last), /excluded/)
    assert.equal((await ask(more, {})).entries[0].body, '尾段2')
    assert.equal((await ask(more)).entries[0].body, '尾段1')
    await ask(q)
    assert.equal((await ask(more)).entries[0].body, '尾段3')
    t.mock.timers.tick(60000)
    assert.equal((await ask(more)).entries[0].body, '尾段4')
    issue = '需核对'
    await ask(q)
    const partial = await ask(more)
    assert.equal(partial.status, 'partial')
    assert.equal(partial.cached, undefined)
    assert.equal(calls, 6)
    issue = undefined
    await ask(q)
    campus.invalidate()
    if (topic === 'news') await assert.rejects(ask(more), /失效/)
    else assert.equal((await ask(more)).entries[0].body, '尾段8')
  })
}
