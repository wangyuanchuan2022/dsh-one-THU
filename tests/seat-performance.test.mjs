import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { lib } from './runtime.mjs'

const date = lib.beijing()
const ok = (childArea) => ({ status: 1, data: { list: { childArea } } })
const expired = { status: 0, msg: '登录已过期' }
const directory = (...ids) => ok(ids.map((id) => ({ type: 0, id, name: '楼层' + id, isValid: 1 })))
const listing = (id, n = 1) =>
  ok(
    Array.from({ length: n }, (_, i) => ({
      id: id * 100 + i,
      type: 1,
      name: '区域' + id + '-' + i,
      TotalCount: 80,
      UnavailableSpace: i,
      isValid: 1,
      area_times: { data: { list: [{ id: 10, startTime: '08:00', endTime: '20:00' }] } },
    })),
  )
function setup(get, renew = () => assert.fail('unexpected renewal')) {
  const portal = {
    async json(site, path, signal, opts) {
      assert.equal(site, 'seat')
      assert.equal(opts, undefined)
      return get(+path.split('/')[3], signal)
    },
    reconnectSeat: renew,
  }
  const venues = new lib.Reservations(portal)
  const access = venues.access.read.bind(venues.access)
  venues.access.read = (q, ...args) => (q.area === 'sport' ? { available: [] } : access(q, ...args))
  const board = new lib.Board(new lib.Courses(portal), venues)
  const tools = {}
  lib.register(
    {
      effect() {},
      connection: { fetch: { register() {} } },
      tools: {
        register(t) {
          tools[t.name] = t
        },
      },
    },
    board,
    new lib.Campus(async (op) => (op === 'schedule' ? [] : { rows: [] })),
  )
  const agent = {}
  const ask = async (q, owner = agent, signal = AbortSignal.timeout(4000)) =>
    JSON.parse(await tools[q.area ? 'one_thu_search' : 'one_thu_campus'].execute(q, { agent: owner, signal }))
  return { board, ask, agent }
}
const plan = { topic: 'plan', libraries: ['北馆', '西馆'], date, sport: '乒乓球' }
const search = { area: 'seat', action: 'search', library: '北馆', date }

test('plan expansion is bound to the owner, library, date and session, with no live refs or extra reads', async (t) => {
  let calls = 0
  const { board, ask } = setup((id) => {
    calls++
    return id === 35 ? directory(1) : id === 64 ? directory(2) : listing(id, 30)
  })
  let now = Date.parse(date + 'T12:00:00+08:00')
  t.mock.method(Date, 'now', () => now)
  const { seats } = await ask(plan)
  assert.equal(calls, 4)
  assert.equal(board.refs.size, 0)
  const { expand, observedAt } = seats[0]
  assert.ok(expand.seatSnapshot)
  now += 1000
  const first = await ask(expand)
  assert.equal(first.cached, true)
  assert.equal(first.observedAt, observedAt)
  assert.equal(first.total, 30)
  assert.equal(first.nextPage, 2)
  assert.ok(
    first.rows.every((r) => !r.ref && !r.actions.length && r.snapshotQuality.observedAt === observedAt),
  )
  const last = await ask({ ...expand, page: 2 })
  assert.equal(last.rows.length, 5)
  assert.equal(last.rows[0].title, '区域1-25')
  assert.equal(last.nextPage, undefined)
  assert.equal(board.refs.size, 0)
  for (const extra of [
    { library: '64' },
    { date: lib.beijing(1) },
    { page: 3 },
    { keyword: '额外筛选' },
    { area: 'sport', keyword: '乒乓球' },
    { action: 'mine' },
  ])
    await assert.rejects(ask({ ...expand, ...extra }), /input/)
  await assert.rejects(ask(expand, {}), /已失效/)
  assert.equal(calls, 4)
  const live = await ask(search)
  assert.equal(calls, 6)
  assert.ok(live.rows.every((r) => r.ref && r.actions.includes('open')))
  assert.equal(live.cached, undefined)
  now += 119000
  await assert.rejects(ask(expand), /已失效/)
  const current = await ask(plan)
  board.invalidate()
  await assert.rejects(ask(current.seats[0].expand), /已失效/)
  assert.equal(calls, 10)
})
test('partial expansion preserves unverified floors, a newer plan invalidates old snapshots', async () => {
  const { ask } = setup((id) => {
    if (id === 35) return directory(1, 3)
    if (id === 64) return directory(2)
    if (id === 3) throw Error('PRIVATE')
    return listing(id, 10)
  })
  const first = await ask(plan)
  const result = await ask(first.seats[0].expand)
  assert.equal(result.status, 'partial')
  assert.match(result.message, /1个楼层未核实/)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  await ask(plan)
  await assert.rejects(ask(first.seats[0].expand), /已失效/)
  await assert.rejects(ask(search), /error/)
})
test('both branches share a maximum of three GETs, drain before one renewal and retry only expired paths', async () => {
  let active = 0,
    peak = 0,
    renewals = 0
  const seen = []
  const { board, ask } = setup(
    async (id) => {
      seen.push(id)
      peak = Math.max(++active, peak)
      await pause(id === 2 ? 12 : 1)
      active--
      if (!renewals && [35, 64].includes(id)) return expired
      if (id === 35) return directory(1, 2, 3, 4)
      if (id === 64) return directory(5, 6, 7, 8)
      return listing(id, 2)
    },
    async () => {
      assert.equal(active, 0)
      renewals++
    },
  )
  const result = await ask(plan)
  assert.deepEqual(seen.slice(0, 2), [35, 64])
  assert.equal(renewals, 1)
  assert.equal(peak, 3)
  assert.deepEqual(
    seen.slice(4).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8],
  )
  assert.deepEqual(
    result.seats.map((s) => s.total),
    [8, 8],
  )
  assert.deepEqual(
    (await ask(result.seats[0].expand)).rows.map((r) => r.floor),
    [1, 1, 2, 2, 3, 3, 4, 4].map((n) => '楼层' + n),
  )
  assert.equal(active, 0)
  assert.equal(board.refs.size, 0)
})
test('a slow floor no longer stops the next floor, while the result still follows directory order', async () => {
  const slow = Promise.withResolvers(),
    started = Promise.withResolvers()
  const { ask } = setup(async (id) => {
    if (id === 35) return directory(1, 2, 3, 4)
    if (id === 1) await slow.promise
    if (id === 4) started.resolve(true)
    return listing(id)
  })
  const read = ask(search)
  try {
    assert.equal(await Promise.race([started.promise, pause(1000, false, { ref: false })]), true)
  } finally {
    slow.resolve()
  }
  assert.deepEqual(
    (await read).rows.map((r) => r.floor),
    ['楼层1', '楼层2', '楼层3', '楼层4'],
  )
})
test('switching identity drains in-flight work without starting new floors or publishing a stale plan', async () => {
  const started = Promise.withResolvers(),
    done = Promise.withResolvers()
  let active = 0,
    reads = 0
  const { board, ask } = setup(async (id) => {
    if (id === 35 || id === 64) return directory(1, 2, 3, 4, 5)
    reads++
    if (++active === 3) started.resolve()
    await done.promise
    active--
    return listing(id, 6)
  })
  const read = assert.rejects(ask(plan))
  await started.promise
  board.invalidate()
  done.resolve()
  await read
  assert.equal(active, 0)
  assert.equal(reads, 3)
  assert.equal(board.refs.size, 0)
})
test('a failed shared renewal never becomes a complete or actionable result', async () => {
  let attempts = 0
  const { ask, board } = setup(
    (id) => (id === 35 || id === 64 ? directory(1, 2, 3, 4) : expired),
    () => {
      attempts++
      throw new lib.ServiceVerification('需核验')
    },
  )
  const result = await ask(plan)
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.seats, [])
  assert.equal(result.failures.length, 2)
  assert.equal(attempts, 1)
  assert.equal(board.refs.size, 0)
})
