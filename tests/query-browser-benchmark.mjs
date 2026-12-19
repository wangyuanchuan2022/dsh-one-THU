// End-to-end Learn query with real browser fetch, parsing and chat serialization.
// Every navigation and API response is served by this offline context.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { fixture } from './read-fixture.mjs'
import { lib } from './runtime.mjs'

const date = '2026-12-20'
const courses = Array.from({ length: 8 }, (_, i) => ({ wlkcid: 'c' + i, kcm: '示例课' + i }))
const sources = ['学堂待交', '学堂公告', '课件']
const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true, headless: true })
try {
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  let calls = 0,
    active = 0,
    peak = 0
  const unexpected = []
  await ctx.route('**/*', async (route) => {
    const req = route.request()
    const { pathname, searchParams, origin } = new URL(req.url())
    if (req.isNavigationRequest() && [lib.sites.home, lib.sites.learn].includes(req.url()))
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta name="_csrf" content="offline"><a href="/logout">signed in</a>',
      })
    if (pathname === '/favicon.ico') return route.fulfill({ status: 204 })
    const deny = () => {
      unexpected.push(pathname)
      return route.abort()
    }
    if (origin !== new URL(lib.sites.learn).origin || searchParams.get('_csrf') !== 'offline') return deny()
    let json
    if (pathname.endsWith('getCurrentAndNextSemester')) json = { result: { id: '2026-2027-1' } }
    else if (pathname.endsWith('/loadCourseBySemesterId/2026-2027-1/zh')) json = { object: courses }
    else if (pathname.endsWith('/kjxxbByWlkcidAndSizeForStudent'))
      json = { object: [{ bt: searchParams.get('wlkcid') }] }
    else if (req.method() === 'POST' && /\/(zyListWj|pageListXsby[WY]gq)$/.test(pathname)) {
      const params = new URLSearchParams(req.postData())
      const course = JSON.parse(params.get('aoData')).find((p) => p.name === 'wlkcid').value
      const rows = pathname.endsWith('Ygq')
        ? []
        : [{ wlkcid: course, bt: course, jzsjStr: date, ggnr: '示例公告' }]
      json = { object: { aaData: rows, iTotalRecords: rows.length } }
    } else return deny()
    calls++
    peak = Math.max(peak, ++active)
    await delay(35)
    active--
    return route.fulfill({ json })
  })
  const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 10000 })
  portal.context = ctx
  portal.browser = browser
  for (const site of ['home', 'learn']) {
    const page = await ctx.newPage()
    await page.goto(lib.sites[site])
    portal.tabs.set(site, Promise.resolve(page))
  }
  const { ask } = fixture({ portal, read: lib.schoolReader(portal) })
  const samples = []
  for (let run = 0; run <= 5; run++) {
    calls = 0
    const start = performance.now()
    const result = await ask(
      { topic: 'task', date, sources, filter: '全部课程' },
      undefined,
      AbortSignal.timeout(15000),
    )
    const elapsed = performance.now() - start
    assert.deepEqual(unexpected, [])
    assert.equal(result.status, 'ok', JSON.stringify(result.progress))
    assert.equal(calls, 2 + 4 * courses.length)
    assert.equal(active, 0)
    assert.ok(peak <= 2)
    for (const source of sources)
      assert.deepEqual(
        result.results[source].map((row) => row.title),
        courses.map((c) => c.wlkcid),
      )
    if (run) samples.push(Math.round(elapsed))
  }
  console.log(
    JSON.stringify({
      chrome: browser.version(),
      samples,
      medianMs: [...samples].sort((a, b) => a - b)[2],
      calls,
      peak,
    }),
  )
  await ctx.close()
} finally {
  await browser.close()
}
