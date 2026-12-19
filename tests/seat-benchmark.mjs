// Real browser, offline school responses. Measure a new plan separately from
// expansion of the same result and an independent request for fresh data.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

const runs = Number(process.env.SEAT_RUNS ?? 5)
assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 30)
const date = lib.beijing()
const branches = ['35', '64']
const catalog = Object.fromEntries(
  branches.map((id, i) => [
    id,
    Array.from({ length: 6 }, (_, f) => ({ id: (i + 1) * 100 + f, name: '楼层' + f, type: 0, isValid: 1 })),
  ]),
)
const sections = (floor) =>
  Array.from({ length: 3 }, (_, i) => ({
    id: floor * 10 + i,
    type: 1,
    isValid: 1,
    name: '分区' + floor + '-' + i,
    TotalCount: 100,
    UnavailableSpace: (floor % 100) * 3 + i,
    area_times: { data: { list: [{ id: floor + 1, startTime: '08:00', endTime: '21:00' }] } },
  }))
const ok = (childArea) => ({ status: 1, data: { list: { childArea } } })
const round = (n) => Math.round(n * 100) / 100
const median = (a) => round(a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)])
const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true, headless: true })
console.log(JSON.stringify({ chrome: browser.version(), node: process.version, runs, profile: 'offline' }))
try {
  for (const scenario of ['uniform', 'uneven']) {
    const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
    let active = 0,
      peak = 0,
      calls = 0
    await ctx.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname
      const match = /^\/api\.php\/v3areas\/(\d+)(?:\/date\/[\d-]+)?$/.exec(path)
      if (!match) return route.fulfill({ contentType: 'text/html', body: '<a href="/logout">signed in</a>' })
      const id = match[1]
      const floors = catalog[id]
      calls++
      peak = Math.max(peak, ++active)
      const slow = !floors && (Number(id) % 100) % 3 === 0
      await delay(scenario === 'uniform' ? 50 : slow ? 180 : 20)
      active--
      return route.fulfill({ json: ok(floors ?? sections(+id)) })
    })
    const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 15000 })
    portal.context = ctx
    portal.browser = browser
    const home = await ctx.newPage()
    await home.goto(lib.sites.home)
    portal.tabs.set('home', Promise.resolve(home))
    const venues = new lib.Reservations(portal)
    const read = venues.access.read.bind(venues.access)
    venues.access.read = async (q, ...args) => {
      if (q.area === 'sport') return { available: [] }
      assert.equal(q.area, 'seat')
      return read(q, ...args)
    }
    const board = new lib.Board(new lib.Courses(portal), venues)
    const tools = {}
    lib.register(
      {
        effect() {},
        connection: { fetch: { register() {} } },
        tools: {
          register(tool) {
            tools[tool.name] = tool
          },
        },
      },
      board,
      new lib.Campus(async (op) => (op === 'schedule' ? [] : { rows: [] })),
    )
    const agent = {}
    const measure = async (q) => {
      const start = performance.now(),
        before = calls
      const text = await tools[q.area ? 'one_thu_search' : 'one_thu_campus'].execute(q, {
        agent,
        signal: AbortSignal.timeout(20000),
      })
      const elapsed = performance.now() - start
      const result = JSON.parse(text)
      assert.equal(active, 0)
      assert.ok(peak <= 3)
      return { result, metrics: [elapsed, calls - before, Buffer.byteLength(text)] }
    }
    const samples = { plan: [], expand: [], fresh: [] }
    for (let i = 0; i <= runs; i++) {
      const plan = await measure({ topic: 'plan', date, libraries: branches, sport: '乒乓球' })
      assert.deepEqual(plan.result.failures, [])
      assert.deepEqual(
        plan.result.seats.map((s) => s.total),
        [18, 18],
      )
      assert.equal(plan.metrics[1], 14)
      const entry = plan.result.seats[0]
      const expand = await measure(entry.expand)
      const fresh = await measure({ area: 'seat', action: 'search', date, library: '35' })
      assert.equal(fresh.metrics[1], 7)
      for (const sample of [expand, fresh]) {
        assert.equal(sample.result.status, 'ok')
        assert.equal(sample.result.rows.length, 18)
        assert.deepEqual(
          sample.result.rows.map((r) => r.snapshot.available),
          Array.from({ length: 18 }, (_, k) => 100 - k),
        )
      }
      assert.equal(fresh.result.rows.filter((r) => r.ref).length, 18)
      if (i)
        for (const [name, sample] of Object.entries({ plan, expand, fresh }))
          samples[name].push(sample.metrics)
    }
    global.gc?.()
    const metrics = Object.fromEntries(
      Object.entries(samples).map(([name, x]) => [
        name,
        {
          medianMs: median(x.map((a) => a[0])),
          requests: median(x.map((a) => a[1])),
          bytes: median(x.map((a) => a[2])),
          samplesMs: x.map((a) => round(a[0])),
        },
      ]),
    )
    console.log(
      JSON.stringify({
        scenario,
        peak,
        ...metrics,
        nodeRssMiB: round(process.memoryUsage().rss / 1048576),
        nodeHeapMiB: round(process.memoryUsage().heapUsed / 1048576),
      }),
    )
    await ctx.close()
  }
} finally {
  await browser.close()
}
