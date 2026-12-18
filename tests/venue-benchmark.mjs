// Offline only. The output file contains synthetic text for an external tokenizer.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { lib } from './runtime.mjs'
import { pingpong } from './pingpong-fixture.mjs'
const day = lib.beijing(1),
  later = lib.beijing(2)
const query = { area: 'sport', action: 'search', keyword: '乒乓球', date: day }
const texts = {}
const timings = {}
function tool(portal) {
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
  texts.tools = JSON.stringify(
    Object.values(tools).map(({ name, description, parameters }) => ({
      name,
      description,
      input_schema: parameters,
    })),
  )
  texts.input = JSON.stringify(query)
  const agent = {}
  return async (label, params, total) => {
    const start = performance.now()
    const raw = await tools.one_thu_search.execute(params, { agent, signal: AbortSignal.timeout(25000) })
    ;(timings[label] ??= []).push(Math.round(performance.now() - start))
    const result = JSON.parse(raw)
    assert.equal(result.total, total)
    assert.equal(result.summary.flatMap((g) => g.times.flatMap((t) => t.courts)).length, total)
    assert.ok(raw.includes(params.date))
    ;(texts[label] ??= []).push(raw)
  }
}
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  // The school's client is available before unrelated images finish loading.
  for (let i = 0; i < 3; i++) {
    const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
    const image = Promise.withResolvers()
    await ctx.route('**/*', async (route) => {
      if (route.request().resourceType() === 'image') {
        await image.promise
        return route.abort().catch(() => {})
      }
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: `<a href="/logout">退出</a><div id="app"></div><img src="/slow.png">
          <script>document.querySelector('#app').__vue__ = { $http: { request({url,method}) {
            if(method!=='POST'||!url.endsWith('/reserve/reserveRecord')) throw Error('unexpected request')
            return {code:0,data:{records:[]}}
          } } }</script>`,
      })
    })
    const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 10000 })
    portal.browser = browser
    portal.context = ctx
    const home = await ctx.newPage()
    await home.goto(lib.sites.home, { waitUntil: 'domcontentloaded' })
    portal.tabs.set('home', Promise.resolve(home))
    const start = performance.now()
    try {
      const result = await new lib.Reservations(portal).query(
        { area: 'sport', action: 'mine' }, AbortSignal.timeout(8000),
      )
      assert.equal(result.options.length, 0)
      ;(timings.ordersSlowImage ??= []).push(Math.round(performance.now() - start))
    } finally {
      image.resolve()
      await ctx.close()
    }
  }
  for (let i = 0; i < 3; i++) {
    const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
    const audit = await pingpong(ctx, day, true, [day, later])
    const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 15000 })
    portal.browser = browser
    portal.context = ctx
    const home = await ctx.newPage()
    await home.goto(lib.sites.home)
    portal.tabs.set('home', Promise.resolve(home))
    const run = tool(portal)
    await run('cold', query, 14)
    await run('nextDay', { ...query, date: later }, 14)
    await run('refresh', { ...query, date: later }, 14)
    console.log('web list requests', audit.calls.filter((s) => s.includes('/current/page')).length)
    if (lib.query.shape.summaryOnly) {
      const params = { ...query, summaryOnly: true }
      texts.summaryInput = JSON.stringify(params)
      await run('webSummary', params, 14)
    }
    assert.ok(!audit.calls.includes('/never'))
    await ctx.close()
  }
} finally {
  await browser.close()
}
let calls = 0
const run = tool({
  async json(_site, path, _s, opts) {
    calls++
    await delay(25)
    let data = []
    if (path.endsWith('/scene/list')) data = [{ sceneName: '北体兵乓球', uuid: 'pp' }]
    if (path.includes('/scene/detail')) data = { sceneUseType: 2 }
    if (path.includes('/lottery/scene')) data = false
    if (path.endsWith('/current/page'))
      data = {
        total: 16,
        records: Array.from({ length: 16 }, (_, n) => ({
          sceneUuid: 'pp',
          siteName: '乒' + (n + 1),
          uuid: 'c' + n,
          sessionVo: [13, 15, 17, 19, 21].map((h) => ({
            beginDate: opts.body.reserveDate,
            beginTime: h + ':00',
            endTime: h + 1 + ':00',
            reserveStatus: { reserveStatus: 'Y' },
            sceneUseType: 'SPORT_GROUP',
          })),
        })),
      }
    return { code: 0, data }
  },
})
for (let i = 0; i < 5; i++) {
  await run('direct', query, 80)
  await run('exact', { ...query, court: '乒16', start: '19:00' }, 1)
}
console.log('API requests per broad + exact pair', calls / 5)
for (let i = 0; i < 5; i++) {
  const access = new lib.Reservations({
    async json(site, path, signal, opts) {
      await delay(50)
      let data = []
      if (path.endsWith('/scene/list'))
        data = ['甲','乙','丙','丁'].map((n, i) => ({ sceneName: n + '馆羽毛球', uuid: 's' + i }))
      if (path.includes('/scene/detail')) data = { sceneUseType: 2 }
      if (path.includes('/lottery/scene')) data = false
      if (path.endsWith('/current/page')) {
        data = { total: 1, records: [{ sceneUuid: opts.body.sceneUuid, siteName: '1号场',
          sessionVo: [{ beginDate: day, beginTime: '19:00', endTime: '20:00', reserveStatus: { reserveStatus: 'Y' } }],
        }] }
      }
      return { code: 0, data }
    },
  })
  const start = performance.now()
  const result = await access.query({ ...query, keyword: '羽毛球' }, AbortSignal.timeout(5000))
  assert.deepEqual(result.options.map((o) => o.row.title), ['丙馆羽毛球', '丁馆羽毛球', '甲馆羽毛球', '乙馆羽毛球'])
  ;(timings.fourVenues ??= []).push(Math.round(performance.now() - start))
}
if (lib.query.shape.summaryOnly) await run('summaryOnly', { ...query, summaryOnly: true }, 80)
console.log(JSON.stringify(timings))
await writeFile('.smoke/venue-samples.json', JSON.stringify(texts))
