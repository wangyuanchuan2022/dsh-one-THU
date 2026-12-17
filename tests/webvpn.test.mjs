import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'

// Encrypted host segments produced by the school's WebVPN gateway:
// 777264... is the fixed prefix, followed by the AES-128-CFB encrypted host.
const infoWrap =
  'https://webvpn.tsinghua.edu.cn/https/77726476706e69737468656265737421f9f9479369247b59700f81b9991b2631506205de/f/info/gxfw_fg/common/index'
const infoApiWrap =
  'https://webvpn.tsinghua.edu.cn/https/77726476706e69737468656265737421f9f9479369247b59700f81b9991b2631506205de/b/info/gxfw_fg/common/deadline/list'
const idWrap =
  'https://webvpn.tsinghua.edu.cn/https/77726476706e69737468656265737421f9f30f8834396657761d88e29d51367bcfe7/do/off/ui/auth/login/checkSingle'

test('WebVPN wrapper URLs recover the original campus origin and path', () => {
  const info = lib.logicalUrl(new URL(infoWrap))
  assert.equal(info.origin, 'https://info.tsinghua.edu.cn')
  assert.equal(info.pathname, '/f/info/gxfw_fg/common/index')
  const id = lib.logicalUrl(new URL(idWrap))
  assert.equal(id.origin, 'https://id.tsinghua.edu.cn')
  assert.equal(id.pathname, '/do/off/ui/auth/login/checkSingle')
  const direct = 'https://info.tsinghua.edu.cn/f/info/gxfw_fg/common/index?x=1#y'
  assert.equal(lib.logicalUrl(new URL(direct)).href, direct)
  assert.equal(lib.logicalUrl(new URL('https://webvpn.tsinghua.edu.cn/login')).href, 'https://webvpn.tsinghua.edu.cn/login')
  assert.equal(lib.logicalUrl(new URL('https://webvpn.tsinghua.edu.cn/https/nothex/x')).href, 'https://webvpn.tsinghua.edu.cn/https/nothex/x')
})

test('only the HTTPS WebVPN gateway can wrap a campus URL', () => {
  for (const url of [
    infoWrap.replace('https:', 'http:'),
    infoWrap.replace('.cn/', '.cn:8443/'),
    infoWrap.replace('https://', 'https://user@'),
    infoWrap.replace('.cn/', '.cn.invalid/'),
  ]) assert.equal(lib.logicalUrl(new URL(url)).href, url)
})

test('a WebVPN service root covers its API but excludes other tunnels on the same gateway', () => {
  const origin = 'https://info.tsinghua.edu.cn'
  const root = lib.serviceRoot(new URL(infoWrap), origin)
  assert.ok(infoApiWrap.startsWith(root))
  assert.equal(idWrap.startsWith(root), false)
  assert.throws(() => lib.serviceRoot(new URL(idWrap), origin), /origin changed/)
  assert.equal(lib.serviceRoot(new URL(origin + '/index'), origin), origin + '/')
})

// Stand-in for the WebVPN client script: exposes the unwrapped location and
// rewrites logical site requests to the wrapped path, as the school page does.
const wrapperScript = `<script>
window.vpn_get_obj = function (win, kind, one) {
  if (kind !== 'location') return null
  return { origin: 'https://info.tsinghua.edu.cn', hostname: 'info.tsinghua.edu.cn',
    pathname: '/f/info/gxfw_fg/common/index', href: 'https://info.tsinghua.edu.cn/f/info/gxfw_fg/common/index',
    protocol: 'https:', search: '', hash: '' }
}
const wrapped = (u) => typeof u === 'string' && u.startsWith('https://info.tsinghua.edu.cn/')
  ? '${infoWrap.split('/f/info')[0]}' + u.slice('https://info.tsinghua.edu.cn'.length)
  : u
const realFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  if (typeof input === 'string') input = wrapped(input)
  else if (input instanceof URL) input = wrapped(input.href)
  return realFetch(input, init)
}
</script>`

test('a WebVPN-wrapped authenticated INFO page is recognized as connected', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const portal = new lib.Portal({ queryTimeoutMs: 5000, browser: 'chrome' })
  portal.browser = browser
  portal.context = ctx
  const s = AbortSignal.timeout(15000)
  let authenticated = false
  let apiCalls = 0
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'webvpn.tsinghua.edu.cn') return route.abort()
    if (url.pathname.endsWith('/b/info/gxfw_fg/common/deadline/list')) {
      apiCalls++
      assert.equal(url.searchParams.get('_csrf'), 'local-test-field')
      return route.fulfill({ json: { object: { dataList: [] } } })
    }
    if (url.pathname.startsWith('/https/') || url.pathname.startsWith('/http/'))
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body:
          wrapperScript +
          (authenticated
            ? '<div id="logout">退出</div><script>document.cookie="XSRF-TOKEN=local-test-field;path=/"</script>'
            : '<a>登录</a>'),
      })
    return route.abort()
  })
  const home = await ctx.newPage()
  await home.goto(infoWrap)
  portal.tabs.set('home', Promise.resolve(home))
  assert.equal((await portal.status(s)).connected, false)
  authenticated = true
  await home.reload()
  const status = await portal.status(s)
  assert.equal(status.connected, true)
  assert.match(status.message, /门户已连接/)
  const data = await portal.json('home', '/b/info/gxfw_fg/common/deadline/list', s, { csrf: true })
  assert.deepEqual(data.object.dataList, [])
  assert.equal(apiCalls, 1)
})

test('page-provided WebVPN metadata cannot change which portal is authenticated', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const portal = new lib.Portal({ queryTimeoutMs: 5000, browser: 'chrome' })
  portal.browser = browser
  portal.context = ctx
  const home = await ctx.newPage()
  portal.tabs.set('home', Promise.resolve(home))
  const signal = AbortSignal.timeout(15000)
  await ctx.route('**/*', (route) => route.fulfill({
    contentType: 'text/html;charset=utf-8',
    body: wrapperScript + '<div id="logout">退出</div>',
  }))
  for (const url of [
    'https://example.invalid/',
    'https://webvpn.tsinghua.edu.cn/login',
    idWrap,
    infoWrap.replace('https:', 'http:'),
    infoWrap.replace('.cn/', '.cn:8443/'),
  ]) {
    await home.goto(url)
    // Chrome may upgrade the HTTP case to HTTPS before our offline route runs.
    const upgraded = url.startsWith('http:') && home.url() === infoWrap
    assert.equal((await portal.status(signal)).connected, upgraded, home.url())
  }
  await home.goto(infoWrap)
  assert.equal((await portal.status(signal)).connected, true)
  await home.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { type: 'password' })))
  assert.equal((await portal.status(signal)).connected, false)
  await home.goto('https://info.tsinghua.edu.cn/')
  await home.evaluate(() => { window.vpn_get_obj = () => ({ origin: 'https://example.invalid', pathname: '/' }) })
  assert.equal((await portal.status(signal)).connected, true)

  // Only the direct ID form may enter the credential flow.
  const form = '/do/off/ui/auth/login/form/test'
  for (const url of [idWrap.replace('/do/off/ui/auth/login/checkSingle', form), 'https://id.tsinghua.edu.cn' + form]) {
    await home.goto(url)
    await home.setContent('<form><input id="i_user" type="text"><input id="i_pass" type="password"><a class="btn btn-primary">登录</a></form>')
    assert.equal(await home.locator('#i_user').evaluate(lib.nativeLogin, 'suggest'), url.startsWith('https://id.'))
  }
})

test('a wrapped application menu still yields the portal entries', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const portal = new lib.Portal({ queryTimeoutMs: 5000, browser: 'chrome' })
  portal.browser = browser
  portal.context = ctx
  const s = AbortSignal.timeout(15000)
  const gateway = infoWrap.split('/f/info')[0]
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url())
    // The real gateway rewrites direct campus navigations into wrapped URLs.
    if (url.hostname === 'info.tsinghua.edu.cn')
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: '<script>location.replace(' + JSON.stringify(gateway + url.pathname + url.search) + ')</script>',
      })
    if (url.hostname !== 'webvpn.tsinghua.edu.cn') return route.abort()
    if (url.pathname.startsWith('/https/'))
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body:
          wrapperScript +
          '<div id="logout">退出</div>' +
          '<ul class="nav-tabs"><li><a href="https://info.tsinghua.edu.cn/f/info/portal_fg/student/yyfwxxindex">应用导航</a></li></ul>' +
          '<li class="alllist"><dt class="title"><span>学习</span></dt><dd><a href="javascript:void(0)" onclick="location.href=\'/study\'"><span>示例入口</span></a></dd></li>',
      })
    return route.abort()
  })
  const home = await ctx.newPage()
  await home.goto(infoWrap)
  portal.tabs.set('home', Promise.resolve(home))
  const { services } = await portal.directory(s)
  assert.deepEqual(services, [{ category: '学习', name: '示例入口' }])
})
