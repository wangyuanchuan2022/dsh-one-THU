import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

const signal = () => AbortSignal.timeout(20000)
const date = lib.beijing(1)
const search = (keyword = '羽毛球', day = date) => ({ area: 'sport', action: 'search', keyword, date: day })
const ok = (data) => ({ code: 0, data })
const period = (day, available = true) => ({
  beginDate: day,
  beginTime: '08:00',
  endTime: '09:00',
  reserveStatus: { reserveStatus: available ? 'Y' : 'N' },
})
const state = (id, day, free = true) => ({
  sceneUuid: id,
  sessionVo: [period(day, free), period(day, false)],
})

// A small school SPA with menu subitems already visible, a default date that
// can differ from the query, and a calendar that loads after its first list.
function html(days, keepLoading = false, four = false) {
  return (
    '<body><div id="main"></div><script>const four=' + JSON.stringify(four) +
    ', keepLoading=' + JSON.stringify(keepLoading) + ', days=' +
    JSON.stringify(days) +
    ';(' +
    function site() {
      const root = document.getElementById('main')
      const fetchList = (path, params = {}) =>
        fetch('/venue/site/api/' + path + '?' + new URLSearchParams(params)).then((r) => r.json())
      function button(text, fn, cls = '') {
        const el = document.createElement('button')
        el.textContent = text
        el.onclick = fn
        el.className = cls
        root.append(el)
        return el
      }
      function draw() {
        root.replaceChildren()
        button('个人中心', () => {
          location.hash = '/personal'
        })
        if (location.hash.startsWith('#/personal')) {
          button('场地预约', () => fetchList('never'))
          fetchList('reserve/reserveRecord')
          const draw = button('抽签管理', () => {
            if (draw.classList.contains('active')) return
            sessionStorage.setItem('draw', 'active')
            draw.classList.add('active')
            fetchList('lottery/instance/list')
          })
          if (sessionStorage.getItem('draw')) {
            draw.classList.add('active')
            fetchList('lottery/instance/list')
          }
          return
        }
        if (location.hash.startsWith('#/reserveList')) {
          const id = new URLSearchParams(location.hash.split('?')[1]).get('uuid')
          const filter = document.createElement('div')
          filter.textContent = '日期'
          root.append(filter)
          const pick = async (day) => {
            if (filter.className) return
            filter.className = 'main-filter-left-li-tabs-loading'
            await fetchList(id === 'swim' ? 'reserve/cross/detail' : 'reserve/current/page', { day, id })
            root.dataset.day = day
            if (!keepLoading) setTimeout(() => (filter.className = ''), 240)
          }
          pick(days[0]).then(() =>
            setTimeout(() => {
              if (!location.hash.startsWith('#/reserveList')) return
              days.forEach((d, i) =>
                button(
                  d.slice(5).replace('-', '.'),
                  () => pick(d),
                  'date-item' + (i === 2 ? ' disabled' : ''),
                ),
              )
            }, 180),
          )
          button('确认订单', () => fetchList('never'))
          return
        }
        button('场地预约', () => {
          const wrapper = document.createElement('div')
          wrapper.className = 'wrapper'
          root.append(wrapper)
          const menu = document.createElement('section')
          menu.className = 'box'
          wrapper.append(menu)
          const children = document.createElement('div')
          children.className = 'box'
          const show = (names) => {
            children.replaceChildren()
            for (const [id, name] of names) {
              const item = button(
                name,
                () => {
                  location.hash = '/reserveList?uuid=' + id
                },
                'text',
              )
              item.className = 'text'
              const list = document.createElement('div')
              list.className = 'list'
              list.append(item)
              children.append(list)
            }
          }
          for (const [title, names] of [
            [
              '羽毛球',
              [
                ['one', '甲馆羽毛球'],
                ['two', '乙馆羽毛球'],
                ...(four ? [['three', '丙馆羽毛球'], ['four', '丁馆羽毛球']] : []),
              ],
            ],
            ['游泳', [['swim', '游泳馆']]],
            ['乒乓球', [['table', '北体兵乓球']]],
            ['冰雪中心', [['ice', '冰雪中心']]],
          ]) {
            const entry = button(title, () => {}, 'text')
            const list = document.createElement('div')
            list.className = 'list'
            list.append(entry)
            menu.append(list)
            entry.onmouseenter = () => show(names)
          }
          wrapper.append(children)
          show([
            ['one', '甲馆羽毛球'],
            ['two', '乙馆羽毛球'],
          ])
        })
      }
      addEventListener('hashchange', (e) => {
        if (new URL(e.oldURL).hash.startsWith('#/personal')) setTimeout(draw, 130)
        else draw()
      })
      draw()
    }.toString() +
    ')()</script>'
  )
}
test('web sports walks multiple venues and delayed days, switches between orders, draws, swimming and normal booking', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const p = await ctx.newPage()
  const calls = []
  let free = true
  const defaultDay = lib.beijing()
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url())
    const id = u.searchParams.get('id'),
      day = u.searchParams.get('day')
    if (u.pathname === '/venue/')
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: html([defaultDay, date, lib.beijing(2)]),
      })
    calls.push(u.pathname.split('/').at(-1))
    if (u.pathname.endsWith('/current/page'))
      return route.fulfill({ json: ok({ records: [state(id, day, free)] }) })
    if (u.pathname.endsWith('/cross/detail'))
      return route.fulfill({
        json: ok({
          groupReserveVos: [
            {
              currentDate: day,
              reserveStatus: { reserveStatus: 'Y' },
              openRule: { openTime: [{ startTime: '10:00', endTime: '12:00' }] },
            },
          ],
        }),
      })
    if (u.pathname.endsWith('/reserveRecord'))
      return route.fulfill({
        json: ok({ total: 7, records: [{ resvUuid: 'order', sceneName: '甲馆羽毛球', resvTime: date }] }),
      })
    if (u.pathname.endsWith('/instance/list'))
      return route.fulfill({
        json: ok({
          records: [
            {
              instanceUuid: 'drawing',
              lotteryTitle: '羽毛球抽签',
              lotteryTime: '12:00',
              lotteryDraw: true,
              winLottery: false,
            },
          ],
        }),
      })
    return route.abort()
  })
  const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 10000 })
  portal.tab = async () => p
  let direct = 0
  portal.json = async () => {
    direct++
    return { errorCode: 1130002 }
  }
  const board = new lib.Board({}, new lib.Reservations(portal))
  const owner = {}
  const read = (q) => board.read(owner, q, signal())
  const first = await read(search())
  assert.deepEqual(
    first.rows.map((r) => r.title),
    ['甲馆羽毛球', '乙馆羽毛球'],
  )
  assert.ok(first.rows.every((r) => r.detail.startsWith(date)))
  assert.equal(first.incompleteSources, undefined, 'anonymous places can have different availability')
  const mine = await read({ area: 'sport', action: 'mine' })
  assert.deepEqual(mine.rows[0].actions, [])
  assert.match(mine.message, /仅显示一页/)
  await assert.rejects(
    board.prepare(owner, { operation: 'cancel', items: [{ ref: mine.rows[0].ref }] }, signal()),
    /目标/,
  )
  assert.match((await read({ area: 'sport', action: 'lotteries' })).rows[0].info, /未中签/)
  assert.match((await read({ area: 'sport', action: 'lotteries' })).rows[0].info, /未中签/)
  assert.equal(calls.filter((c) => c === 'list').length, 2)
  const swim = await read(search('游泳'))
  assert.equal(swim.rows[0].start, '10:00')
  assert.equal((await read(search('冰雪中心'))).rows[0].title, '冰雪中心')
  assert.equal((await read(search('甲馆'))).rows[0].title, '甲馆羽毛球')
  const table = await read(search('乒乓球'))
  assert.equal(table.rows[0].title, '北体兵乓球')
  const tablePlan = await board.prepare(
    owner,
    { operation: 'sport', items: [{ ref: table.rows[0].ref }] },
    signal(),
  )
  assert.ok((await board.confirm(owner, tablePlan.ticket, signal())).completed.length)
  await assert.rejects(read(search('甲馆羽毛球', lib.beijing(2))), /开放|日期/)
  for (let i = 0; i < 3; i++) {
    const q = await read(search('甲馆羽毛球', i === 1 ? lib.beijing() : date))
    const ended = i === 1 && Date.now() >= Date.parse(lib.beijing() + 'T09:00:00+08:00')
    assert.equal(q.rows.length, ended ? 0 : 1)
    if (!ended) assert.match(q.rows[0].detail, new RegExp(i === 1 ? lib.beijing() : date))
    assert.equal(await p.locator('#main').getAttribute('data-day'), i === 1 ? lib.beijing() : date)
  }
  const latest = await read(search('甲馆羽毛球'))
  const plan = () =>
    board.prepare(owner, { operation: 'sport', items: [{ ref: latest.rows[0].ref }] }, signal())
  const pending = await plan()
  assert.match(pending.lines.join(' '), /08:00/)
  const result = await board.confirm(owner, pending.ticket, signal())
  assert.equal(result.completed.length, 1)
  assert.match(result.lines[0], /08:00/)
  assert.equal(await p.locator('#main').getAttribute('data-day'), date)
  assert.match(p.url(), /uuid=one/)
  await assert.rejects(board.confirm(owner, pending.ticket, signal()), /确认单/)
  const fresh = await read(search('乙馆羽毛球'))
  const next = await board.prepare(
    owner,
    { operation: 'sport', items: [{ ref: fresh.rows[0].ref }] },
    signal(),
  )
  free = false
  const changed = await board.confirm(owner, next.ticket, signal())
  assert.equal(changed.completed.length, 0)
  assert.match(changed.message, /未提交预约/)
  assert.match(changed.lines[0], /变化|余量/)
  const full = await read(search('甲馆羽毛球'))
  assert.equal(full.rows.length, 0)
  assert.match(full.message, /没有可预约|暂无可预约/)
  assert.equal(calls.includes('never'), false)
  free = true
  assert.equal((await read(search('羽毛球场'))).rows.length, 2)
  await assert.rejects(read(search('不存在的运动')), /没有匹配/)
  await assert.rejects(read(search('羽毛球', lib.beijing(-1))), /过去/)
  await p.goto('https://www.sports.tsinghua.edu.cn/venue/#/home')
  await p.evaluate(() => (document.body.innerHTML = '<button>统一身份认证登录</button>'))
  await assert.rejects(read(search()), /验证/)
  assert.equal(direct, 1)
  await p.close()
  assert.equal(portal.sportsWebOnly, false)
})
test('background web searches overlap at most two calendars, drain on auth and close the helper', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const page = await ctx.newPage()
  let mode = 'single'
  const calls = []
  const unexpected = []
  let peak = 0
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url())
    const helper = route.request().frame().page() !== page
    peak = Math.max(peak, ctx.pages().length)
    if (u.pathname === '/venue/') {
      if (helper && mode === 'fallback') return route.abort()
      if (helper && mode === 'idle') return route.fulfill({ contentType: 'text/html', body: '<main></main>' })
      return route.fulfill({ contentType: 'text/html;charset=utf-8', body: html([lib.beijing(), date], false, mode !== 'idle') })
    }
    if (!u.pathname.endsWith('/current/page')) {
      unexpected.push(u.pathname)
      return route.abort()
    }
    const id = u.searchParams.get('id')
    const day = u.searchParams.get('day')
    calls.push({ id, day, helper })
    if (mode === 'auth' && helper) return route.fulfill({ status: 403, json: {} })
    if (mode === 'partial' && id === 'two') return route.fulfill({ status: 503, json: {} })
    if (mode !== 'idle') await new Promise((resolve) => setTimeout(resolve, id === 'one' ? 200 : 110))
    return route.fulfill({ json: ok({ total: 1, records: [state(id, day)] }) }).catch(() => {})
  })
  for (mode of ['single', 'dual', 'fallback', 'idle', 'partial', 'auth']) {
    if (mode !== 'single') lib.backgroundAuth.set(ctx, {})
    calls.length = peak = 0
    const day = mode === 'idle' ? lib.beijing() : date
    if (mode === 'idle' || mode === 'partial') await page.goto('about:blank')
    const start = performance.now()
    const read = lib.sportsPage(page, search('羽毛球', day), signal())
    if (mode === 'auth') {
      await assert.rejects(read, lib.ServiceVerification)
      assert.equal(lib.backgroundAuth.get(ctx).site, 'sport')
      assert.ok(calls.every((c) => ['one', 'two'].includes(c.id)))
    } else {
      const result = await read
      t.diagnostic(mode + ' web venues ms ' + Math.round(performance.now() - start))
      const ids = mode === 'idle' ? ['one', 'two'] : ['one', 'two', 'three', 'four'].filter((id) => mode !== 'partial' || id !== 'two')
      assert.deepEqual(result.errors, mode === 'partial' ? ['乙馆羽毛球'] : [])
      assert.deepEqual(result.available.filter((r) => !r.blocked).map((r) => r.sceneUuid), ids)
      assert.ok(result.available.every((r) => r.date === day))
      assert.equal(calls.length, mode === 'idle' ? 2 : mode === 'partial' ? 7 : 8)
      assert.equal(calls.some((c) => c.helper), ['dual', 'partial'].includes(mode))
    }
    assert.equal(peak, mode === 'single' ? 1 : 2)
    assert.deepEqual(ctx.pages(), [page])
    assert.deepEqual(unexpected, [])
  }
})
test('official web-only response during scene lookup switches paths, cancellation never retries', async () => {
  let pageReads = 0,
    writes = 0
  const r = new lib.Reservations({
    async json(site, path) {
      if (path.endsWith('/scene/list')) return ok([{ sceneName: '羽毛球', uuid: 'one' }])
      if (path.endsWith('/cancelReserve')) writes++
      return { errorCode: 1130002 }
    },
    async readSports() {
      pageReads++
      return { available: [], webOnly: true }
    },
  })
  await r.query(search(), signal())
  assert.equal(pageReads, 1)
  await assert.rejects(
    r.change(
      { area: 'sport', action: 'mine' },
      { id: 'test', row: { actions: ['cancel'] } },
      { operation: 'cancel' },
      true,
      signal(),
    ),
    /场馆页面/,
  )
  assert.equal(writes, 1)
  assert.equal(pageReads, 1)
})
test('orders require an exact fresh match, and only one confirmed request may cancel', async () => {
  const calls = []
  const b = new lib.Board(
    {},
    new lib.Reservations({
      async json(site, path, s, opts) {
        if (path.endsWith('/reserveRecord'))
          return ok([{ resvUuid: 'own', sceneName: '乙馆羽毛球', resvTime: date }])
        if (path.endsWith('/cancelReserve')) {
          calls.push(opts.body)
          return ok({})
        }
        throw Error()
      },
    }),
  )
  const owner = {}
  const { rows } = await b.read(owner, { area: 'sport', action: 'mine' }, signal())
  const preview = () => b.prepare(owner, { operation: 'cancel', items: [{ ref: rows[0].ref }] }, signal())
  const a = await preview()
  b.discard(owner, a.ticket)
  await assert.rejects(b.confirm(owner, a.ticket, signal()))
  assert.deepEqual(calls, [])
  const c = await preview()
  const results = await Promise.allSettled([1, 2].map(() => b.confirm(owner, c.ticket, signal())))
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  assert.deepEqual(calls, [{ resvUuid: 'own' }])
})
test('a cancelled browser read releases the lock, drops its late response and cannot leak into a new query', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const p = await ctx.newPage()
  let n = 0
  const old = Promise.withResolvers(),
    release = Promise.withResolvers()
  await ctx.route('**/*', async (route) => {
    if (route.request().isNavigationRequest())
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: '<button onclick="fetch(\'/venue/site/api/reserve/reserveRecord\')">个人中心</button>',
      })
    const index = ++n
    if (index === 1) {
      old.resolve()
      await release.promise
    }
    if (index === 2) {
      release.resolve()
      await new Promise((resolve) => setTimeout(resolve, 140))
    }
    if (index === 3) return route.fulfill({ status: 401, body: '' })
    return route.fulfill({
      json: ok([{ resvUuid: 'order' + index, sceneName: index === 1 ? '旧订单' : '新订单', resvTime: date }]),
    })
  })
  await p.goto(lib.sites.sport)
  const board = new lib.Board(
    {},
    new lib.Reservations({
      json: async () => ({ errorCode: '1130002' }),
      readSports: (q, s) => lib.sportsPage(p, q, s),
    }),
  )
  const query = (s) => board.read({}, { area: 'sport', action: 'mine' }, s)
  const count = p.listenerCount('request')
  const controller = new AbortController()
  const first = query(controller.signal)
  await old.promise
  await assert.rejects(query(signal()), /操作进行中/)
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(p.listenerCount('request'), count)
  assert.equal((await query(signal())).rows[0].title, '新订单')
  await assert.rejects(query(signal()), /验证/)
  assert.equal((await query(signal())).rows[0].title, '新订单')
  assert.equal(p.listenerCount('request'), count)
  assert.equal(n, 4)
})
test('multi-venue searches share three reads, drain on fallback, and never swallow verification', async () => {
  let active = 0, peak = 0, fallback = 0
  const calls = []
  let mode = 'partial'
  const timings = []
  const venues = new lib.VenueAccess({
    onVenueStep: (...args) => timings.push(args),
    async json(site, path, signal, opts) {
      if (path.endsWith('/scene/list'))
        return ok(['甲', '乙', '丙', '丁'].map((name, i) => ({ sceneName: name + '馆羽毛球', uuid: 's' + i })))
      calls.push(path)
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setTimeout(resolve, path.includes('devKind') ? 1 : 15))
      active--
      if (mode !== 'partial' && path.includes('devKind')) return { errorCode: '1130002' }
      if (mode === 'verify' && path.includes('chooseByType')) throw new lib.ServiceVerification('需要验证')
      if (path.includes('/scene/detail')) return ok({ sceneUseType: 2 })
      if (path.endsWith('/current/page')) {
        if (opts.body.sceneUuid === 's1') throw Error('private')
        return ok({ total: 1, records: [state(opts.body.sceneUuid, date)] })
      }
      if (path.includes('lottery/scene')) return ok(false)
      return ok([])
    },
    async readSports() {
      assert.equal(active, 0)
      fallback++
      return { available: [], webOnly: true }
    },
  })
  const result = await venues.read(search(), signal())
  assert.equal(peak, 3)
  assert.deepEqual([...new Set(result.available.map((s) => s.sceneUuid))], ['s0', 's2', 's3'])
  assert.deepEqual(result.errors, ['乙馆羽毛球'])
  assert.ok(timings.some(([stage, outcome]) => stage === '体育接口' && outcome === '失败'))
  assert.doesNotMatch(JSON.stringify(timings), /private|羽毛球|s1/)
  mode = 'web'
  calls.length = 0
  await venues.read(search(), signal())
  assert.equal(calls.length, 3)
  assert.equal(fallback, 1)
  mode = 'verify'
  await assert.rejects(venues.read(search(), signal()), /需要验证/)
  assert.equal(fallback, 1)
  assert.equal(active, 0)
})

test('complete dated court reads do not block on cosmetic loading or reuse stale availability', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const page = await ctx.newPage()
  let reads = 0
  await ctx.route('**/*', (route) => {
    if (route.request().isNavigationRequest()) return route.fulfill({
      contentType: 'text/html;charset=utf-8',
      body: html([date], true),
    })
    const url = new URL(route.request().url())
    assert.ok(url.pathname.endsWith('/current/page'))
    reads++
    return route.fulfill({ json: ok({ total: 1, records: [state('one', date, reads === 1)] }) })
  })
  await page.goto(lib.sites.sport)
  const read = () => lib.sportsPage(page, search('甲馆羽毛球'), AbortSignal.timeout(5000))
  assert.ok((await read()).available.some((item) => !item.blocked))
  assert.ok(await page.locator('.main-filter-left-li-tabs-loading').isVisible())
  assert.ok((await read()).available.every((item) => item.blocked))
  assert.equal(reads, 2)
})

test('ordinary, swimming and lottery API paths filter dates, deduplicate and report partial failures', async () => {
  const calls = []
  const r = new lib.Reservations({
    async json(site, path, s, opts) {
      calls.push(path)
      assert.equal(site, 'sport')
      if (path.endsWith('/scene/list'))
        return ok([
          { uuid: 'q', sceneName: '甲馆网球' },
          { uuid: 'swim', sceneName: '甲馆游泳' },
          { uuid: 'closed', sceneName: '甲馆乒乓球' },
        ])
      if (path.includes('uuid=closed')) return { code: 1 }
      if (path.includes('/scene/detail')) return ok({ sceneUseType: 1 })
      if (path.endsWith('/reserve/current/page')) {
        assert.equal(opts.body.reserveDate, date)
        return ok({ records: [state('q', date), state('q', date), state('q', lib.beijing())] })
      }
      if (path.endsWith('/cross/detail'))
        return ok({ groupReserveVos: [{ ...period(date), currentDate: date }] })
      if (path.includes('/lottery/scene')) return ok(false)
      return ok([])
    },
  })
  const result = await r.query(search('甲馆'), signal())
  assert.deepEqual(
    result.options.map((o) => o.row.title),
    ['甲馆网球', '甲馆游泳'],
  )
  assert.match(result.message, /甲馆乒乓球.*不完整/)
  assert.ok(calls.every((url) => !/cancelReserve|plan\/instance/.test(url)))
})
test('group sessions require the same venue and day on both transports', () => {
  const open = {
    currentDate: date,
    sceneUuid: 'pool',
    reserveStatus: { reserveStatus: 'Y' },
    openRule: { openTime: [{ startTime: '10:00', endTime: '11:00' }] },
  }
  assert.equal(lib.groupSessions([open], date, 'pool', '泳池')[0].beginTime, '10:00')
  assert.throws(() => lib.groupSessions([open], date, 'another', '泳池'), /场馆/)
  assert.throws(() => lib.groupSessions([open], lib.beijing(2), 'pool', '泳池'), /日期/)
  assert.deepEqual(
    lib.groupSessions([{ ...open, reserveStatus: { reserveStatus: 'N' } }], date, 'pool', '泳池'),
    [],
  )
})

test('sports orders read nested Beijing intervals without coercing objects or leaking unknown fields', () => {
  const request = { area: 'sport', action: 'mine' }
  const detail = (resvTime, webOnly = false, valid = true) => {
    const row = { resvUuid: 'order', sceneName: '乒乓球馆', resvTime }
    const order = lib.project(request, webOnly ? { webOnly, orders: [row] } : [row]).options[0].row
    assert.deepEqual(order.actions, webOnly || !valid ? [] : ['cancel'])
    return order.detail
  }
  const startTime = '2026-12-15 09:00:00'
  const range = { startTime, endTime: '2026-12-15 10:30:00', rangeName: 'private' }
  assert.equal(detail(range), '2026-12-15 09:00 – 10:30')
  assert.equal(detail(range, true), '2026-12-15 09:00 – 10:30')
  assert.equal(detail({ startTime, endTime: '2026-12-16 08:00:00' }), '2026-12-15 09:00 – 2026-12-16 08:00')
  assert.equal(detail('明天 09:00'), '明天 09:00')
  for (const invalid of [
    null,
    {},
    [range],
    '[object Object]',
    '2026-12-15\u202e10:00',
    { startTime },
    { startTime, endTime: startTime },
    { ...range, startTime: '2026-02-30 09:00:00' },
    { ...range, endTime: '2026-12-15 08:00:00' },
  ])
    assert.equal(detail(invalid, false, false), '预约时间待核对')
})

test('sports projection validates repeated fields and refuses ambiguous online sessions', () => {
  const date = lib.beijing(1)
  const query = { area: 'sport', action: 'search', date }
  const slot = {
    date,
    beginTime: '09:00:00',
    endTime: '10:00:00',
    sceneName: '甲馆',
    sceneUuid: 'venue',
    court: '乒1',
    sessionId: 'a',
    siteId: 'table',
  }
  const project = (...available) => lib.project(query, { available })
  assert.equal(project(slot, { ...slot }).options.length, 1)
  const blocked = { ...slot, blocked: true }
  for (const rows of [
    [slot, blocked],
    [blocked, slot],
    [slot, blocked, slot],
  ]) {
    const conflict = project(...rows)
    assert.equal(conflict.options.length, 0)
    assert.deepEqual(conflict.incompleteSources, ['体育场馆'])
    assert.match(conflict.message, /可订状态冲突/)
    assert.doesNotMatch(conflict.message, /暂无可预约/)
    const other = project(...rows, { ...slot, mode: '散客', sessionId: 'another' })
    assert.deepEqual(
      other.options.map((o) => o.row.mode),
      ['散客'],
    )
  }
  assert.equal(project(blocked, blocked).incompleteSources, undefined)
  assert.throws(() => project(slot, { ...slot, sessionId: 'b' }), /多条场次/)
  assert.throws(() => project(slot, { ...slot, siteId: 'table2' }), /同名场地/)
  for (const invalid of [
    null,
    [],
    Object.create(slot),
    { ...slot, court: '乒\u00001' },
    { ...slot, endTime: '08:77' },
    { ...slot, sessionId: 'bad/id' },
  ])
    assert.throws(() => project(slot, invalid))
  assert.equal(project(slot, { ...slot, court: '乒2', siteId: 'other', sessionId: 'b' }).options.length, 2)
})
