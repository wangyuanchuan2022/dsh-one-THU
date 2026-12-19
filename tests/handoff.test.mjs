import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

test('portal welcome, dashboard, school handoff and additional verification are distinct states', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const portal = new lib.Portal({ queryTimeoutMs: 10000, browser: 'chrome' })
  portal.browser = browser
  portal.context = ctx
  const s = AbortSignal.timeout(25000)
  const home = await ctx.newPage()
  let verified = false
  let relogin = false
  let reads = 0
  let ojAllowed = false
  let handoffs = 0
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
    if (url.hostname === 'info.tsinghua.edu.cn') {
      if (url.pathname.startsWith('/b/')) {
        assert.equal(url.searchParams.get('_csrf'), 'local-test-field')
        reads++
        if (url.pathname.endsWith('/template/detail')) {
          assert.equal(route.request().method(), 'GET')
          assert.equal(url.searchParams.get('xxid'), 'article-1')
          assert.equal(url.searchParams.get('preview'), '')
          return route.fulfill({ json: { object: { xxDto: {
            bt: '示例标题', nr: null, nr_show: '<p>周三报名</p><a href="/?token=local-test-field">请查阅</a>',
          } } } })
        }
        return route.fulfill({ json: { object: { dataList: [{ bt: '示例标题', xxid: 'article-1' }] } } })
      }
      return html(
        verified
          ? '<a>退出</a><script>document.cookie="XSRF-TOKEN=local-test-field;path=/"</script>'
          : '<a>登录</a>',
      )
    }
    if (url.hostname === 'learn.tsinghua.edu.cn') {
      if (url.pathname === '/')
        return html(
          '<input type="button" value="登 录" onclick="location.assign(\'/f/wlxt/index/course/student/\')">',
        )
      if (url.pathname.startsWith('/f/')) return html('<input name="_csrf" value="local">')
      return route.fulfill({
        json: url.pathname.endsWith('Semester')
          ? { result: '2026-2027-1' }
          : { resultList: [{ wlkcid: 'c1', kcm: '课程' }] },
      })
    }
    if (url.hostname === 'card.tsinghua.edu.cn') {
      if (url.pathname === '/') return html('<a href="/dashboard">登录</a>')
      if (url.pathname === '/dashboard') return html('<a>退出</a>')
      return html(
        '<body>卡余额<script>setTimeout(()=>document.body.innerText="卡余额 18.40元",140)</script></body>',
      )
    }
    if (url.hostname === 'usereg.tsinghua.edu.cn') {
      if (!relogin) return html('<input type="password">')
      return html(
        '<section id="w1-container">private</section><section id="w3-container"><table><tr><td data-col-seq="7">正常</td></tr></table></section>',
      )
    }
    if (url.hostname === 'pro.yuketang.cn') {
      if (url.pathname === '/') return html('扫码登录')
      return route.fulfill({ status: 401, body: '' })
    }
    if (url.hostname === 'ai.tuoj.thusaac.com') {
      if (url.pathname === '/api/user/oauth/info') {
        const origin = ojAllowed ? 'https://id.tsinghua.edu.cn' : 'https://example.org'
        return route.fulfill({
          json: { tsinghua: { enable: true, url: origin + '/do/off/ui/auth/login/form/test' } },
        })
      }
      if (url.pathname === '/api/course/list') return route.fulfill({ json: { courses: [] } })
      return html('OJ')
    }
    if (url.hostname === 'id.tsinghua.edu.cn') {
      handoffs++
      // An HTML handoff lets the offline router intercept the new navigation too.
      return html(
        '<script>setTimeout(()=>location.replace("https://ai.tuoj.thusaac.com/dashboard"),60)</script>',
      )
    }
    return route.abort()
  })
  await home.goto('https://info.tsinghua.edu.cn/f/info/gxfw_fg/common/index')
  portal.tabs.set('home', Promise.resolve(home))
  const campus = new lib.Campus(lib.schoolReader(portal))
  const visit = (topic) => campus.query({ topic }, s)
  assert.equal((await portal.status(s)).connected, false)
  await assert.rejects(visit('courses'), /校园登录/)
  verified = true
  await home.reload()
  assert.equal((await portal.status(s)).connected, true)
  const news = await visit('news')
  assert.equal(reads, 1)
  assert.doesNotMatch(JSON.stringify(news), /local-test-field/)
  const article = await campus.query({ topic: 'news', newsId: news.entries[0].newsId }, s)
  assert.equal(reads, 2)
  assert.equal(article.entries[0].body, '周三报名\n请查阅')
  assert.doesNotMatch(JSON.stringify(article), /local-test-field|article-1/)
  assert.equal((await visit('courses')).entries.length, 1)
  assert.equal((await visit('card')).balance, 18.4)
  await assert.rejects(visit('rain'), /扫码/)
  await assert.rejects(visit('network'), /验证码/)
  const net = await portal.tabs.get('network')
  relogin = true
  await net.reload()
  assert.equal((await visit('network')).entries.length, 1)
  assert.doesNotMatch(await portal.network(s), /private/)
  await assert.rejects(visit('oj'), /清华统一认证入口/)
  assert.equal(handoffs, 0)
  await (await portal.tabs.get('oj')).close()
  ojAllowed = true
  assert.equal((await visit('oj')).entries.length, 0)
  assert.equal(handoffs, 1)
  assert.equal((await portal.status(s)).connected, true)
})

test('room type failure is visible without erasing successful types', async () => {
  let broken = false
  const site = {
    async json(_, path) {
      if (path.endsWith('/roomMenu'))
        return {
          code: 0,
          data: [
            { kindId: 1, kindName: 'A' },
            { kindId: 2, kindName: 'B' },
          ],
        }
      if (path.includes('kindIds=1') || broken) return { code: 1 }
      return {
        code: 0,
        data: [{ devId: 12, devName: 'B01', minUser: 1, maxUser: 2, openStart: '08:00', openEnd: '20:00' }],
      }
    },
  }
  const q = { area: 'space', action: 'search', date: lib.beijing(1) }
  const r = new lib.Reservations(site)
  const s = new AbortController().signal
  const result = await r.query(q, s)
  assert.equal(result.options.length, 1)
  assert.match(result.message, /1 类房间/)
  broken = true
  await assert.rejects(r.query(q, s), /没有房间类型/)
})
test('visible sports slots are accepted only for the requested scene and day', () => {
  const item = {
    beginDate: 20261215,
    beginTime: '08:00',
    endTime: '09:00',
    reserveStatus: { reserveStatus: 'Y' },
  }
  const sessions = [
    { sceneUuid: 'one', sessionVo: [item, { ...item, reserveStatus: { reserveStatus: 'N' } }] },
  ]
  const read = (date, id) => lib.availableSessions(sessions, date, id, '羽毛球')
  assert.equal(read('2026-12-15', 'one').length, 1)
  assert.throws(() => read('2026-12-16', 'one'))
  assert.throws(() => read('2026-12-15', 'two'))
})

test('seat sessions renew once on explicit expiry and never on a generic failure', async () => {
  for (const [msg, success, expected] of [
    ['登录超时', true, 1],
    ['登录已过期', false, 1],
    ['未开放', false, 0],
  ]) {
    let renewals = 0,
      reads = 0
    const r = new lib.Reservations({
      async json(site, path, signal, options) {
        assert.equal(site, 'seat')
        assert.equal(options, undefined)
        assert.match(path, /^\/api\.php\/v3areas\//)
        if (++reads === 2 && success) return { status: 1, data: { list: { childArea: [] } } }
        return { status: 0, msg }
      },
      async reconnectSeat() {
        renewals++
      },
    })
    const read = r.query({ area: 'seat', action: 'search', date: lib.beijing() }, AbortSignal.timeout(1500))
    if (success) assert.equal((await read).options.length, 0)
    else await assert.rejects(read, /图书馆/)
    assert.equal(renewals, expected)
    assert.equal(reads, 1 + expected)
  }
})

test('sports page reads the scene list without choosing a slot or providing cancellation', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const page = await ctx.newPage()
  const date = lib.beijing(1) // Keep request and fixture on the same day across midnight.
  const paths = []
  await ctx.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/venue/')
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body:
          '<button onclick="menu.hidden=false">场地预约</button><div id="menu" class="list" hidden>' +
          '<div class="text" onmouseenter="detail.hidden=false">羽毛球</div>' +
          '<div class="text" id="detail" hidden onclick="location.hash=\'#/reserveList?uuid=one\';fetch(\'/venue/site/api/reserve/current/page\')">气膜馆羽毛球</div></div>' +
          '<button onclick="fetch(\'/venue/site/api/reserve/reserveRecord\')">个人中心</button>',
      })
    paths.push(path)
    if (path.endsWith('/current/page'))
      return route.fulfill({
        json: {
          code: 0,
          data: [
            {
              sceneUuid: 'one',
              sessionVo: [
                {
                  beginDate: date,
                  beginTime: '08:00',
                  endTime: '09:00',
                  reserveStatus: { reserveStatus: 'Y' },
                },
              ],
            },
          ],
        },
      })
    if (path.endsWith('/reserveRecord'))
      return route.fulfill({
        json: { code: 0, data: { records: [{ resvUuid: 'test', sceneName: '气膜馆羽毛球' }] } },
      })
    return route.abort()
  })
  const reservations = new lib.Reservations({
    async json() {
      return { errorCode: 1130002 }
    },
    readSports(q, s) {
      return lib.sportsPage(page, q, s)
    },
  })
  const s = AbortSignal.timeout(15000)
  const query = await reservations.query(
    { area: 'sport', action: 'search', keyword: '羽毛球', date },
    s,
  )
  assert.deepEqual(
    query.options.map((o) => o.row.actions),
    [['sport']],
  )
  const orders = await reservations.query({ area: 'sport', action: 'mine' }, s)
  assert.deepEqual(orders.options[0].row.actions, [])
  assert.deepEqual(paths, ['/venue/site/api/reserve/current/page', '/venue/site/api/reserve/reserveRecord'])
})
