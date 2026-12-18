import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, access, mkdir, writeFile, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { chromium } from 'playwright'
import { lib } from './runtime.mjs'
import { pingpong } from './pingpong-fixture.mjs'

async function isolated(t) {
  const home = await mkdtemp(resolve('.smoke/profile-'))
  const original = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (original == null) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
  })
  return home
}
test('only a local opt-in persists a dedicated browser, normal shutdown keeps it and confirmed logout forgets it', async (t) => {
  const home = await isolated(t)
  const directory = join(home, 'plugins-data', 'one-thu', 'web', 'campus-browser')
  const launch = chromium.launchPersistentContext.bind(chromium)
  let starts = 0
  t.mock.method(chromium, 'launchPersistentContext', async (path, options) => {
    assert.equal(path, directory)
    const ctx = await launch(path, { ...options, headless: true, offline: true })
    t.after(async () => {
      await ctx.close().catch(() => {})
    })
    await ctx.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: '<script>if(localStorage.getItem("mock")==="verified") document.write(\'<a href="/logout">退出</a>\')</script>',
      }),
    )
    starts++
    return ctx
  })
  const s = AbortSignal.timeout(30000)
  const create = () => {
    const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 5000 })
    const board = new lib.Board(new lib.Courses(portal), new lib.Reservations(portal))
    let route
    lib.register(
      {
        tools: { register() {} },
        connection: {
          fetch: {
            register(r) {
              route = r
            },
          },
        },
        effect() {},
      },
      board,
    )
    const post = async (method, params) =>
      route.fetch(
        new Request('http://localhost' + route.path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-one-thu': 'panel' },
          body: JSON.stringify({ method, params }),
        }),
      )
    return { portal, board, post }
  }
  const a = create()
  assert.equal((await a.portal.status(s)).remembered, undefined)
  assert.equal((await a.post('warmup', {})).status, 200)
  assert.equal((await a.post('chooseAccount', { confirmed: true })).status, 400)
  assert.equal((await a.post('chooseAccount', {})).status, 400)
  assert.equal((await a.post('chooseAccount', { confirmed: true, extra: true })).status, 400)
  assert.equal((await a.post('warmup', { enabled: true })).status, 400)
  assert.equal((await a.post('autoLogin', { enabled: true, confirmed: true })).status, 400)
  assert.equal((await a.post('windowsLogin', { confirmed: true, enabled: true })).status, 400)
  assert.equal((await a.post('windowsLogin', { enabled: true })).status, 400)
  assert.equal((await a.post('windowsLogin', { confirmed: true, enabled: false, password: 'x' })).status, 400)
  for (const params of [
    {},
    { enabled: true },
    { confirmed: true, enabled: false },
    { confirmed: true, enabled: true, extra: true },
  ])
    assert.equal((await a.post('resumeLogin', params)).status, 400)
  assert.equal((await a.post('remember', {})).status, 400)
  assert.equal((await a.post('remember', { confirmed: true, autoLogin: 'false' })).status, 400)
  await assert.rejects(a.board.read({}, { area: 'course', action: 'login', remember: true }, s))
  assert.equal((await a.post('background', {})).status, 400)
  assert.equal((await a.post('background', { confirmed: true })).status, 400)
  assert.equal(starts, 0)
  assert.equal((await (await a.post('remember', { confirmed: true })).json()).remembered, true)
  assert.equal(starts, 1)
  assert.equal((await a.post('autoLogin', { enabled: true })).status, 400)
  assert.equal((await a.post('autoLogin', { confirmed: true, enabled: true, extra: 'ignored' })).status, 400)
  assert.equal((await (await a.post('autoLogin', { confirmed: true, enabled: true })).json()).autoLogin, true)
  assert.equal((await (await a.post('query', { area: 'course', action: 'status' })).json()).autoLogin, true)
  const resume = { confirmed: true, enabled: true }
  assert.equal((await a.post('resumeLogin', resume)).status, 400)
  await a.portal.profile.setLoginPending(true)
  const paused = await (await a.post('query', { area: 'course', action: 'status' })).json()
  assert.ok(paused.autoLogin && paused.loginPaused)
  const resumed = await (await a.post('resumeLogin', resume)).json()
  assert.ok(resumed.autoLogin && !resumed.loginPaused)
  assert.equal(
    (await (await a.post('autoLogin', { confirmed: true, enabled: false })).json()).autoLogin,
    false,
  )
  const first = await a.portal.tabs.get('home')
  await first.evaluate(() => localStorage.setItem('mock', 'verified'))
  const b = create()
  await assert.rejects(b.portal.login(s), /正在使用/)
  await assert.rejects(b.portal.logout(), /正在使用/)
  await a.board.close()
  assert.equal((await b.portal.status(s)).remembered, true)
  assert.equal(await b.portal.autoLoginEnabled(), false)
  assert.equal((await (await b.post('warmup', {})).json()).opened, undefined)
  assert.equal(starts, 1)
  assert.equal((await b.portal.login(s)).background, true)
  assert.equal(starts, 2)
  assert.equal((await b.portal.status(s)).connected, true)
  assert.equal((await b.post('close', { confirmed: false })).status, 400)
  assert.equal((await b.portal.status(s)).connected, true)
  assert.equal((await b.post('close', { confirmed: true })).status, 200)
  await assert.rejects(access(directory))
  assert.equal((await b.portal.status(s)).remembered, undefined)
  const fresh = create()
  const optedOut = await fresh.post('remember', { confirmed: true, autoLogin: false })
  assert.equal((await optedOut.json()).autoLogin, false)
  await fresh.board.close()
  assert.equal(await b.portal.autoLoginEnabled(), false)
  await fresh.portal.logout()
})
test('an unrelated directory is never launched or removed as a managed profile', async (t) => {
  const home = await isolated(t)
  const directory = join(home, 'plugins-data', 'one-thu', 'web', 'campus-browser')
  await mkdir(directory, { recursive: true })
  const unrelated = join(directory, 'unrelated')
  await writeFile(unrelated, 'preserve')
  const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 5000 })
  await assert.rejects(portal.login(AbortSignal.timeout(5000), true), /安全访问/)
  await portal.logout()
  assert.equal(await readFile(unrelated, 'utf8'), 'preserve')
})

async function browserFixture(t, setup) {
  await isolated(t)
  const launch = chromium.launchPersistentContext.bind(chromium)
  const starts = []
  const portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 8000 })
  const s = AbortSignal.timeout(60000)
  t.after(() => portal.close())
  t.mock.method(chromium, 'launchPersistentContext', async (path, options) => {
    assert.equal(options.chromiumSandbox, true)
    starts.push(options.headless)
    const ctx = await launch(path, {
      ...options,
      offline: true,
      headless: process.env.ONE_THU_WINDOW_TEST === '1' ? options.headless : true,
    })
    if (setup) await setup(ctx)
    else
      await ctx.route('**/*', (route) => {
        const u = new URL(route.request().url())
        if (u.hostname === 'usereg.tsinghua.edu.cn' && u.pathname !== '/login')
          return route.fulfill({
            contentType: 'text/html',
            body: '<script>history.replaceState(null,"","/login")</script>',
          })
        const html =
          u.hostname === 'info.tsinghua.edu.cn'
            ? '<script>if(localStorage.mock==="yes" || document.cookie.includes("demo=verified")) document.write(\'<a href="/logout">退出</a>\')</script>'
            : '<body>test-service</body>'
        return route.fulfill({ contentType: 'text/html;charset=utf-8', body: html })
      })
    return ctx
  })
  return { portal, s, starts }
}

test('unloading a host with a headless window releases the lock before same-process reactivation', async (t) => {
  const { portal, starts, s } = await browserFixture(t)
  const lock = join(process.env.DSH_HOME, 'plugins-data/one-thu/web/browser.lock')
  function mount() {
    let route, dispose
    lib.apply({
      effect(setup) {
        dispose = setup()
      },
      connection: { fetch: { register: (api) => (route = api) } },
      tools: { register() {} },
    }, { browser: 'chrome' })
    return {
      dispose,
      post(method, params) {
        return route.fetch(new Request('http://localhost' + route.path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-one-thu': 'panel' },
          body: JSON.stringify({ method, params }),
        }))
      },
    }
  }

  // Seed the isolated profile, then mount two successive plugin activations.
  await portal.login(s, true)
  await (await portal.tabs.get('home')).evaluate(() => { localStorage.mock = 'yes' })
  await portal.close()
  const first = mount()
  const login = { area: 'course', action: 'login' }
  const restored = await (await first.post('query', login)).json()
  assert.equal(restored.background, true)
  assert.equal(await readFile(lock, 'utf8'), String(process.pid))
  await assert.rejects(portal.login(s), /当前 DSH 正在使用/)
  await assert.rejects(portal.logout(), /当前 DSH 正在使用/)
  assert.equal(await readFile(lock, 'utf8'), String(process.pid))

  await first.dispose()
  await assert.rejects(access(lock), { code: 'ENOENT' })
  // A late request from the retired panel cannot resurrect or erase a browser.
  assert.equal((await first.post('remember', { confirmed: true })).status, 400)
  assert.equal((await first.post('close', { confirmed: true })).status, 400)
  const next = mount()
  try {
    const resumed = await (await next.post('query', login)).json()
    assert.equal(resumed.connected, true)
    assert.equal(resumed.background, true)
    assert.deepEqual(starts, [false, true, true])
  } finally {
    await next.dispose()
  }
  await assert.rejects(access(lock), { code: 'ENOENT' })
  assert.equal((await portal.status(s)).remembered, true)
})

test('host unload waits for a confirmed logout and cannot race deletion', async (t) => {
  const { portal, s } = await browserFixture(t)
  await portal.login(s, true)
  const lock = join(process.env.DSH_HOME, 'plugins-data/one-thu/web/browser.lock')
  const logout = portal.logout()
  const unload = portal.close()
  await unload
  await assert.rejects(access(lock), { code: 'ENOENT' })
  assert.equal((await portal.status(s)).remembered, undefined)
  await logout
})

test('a live foreign owner stays protected, then an exited owner can be recovered', async (t) => {
  const { portal, s, starts } = await browserFixture(t)
  const web = join(process.env.DSH_HOME, 'plugins-data/one-thu/web')
  const lock = join(web, 'browser.lock')
  await mkdir(web, { recursive: true })
  const other = process.pid + 1
  await writeFile(lock, String(other))
  const kill = process.kill
  const probe = t.mock.method(process, 'kill', (pid, signal) => {
    if (pid === other && signal === 0) return true
    return kill(pid, signal)
  })
  await assert.rejects(portal.login(s, true), /其他 DSH/)
  assert.equal(await readFile(lock, 'utf8'), String(other))
  assert.deepEqual(starts, [])
  probe.mock.mockImplementationOnce(() => {
    throw Object.assign(new Error(), { code: 'ESRCH' })
  })
  await portal.login(s, true)
  probe.mock.restore()
  assert.equal(await readFile(lock, 'utf8'), String(process.pid))
  await portal.close()
  await assert.rejects(access(lock), { code: 'ENOENT' })
})

test('a directory visit restores the saved profile once, without a second sign-in or a headless round trip', async (t) => {
  const { portal, s, starts } = await browserFixture(t, async (ctx) => {
    await ctx.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body:
          new URL(route.request().url()).hostname === 'info.tsinghua.edu.cn'
            ? '<script>if(localStorage.mock==="yes")setTimeout(()=>document.body.innerHTML=\'<a href="/logout">退出</a>\',180)</script>'
            : '<p>school site</p>',
      }),
    )
  })
  await portal.login(s, true)
  const first = await portal.tabs.get('home')
  await first.evaluate(() => (localStorage.mock = 'yes'))
  await portal.close()
  assert.equal((await portal.status(s)).remembered, true)
  const result = await portal.directory(s, { category: '公共服务', name: '清华云盘' })
  assert.match(result.message, /已打开/)
  assert.deepEqual(starts, [false, false])
  assert.equal((await portal.status(s)).connected, true)
  await assert.rejects(portal.hide(s), /关闭另开的校园标签页/)
  const web = portal.context.pages().find((page) => page.url().startsWith('https://cloud.tsinghua.edu.cn/'))
  await web.close()
  assert.equal((await portal.hide(s)).background, true)
  await portal.directory(s, { category: '公共服务', name: '清华云盘' })
  assert.deepEqual(starts, [false, false, true, false])
  assert.equal((await portal.status(s)).connected, true)
})

test('mode switches carry only campus session cookies, protect interactive work and surface secondary sign-in', async (t) => {
  const { portal: p, s, starts } = await browserFixture(t)
  await assert.rejects(p.hide(s), /保留登录/)
  await p.login(s, true)
  await assert.rejects(p.hide(s), /统一认证/)
  const home = await p.tabs.get('home')
  await home.evaluate(() => {
    document.cookie = 'demo=verified; Secure; Path=/'
  })
  await home.reload()
  assert.equal((await p.status(s)).connected, true)
  const other = await p.context.newPage()
  await other.goto('https://unrelated.example.test/')
  await other.evaluate(() => {
    document.cookie = 'unrelated=ignore; Path=/'
  })
  await assert.rejects(p.hide(s), /标签页/)
  await other.close()
  const release = p.hold()
  await assert.rejects(p.hide(s), /操作进行中/)
  release()
  const hidden = await p.hide(s)
  assert.equal(hidden.connected, true)
  assert.equal(hidden.background, true)
  assert.equal(home.isClosed(), true)
  assert.deepEqual(starts, [false, true])
  assert.ok(!(await p.context.cookies()).some((c) => c.name === 'unrelated'))
  assert.ok(!JSON.stringify(hidden).includes('demo='))
  const peer = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 5000 })
  await assert.rejects(peer.login(s), /正在使用/)
  await assert.rejects(p.network(s), /校园窗口/)
  await p.login(s)
  assert.equal((await p.status(s)).connected, true)
  assert.match((await p.tabs.get('network')).url(), /usereg\.tsinghua\.edu\.cn\/login/)
  assert.deepEqual(starts, [false, true, false])
  await p.hide(s)
  await p.show('seat', '/web/seat3', s)
  assert.equal((await p.status(s)).background, undefined)
  assert.deepEqual(starts, [false, true, false, true, false])
  await assert.rejects(p.hide(s), /选座/)
  await p.logout()
  await assert.rejects(p.text('seat', '/test', s), /校园登录/)
  assert.equal(starts.length, 5)
})

test('cold queries share one headless launch, status stays passive, expired portal fails closed', async (t) => {
  const { portal: p, s, starts } = await browserFixture(t)
  await p.login(s, true)
  const home = await p.tabs.get('home')
  await home.evaluate(() => {
    localStorage.mock = 'yes'
  })
  await p.context.close()
  assert.equal((await p.status(s)).remembered, true)
  assert.deepEqual(starts, [false])
  const read = () => p.text('seat', '/test', s)
  const [a, b, warm] = await Promise.all([read(), read(), p.warmup(s)])
  assert.equal(warm.connected, true)
  assert.match(a, /test-service/)
  assert.equal(a, b)
  assert.equal((await p.status(s)).background, true)
  assert.deepEqual(starts, [false, true])
  await (await p.tabs.get('home')).evaluate(() => localStorage.removeItem('mock'))
  await p.close()
  await assert.rejects(read(), /后台未能确认/)
  assert.equal((await p.status(s)).connected, false)
  assert.deepEqual(starts, [false, true, true])
  await p.close()
  const prompt = await p.login(s)
  assert.ok(prompt.opened)
  assert.equal((await p.status(s)).connected, false)
  assert.equal((await p.status(s)).background, undefined)
  assert.deepEqual(starts, [false, true, true, true, false])
  await p.logout()
})

function mockNativeFill() {
  const query = document.querySelector.bind(document)
  document.querySelector = (selector) => query(selector.replace(':autofill', '[data-filled]'))
  const matches = Element.prototype.matches
  Element.prototype.matches = function (selector) {
    if (selector === ':autofill:enabled') return this.hasAttribute('data-filled')
    return matches.call(this, selector)
  }
}

test('saved login uses one native autofill action on the official portal only and disarms on failure', async (t) => {
  let success = true,
    attempts = 0
  const { portal, s, starts } = await browserFixture(t, async (ctx) => {
    // Only this offline fixture emulates the browser CSS state. No credentials are supplied.
    await ctx.addInitScript(mockNativeFill)
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.origin === 'https://info.tsinghua.edu.cn') {
        if (url.searchParams.has('verified')) return html('<a href="/logout">退出</a>')
        return html(
          '<script>setTimeout(()=>location.replace("https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/test"),100)</script>',
        )
      }
      if (url.pathname === '/check') {
        attempts++
        return route.fulfill({ json: { success } })
      }
      return html(`<form><input id="i_user" type="text" data-filled><input id="i_pass" type="password" data-filled>
        <a class="btn btn-primary" onclick="fetch('/check').then(r=>r.json()).then(r=>{if(r.success)location.href='https://info.tsinghua.edu.cn/?verified'})">登录</a></form>`)
    })
  })
  await portal.login(s, true)
  const form = await portal.tabs.get('home')
  await form.waitForURL((url) => url.hostname === 'id.tsinghua.edu.cn')
  await form.locator('#i_pass').waitFor()
  const user = form.locator('#i_user')
  assert.equal(await user.evaluate(lib.nativeLogin, 'ready'), true)
  await form.evaluate(() => document.querySelector('#i_pass').removeAttribute('data-filled'))
  assert.equal(await user.evaluate(lib.nativeLogin, 'submit'), false)
  await form.evaluate(() => {
    document.querySelector('#i_pass').setAttribute('data-filled', '')
    document.body.appendChild(document.createElement('input')).autocomplete = 'one-time-code'
  })
  assert.equal(await user.evaluate(lib.nativeLogin, 'submit'), false)
  await form.evaluate(() => {
    document.querySelector('input[autocomplete=one-time-code]').remove()
    document.querySelector('form').action = 'https://example.org/'
  })
  assert.equal(await user.evaluate(lib.nativeLogin, 'submit'), false)
  assert.equal(attempts, 0)
  assert.equal(await portal.autoLoginEnabled(), true)
  await portal.close()
  await portal.setAutoLogin(true)
  assert.equal(starts.length, 1)
  const warmed = await Promise.all([portal.warmup(s), portal.warmup(s)])
  assert.ok(warmed.every((result) => result.connected && result.background))
  assert.equal(await portal.autoLoginEnabled(), true)
  assert.equal(attempts, 1)
  await portal.close()
  success = false
  await portal.start(s, true, true)
  assert.equal((await portal.status(s)).connected, false)
  assert.equal(await portal.autoLoginEnabled(), false)
  assert.equal((await portal.status(s)).connected, false)
  assert.equal(attempts, 2)
  await portal.close()
  await portal.start(s, true, true)
  assert.equal((await portal.status(s)).connected, false)
  assert.equal(attempts, 2)
  await portal.logout()
  assert.equal(await portal.autoLoginEnabled(), false)
})

test('restored venue reads use the ready site client even while an image is pending', async (t) => {
  const image = Promise.withResolvers()
  const { portal, s, starts } = await browserFixture(t, (ctx) =>
    ctx.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/slow.png') {
        await image.promise
        return route.abort().catch(() => {})
      }
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.hostname === 'info.tsinghua.edu.cn') return html('<a href="/logout">退出</a>')
      if (!route.request().isNavigationRequest()) return route.abort()
      return html(`<a href="/logout">退出登录</a><div id="app"></div><img src="/slow.png">
      <script>
        window.calls = []
        setTimeout(() => {
          document.querySelector('#app').__vue__ = { $http: { request({method}) {
            window.calls.push(method)
            return {viaClient:true,loaded:document.readyState==='complete'}
          } } }
        }, 150)
      </script>`)
    }),
  )
  t.after(() => image.resolve())
  await portal.login(s, true)
  await portal.hide(s)
  try {
    for (const site of ['space', 'sport', 'sport']) {
      const data = await portal.json(site, '/test', AbortSignal.timeout(1800), { client: true })
      assert.deepEqual(data, { viaClient: true, loaded: false })
    }
    const sport = await portal.tabs.get('sport')
    const orders = await portal.json('sport', '/venue/site/api/reserve/reserveRecord', s, {
      client: true, body: { pageNum: 1, pageSize: 50 },
    })
    assert.deepEqual(orders, { viaClient: true, loaded: false })
    assert.deepEqual(await sport.evaluate(() => window.calls), ['GET', 'GET', 'POST'])
    const submission = portal.json('sport', '/test', s, { client: true, body: { test: true } })
    await sport.waitForTimeout(100)
    assert.deepEqual(await sport.evaluate(() => window.calls), ['GET', 'GET', 'POST'])
    image.resolve()
    assert.deepEqual(await submission, { viaClient: true, loaded: true })
    assert.deepEqual(await sport.evaluate(() => window.calls), ['GET', 'GET', 'POST', 'POST'])
    assert.deepEqual(starts, [false, true])
  } finally {
    image.resolve()
  }
})

test('alternate headers do not grant service access; a transient portal form still redirects in background', async (t) => {
  let reads = 0
  const { portal, s, starts } = await browserFixture(t, (ctx) =>
    ctx.route('**/*', (route) => {
      const url = new URL(route.request().url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.hostname === 'info.tsinghua.edu.cn') {
        if (starts.length === 2)
          return html(`<input type="password"><script>
        setTimeout(()=>document.body.innerHTML='<a href="/logout">退出</a>',150)
      </script>`)
        return html('<a href="/logout">退出</a>')
      }
      if (route.request().isNavigationRequest()) return html('<button aria-label="退出登录">退出</button>')
      reads++
      return route.fulfill({ status: 401, body: '' })
    }),
  )
  await portal.login(s, true)
  assert.ok((await portal.hide(s)).connected)
  await assert.rejects(portal.json('room', '/test', AbortSignal.timeout(1800)), lib.ServiceVerification)
  assert.equal(reads, 1)
  assert.deepEqual(starts, [false, true])
})

test('closing the last temporary tab allows a fresh opt-in without transferring temporary data', async (t) => {
  const { portal: p, s, starts } = await browserFixture(t)
  const launch = chromium.launch.bind(chromium)
  t.mock.method(chromium, 'launch', async (opts) => {
    assert.equal(opts.chromiumSandbox, true)
    const b = await launch({
      ...opts,
      headless: process.env.ONE_THU_WINDOW_TEST === '1' ? opts.headless : true,
    })
    t.after(() => b.close().catch(() => {}))
    const create = b.newContext.bind(b)
    t.mock.method(b, 'newContext', async (settings) => {
      const ctx = await create({ ...settings, offline: true })
      await ctx.route('**/*', (r) =>
        r.fulfill({ contentType: 'text/html', body: '<a href="/logout">退出</a>' }),
      )
      return ctx
    })
    return b
  })
  let resets = 0
  p.onReset = () => {
    resets++
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    await p.login(s)
    const old = p.browser
    const page = await p.tabs.get('home')
    await page.evaluate(() => {
      localStorage.mock = 'yes'
      document.cookie = 'demo=verified; Secure; Path=/'
    })
    await assert.rejects(p.login(s, true), /临时窗口/)
    const before = resets
    const extra = await p.context.newPage()
    await extra.close()
    assert.equal(p.active, true)
    assert.equal(resets, before)
    await page.close()
    assert.equal(p.active, false)
    const auth = await p.login(s, true)
    assert.ok(auth.remembered)
    assert.equal(old.isConnected(), false)
    assert.equal(resets, before + 1)
    assert.equal((await p.status(s)).connected, false)
    await p.logout()
  }
  assert.deepEqual(starts, [false, false])
})

async function externalFixture(t, restartWithAccount = false) {
  let savedName = false,
    loginClicks = 0
  let expired = false,
    learnLogin = false,
    reads = 0
  let rainError = { errcode: 401000, data: { list: [] } },
    ojError = 401,
    dorm = 'password',
    redirectOJ = false,
    ojReads = 0,
    sso = 0
  const fixture = await browserFixture(t, (ctx) =>
    ctx.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.hostname === 'info.tsinghua.edu.cn') {
        if (url.pathname === '/b/yyfw/vyyfwxx/info/portal_fg/common/onlineAppRedirect')
          return route.fulfill({ json: { object: { roamingurl: lib.sites.academic } } })
        if (url.pathname === '/before-body.js') {
          await new Promise((resolve) => setTimeout(resolve, 320))
          return route.fulfill({ contentType: 'application/javascript', body: 'void 0' })
        }
        if (url.pathname !== '/f/info/gxfw_fg/common/index') return html('<a>登录</a>')
        if (url.searchParams.has('submitted')) {
          loginClicks++
          if (url.searchParams.get('submitted') === 'ok') {
            savedName = false
            // After SSO the portal origin is already visible while its body is still absent.
            return html(
              '<html><head><script src="/before-body.js"></script></head><body><a>退出</a><input name="_csrf" value="test"></body></html>',
            )
          }
        }
        if (savedName)
          return html(
            '<script>location.replace("https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/remembered")</script>',
          )
        if (expired) return html('<input type="password">')
        return html('<a>退出</a><input name="_csrf" value="test">')
      }
      if (url.hostname === 'zhjw.cic.tsinghua.edu.cn') {
        if (req.isNavigationRequest()) return html('教务')
        const start = url.searchParams.get('p_start_date')
        assert.match(start, /^\d{8}$/)
        const rows = [{ kcm: 'calculus', nq: start, kssj: '08:00' }]
        return route.fulfill({ body: 'm(' + JSON.stringify(rows) + ')' })
      }
      if (url.hostname === 'learn.tsinghua.edu.cn') {
        if (learnLogin)
          return html(
            `<input type="button" value="登 录" onclick="location.assign('https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/learn')">`,
          )
        if (req.isNavigationRequest()) return html('<input name="_csrf" value="test">')
        return route.fulfill({
          json: url.pathname.endsWith('Semester') ? { result: '2026-2027-1' } : { resultList: [] },
        })
      }
      if (url.hostname === 'pro.yuketang.cn') {
        if (req.isNavigationRequest()) return html('雨课堂扫码登录')
        reads++
        if (rainError === 'reload') {
          rainError = null
          await req
            .frame()
            .page()
            .goto('https://pro.yuketang.cn/courses', { waitUntil: 'domcontentloaded' })
            .catch(() => {})
          return route.abort().catch(() => {})
        }
        if (rainError === 'redirect')
          return route.fulfill({ status: 302, headers: { location: 'https://example.org/not-followed' } })
        if (typeof rainError === 'string') return html(rainError)
        return route.fulfill({ json: rainError ?? { data: { list: [] } } })
      }
      if (url.hostname === 'ai.tuoj.thusaac.com') {
        if (req.isNavigationRequest()) {
          if (url.pathname === '/success') ojError = 200
          return html('OJ')
        }
        if (url.pathname === '/api/user/oauth/info') {
          sso++
          return route.fulfill({
            json: {
              tsinghua: { enable: true, url: 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/oj' },
            },
          })
        }
        if (url.pathname === '/api/course/list') {
          ojReads++
          if (ojError === 'json') return route.fulfill({ json: { code: 401 } })
          if (ojError === 'html') return html('<html>请登录</html>')
          return route.fulfill({ status: ojError, json: ojError === 200 ? { courses: [] } : {} })
        }
      }
      if (url.hostname === 'myhome.tsinghua.edu.cn') {
        if (req.isNavigationRequest()) return html('宿舍服务')
        if (dorm === 'redirect')
          return route.fulfill({ status: 302, headers: { location: 'https://example.org/never' } })
        if (dorm === 'error') return route.fulfill({ status: 503, body: '' })
        return html('<span id="DetailCtrl1_lblele">42.5</span>')
      }
      if (url.hostname === 'id.tsinghua.edu.cn') {
        if (url.pathname.endsWith('/remembered'))
          return html(`<form>
          <input type="text" id="i_user" value="previous-id">
          <input type="password" id="i_pass">
          <a class="btn btn-primary">登录</a></form>
          <script>
            document.querySelector('a').onclick=()=>{
              const correct=i_user.value==='configured-user' && i_pass.value==='test-only-secret'
              location.replace('https://info.tsinghua.edu.cn/f/info/gxfw_fg/common/index?submitted='+(correct?'ok':'bad'))
            }
          </script>`)
        if (dorm === 'authorized' && url.pathname.endsWith('/1'))
          return html(
            '<input type="password"><script>setTimeout(()=>location.replace("https://myhome.tsinghua.edu.cn/"),120)</script>',
          )
        if (redirectOJ && url.pathname.endsWith('/oj'))
          return html(
            '<input type="password"><script>setTimeout(()=>location.replace("https://ai.tuoj.thusaac.com/success"),120)</script>',
          )
        return html('<input type="password">')
      }
      return route.abort()
    }),
  )
  const { portal: original, s } = fixture
  await original.login(s, true)
  await original.hide(s)
  if (restartWithAccount) {
    await original.setAutoLogin(true, 'windows')
    await original.close()
    savedName = true
    fixture.portal = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 8000 })
    t.after(() => fixture.portal.close())
  }
  const p = fixture.portal
  const board = new lib.Board(new lib.Courses(p), new lib.Reservations(p))
  const campus = new lib.Campus(lib.schoolReader(p))
  p.onReset = () => {
    board.invalidate()
    campus.invalidate()
  }
  const tools = {}
  let panel
  lib.register(
    {
      effect() {},
      tools: {
        register(tool) {
          tools[tool.name] = tool
        },
      },
      connection: {
        fetch: {
          register(route) {
            panel = route
          },
        },
      },
    },
    board,
    campus,
  )
  const visit = (topic, extra = {}) =>
    tools.one_thu_campus.execute({ topic, ...extra }, { agent: {}, signal: s }).then(JSON.parse)
  const post = async (topic, extra = {}) =>
    panel.fetch(
      new Request('http://localhost' + panel.path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-one-thu': 'panel' },
        body: JSON.stringify({ method: 'campus', params: { topic, ...extra } }),
      }),
    )
  return {
    ...fixture,
    visit,
    post,
    loginClicks: () => loginClicks,
    history: async () =>
      (
        await (
          await panel.fetch(
            new Request('http://localhost' + panel.path, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-one-thu': 'panel' },
              body: JSON.stringify({ method: 'diagnostics', params: {} }),
            }),
          )
        ).json()
      ).history,
    askLearn: () => {
      learnLogin = true
    },
    rainReads: () => reads,
    expire: () => {
      expired = true
    },
    setDorm: (v) => {
      dorm = v
    },
    setRain: (v) => {
      rainError = v
    },
    setOJ: (v) => {
      ojError = v
    },
    sso: () => sso,
    autoOJ: () => {
      redirectOJ = true
    },
    ojReads: () => ojReads,
  }
}

test('protected INFO dashboard survives background, dual-source agenda and a visible handoff', async (t) => {
  const { portal: p, s, starts, post, setRain, setOJ, visit, sso } = await externalFixture(t)
  const args = { date: '2026-12-15', rain: true, oj: true }
  assert.ok((await p.status(s)).connected)
  const pending = await post('agenda', args)
  assert.equal(pending.status, 200)
  const partial = await pending.json()
  assert.equal(partial.entries[0].title, 'calculus')
  assert.match(partial.notes.join(' '), /雨课堂.*扫码/)
  assert.match(partial.notes.join(' '), /OJ.*验证/)
  assert.equal((await p.status(s)).connected, true)
  assert.equal((await p.tabs.get('rain')).url(), lib.sites.rain)
  const oj = await p.tabs.get('oj')
  await oj.goto(lib.sites.oj)
  setRain(null)
  setOJ(200)
  assert.ok((await p.hide(s)).connected)
  const result = await visit('agenda', args)
  assert.equal(result.entries[0].title, 'calculus')
  assert.doesNotMatch(result.notes.join(' '), /未完整加载|扫码|验证/)
  assert.equal(sso(), 1)
  assert.deepEqual(starts, [false, true, false, true])
  await p.close()
  assert.equal((await visit('agenda', args)).entries[0].title, 'calculus')
  assert.ok((await p.status(s)).background)
  assert.equal(sso(), 1)
})

test('background agenda surfaces Learn SSO, then retains the successful schedule when services need verification', async (t) => {
  const { portal: p, s, post, askLearn, starts } = await externalFixture(t)
  askLearn()
  const r = await post('agenda', { rain: true, oj: true })
  assert.equal(r.status, 200)
  const result = await r.json()
  assert.equal(result.entries[0].title, 'calculus')
  assert.equal(result.entries[0].time.slice(0, 10), lib.beijing())
  assert.match(result.notes.join(' '), /网络学堂需要确认身份/)
  assert.equal(new URL((await p.tabs.get('learn')).url()).hostname, 'id.tsinghua.edu.cn')
  assert.equal((await p.tabs.get('rain')).url(), lib.sites.rain)
  assert.equal(new URL((await p.tabs.get('oj')).url()).hostname, 'id.tsinghua.edu.cn')
  assert.deepEqual(starts, [false, true, false])
  assert.equal((await p.status(s)).connected, true)
})
test('expired portal during a dual-source agenda stops with a visible sign-in prompt, not an abort or partial data', async (t) => {
  const { portal: p, s, post, expire, starts } = await externalFixture(t)
  expire()
  await (await p.tabs.get('home')).reload()
  const r = await post('agenda', { rain: true, oj: true })
  assert.equal(r.status, 400)
  const result = await r.json()
  assert.ok(result.loginRequired)
  assert.match(result.error, /门户认证/)
  assert.ok(!result.entries)
  assert.deepEqual(starts, [false, true, false])
  assert.equal((await p.status(s)).background, undefined)
  assert.deepEqual([...p.tabs.keys()], ['home'])
})
test('failed background verification returns to a visible sign-in page', async (t) => {
  const { portal: p, s, expire, starts } = await externalFixture(t)
  await p.login(s)
  expire()
  const state = await p.hide(s)
  assert.equal(state.connected, false)
  assert.equal(state.background, undefined)
  assert.match(state.message, /后台未能恢复/)
  assert.deepEqual(starts, [false, true, false, true, false])
})
test('Rain replaces its document during first read without losing the background session', async (t) => {
  const { portal: p, s, visit, setRain, rainReads, starts } = await externalFixture(t)
  setRain('reload')
  const out = await visit('rain')
  assert.equal(out.entries.length, 0)
  assert.equal(rainReads(), 2)
  assert.deepEqual(starts, [false, true])
  assert.equal((await p.status(s)).connected, true)
})

test('rain first use opens the visible QR page from a background chat or panel even on HTTP 200 auth errors', async (t) => {
  const { portal: p, s, visit, post, setRain, starts } = await externalFixture(t)
  await assert.rejects(visit('rain'), /雨课堂.*扫码/)
  assert.equal((await p.status(s)).background, undefined)
  assert.equal((await p.tabs.get('rain')).url(), lib.sites.rain)
  setRain(null)
  assert.equal((await visit('rain')).entries.length, 0)
  await p.hide(s)
  assert.equal((await visit('rain')).entries.length, 0)
  assert.equal((await p.status(s)).background, true)
  setRain({ code: 50000, message: 'UNAUTHENTICATED' })
  const out = await post('rain')
  assert.equal(out.status, 400)
  assert.match((await out.json()).error, /雨课堂.*扫码/)
  assert.deepEqual(starts, [false, true, false, true, false])
  await p.logout()
})

test('OJ renews in the same hidden tab once for an expired read, even with a transient sign-in form', async (t) => {
  const { portal, s, starts, visit, autoOJ, sso, ojReads, setOJ } = await externalFixture(t)
  autoOJ()
  for (const [index, challenge] of [401, 'json', 'html'].entries()) {
    setOJ(challenge)
    assert.deepEqual((await visit('oj')).entries, [])
    assert.equal(ojReads(), index * 3 + 2)
    assert.deepEqual((await visit('oj')).entries, [])
    assert.equal(ojReads(), index * 3 + 3)
    assert.equal(sso(), index + 1)
  }
  assert.deepEqual(starts, [false, true])
  assert.equal((await portal.status(s)).background, true)
  await portal.close()
  assert.equal((await portal.login(s)).background, true)
  assert.deepEqual(starts, [false, true, true])
})
test('OJ authentication failures never replay a POST or trigger SSO on a server error', async (t) => {
  const { portal, s, starts, autoOJ, sso, ojReads, setOJ } = await externalFixture(t)
  autoOJ()
  setOJ(503)
  await assert.rejects(portal.json('oj', '/api/course/list', s), /HTTP 503/)
  assert.equal(sso(), 0)
  setOJ(401)
  await assert.rejects(portal.json('oj', '/api/course/list', s, { body: {} }), /OJ.*验证/)
  assert.equal(ojReads(), 2)
  assert.equal(sso(), 1) // Only the new, visible tab starts a login.
  assert.deepEqual(starts, [false, true, false])
})
test('OJ opens official verification on demand, with no new SSO on an already signed-in background read', async (t) => {
  const { portal: p, s, visit, setOJ, starts, sso } = await externalFixture(t)
  await assert.rejects(visit('oj'), /OJ.*验证/)
  assert.equal((await p.status(s)).background, undefined)
  const oj = await p.tabs.get('oj')
  assert.equal(new URL(oj.url()).hostname, 'id.tsinghua.edu.cn')
  assert.equal(sso(), 2) // One silent attempt, then an independent interactive handoff.
  setOJ(200)
  await oj.goto(lib.sites.oj)
  await p.hide(s)
  assert.equal((await visit('oj')).entries.length, 0)
  assert.equal((await visit('oj')).entries.length, 0)
  assert.equal(sso(), 2)
  assert.deepEqual(starts, [false, true, false, true])
  setOJ(403)
  await assert.rejects(visit('oj'), /OJ.*验证/)
  assert.equal(sso(), 4)
  assert.equal((await p.status(s)).background, undefined)
  await p.logout()
})
test('hidden authorization defers while another operation is active and the manual window opens the right service', async (t) => {
  const { portal: p, s, starts, visit, setRain } = await externalFixture(t)
  const release = p.hold()
  setRain('<html><body>登录</body></html>')
  try {
    await assert.rejects(visit('rain'), /校园窗口/)
    assert.equal((await p.status(s)).background, true)
    assert.deepEqual(starts, [false, true])
  } finally {
    release()
  }
  await p.login(s)
  assert.equal((await p.tabs.get('rain')).url(), lib.sites.rain)
  assert.deepEqual(starts, [false, true, false])
  await p.logout()
})
test('hidden authorization ignores service errors and never navigates to an API redirect target', async (t) => {
  const { portal: p, s, visit, setRain, starts } = await externalFixture(t)
  setRain({ errcode: 12000, data: { list: [] } })
  await assert.rejects(visit('rain'), /雨课堂未能提供数据/)
  assert.equal((await p.status(s)).background, true)
  setRain('redirect')
  await assert.rejects(visit('rain'), /雨课堂.*扫码/)
  assert.equal((await p.tabs.get('rain')).url(), lib.sites.rain)
  assert.deepEqual(starts, [false, true, false])
  await p.logout()
})

test('ping pong preview stays hidden and only the confirmed court opens visibly without submitting', async (t) => {
  const date = lib.beijing(1)
  const audits = []
  const {
    portal: p,
    s,
    starts,
  } = await browserFixture(t, async (ctx) => {
    audits.push(await pingpong(ctx, date, false, [date]))
  })
  const board = new lib.Board(new lib.Courses(p), new lib.Reservations(p))
  p.onReset = () => board.invalidate()
  const owner = {}
  await p.login(s, true)
  await p.hide(s)
  const result = await board.read(
    owner,
    { area: 'sport', action: 'search', keyword: '乒乓球', date, court: '乒16', start: '19:00' },
    s,
    'chat',
  )
  const plan = await board.prepare(owner, { operation: 'sport', items: [{ ref: result.rows[0].ref }] }, s)
  assert.deepEqual(starts, [false, true])
  const opened = await board.confirm(owner, plan.ticket, s)
  assert.match(opened.lines[0], /乒16/)
  assert.equal(opened.completed.length, 1)
  assert.deepEqual(starts, [false, true, false])
  assert.ok(!audits.some((a) => a.calls.includes('/never')))
  await assert.rejects(p.hide(s), /付款/)
  await p.logout()
})

test('a failed switch discards pending operations and releases the managed profile for recovery', async (t) => {
  const { portal: p, s } = await browserFixture(t)
  await p.login(s, true)
  const home = await p.tabs.get('home')
  await home.evaluate(() => {
    localStorage.mock = 'yes'
  })
  await home.reload()
  let invalidated = 0
  p.onReset = () => {
    invalidated++
  }
  chromium.launchPersistentContext.mock.mockImplementationOnce(async () => {
    throw Error('synthetic launch failure')
  })
  await assert.rejects(p.hide(s), /无法启动校园浏览器/)
  assert.equal(invalidated, 1)
  assert.equal(p.active, false)
  await p.login(s)
  assert.equal((await p.status(s)).connected, true)
  await p.logout()
})

test('dorm electricity opens the visible university sign-in from the panel, then reuses SSO silently', async (t) => {
  const { portal, s, starts, post, visit, setDorm } = await externalFixture(t)
  const result = await post('electricity')
  assert.equal(result.status, 400)
  assert.deepEqual(starts, [false, true, false])
  assert.match((await result.json()).error, /宿舍电费.*验证/)
  assert.equal((await portal.status(s)).background, undefined)
  const dorm = await portal.tabs.get('dorm')
  assert.equal(new URL(dorm.url()).origin, 'https://id.tsinghua.edu.cn')
  assert.ok(await dorm.locator('input[type=password]').isVisible())
  assert.equal(await dorm.evaluate(() => document.visibilityState), 'visible')
  setDorm('authorized')
  await dorm.goto('https://myhome.tsinghua.edu.cn/')
  assert.equal((await visit('electricity')).entries[0].title, '剩余 42.5 度')
  await portal.hide(s)
  assert.equal((await visit('electricity')).entries[0].title, '剩余 42.5 度')
  assert.deepEqual(starts, [false, true, false, true])
  setDorm('error')
  await assert.rejects(visit('electricity'), /HTTP 503/)
  assert.equal((await portal.status(s)).background, true)
  setDorm('redirect')
  await assert.rejects(visit('electricity'), /宿舍电费.*验证/)
  assert.deepEqual(starts, [false, true, false, true, false])
  assert.equal(new URL((await portal.tabs.get('dorm')).url()).origin, 'https://id.tsinghua.edu.cn')
})
test('course authentication leaves the background without guessing closure, space email blocks only booking', async (t) => {
  let course = '请重新登录',
    reads = 0,
    email = true
  const {
    portal: p,
    s,
    starts,
  } = await browserFixture(t, async (ctx) => {
    await ctx.route('**/*', (r) => {
      const url = new URL(r.request().url())
      assert.equal(r.request().method(), 'GET')
      const html = (body) => r.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.hostname === 'info.tsinghua.edu.cn') return html('<a href="/logout">退出</a>')
      if (url.hostname === 'zhjwxk.cic.tsinghua.edu.cn') {
        if (url.pathname === '/xklogin.do') return html('选课服务')
        reads++
        return html('<body>' + course + '</body>')
      }
      if (url.hostname === 'cab.lib.tsinghua.edu.cn') {
        if (url.pathname === '/')
          return html('<a>个人中心</a>' + (email ? '<div role="dialog">请先绑定邮箱</div>' : ''))
        const data = url.pathname.endsWith('/roomMenu')
          ? [{ kindId: 1, kindName: '研讨间' }]
          : [
              {
                devId: 1,
                devName: '北馆 2F-02',
                openStart: '08:00',
                openEnd: '20:00',
                minUser: 2,
                maxUser: 4,
              },
            ]
        return r.fulfill({ json: { code: 0, data } })
      }
      return r.abort()
    })
  })
  const b = new lib.Board(new lib.Courses(p), new lib.Reservations(p))
  const owner = {}
  const read = (q) => b.read(owner, q, s)
  const query = { area: 'course', action: 'mine', semester: '2026-2027-1' }
  await p.login(s, true)
  await p.hide(s)
  assert.equal((await p.status(s)).background, true)
  await assert.rejects(
    read(query),
    (e) =>
      e instanceof lib.ServiceVerification &&
      /本科选课.*验证/.test(e.message) &&
      !e.message.includes('未开放'),
  )
  assert.deepEqual(starts, [false, true, false])
  assert.equal((await p.status(s)).connected, true)
  assert.equal(reads, 1)
  await read({ area: 'course', action: 'verify' })
  assert.equal(reads, 1)
  course = '选课系统尚未开放'
  await assert.rejects(read(query), lib.ServiceClosed)
  course = '<script>const note="选课系统尚未开放"</script>暂无已选'
  assert.equal((await read({ ...query, action: 'timetable' })).serviceState, '查询已授权')
  await p.hide(s)
  const q = { area: 'space', action: 'search', people: 2, date: lib.beijing(1) }
  const blocked = await read(q)
  assert.equal(blocked.serviceState, '待本人验证')
  assert.match(blocked.message, /绑定邮箱/)
  assert.deepEqual(blocked.rows[0].actions, [])
  assert.equal(b.refs.size, 0)
  await read({ area: 'space', action: 'verify' })
  assert.equal((await p.status(s)).background, undefined)
  email = false
  await (await p.tabs.get('space')).reload()
  const verified = await read(q)
  assert.equal(verified.serviceState, '查询已授权')
  assert.match(verified.message, /资格/)
  assert.deepEqual(verified.rows[0].actions, ['reserve'])
  await p.logout()
})
test('dorm verification leaves a concurrent operation intact and remembers the correct manual tab', async (t) => {
  const { portal, s, starts, visit } = await externalFixture(t)
  const release = portal.hold()
  try {
    await assert.rejects(visit('electricity'), /校园窗口/)
    assert.deepEqual(starts, [false, true])
  } finally {
    release()
  }
  await portal.login(s)
  assert.equal(new URL((await portal.tabs.get('dorm')).url()).origin, 'https://id.tsinghua.edu.cn')
})

test('a stale ID tab can follow the verified portal session without submitting a second login', async (t) => {
  const id = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/demo/1'
  let authorized = false,
    forms = 0,
    reads = 0
  const { portal, s, starts } = await browserFixture(t, async (ctx) => {
    await ctx.route('**/*', (route) => {
      const request = route.request()
      assert.equal(request.method(), 'GET')
      const url = new URL(request.url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      const redirect = (location) => html(`<script>location.replace(${JSON.stringify(location)})</script>`)
      if (url.hostname === 'info.tsinghua.edu.cn')
        return html(authorized ? '<a href="/logout">退出</a>' : 'login')
      if (url.href === id) {
        forms++
        if (authorized) return redirect('https://zhjwxk.cic.tsinghua.edu.cn/index')
        return html('<form><input id="i_user" type="text"><input id="i_pass" type="password"></form>')
      }
      if (url.pathname === '/xklogin.do') return redirect(id)
      if (url.pathname === '/index') return html('course')
      if (url.pathname === '/sample') {
        reads++
        return html('verified result')
      }
      return route.abort()
    })
  })
  await portal.login(s, true)
  const tab = await portal.tab('course', s, 'auth')
  await tab.waitForURL(id, { waitUntil: 'domcontentloaded' })
  assert.equal(tab.url(), id)
  await assert.rejects(portal.text('course', '/sample', s), lib.LoginRequired)
  assert.equal(forms, 1)
  assert.ok(await tab.evaluate(lib.nativeLogin, 'idle'))
  authorized = true
  await (await portal.tabs.get('home')).reload()
  assert.equal(await portal.text('course', '/sample', s), 'verified result')
  assert.equal(forms, 2)
  assert.equal(reads, 1)
  assert.deepEqual(starts, [false])
})

test('clean native session restore survives two cold starts without reopening business tabs', async (t) => {
  const { portal, s, starts } = await browserFixture(t)
  await portal.login(s, true)
  const home = await portal.tabs.get('home')
  await home.evaluate(() => {
    document.cookie = 'demo=verified; Secure; Path=/'
  })
  await home.reload()
  const business = await portal.tab('course', s, 'auth')
  await business.goto('https://zhjwxk.cic.tsinghua.edu.cn/unfinished')
  await portal.close()
  for (let i = 0; i < 2; i++) {
    const status = await portal.warmup(s)
    assert.ok(status.connected && status.background)
    assert.deepEqual(
      portal.context
        .pages()
        .filter((p) => p.url() !== 'about:blank')
        .map((p) => new URL(p.url()).hostname),
      ['info.tsinghua.edu.cn'],
    )
    assert.ok((await portal.context.cookies()).some((c) => c.name === 'demo' && c.expires === -1))
    if (i === 0) await portal.close()
  }
  assert.deepEqual(starts, [false, true, true])
  await portal.setAutoLogin(false)
  await portal.close()
  assert.equal((await portal.warmup(s)).opened, undefined)
  await portal.start(s, true, true)
  assert.ok(!(await portal.context.cookies()).some((c) => c.name === 'demo'))
  await portal.logout()
})

test('unmanaged pages, unrelated session cookies and abrupt closure cannot arm native session restore', async (t) => {
  const { portal, s } = await browserFixture(t)
  for (const mode of ['unmanaged', 'foreign', 'abrupt']) {
    await portal.login(s, true)
    const home = await portal.tabs.get('home')
    await home.evaluate(() => {
      document.cookie = 'demo=verified; Secure; Path=/'
    })
    await home.reload()
    if (mode === 'unmanaged')
      await (await portal.context.newPage()).goto('https://seat.lib.tsinghua.edu.cn/pending')
    if (mode === 'foreign')
      await portal.context.addCookies([{ name: 'test', value: 'fake', url: 'https://example.org' }])
    if (mode === 'abrupt') await portal.context.close()
    await portal.close()
    await portal.start(s, true, true)
    assert.equal((await portal.context.cookies()).filter((c) => c.expires === -1).length, 0)
    await portal.logout()
  }
})

test('stale ID recovery respects manual input, extra verification and submissions and only re-enters once', async (t) => {
  let forms = 0
  const { portal, s } = await browserFixture(t, async (ctx) => {
    await ctx.route('**/*', (route) => {
      const req = route.request()
      assert.equal(req.method(), 'GET')
      const url = new URL(req.url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.hostname === 'info.tsinghua.edu.cn') return html('<a href="/logout">退出</a>')
      assert.equal(url.hostname, 'id.tsinghua.edu.cn')
      forms++
      return html('<form><input id="i_user" type="text"><input id="i_pass" type="password"></form>')
    })
  })
  await portal.login(s, true)
  const tab = await portal.tab('dorm', s, 'auth')
  const read = (options) => portal.text('dorm', '/sample', s, options)
  await assert.rejects(read({ form: {} }), lib.ServiceVerification)
  await assert.rejects(read({ body: {} }), lib.ServiceVerification)
  await tab.evaluate(
    () => (document.body.appendChild(document.createElement('input')).autocomplete = 'one-time-code'),
  )
  await assert.rejects(read(), lib.ServiceVerification)
  await tab.evaluate(() => document.querySelector('input[autocomplete=one-time-code]').remove())
  await tab.locator('#i_user').click()
  await assert.rejects(read(), lib.ServiceVerification)
  assert.equal(forms, 1)
  await tab.reload()
  assert.equal(forms, 2)
  await assert.rejects(read(), lib.ServiceVerification)
  assert.equal(forms, 3)
  await assert.rejects(read(), lib.ServiceVerification)
  assert.equal(forms, 3)
})

test('background login asks Chrome to fill once and only submits a complete native pair', async (t) => {
  const id = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/test'
  let mode = 'suggestions'
  let clicks = 0
  let attempts = 0
  const { portal, s } = await browserFixture(t, async (ctx) => {
    await ctx.exposeFunction('fieldClicked', () => clicks++)
    await ctx.addInitScript(mockNativeFill)
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.hostname === 'info.tsinghua.edu.cn') {
        if (url.searchParams.has('ok')) {
          attempts++
          return html('<a href="/logout">退出</a>')
        }
        return html(`<script>location.replace('${id}')</script>`)
      }
      if (url.href !== id) return route.abort()
      return html(`<form>
        <input id="i_user" type="text" required>
        <input id="i_pass" type="password" required>
        ${mode === 'captcha' ? '<input autocomplete="one-time-code">' : ''}
        <a class="btn btn-primary" onclick="location.href='https://info.tsinghua.edu.cn/?ok'">登录</a>
      </form><script>
        document.addEventListener('keydown', () => { location.href='https://info.tsinghua.edu.cn/?ok' })
        document.addEventListener('click', (event) => {
          if (event.target.tagName !== 'INPUT') return
          fieldClicked()
          if (event.target.id !== 'i_user' || '${mode}' === 'suggestions') return
          // Emulate native autofill state only. No credentials in this fixture.
          setTimeout(() => {
            i_user.removeAttribute('required')
            i_user.setAttribute('data-filled', '')
            if ('${mode}' === 'partial') return
            i_pass.removeAttribute('required')
            i_pass.setAttribute('data-filled', '')
            if ('${mode}' === 'changed') document.querySelector('form').action='https://example.org/'
            if ('${mode}' === 'replaced') i_user.replaceWith(i_user.cloneNode(true))
          }, '${mode}' === 'choice' ? 1800 : 80)
        })
      </script>`)
    })
  })
  await portal.login(s, true)
  const visible = await portal.tabs.get('home')
  await visible.waitForURL(id)
  assert.equal(clicks, 0)
  await portal.close()
  for (const [scenario, expectedClicks] of [
    ['suggestions', 1],
    ['partial', 1],
    ['captcha', 0],
    ['changed', 1],
    ['replaced', 1],
    ['complete', 1],
  ]) {
    mode = scenario
    clicks = 0
    const result = await Promise.all([portal.warmup(s), portal.warmup(s)])
    assert.equal(clicks, expectedClicks, mode)
    assert.equal(attempts, mode === 'complete' ? 1 : 0, mode)
    assert.ok(
      result.every((status) => status.connected === (mode === 'complete')),
      mode,
    )
    assert.equal(await portal.autoLoginEnabled(), true)
    await portal.close()
  }
  mode = 'suggestions'
  await assert.rejects(portal.chooseAccount(s), /自动登录/)
  await portal.setAutoLogin(false)
  await portal.start(s, true, true)
  await assert.rejects(portal.chooseAccount(s), /自动登录/)
  assert.equal(portal.tabs.has('home'), false)
  await portal.setAutoLogin(true)
  clicks = attempts = 0
  mode = 'choice'
  // Give the foreground choice longer than the headless budget.
  const chosen = await portal.chooseAccount(s)
  assert.equal(chosen.connected, true)
  assert.ok(!chosen.background)
  assert.equal(clicks, 1)
  assert.equal(attempts, 1)
  assert.ok((await portal.chooseAccount(s)).connected)
  assert.equal(attempts, 1)
  await portal.logout()
})

test('Windows fallback requires local opt-in, never overwrites native fields and disarms before submission', async (t) => {
  let mode = 'blank',
    reads = 0,
    submits = 0,
    good = 0
  const id = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/offline'
  const { portal, s } = await browserFixture(t, async (ctx) => {
    await ctx.addInitScript(mockNativeFill)
    await ctx.exposeFunction('attempt', (complete) => {
      submits++
      if (complete) good++
    })
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.hostname === 'info.tsinghua.edu.cn') {
        if (url.searchParams.has('ok') || mode === 'sso') return html('<a href="/logout">退出</a>')
        return html(`<script>location.replace('${id}')</script>`)
      }
      if (url.href !== id) return route.abort()
      return html(`<form>
        <input id="i_user" type="text" ${mode === 'native' || mode === 'partial' ? 'data-filled' : ''}>
        <input id="i_pass" type="password" ${mode === 'native' ? 'data-filled' : ''}>
        ${mode === 'captcha' ? '<input autocomplete="one-time-code">' : ''}
        <a class="btn btn-primary">登录</a>
      </form><script>
        if ('${mode}' === 'redirect') setTimeout(() => location.replace('https://info.tsinghua.edu.cn/?ok'), 420)
        if ('${mode}' === 'challenge') setTimeout(() => {
          document.body.appendChild(document.createElement('input')).autocomplete = 'one-time-code'
        }, 420)
        if ('${mode}' === 'slowNative') {
          setTimeout(() => i_user.setAttribute('data-filled',''), 350)
          setTimeout(() => i_pass.setAttribute('data-filled',''), 950)
        }
        document.querySelector('a').onclick=async () => {
          await attempt(i_user.value==='offline-user' && i_pass.value==='offline-test-密码')
          if ('${mode}' !== 'reject') location.replace('https://info.tsinghua.edu.cn/?ok')
        }
      </script>`)
    })
  })
  t.mock.method(lib.windowsLogin, 'check', async () => {})
  t.mock.method(lib.windowsLogin, 'read', async () => {
    reads++
    if (mode === 'missing') throw Error('offline-sensitive-error')
    return { account: 'offline-user', password: 'offline-test-密码' }
  })
  await assert.rejects(portal.setAutoLogin(true, 'windows'), /请先/)
  await portal.login(s, true)
  await portal.close()
  assert.equal((await portal.warmup(s)).connected, false)
  assert.equal(reads, 0)
  await portal.setAutoLogin(true, 'windows')
  await portal.close()
  for (mode of [
    'sso',
    'redirect',
    'partial',
    'captcha',
    'challenge',
    'native',
    'slowNative',
    'missing',
    'blank',
    'blank',
    'reject',
  ]) {
    const count = reads,
      clicks = submits
    const results = await Promise.all([portal.warmup(s), portal.warmup(s)])
    const connected = ['sso', 'redirect', 'native', 'slowNative', 'blank'].includes(mode)
    for (const result of results) {
      assert.equal(result.connected, connected, mode)
      assert.ok(result.background)
      assert.doesNotMatch(JSON.stringify(result), /offline-/)
    }
    assert.equal(reads - count, Number(['missing', 'blank', 'reject'].includes(mode)), mode)
    assert.equal(submits - clicks, Number(['native', 'slowNative', 'blank', 'reject'].includes(mode)), mode)
    assert.equal(await portal.autoLoginEnabled(), mode !== 'reject', mode)
    if (mode !== 'reject') await portal.close()
    else {
      const form = await portal.tabs.get('home')
      assert.ok(await form.evaluate(() => !i_user.value && !i_pass.value))
    }
  }
  assert.equal(good, 3)
  await portal.close()
  assert.deepEqual(await portal.profile.loginSettings(), {
    autoLogin: true,
    windowsLogin: true,
    loginPaused: true,
  })
  assert.equal(await portal.profile.windowsEnabled(), false)
  assert.equal((await portal.warmup(s)).opened, undefined)
  await portal.setAutoLogin(true)
  assert.equal((await portal.warmup(s)).connected, false)
  assert.equal(reads, 4)
  await portal.setAutoLogin(true, 'windows')
  await portal.setAutoLogin(false, 'windows')
  assert.equal(await portal.autoLoginEnabled(), true)
  await portal.logout()
  assert.equal(submits, 5)
})

test('a Windows fallback refuses changed destinations, interactive forms and replacement controls', async (t) => {
  const { portal, s } = await browserFixture(t)
  await portal.login(s, true)
  const page = await portal.tabs.get('home')
  const pair = { account: 'test', password: 'offline' }
  const form =
    '<form><input id="i_user" type="text"><input id="i_pass" type="password"><a class="btn btn-primary" onclick="window.clicked=true">登录</a></form>'
  const check = async (mutation) => {
    await page.setContent(form)
    await page.evaluate(mutation)
    const field = page.locator('#i_user')
    assert.equal(await field.evaluate(lib.nativeLogin, pair), false)
    assert.equal(await page.evaluate(() => !!window.clicked), false)
    assert.equal(await page.evaluate(() => i_pass.value.length), 0)
  }
  await check(() => {})
  await page.goto('https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/offline')
  await check(() => {
    i_user.value = 'existing'
  })
  await check(() => {
    document.body.append('请输入短信验证码')
  })
  await check(() => {
    i_pass.readOnly = true
  })
  await check(() => {
    i_user.form.action = 'https://example.org/'
  })
  await check(() => {
    i_user.oninput = () => {
      i_user.form.action = 'https://example.org/'
    }
  })
  await check(() => {
    i_user.oninput = () => i_pass.replaceWith(i_pass.cloneNode())
  })
  await page.setContent(form)
  const field = page.locator('#i_user')
  const replace = { ...pair, replaceAccount: true }
  await page.evaluate(() => {
    i_user.value = 'kept'
    i_pass.value = 'existing'
  })
  assert.equal(await field.evaluate(lib.nativeLogin, replace), false)
  assert.ok(
    await page.evaluate(() => i_user.value === 'kept' && i_pass.value === 'existing' && !window.clicked),
  )
  await page.setContent(form)
  await page.evaluate(() => {
    i_user.value = 'kept'
    document.body.append('请输入短信验证码')
  })
  assert.equal(await field.evaluate(lib.nativeLogin, replace), false)
  assert.ok(await page.evaluate(() => i_user.value === 'kept' && !i_pass.value && !window.clicked))
  await page.setContent(form)
  await page.evaluate(() => {
    i_user.value = 'kept'
    i_user.oninput = () => {
      i_user.value = 'replaced-by-page'
    }
  })
  assert.equal(await field.evaluate(lib.nativeLogin, replace), false)
  assert.ok(await page.evaluate(() => !i_pass.value && !window.clicked))
  await portal.logout()
})

test('unattended re-entry is shared by reads, handles INFO 401 once and never retries a write', async (t) => {
  const id = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/offline'
  let authenticated = true,
    reads = 0,
    writes = 0,
    submits = 0
  t.mock.method(lib.windowsLogin, 'check', async () => {})
  t.mock.method(lib.windowsLogin, 'read', async () => ({ account: 'demo', password: 'offline' }))
  const { portal, s } = await browserFixture(t, async (ctx) => {
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url())
      const html = (body) => route.fulfill({ contentType: 'text/html;charset=utf-8', body })
      if (url.href === id)
        return html(`<form><input id="i_user" type="text" required>
         <input id="i_pass" type="password" required>
         <a class="btn btn-primary" onclick="location.replace('https://info.tsinghua.edu.cn/?ok')">登录</a></form>`)
      if (url.hostname !== 'info.tsinghua.edu.cn') return route.abort()
      if (url.pathname === '/read') {
        reads++
        return authenticated ? html('report') : route.fulfill({ status: 401, body: '' })
      }
      if (url.pathname === '/write') {
        writes++
        return route.fulfill({ status: 401, body: '' })
      }
      if (url.searchParams.has('ok')) {
        submits++
        authenticated = true
      }
      return html(authenticated ? '<a href="/logout">退出</a>' : `<script>location.replace('${id}')</script>`)
    })
  })
  await portal.login(s, true)
  await portal.setAutoLogin(true, 'windows')
  assert.ok((await portal.hide(s)).connected)
  const home = await portal.tabs.get('home')
  authenticated = false
  await home.goto(id)
  assert.equal((await portal.status(s)).connected, false)
  assert.equal(submits, 0)
  const read = () => portal.text('home', '/read', s)
  assert.deepEqual(await Promise.all([read(), read()]), ['report', 'report'])
  assert.equal(submits, 1)
  assert.equal(reads, 2)
  authenticated = false
  assert.equal(await read(), 'report')
  assert.equal(submits, 2)
  assert.equal(reads, 4)
  assert.equal((await portal.status(s)).background, true)
  await assert.rejects(portal.json('home', '/write', s, { body: { demo: true } }))
  assert.equal(writes, 1)
  assert.equal(submits, 2)
  await portal.logout()
})

test('interrupted login keeps both preferences after restart and only resumes on owner confirmation', async (t) => {
  t.mock.method(lib.windowsLogin, 'check', async () => {})
  const read = t.mock.method(lib.windowsLogin, 'read', async () => {
    throw Error('unexpected')
  })
  const { portal, s, starts } = await browserFixture(t)
  await portal.login(s, true)
  await portal.setAutoLogin(true, 'windows')
  await portal.profile.setLoginPending(true)
  await assert.rejects(portal.profile.setLoginPending(true), /暂停/)
  await portal.close()
  const restarted = new lib.Portal({ browser: 'chrome', queryTimeoutMs: 8000 })
  t.after(() => restarted.close())
  const settings = { autoLogin: true, windowsLogin: true, loginPaused: true }
  assert.deepEqual(await restarted.profile.loginSettings(), settings)
  assert.equal(await restarted.autoLoginEnabled(), false)
  assert.equal(await restarted.profile.windowsEnabled(), false)
  assert.equal((await restarted.warmup(s)).opened, undefined)
  await assert.rejects(restarted.setAutoLogin(true, 'windows'), /恢复/)
  const resumed = await restarted.setAutoLogin(true, 'resume')
  assert.equal(resumed.loginPaused, false)
  assert.equal(resumed.windowsLogin, process.platform === 'win32' ? true : undefined)
  assert.deepEqual(await restarted.profile.loginSettings(), { ...settings, loginPaused: false })
  assert.equal(await restarted.profile.windowsEnabled(), true)
  assert.deepEqual(starts, [false])
  assert.equal(read.mock.callCount(), 0)
  await restarted.setAutoLogin(false)
  await assert.rejects(restarted.setAutoLogin(true, 'resume'), /没有暂停/)
  assert.deepEqual(await restarted.profile.loginSettings(), {
    autoLogin: false,
    windowsLogin: false,
    loginPaused: false,
  })
  await restarted.logout()
})

test('after restart the first agenda replaces a remembered ID with the configured Windows pair in background', async (t) => {
  let reads = 0
  t.mock.method(lib.windowsLogin, 'check', async () => {})
  t.mock.method(lib.windowsLogin, 'read', async () => {
    reads++
    return { account: 'configured-user', password: 'test-only-secret' }
  })
  const { portal, s, starts, visit, loginClicks, history } = await externalFixture(t, true)
  assert.equal((await portal.status(s)).opened, undefined)
  assert.equal(reads, 0)
  const result = await visit('agenda', { date: '2026-12-15' })
  assert.equal(result.entries[0]?.title, 'calculus')
  const status = await portal.status(s)
  assert.ok(status.connected && status.background)
  assert.equal(reads, 1)
  assert.equal(loginClicks(), 1)
  assert.equal(await portal.autoLoginEnabled(), true)
  assert.equal(await portal.profile.windowsEnabled(), true)
  assert.deepEqual(starts, [false, true, true])
  const audit = JSON.stringify(await history())
  assert.doesNotMatch(audit, /configured-user|previous-id|test-only-secret|https:|calculus/)
  for (const expected of [
    '无头后台',
    '已允许 Windows 凭据',
    '允许 Windows 填充',
    '已读取指定条目',
    '已点击登录',
    '门户已连接',
  ])
    assert.ok(audit.includes(expected), expected)
  await portal.close()
  assert.equal(await portal.autoLoginEnabled(), true)
  assert.equal(await portal.profile.windowsEnabled(), true)
  assert.ok((await portal.warmup(s)).connected)
  assert.equal(reads, 1)
  assert.equal(loginClicks(), 1)
  await portal.logout()
})
