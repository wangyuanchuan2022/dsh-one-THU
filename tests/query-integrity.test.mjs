import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { lib } from './runtime.mjs'

const date = '2026-12-20'
const unused = () => assert.fail('unexpected access')
function fixture({ read = unused, request = unused, portal = {}, query = unused } = {}) {
  const tools = {}
  const board = new lib.Board({ portal }, { query })
  const campus = new lib.Campus(read)
  lib.register(
    {
      effect() {},
      connection: { fetch: { register() {} } },
      tools: {
        register(t) {
          tools[t.name] = t
        },
      },
      approval: { request },
    },
    board,
    campus,
  )
  const owner = {}
  const ask = async (q, agent = owner, signal = AbortSignal.timeout(5000)) => {
    const tool = tools[q.area ? 'one_thu_search' : 'one_thu_campus']
    return JSON.parse(await tool.execute(q, { agent, signal, callId: 'test' }))
  }
  return { ask, board, campus }
}

test('all canonical queries can be discovered offline without fetching data or issuing a ref', async () => {
  const { ask } = fixture({ portal: { hold: unused } })
  for (const keyword of lib.recordNames) {
    const local = await ask({ topic: 'services', scope: 'directory', keyword })
    assert.equal(local.candidates[0].route, 'records/' + keyword)
    assert.equal(local.ref, undefined)
    const menu = await ask({ topic: 'services', keyword })
    assert.ok(
      menu.records?.some((k) => lib.resolveRecord(k) === keyword),
      keyword,
    )
  }
  const lookup = { topic: 'services', scope: 'directory', keyword: '汇款认领' }
  const claims = await ask(lookup)
  assert.equal(claims.total, 3)
  assert.ok(claims.candidates.every((c) => c.approval))
  await assert.rejects(ask({ ...lookup, sync: true }))
  await assert.rejects(ask({ ...lookup, topic: 'records' }))
  const first = async (keyword) => (await ask({ ...lookup, keyword })).candidates[0]
  assert.equal((await first('我借着的书什么时候还')).route, 'records/当前借阅')
  assert.equal((await first('北馆余座')).route, 'search/seat/search')
  assert.equal((await first('馆藏检索')).required, 'filter')
  assert.equal((await first('考试安排')).date, true)
  assert.equal((await first('作业详情')).required, 'courseId')
})

test('repair examples preserve directory scope, point to the correct tool and never echo private text', async () => {
  const { ask } = fixture({ portal: { hold: unused } })
  for (const [q, expected] of [
    [{ topic: 'seat', library: 'PRIVATE' }, 'one_thu_search'],
    [{ topic: 'services', scope: 'directory' }, 'directory'],
    [{ topic: 'records', keyword: '水管维修PRIVATE' }, '网上报修'],
  ]) {
    await assert.rejects(ask(q), (error) => {
      assert.equal(JSON.parse(error.message).kind, 'input')
      assert.ok(error.message.includes(expected))
      assert.doesNotMatch(error.message, /PRIVATE/)
      return true
    })
  }
})
test('same-name sensitive records require a fresh single approval and keep session boundaries', async () => {
  const q = { topic: 'records', keyword: '财务·汇款认领' }
  let calls = 0,
    holds = 0
  const { ask, board } = fixture({
    portal: {
      hold() {
        holds++
        throw new lib.ServicePermission('校方限制')
      },
    },
    request: ({ reason }) => {
      assert.match(reason, /财务·汇款认领/)
      calls++
      if (calls === 3) board.invalidate()
      return calls === 1 ? 'denied' : 'allowed-once'
    },
  })
  await assert.rejects(ask({ ...q, keyword: '汇款认领' }))
  assert.equal(calls, 0)
  const denied = await ask(q)
  assert.equal(denied.status, 'denied')
  assert.equal(denied.complete, false)
  assert.equal(holds, 0)
  const result = await ask(q)
  assert.equal(result.status, 'unverified')
  assert.deepEqual(result.missing, [q.keyword])
  await assert.rejects(ask(q))
  assert.equal(holds, 1)
})

test('long chat lists have reachable pages, one projected snapshot per owner and no cross-login reuse', async () => {
  let reads = 0
  const { ask, campus } = fixture({
    read: async (op) => {
      assert.equal(op, 'courses')
      reads++
      return { rows: Array.from({ length: 73 }, (_, i) => ({ name: '样例课' + (i + 1), id: 'c' + i })) }
    },
  })
  const first = await ask({ topic: 'courses' })
  const q = { topic: 'courses', page: first.nextPage }
  const last = await ask(q)
  assert.equal(first.nextPage, 2)
  assert.equal(first.complete, false)
  assert.equal(last.complete, false)
  assert.equal(last.nextPage, undefined)
  assert.deepEqual(last.completed, ['网络学堂'])
  assert.equal(last.entries.length, 13)
  assert.equal(new Set([...first.entries, ...last.entries].map((x) => x.title)).size, 73)
  await assert.rejects(ask({ ...q, page: 3 }), /页码/)
  assert.equal(reads, 1)
  assert.match((await ask(q, {})).more, /重新读取/)
  campus.invalidate()
  await ask(q)
  assert.equal(reads, 3)
})

test('agenda counts distinct checked courses, skipped rows and upstream limits with bounded concurrency', async () => {
  let active = 0,
    peak = 0
  const calls = new Set()
  const { ask } = fixture({
    read: async (op, [id]) => {
      if (op === 'schedule') return []
      if (op === 'courses')
        return {
          rows: [
            ...Array.from({ length: 101 }, (_, i) => ({ id: 'c' + i })),
            { id: 'c0' },
            { id: 'skip', summary: { pendingHomework: 0 } },
          ],
        }
      assert.equal(op, 'pending')
      peak = Math.max(peak, ++active)
      calls.add(id)
      await pause(1)
      active--
      return { rows: [] }
    },
  })
  const result = await ask({ topic: 'agenda', date })
  assert.equal(peak, 2)
  assert.equal(calls.size, 100)
  assert.deepEqual(result.courseScan, { candidates: 101, checked: 100, skipped: 1 })
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.completed, ['课程'])
  assert.deepEqual(result.missing, ['网络学堂'])
})

test('cancelled, failed and invalidated campus reads do not block the next session', async () => {
  let calls = 0
  const gate = Promise.withResolvers()
  const { ask, campus } = fixture({
    read: async () => {
      calls++
      if (calls === 1) {
        await gate.promise
        throw new lib.Notice('来源失败')
      }
      return { rows: [] }
    },
  })
  const q = { topic: 'courses' }
  const controller = new AbortController()
  const one = assert.rejects(ask(q), /来源失败/)
  const two = assert.rejects(ask(q, {}, controller.signal))
  const three = ask(q)
  controller.abort()
  await two
  assert.equal(calls, 1)
  gate.resolve()
  await one
  assert.equal((await three).complete, true)
  assert.equal(calls, 2)
  const before = [assert.rejects(ask(q)), assert.rejects(ask(q))]
  campus.invalidate()
  await Promise.all(before)
  assert.equal((await ask(q)).status, 'ok')
  assert.equal(calls, 4)
})

const options = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    row: { title: String(i), detail: '', info: '', actions: [] },
  }))
test('parallel reads of the same venue serialize, chat pages include the tail', async () => {
  let active = 0,
    peak = 0
  const { ask } = fixture({
    query: async () => {
      peak = Math.max(peak, ++active)
      await pause(5)
      active--
      return { options: options(31) }
    },
  })
  const q = { area: 'seat', action: 'mine' }
  const [a, b] = await Promise.all([ask(q), ask({ ...q, page: 2 })])
  assert.equal(peak, 1)
  assert.equal(a.nextPage, 2)
  assert.equal(a.rows.length, 25)
  assert.equal(b.rows.length, 6)
  assert.equal(b.rows[0].title, '25')
  assert.equal(b.nextPage, undefined)
  await assert.rejects(ask({ ...q, page: 3 }), /页码/)
})

test('plan distinguishes failed libraries and truncated snapshots and gives a follow-up query', async () => {
  const { ask } = fixture({
    read: async (op) => (op === 'schedule' ? [] : { rows: [] }),
    query: async ({ area, library }) => {
      if (area === 'sport') return { options: [] }
      if (library === '64') throw new lib.Notice('该馆服务不可用')
      const rows = options(6)
      for (const o of rows) o.row.snapshot = { available: 1, total: 2 }
      return { options: rows }
    },
  })
  const plan = await ask({ topic: 'plan', date, libraries: ['北馆', '西馆', '北馆'], sport: '北体乒乓球' })
  assert.equal(plan.status, 'partial')
  assert.deepEqual(plan.missing.sort(), [lib.libraries[35], lib.libraries[64]].sort())
  assert.equal(plan.seats[0].total, 6)
  assert.equal(plan.seats[0].areas.length, 5)
  assert.equal((await ask(plan.seats[0].expand)).rows.length, 6)
})
