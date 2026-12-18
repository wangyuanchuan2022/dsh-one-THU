import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'
import { pingpong } from './pingpong-fixture.mjs'

async function setup(t) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const day = lib.beijing(1)
  const audit = await pingpong(ctx, day)
  const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 15000 })
  portal.browser = browser
  portal.context = ctx
  const home = await ctx.newPage()
  await home.goto(lib.sites.home)
  portal.tabs.set('home', Promise.resolve(home))
  const board = new lib.Board(new lib.Courses(portal), new lib.Reservations(portal))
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
  )
  const agent = {}
  const signal = () => AbortSignal.timeout(18000)
  const q = { area: 'sport', action: 'search', keyword: '乒乓球', date: day }
  const run = async (args = q) =>
    JSON.parse(await tools.one_thu_search.execute(args, { agent, signal: signal(), callId: 'offline' }))
  const prepare = (ref, operation = 'sport') =>
    board.prepare(agent, { operation, items: [{ ref }] }, signal())
  const confirm = (plan) => board.confirm(agent, plan.ticket, signal())
  return { run, prepare, confirm, q, audit, ctx, read: () => board.read(agent, q, signal()) }
}
test('one_thu_search survives failed initial read and delayed hover, retains the 16th table and rechecks its session', async (t) => {
  const { run, prepare, confirm, audit, q, read, ctx } = await setup(t)
  const result = await run()
  assert.deepEqual(
    result.rows.map((r) => r.court),
    ['乒2', '乒16'],
  )
  assert.doesNotMatch(JSON.stringify(result), /session-16|court-16|北体网球/)
  const plan = await prepare(result.rows[1].ref)
  assert.match(plan.lines.join(' '), /乒16/)
  assert.match(plan.lines.join(' '), /19:00/)
  audit.taken = true
  assert.equal((await confirm(plan)).completed.length, 0)
  audit.taken = false
  const selected = await run({ ...q, court: '乒16', start: '19:00' })
  assert.equal(selected.total, 1)
  audit.swapped = true
  assert.equal((await confirm(await prepare(selected.rows[0].ref))).completed.length, 0)
  audit.swapped = false
  const preview = await prepare((await run()).rows.at(-1).ref)
  audit.conflict = true
  const stopped = await confirm(preview)
  assert.equal(stopped.completed.length, 0)
  assert.match(stopped.lines.join(), /已变化/)
  const conflict = await run()
  assert.equal(conflict.status, 'partial')
  assert.deepEqual(
    conflict.rows.map((r) => r.court),
    ['乒2'],
  )
  assert.deepEqual(conflict.summary[0].times[0].courts, ['乒2'])
  audit.conflict = false
  const all = await read()
  assert.equal(all.grids[0].courts.length, 16)
  const opened = await confirm(await prepare(all.rows.at(-1).ref))
  assert.match(opened.lines[0], /乒16/)
  assert.equal(opened.completed.length, 1)
  const handed = ctx.pages().at(-1)
  assert.equal(
    await handed
      .locator('section')
      .filter({ hasText: '乒16' })
      .locator('button')
      .evaluate((el) => el.getAnimations().length),
    1,
  )
  audit.failNext = true
  const partial = await run()
  assert.match(partial.message, /不完整|部分/)
  assert.match(partial.message, /北体兵乓球.*重查/)
  assert.equal(partial.status, 'partial')
  assert.deepEqual(
    partial.rows.map((x) => x.court),
    ['乒2'],
  )
  assert.notEqual(handed, ctx.pages().at(-1))
  assert.equal(await handed.locator('section').count(), 16)
  assert.ok(!audit.calls.includes('/never'))
})
test('catalog lists both levels and opens only the selected official service without accepting its terms', async (t) => {
  const { run, prepare, confirm, audit } = await setup(t)
  const list = await run({ area: 'sport', action: 'catalog' })
  assert.deepEqual(
    list.catalog.map((x) => x.venues),
    [['北体网球'], ['北体兵乓球']],
  )
  assert.deepEqual(
    list.rows.map((r) => r.title),
    ['健身中心', '体能训练和康复中心', '训练、辅导课'],
  )
  assert.equal(list.rows[0].title, '健身中心')
  assert.deepEqual(list.rows[0].actions, ['guide'])
  for (const { title } of list.rows) {
    const directory = await run({ area: 'sport', action: 'catalog' })
    const choice = directory.rows.find((r) => r.title === title)
    assert.equal((await confirm(await prepare(choice.ref, 'guide'))).completed.length, 1)
  }
  assert.deepEqual(audit.calls, [])
})
test('authorization failure on the initial read never falls back to the menu', async (t) => {
  const { run, audit } = await setup(t)
  audit.denied = true
  await assert.rejects(run(), /验证/)
  assert.equal(audit.calls.length, 1)
})
test('API tennis courts with simultaneous starts stay distinct through chat pages, past times are excluded', async () => {
  const date = lib.beijing(1)
  const session = {
    beginDate: date,
    beginTime: '19:00',
    endTime: '20:00',
    reserveStatus: { reserveStatus: 'Y' },
  }
  const records = Array.from({ length: 27 }, (_, i) => ({
    uuid: 'hidden-id-' + i,
    siteName: '网' + (i + 1),
    sceneUuid: 'court',
    sessionVo: [session, session],
  }))
  const portal = {
    async json(site, path) {
      if (path.endsWith('/scene/list')) return { code: 0, data: [{ sceneName: '北体网球', uuid: 'court' }] }
      if (path.includes('/scene/detail')) return { code: 0, data: { sceneUseType: 2 } }
      if (path.endsWith('/current/page')) return { code: 0, data: { records, total: records.length } }
      if (path.includes('/lottery/scene')) return { code: 0, data: false }
      return { code: 0, data: [] }
    },
  }
  const tools = {}
  const board = new lib.Board(new lib.Courses(portal), new lib.Reservations(portal))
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
  )
  const request = { area: 'sport', action: 'search', date, keyword: '网球', page: 2 }
  const page = JSON.parse(
    await tools.one_thu_search.execute(request, { agent: {}, signal: AbortSignal.timeout(1000) }),
  )
  assert.deepEqual(
    page.rows.map((r) => r.court),
    ['网26', '网27'],
  )
  assert.equal(board.refs.size, 2)
  assert.deepEqual(
    [...board.refs.keys()],
    page.rows.map((row) => row.ref),
  )
  assert.equal(page.total, 27)
  assert.equal(page.summary[0].times[0].courts.length, 27)
  assert.equal(page.pages, 2)
  const panel = await board.read({}, request, AbortSignal.timeout(1000))
  assert.equal(panel.rows.length, 27)
  assert.equal(board.refs.size, 29)
  assert.ok(!JSON.stringify(page).includes('hidden-id-'))
  const past = lib.beijing(-1)
  assert.equal(
    lib.project(
      { ...request, date: past },
      {
        available: [
          {
            sceneName: '网球',
            sceneUuid: 's',
            date: past,
            court: '网1',
            beginTime: '19:00',
            endTime: '20:00',
          },
        ],
      },
    ).options.length,
    0,
  )
})
test('a specific court or start never suggests an unrelated lottery or an ended slot', () => {
  const date = lib.beijing(1)
  const data = {
    available: [],
    lottery: [
      {
        sceneName: '北体',
        plans: [{ lotteryUuid: 'a', title: '整馆抽签', dates: [{ date, unAvailableStatus: 0 }] }],
      },
    ],
  }
  for (const filter of [{ court: '乒3' }, { start: '18:00' }]) {
    const result = lib.project({ area: 'sport', action: 'search', date, ...filter }, data)
    assert.deepEqual(result.options, [])
    assert.match(result.message, /筛选条件/)
  }
})
test('summary covers later pages and warnings without creating references', async () => {
  const date = lib.beijing(1),
    day = new Date(date).getUTCDay() || 7
  const available = Array.from({ length: 30 }, (_, i) => ({
    sceneName: '北体兵乓球',
    sceneUuid: 'table',
    siteId: 'court-' + i,
    sessionId: 'hidden-' + i,
    court: '乒' + (i + 1),
    mode: '包场',
    date,
    beginTime: i < 25 ? '17:00' : '19:00',
    endTime: i < 25 ? '18:00' : '20:30',
  }))
  const data = { available, partial: true }
  const courses = {
    query: async () => ({
      rows: [
        {
          title: '晚课',
          actions: [],
          course: { code: '123', seq: '01', name: '晚课', spans: [{ day, begin: 1140, end: 1210 }] },
        },
      ],
    }),
  }
  const board = new lib.Board(courses, { query: async (q) => lib.project(q, data), change: async () => '' })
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
  )
  const ctx = { agent: {}, signal: AbortSignal.timeout(3000) }
  const run = (q) => tools.one_thu_search.execute(q, ctx).then(JSON.parse)
  const q = { area: 'sport', action: 'search', keyword: '乒乓球', date }
  const mine = await run({ area: 'course', action: 'mine', semester: '2026-2027-1' })
  assert.equal(mine.rows[0].ref, undefined)
  const concise = await run({ ...q, summaryOnly: true })
  assert.equal(concise.total, 30)
  assert.equal(concise.date, date)
  assert.equal(concise.rows, undefined)
  assert.equal(board.refs.size, 0)
  assert.match(concise.message, /不完整/)
  assert.equal(concise.summary[0].times[1].courts.at(-1), '乒30')
  assert.match(concise.summary[0].times[1].warning, /晚课/)
  assert.doesNotMatch(JSON.stringify(concise), /hidden-|court-|"ref"/)
  const full = await run(q)
  assert.deepEqual(full.summary, concise.summary)
  assert.ok(JSON.stringify(concise).length < JSON.stringify(full).length / 3)
  assert.equal(board.refs.size, 25)
  const exact = await run({ ...q, court: '乒30', start: '19:00' })
  assert.equal(exact.rows.length, 1)
  assert.deepEqual(exact.rows[0].actions, ['sport'])
  const plan = await board.prepare(
    ctx.agent,
    { operation: 'sport', items: [{ ref: exact.rows[0].ref }] },
    ctx.signal,
  )
  assert.match(plan.lines.join(' '), /晚课/)
  assert.match(plan.lines.join(' '), /乒30/)
  const panel = await board.read(ctx.agent, q, ctx.signal)
  assert.equal(panel.rows.length, 30)
  assert.match(panel.rows.at(-1).info, /撞课/)
  await assert.rejects(run({ ...q, summaryOnly: true, page: 2 }), /summaryOnly/)
  await assert.rejects(run({ ...q, summaryOnly: true, action: 'mine' }), /summaryOnly/)
  data.lottery = [
    {
      sceneName: '北体',
      plans: [{ lotteryUuid: 'draw', title: '抽签项目', dates: [{ date, unAvailableStatus: 0 }] }],
    },
  ]
  const mixed = await run({ ...q, summaryOnly: true })
  assert.equal(mixed.total, 31)
  assert.equal(mixed.additional[0].title, '抽签项目')
  assert.doesNotMatch(JSON.stringify(mixed), /"ref"/)
})
test('switching day refreshes the whole court list without loading the default day; auth still wins', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const day = lib.beijing(1),
    next = lib.beijing(2)
  const audit = await pingpong(ctx, day, true, [day, next])
  const p = await ctx.newPage()
  await p.goto(lib.sites.sport)
  const run = (date) =>
    lib.sportsPage(p, { area: 'sport', action: 'search', keyword: '乒乓球', date }, AbortSignal.timeout(7000))
  const first = await run(day)
  assert.ok(first.available.some((x) => x.court === '乒16' && x.beginTime.startsWith('19:') && !x.blocked))
  audit.taken = true
  audit.calls.length = 0
  const changed = await run(next)
  assert.equal(changed.partial, false)
  assert.ok(changed.available.every((x) => x.date === next))
  assert.ok(changed.available.some((x) => x.court === '乒16' && x.beginTime.startsWith('19:') && x.blocked))
  assert.equal(audit.calls.length, 2)
  assert.ok(audit.calls.every((x) => x.endsWith(next)))
  await p.evaluate(() => {
    document.body.insertAdjacentHTML('afterbegin', '<button>统一身份认证登录</button>')
  })
  await assert.rejects(run(day), /验证/)
  assert.equal(audit.calls.length, 2)
})
test('drains independent court metadata and skips lottery reads on exact search', async () => {
  const date = lib.beijing(1)
  let pending = 0,
    peak = 0,
    fail = false,
    switched = 0,
    draws = 0
  const portal = {
    async json(_site, path) {
      if (path.endsWith('/scene/list')) return { code: 0, data: [{ uuid: 'x', sceneName: '北体兵乓球' }] }
      if (path.includes('lottery/scene')) {
        draws++
        return { code: 0, data: false }
      }
      if (path.endsWith('/current/page')) {
        assert.equal(pending, 0)
        return { code: 0, data: { records: [], total: 0 } }
      }
      if (fail && path.includes('devKind')) return { errorCode: '1130002' }
      peak = Math.max(peak, ++pending)
      await new Promise((resolve) => setTimeout(resolve, 20))
      pending--
      return { code: 0, data: path.includes('/scene/detail') ? { sceneUseType: 2 } : [] }
    },
    async readSports() {
      switched++
      assert.equal(pending, 0)
      return { available: [], webOnly: true }
    },
  }
  const venue = new lib.Reservations(portal)
  const q = { area: 'sport', action: 'search', keyword: '乒乓球', date }
  const s = AbortSignal.timeout(3000)
  await venue.query({ ...q, court: '乒2' }, s)
  assert.equal(draws, 0)
  assert.equal(peak, 3)
  await venue.query(q, s)
  assert.equal(draws, 1)
  fail = true
  await venue.query(q, s)
  assert.equal(switched, 1)
  assert.equal(draws, 1)
})

test('broad sports searches overlap slots and draw availability, drain before fallback, and keep partial results', async () => {
  let inFlight = 0,
    peak = 0,
    fallback = 0,
    rejectSlots = false
  const venue = new lib.Reservations({
    async json(_site, path) {
      const ok = (data) => ({ code: 0, data })
      if (path.endsWith('/scene/list')) return ok([{ uuid: 's', sceneName: '乒乓球' }])
      const draw = path.includes('lottery/scene')
      if (!draw && !path.endsWith('/current/page'))
        return ok(path.includes('/scene/detail') ? { sceneUseType: 2 } : [])
      peak = Math.max(peak, ++inFlight)
      await new Promise((resolve) => setTimeout(resolve, draw ? 20 : 2))
      inFlight--
      if (draw) throw Error('lottery unavailable')
      return rejectSlots ? { errorCode: '1130002' } : ok({ records: [], total: 0 })
    },
    async readSports() {
      fallback++
      assert.equal(inFlight, 0)
      return { available: [], webOnly: true }
    },
  })
  const query = { area: 'sport', action: 'search', keyword: '乒乓球', date: lib.beijing(1) }
  const signal = AbortSignal.timeout(3000)
  assert.match((await venue.query(query, signal)).message, /未能完整加载/)
  assert.equal(peak, 2)
  assert.equal(fallback, 0)
  rejectSlots = true
  await venue.query(query, signal)
  assert.equal(fallback, 1)
  assert.equal(inFlight, 0)
})
