import { chromium, type BrowserContext, type Browser, type Page } from 'playwright'
import {
  nativeLogin,
  observeIdInteraction,
  backgroundAuth,
  enterService,
  requireUser,
  prompts,
  bindEmail,
  emailPrompt,
} from './handoff.ts'
import { BrowserProfile } from './browser-profile.ts'
import { windowsLogin, type CampusLogin } from './windows-login.ts'
import { dashboard, serviceWindow } from './application-menu.ts'
import { logicalUrl, serviceRoot } from './webvpn.ts'
import type { Service } from './directory.ts'
import type { SportService } from './shared.ts'
import { sportsPage, openSport, openSportService, type CourtTarget, type VenueTiming } from './sports-page.ts'
import type { Query } from './input.ts'
import { check, LoginRequired, Notice, SessionChanging, type Settings } from './input.ts'

// Links and endpoints are fixed by the host. Tools never take URLs or session data.
export const sites = {
  home: 'https://info.tsinghua.edu.cn/',
  course: 'https://zhjwxk.cic.tsinghua.edu.cn/xklogin.do',
  learn: 'https://learn.tsinghua.edu.cn/f/wlxt/index/course/student/',
  sport: 'https://www.sports.tsinghua.edu.cn/venue/#/home',
  seat: 'https://seat.lib.tsinghua.edu.cn/home/web/f_second',
  space: 'https://cab.lib.tsinghua.edu.cn/',
  room: 'https://student.tsinghua.edu.cn/',
  academic: 'http://zhjw.cic.tsinghua.edu.cn/portal3rd.do?url=/portal3rd.do&m=jasJy_Xs_Js_index',
  card: 'https://card.tsinghua.edu.cn/',
  dorm: 'http://myhome.tsinghua.edu.cn/Netweb_List/Netweb_Home_electricity_Detail.aspx',
  network: 'https://usereg.tsinghua.edu.cn/home',
  rain: 'https://pro.yuketang.cn/',
  oj: 'https://ai.tuoj.thusaac.com/',
}
export type Site = keyof typeof sites
const serviceHosts = new Set([
  ...Object.values(sites).map((url) => new URL(url).hostname),
  'id.tsinghua.edu.cn',
  // School pages may be opened through the WebVPN gateway; keep its session
  // cookies when switching between visible and background windows.
  'webvpn.tsinghua.edu.cn',
])
function trustedCookieDomain(domain: string) {
  const host = domain.replace(/^\./, '')
  if (serviceHosts.has(host)) return true
  const parent = ['tsinghua.edu.cn', 'yuketang.cn', 'tuoj.thusaac.com'].some(
    (root) => host === root || host.endsWith('.' + root),
  )
  return parent && [...serviceHosts].some((site) => site.endsWith('.' + host))
}
const resumableSites = new Set<Site>(['course', 'seat', 'learn', 'dorm', 'sport'])
const interactive = (site: Site) =>
  site === 'course' ||
  site === 'space' ||
  site === 'learn' ||
  site === 'rain' ||
  site === 'oj' ||
  site === 'network' ||
  site === 'dorm'
const reauth = '后台未能确认校园登录，请点击「校园窗口」或使用 login 完成认证。'
async function onLoginForm(page: Page) {
  return (
    logicalUrl(new URL(page.url())).origin === 'https://id.tsinghua.edu.cn' &&
    (await page.locator('input[type="password"]:visible').count()) > 0
  )
}
// Some campus servers still publish HTTP links. Permit a same-host HTTPS upgrade only.
function matches(site: Site, actual: URL) {
  const expected = new URL(sites[site])
  const logical = logicalUrl(actual)
  if (actual.username || actual.password || logical.username || logical.password) return false
  if (expected.protocol === 'http:' && logical.protocol === 'https:') expected.protocol = 'https:'
  return expected.origin === logical.origin
}
type Options = {
  form?: Record<string, string>
  body?: object
  timeout?: number
  csrf?: boolean
  gbk?: boolean
  client?: boolean
}
const needsSignIn = Symbol('sign-in required')
// These sports endpoints use POST for reads. No submission or unknown POST
// may use the early client path, and no POST is eligible for a replay.
const sportsReads = new Set([
  '/venue/site/api/reserve/reserveRecord',
  '/venue/site/api/reserve/current/page',
  '/venue/site/api/reserve/cross/detail',
  '/venue/site/api/lottery/plans',
])
const reminder = '请先点击「校园登录」，在学校统一认证窗口完成验证。'
const roomAccess = prompts.room!
const rejected = '学校尚未授权该服务，请在同一校园窗口核对访问权限。'
export const loggedOut = '校园尚未连接，请先点击「校园登录」。'

// The public welcome page shares the portal origin. Check authenticated UI.
function portalVerified(target: string) {
  const { origin, pathname } = new URL(target)
  // The gateway can supply the inner path. The host checks the actual URL separately.
  const logical = (() => {
    if (location.origin !== 'https://webvpn.tsinghua.edu.cn') return location
    try {
      const read = (window as any).vpn_get_obj
      const found = typeof read === 'function' ? read(window, 'location', 1) : null
      if (found && typeof found.origin === 'string' && typeof found.pathname === 'string')
        return found as { origin: string; pathname: string }
    } catch {}
    return location
  })()
  // The new INFO origin is visible before the parser has created the body.
  // Keep polling in that gap instead of throwing and leaving login disarmed.
  if (logical.origin !== origin || !document.body || document.querySelector('input[type=password]'))
    return false
  if (document.querySelector('a[href*="logout"],[aria-label="退出登录"],#logout')) return true
  return logical.pathname === pathname && /退\s*出|注\s*销/.test(document.body.innerText)
}
async function verifiedHome(page: Page) {
  return (await page.evaluate(portalVerified, dashboard)) && matches('home', new URL(page.url()))
}
// Only retry the portal check across a document change. Never replay the login click.
async function waitForPortal(page: Page, timeout: number, signal: AbortSignal) {
  const deadline = performance.now() + timeout
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const marker = await page.waitForFunction(portalVerified, dashboard, {
        timeout: Math.max(1, deadline - performance.now()),
        signal,
      })
      await marker.dispose().catch(() => {})
      return matches('home', new URL(page.url()))
    } catch (error) {
      signal.throwIfAborted()
      if (page.isClosed() || (error instanceof Error && error.name === 'TimeoutError')) return false
      if (!(
        error instanceof Error && /navigation|context was destroyed|cannot find context/i.test(error.message)
      ))
        throw new Notice('未能核验门户页面，请在校园窗口检查连接。')
      if (performance.now() >= deadline) return false
    }
  }
  return false
}
// Keep the original input alive through the final check. Neither a redirect nor
// a replacement form may inherit the permission to submit.
async function loginReady(page: Page, signal: AbortSignal, chooser: boolean, windows: boolean) {
  const deadline = performance.now() + 1600
  const remaining = () => Math.max(1, deadline - performance.now())
  const state = await page
    .waitForFunction(
      (allowWindows) => {
        if (
          (location.origin === 'https://info.tsinghua.edu.cn' || location.origin === 'https://webvpn.tsinghua.edu.cn') &&
          document.querySelector('a[href*="logout"],[aria-label="退出登录"],#logout')
        )
          return 'check-portal'
        if (
          location.origin !== 'https://id.tsinghua.edu.cn' ||
          performance.now() < (allowWindows ? 250 : 500)
        )
          return false
        const user = document.querySelector('input#i_user[type=text]')
        const password = document.querySelector('input#i_pass[type=password]')
        if (!user || !password) return false
        const filled = user.matches(':autofill:enabled') && password.matches(':autofill:enabled')
        return allowWindows || filled || performance.now() >= 650 ? user : false
      },
      windows,
      { timeout: remaining(), signal },
    )
    .catch(() => undefined)
  const field = state?.asElement()
  if (!field) {
    await state?.dispose()
    return
  }
  let ready = false
  try {
    signal.throwIfAborted()
    let timeout = remaining()
    if (await field.evaluate(nativeLogin, 'suggest' as const).catch(() => false)) {
      const clicked = await field.click({ timeout: Math.min(350, remaining()), signal }).then(
        () => true,
        () => false,
      )
      timeout = chooser && clicked ? 20000 : remaining()
    }
    // Overlap the native picker with the SSO grace period. A partial native
    // fill always keeps its full budget, as does an interactive account choice.
    const fallbackAt = windows
      ? await field.evaluate(() => Math.max(650, performance.now() + 350)).catch(() => undefined)
      : undefined
    const filled = await page
      .waitForFunction(
        ({ input, fallbackAt }) => {
          if (!input.isConnected) return true
          const userFilled = input.matches(':autofill:enabled')
          const passwordFilled = !!document.querySelector('input#i_pass[type=password]:autofill:enabled')
          if (userFilled && passwordFilled) return performance.now() >= 500
          return (
            fallbackAt !== undefined &&
            !userFilled &&
            !passwordFilled &&
            document.readyState === 'complete' &&
            performance.now() >= fallbackAt
          )
        },
        { input: field, fallbackAt },
        { timeout, signal },
      )
      .catch(() => undefined)
    await filled?.dispose()
    signal.throwIfAborted()
    const native = await field.evaluate(nativeLogin, 'ready' as const).catch(() => false)
    if (!native && (!windows || !(await field.evaluate(nativeLogin, 'windows' as const).catch(() => false))))
      return
    ready = true
    return { field, native }
  } finally {
    if (!ready) await field.dispose()
  }
}
export class Portal {
  private readonly profile = new BrowserProfile()
  private remembered = false
  private closing?: Promise<void>
  private browser?: Browser
  private context?: BrowserContext
  private opening?: Promise<void>
  private readonly tabs = new Map<Site, Promise<Page>>()
  private sportsWebTab?: Page
  private generation = 0
  private background = false
  private restoring = false
  private restoreLogin = false
  private signingIn = false
  private loginIssue?: string
  private releasing?: Promise<unknown>
  private users = 0
  private switching = false
  onReset?: () => void
  onVenueStep?: VenueTiming
  // Fixed labels only. The owner panel keeps these in memory with the normal read timings.
  onLoginStep?: (
    stage: '启动' | '预热' | '恢复' | '表单' | '凭据' | '提交' | '核验',
    outcome: string,
    start: number,
  ) => void
  constructor(private readonly config: Settings) {}
  get active() {
    return !!this.browser?.isConnected() && !!this.context?.pages().length
  }
  // Cover the entire read/preview/commit, including gaps between site calls.
  hold() {
    if (this.closing || this.switching) throw new SessionChanging('校园会话正在切换，请稍后再试。')
    this.users++
    return () => {
      this.users--
    }
  }
  private detach() {
    this.generation++
    this.sportsWebTab = undefined
    this.remembered = false
    this.background = false
    this.restoring = false
    this.loginIssue = undefined
    this.tabs.clear()
    this.context = undefined
    this.browser = undefined
  }
  private async stop() {
    const old = this.browser,
      context = this.context
    this.detach()
    const closed = await context?.close().then(
      () => true,
      () => false,
    )
    await old?.close().catch(() => {})
    return closed && !old?.isConnected()
  }
  close() {
    // Unload may overlap a confirmed logout. Wait for its cleanup, including
    // the profile lock, rather than racing it or starting a second shutdown.
    return (this.closing ??= this.shutdown(false))
  }
  async logout() {
    check(!this.closing, '正在退出，请稍后再试。')
    await (this.closing = this.shutdown(true))
  }
  // Never ask Chrome to restore business pages. Only a verified, managed
  // session can finish on a single fresh blank tab. No cookie is exported.
  private async prepareRestore() {
    const context = this.context
    if (
      !context ||
      !this.remembered ||
      this.switching ||
      this.signingIn ||
      this.users ||
      !(await this.profile.autoLoginEnabled())
    )
      return false
    const pages = context.pages()
    const home = await this.tabs.get('home')
    if (!home || !(await verifiedHome(home))) return false
    const managed = new Set(await Promise.all(this.tabs.values()))
    if (pages.some((page) => !managed.has(page) && page.url() !== 'about:blank')) return false
    const blank = await context.newPage()
    await Promise.all(pages.map((page) => page.close()))
    if (context !== this.context || context.pages().length !== 1 || blank.url() !== 'about:blank')
      return false
    return (await context.cookies()).every(
      ({ expires, domain, partitionKey }) => expires !== -1 || (!partitionKey && trustedCookieDomain(domain)),
    )
  }
  private async shutdown(forget: boolean) {
    try {
      this.onReset?.()
      await this.opening?.catch(() => {})
      const clean = !forget && (await this.prepareRestore().catch(() => false))
      const closed = await this.stop()
      await this.releasing
      try {
        if (clean && closed) await this.profile.markClean()
      } finally {
        await this.profile.release()
      }
      if (forget) await this.profile.forget()
    } finally {
      this.closing = undefined
    }
  }
  private async launch(signal: AbortSignal, remember: boolean, headless = false) {
    await this.releasing
    signal.throwIfAborted()
    check(!this.closing, '正在退出，请稍后再试。')
    const current = this.context
    const saved = remember || (await this.profile.enabled())
    if (headless && !saved) throw new LoginRequired(reminder)
    // Chromium owns persistent data. For a live mode change only, bridge
    // session cookies in memory while retaining the same profile lock.
    let session: Awaited<ReturnType<BrowserContext['cookies']>> = []
    if (current) {
      check(saved && this.remembered, '请先退出临时窗口，再选择保留登录。')
      session = (await current.cookies()).filter(
        ({ domain, expires, partitionKey }) => expires === -1 && !partitionKey && trustedCookieDomain(domain),
      )
      signal.throwIfAborted()
      check(current === this.context && !this.closing, reminder)
      await this.stop()
    } else if (saved) await this.profile.acquire()
    const version = this.generation
    const channels = this.config.browser === 'auto' ? ['chrome', 'msedge', 'chromium'] : [this.config.browser]
    try {
      let restore = !current && saved && (await this.profile.consumeClean()) && headless
      for (const channel of channels) {
        signal.throwIfAborted()
        let browser: Browser | undefined
        try {
          const launch = {
            channel: channel === 'chromium' ? undefined : channel,
            headless,
            chromiumSandbox: true,
          }
          const settings = {
            acceptDownloads: false,
            serviceWorkers: 'block' as const,
            timezoneId: 'Asia/Shanghai',
            locale: 'zh-CN',
          }
          let context: BrowserContext
          if (saved) {
            const args = restore ? ['--restore-last-session'] : []
            restore = false
            context = await chromium.launchPersistentContext(this.profile.path, {
              ...launch,
              ...settings,
              args,
            })
            browser = context.browser()!
            if (args.length && context.pages().some((page) => page.url() !== 'about:blank'))
              throw new Notice('校园浏览器恢复了意外页面，请手动打开校园窗口检查。')
            if (session.length) await context.addCookies(session)
          } else {
            browser = await chromium.launch(launch)
            context = await browser.newContext(settings)
          }
          if (version !== this.generation || signal.aborted || this.closing) {
            await context.close()
            throw new Notice('登录已取消。')
          }
          this.context = context
          this.browser = browser
          this.remembered = saved
          this.background = headless
          this.restoreLogin = headless && saved
          if (headless) backgroundAuth.set(context, {})
          // An incognito context can outlive its final window. Retire it before
          // the next login so no temporary data crosses the opt-in boundary.
          if (!saved)
            context.on('page', (page) =>
              page.once('close', () => {
                if (this.context !== context || context.pages().length) return
                this.releasing = this.stop()
                this.onReset?.()
              }),
            )
          browser.on('disconnected', () => {
            if (this.browser === browser) {
              this.detach()
              this.releasing = this.profile.release()
              this.onReset?.()
            }
          })
          return
        } catch (e) {
          await browser?.close().catch(() => {})
          if (e instanceof Notice) throw e
        }
      }
      throw new Notice(
        saved
          ? '无法启动校园浏览器，请检查浏览器及本机资料是否正在使用。'
          : '找不到浏览器，请检查本机的 Chrome 或 Edge。',
      )
    } catch (e) {
      await this.profile.release()
      if (current) this.onReset?.()
      throw e
    } finally {
      session.length = 0
    }
  }
  private async start(signal: AbortSignal, remember: boolean, headless: boolean) {
    check(!this.closing, '正在退出，请稍后再试。')
    if (!this.opening) {
      const started = performance.now()
      this.opening = this.launch(signal, remember, headless).finally(() => {
        this.opening = undefined
        this.onLoginStep?.(
          '启动',
          this.active ? (this.background ? '无头后台' : '可见窗口') : '启动未完成',
          started,
        )
      })
    }
    await this.opening
    signal.throwIfAborted()
    check(!this.closing && (!remember || this.remembered), '当前为临时窗口。请先退出，再选择保留登录。')
  }
  private async changeMode(signal: AbortSignal, mode: 'background' | 'window' | 'login', handoff = false) {
    const headless = mode === 'background'
    check(
      !this.switching && !this.opening && this.users <= (handoff ? 1 : 0),
      '有校园操作进行中，请完成后再切换窗口。',
    )
    check(this.active && this.remembered, '请先在面板勾选「在本机保留登录」并完成认证。')
    this.switching = true
    try {
      if (headless) {
        const ctx = this.context!
        check((await this.status(signal)).connected, '请先完成统一认证，再转入后台。')
        const managed = new Set(await Promise.all(this.tabs.values()))
        check(
          ctx === this.context && ctx.pages().every((p) => managed.has(p) || p.url() === 'about:blank'),
          '请先完成并关闭另开的校园标签页，以免丢失选座或付款进度。',
        )
      }
      await this.start(signal, true, headless)
      // After the background check failed, show the portal promptly. Never infer authorization.
      this.restoring = mode === 'window'
    } finally {
      this.switching = false
    }
  }
  async hide(signal: AbortSignal) {
    if (!this.background) await this.changeMode(signal, 'background')
    const status = await this.status(signal)
    if (status.connected) return status
    // A failed handover must never leave the user at an invisible sign-in page.
    this.onReset?.()
    await this.changeMode(signal, 'login')
    const visible = await this.status(signal)
    return {
      ...visible,
      message: visible.connected
        ? '已恢复前台连接，请再次转入后台。'
        : '后台未能恢复校园登录。请在已打开的校园窗口完成门户验证。',
    }
  }
  private async foreground(signal: AbortSignal) {
    if (this.background) await this.changeMode(signal, 'window', true)
  }
  // Only a requested, read-only service may bring its own verification page
  // back. A concurrent operation keeps its browser and the manual handoff.
  private async verify(page: Page, site: Site, signal: AbortSignal, reason?: string): Promise<never> {
    signal.throwIfAborted()
    check(this.context === page.context(), reminder)
    if (this.background && (site === 'home' || interactive(site)) && this.users <= 1 && !this.switching) {
      await this.changeMode(signal, site === 'home' ? 'login' : 'window', true)
      const home = await this.tab('home', signal, 'auth')
      if (site === 'home' || !(await this.status(signal)).connected) {
        await home.bringToFront()
        this.onReset?.()
        throw new LoginRequired('请在校园窗口完成门户认证，再重新查询所需服务。')
      }
      const visible = await this.tab(site, signal, 'auth')
      return requireUser(visible, site, reason)
    }
    return requireUser(page, site, reason)
  }
  async openVerification(site: 'course' | 'space', signal: AbortSignal) {
    check(this.active && (await this.status(signal)).connected, reminder)
    await this.foreground(signal)
    if (!(await this.status(signal)).connected) throw new LoginRequired(reminder)
    const page = await this.tab(site, signal, 'auth')
    await page.bringToFront()
    return { opened: true, message: prompts[site] }
  }
  async readWindow<T>(signal: AbortSignal, read: (page: Page, timeout: number) => Promise<T>) {
    const home = await this.tab('home', signal)
    const page = await home.context().newPage()
    const close = () => {
      void page.close().catch(() => {})
    }
    signal.addEventListener('abort', close, { once: true })
    try {
      signal.throwIfAborted()
      return await read(page, Math.min(20000, this.config.queryTimeoutMs))
    } finally {
      signal.removeEventListener('abort', close)
      await page.close().catch(() => {})
    }
  }
  get publicBrowser() {
    return this.config.browser
  }
  // A browser fetch cannot inspect a manual redirect. Ask the authenticated
  // request context for just the first hop, never for the destination.
  async newsRoute(id: string, signal: AbortSignal) {
    if (!/^[a-z0-9_-]{1,101}$/i.test(id)) return
    const page = await this.tab('home', signal)
    const actual = new URL(page.url())
    const root = serviceRoot(actual, new URL(sites.home).origin)
    signal.throwIfAborted()
    const response = await page.context().request.get(root + 'f/info/route?id=' + id, {
      maxRedirects: 0,
      timeout: Math.min(this.config.queryTimeoutMs, 6000),
    })
    try {
      signal.throwIfAborted()
      if (response.status() === 302) return response.headers().location
    } finally {
      await response.dispose()
    }
  }
  async directory(signal: AbortSignal, target?: Service) {
    const release = this.hold()
    try {
      // A user-requested visit needs a visible browser. Restore directly in
      // that mode instead of first launching and then closing a headless one.
      if (target && !this.active && (await this.profile.enabled())) {
        await this.start(signal, true, false)
        this.restoring = true
      }
      if (target) await this.foreground(signal)
      const home = await this.tab('home', signal)
      check(!target || !this.background, '正在恢复校园连接，请稍后再打开入口。')
      return await serviceWindow(home, signal, Math.min(30000, this.config.queryTimeoutMs), target)
    } finally {
      release()
    }
  }
  async spaceNeedsEmail() {
    const page = await this.tabs.get('space')
    if (!page || page.isClosed() || !matches('space', new URL(page.url()))) return false
    return page.getByText(bindEmail).filter({ visible: true }).first().isVisible()
  }
  async login(signal: AbortSignal, remember = false, autoLogin = true) {
    if (this.closing || this.switching) throw new SessionChanging('校园会话正在切换，请稍后再试。')
    let expired = false
    if (!this.active) {
      // A saved profile can re-enter the protected dashboard without a visible window.
      // An explicit request to open an already active window still brings it forward.
      const restore = !remember && (await this.profile.enabled())
      await this.start(signal, remember, restore)
      if (restore && this.background) {
        const status = await this.status(signal)
        if (status.connected) return status
        expired = true
      }
    }
    const pending = this.context && backgroundAuth.get(this.context)?.site
    if (this.background) {
      await this.changeMode(signal, expired || pending === 'home' ? 'login' : 'window')
      // A fresh identity may be selected on the visible authentication page.
      if (pending || !(await this.status(signal)).connected) this.onReset?.()
    }
    check(!remember || this.remembered, '当前为临时窗口。请先退出，再选择保留登录。')
    // Persist an initial opt-out before navigation, even when the portal is down.
    if (remember && !autoLogin) await this.setAutoLogin(false)
    const home = await this.tab('home', signal, 'auth')
    const page =
      pending && pending !== 'home' && (await this.status(signal)).connected
        ? await this.tab(pending, signal, 'auth')
        : home
    await page.bringToFront()
    return {
      opened: true,
      remembered: this.remembered,
      message: this.remembered
        ? '已打开本机校园窗口。请检查连接，若学校要求，请重新验证。'
        : '已打开临时校园窗口。请完成统一认证并保留窗口，回到这里检查连接。',
    }
  }
  autoLoginEnabled() {
    return this.profile.autoLoginEnabled()
  }
  async loginSettings() {
    const settings = await this.profile.loginSettings()
    return {
      autoLogin: settings.autoLogin,
      windowsLogin: process.platform === 'win32' ? settings.windowsLogin : undefined,
      loginPaused: settings.loginPaused && !this.signingIn,
    }
  }
  async setAutoLogin(enabled: boolean, mode: 'master' | 'windows' | 'resume' = 'master') {
    check(
      !this.switching && !this.closing && !this.opening && !this.users && !this.signingIn,
      '有校园操作进行中，请稍后再更改自动登录。',
    )
    this.switching = true
    try {
      if (mode === 'windows' && enabled) await windowsLogin.check()
      await this.profile.setAutoLogin(enabled, mode)
      this.loginIssue = undefined
      if (enabled && this.background) this.restoreLogin = true
      return {
        ...(await this.loginSettings()),
        message:
          mode === 'resume'
            ? '已恢复自动登录，下次后台连接时生效。'
            : mode === 'windows'
              ? enabled
                ? '已允许后台使用指定的 Windows 凭据，下次恢复时生效。'
                : '已停用 Windows 凭据。'
              : enabled
                ? '已开启本机自动登录。'
                : '已关闭本机自动登录。',
      }
    } finally {
      this.switching = false
    }
  }
  // Explicit panel action only. The user picks the credential in Chrome's own UI.
  async chooseAccount(signal: AbortSignal) {
    check(this.active && this.remembered && (await this.profile.autoLoginEnabled()), '请先开启本机自动登录。')
    check(!this.switching && !this.closing && !this.users && !this.signingIn, '请等当前校园操作结束。')
    // A status check could create the home tab and start a second, background attempt.
    const current = await this.tabs.get('home')
    if (current && (await verifiedHome(current).catch(() => false)))
      return this.status(signal)
    if (this.background) await this.changeMode(signal, 'login')
    this.onReset?.()
    const release = this.hold()
    try {
      const home = await this.tab('home', signal, 'auth')
      check(!this.background && !this.signingIn && this.users === 1, '请等当前校园操作结束。')
      await home.bringToFront()
      await this.restoreHome(home, signal, true)
      const result = await this.status(signal)
      if (result.opened && !result.connected)
        result.message = (await this.profile.autoLoginEnabled())
          ? '未确认浏览器完整填充。请在校园窗口完成验证后检查连接。'
          : '登录未确认成功，已暂停自动登录，设置已保留。请在校园窗口核对。'
      return result
    } finally {
      release()
    }
  }
  private async restoreHome(page: Page, signal: AbortSignal, chooser = false) {
    const started = performance.now()
    const maySignIn = chooser || (this.background && this.restoreLogin)
    this.restoreLogin = false
    this.restoring = false
    let attempted = false
    let clicked = false
    let releaseLogin: (() => Promise<void>) | undefined
    this.signingIn = maySignIn
    try {
      this.loginIssue = undefined
      const settings = maySignIn ? await this.profile.loginSettings() : undefined
      const enabled = settings?.autoLogin && !settings.loginPaused
      const connected = await verifiedHome(page).catch(() => false)
      const windows = !!enabled && !chooser && this.background && settings.windowsLogin
      this.onLoginStep?.(
        '恢复',
        connected
          ? '会话有效'
          : !enabled
            ? '仅等待校方跳转'
            : chooser
              ? '前台选账号'
              : windows
                ? '后台 · 已允许 Windows 凭据'
                : '后台 · 仅浏览器填充',
        started,
      )
      const login = enabled && !connected && (await loginReady(page, signal, chooser, windows))
      if (enabled && !connected)
        this.onLoginStep?.(
          '表单',
          login
            ? login.native
              ? '浏览器完整填充'
              : '允许 Windows 填充'
            : (await onLoginForm(page).catch(() => false))
              ? '未满足安全填充条件'
              : '未出现可用表单',
          started,
        )
      if (login) {
        const { field, native } = login
        let entry: CampusLogin | undefined
        releaseLogin = async () => {
          // A rejected Windows login may leave the old inputs in the hidden page.
          // Never clear a native fill, a new document or a user's foreground form.
          if (!native && clicked && this.background && page.context() === this.context) {
            await field
              .evaluate((node) => {
                if (node === document.querySelector('#i_user') && node instanceof HTMLInputElement) {
                  const secret = node.form?.querySelector<HTMLInputElement>('#i_pass[type=password]')
                  if (secret) secret.value = ''
                  node.value = ''
                }
              })
              .catch(() => {})
          }
          await field.dispose()
        }
        try {
          if (!native) {
            signal.throwIfAborted()
            check(this.background && page.context() === this.context && !this.closing, reminder)
            const reading = performance.now()
            try {
              entry = await windowsLogin.read()
              this.onLoginStep?.('凭据', '已读取指定条目', reading)
            } catch (error) {
              this.onLoginStep?.('凭据', '读取未成功', reading)
              this.loginIssue = error instanceof Notice ? error.message : '无法读取指定的 Windows 凭据。'
              return
            }
          }
          signal.throwIfAborted()
          check(page.context() === this.context && !this.closing, reminder)
          // Disarm before the click. A failed or interrupted attempt must not loop on restart.
          await this.profile.setLoginPending(true)
          signal.throwIfAborted()
          check(page.context() === this.context && !this.closing, reminder)
          attempted = true
          // The handle cannot move to a replacement document. Never propagate browser errors with arguments.
          clicked = await field
            .evaluate(nativeLogin, entry ? { ...entry, replaceAccount: true } : ('submit' as const))
            .catch(() => false)
          this.onLoginStep?.('提交', clicked ? '已点击登录' : '未确认点击', started)
        } finally {
          if (entry) entry.account = entry.password = ''
        }
      }
      if (chooser && !attempted) return
      // A visible ID form still gets a redirect grace period. Count native fill time once.
      const form = !attempted && this.background && (await onLoginForm(page).catch(() => false))
      const timeout = attempted ? 6500 : Math.max(1, (form ? 1500 : 3000) - (performance.now() - started))
      const verified = await waitForPortal(page, timeout, signal)
      signal.throwIfAborted()
      this.onLoginStep?.(
        '核验',
        verified ? '门户已连接' : attempted ? '提交后未核实' : '未提交，门户待验证',
        started,
      )
      if (verified && page.context() === this.context && !this.closing) {
        if (attempted) await this.profile.setLoginPending(false)
        this.restoreLogin = this.background
      }
    } finally {
      await releaseLogin?.().catch(() => {})
      this.signingIn = false
    }
  }
  // Only the visible panel requests warmup. Queries share start() and the home tab.
  async warmup(signal: AbortSignal) {
    const started = performance.now()
    const reuse = this.active || !(await this.profile.autoLoginEnabled())
    this.onLoginStep?.('预热', reuse ? '复用当前状态' : '请求后台启动', started)
    if (reuse) return this.status(signal)
    const release = this.hold()
    try {
      if (!this.context) await this.start(signal, false, true)
      const status = await this.status(signal)
      if (status.background && !status.connected)
        status.message =
          this.loginIssue ??
          ((await this.profile.autoLoginEnabled())
            ? '未能自动连接。可选用浏览器保存的账号登录，或点「校园窗口」完成验证。'
            : '未确认登录成功，已暂停自动登录，设置已保留。请点「校园窗口」完成验证。')
      return status
    } finally {
      release()
    }
  }
  async status(signal: AbortSignal) {
    if (!this.active)
      return (await this.profile.enabled())
        ? {
            connected: false,
            remembered: true,
            message: '本机已保留校园资料，查询时会尝试后台连接。可点「恢复登录」检查授权。',
          }
        : { connected: false, message: loggedOut }
    const page = await this.tab('home', signal, 'auth')
    const verified = await verifiedHome(page).catch(() => false)
    return {
      opened: true,
      connected: verified,
      background: this.background || undefined,
      remembered: this.remembered,
      message: this.background
        ? verified
          ? '已在后台连接。需要本人操作时可点击「校园窗口」。'
          : (this.loginIssue ?? reauth)
        : verified
          ? '校园门户已连接。校园网、雨课堂等服务可能需要本人补充验证。'
          : '校园窗口已打开，请完成学校认证后重试。',
    }
  }
  // Use only the university's own handoffs in the current browser context.
  private async landing(site: Site, signal: AbortSignal) {
    switch (site) {
      case 'home':
        // INFO's public root can return its news page even for a valid session.
        // Re-enter the protected dashboard so the school can resume SSO.
        return this.remembered ? dashboard : sites.home
      case 'seat':
        return new URL('/cas/index.php?callback=' + encodeURIComponent(sites.seat), sites.seat).href
      case 'learn':
        return new URL('/', sites.learn).href
      case 'dorm':
        return 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/0a993de7e533cd43a594459abdcab27d/1'
      case 'academic': {
        const route =
          '/b/yyfw/vyyfwxx/info/portal_fg/common/onlineAppRedirect?machine=p&yyfwid=287C0C6D90ABB364CD5FDF1495199962'
        const result = await this.json('home', route, signal, { csrf: true })
        const link = result?.object?.roamingurl
        check(typeof link === 'string' && link, rejected)
        const url = new URL(link.replaceAll('&amp;', '&'), sites.home)
        check(
          matches('academic', url) || matches('home', url) || logicalUrl(url).origin === 'https://id.tsinghua.edu.cn',
          rejected,
        )
        return url.href
      }
      default:
        return sites[site]
    }
  }
  // Only an opted-in background read can refresh an expired INFO session.
  // Concurrent readers share the fixed dashboard navigation, never a redirect supplied by an API.
  private readonly renewals = new WeakMap<Page, Promise<boolean>>()
  private async renewHome(page: Page, signal: AbortSignal, expired = false) {
    const pending = this.renewals.get(page)
    if (pending) return pending
    if (!this.background || !this.restoreLogin || this.signingIn || this.switching || this.closing)
      return false
    const run = async () => {
      if (!(await this.profile.windowsEnabled())) return false
      if (expired) {
        if (this.users > 1 || !matches('home', new URL(page.url()))) return false
      } else {
        if (!(await onLoginForm(page).catch(() => false))) return false
        const user = page.locator('input#i_user[type=text]')
        if ((await user.count()) !== 1) return false
        if (
          !(await user.evaluate(nativeLogin, 'windows' as const, { timeout: 500 }).catch(() => false)) &&
          !(await user.evaluate(nativeLogin, 'ready' as const, { timeout: 500 }).catch(() => false))
        )
          return false
      }
      signal.throwIfAborted()
      check(this.context === page.context() && !this.closing && !this.switching, reminder)
      await page.goto(dashboard, {
        waitUntil: 'domcontentloaded',
        timeout: Math.min(this.config.queryTimeoutMs, 12000),
        signal,
      })
      await this.restoreHome(page, signal)
      return verifiedHome(page).catch(() => false)
    }
    const renewal = run().finally(() => this.renewals.delete(page))
    this.renewals.set(page, renewal)
    return renewal
  }
  private async tab(
    site: Site,
    signal: AbortSignal,
    purpose: 'auth' | 'read' | 'open' = 'open',
  ): Promise<Page> {
    const auth = purpose === 'auth'
    signal.throwIfAborted()
    if (!auth && !this.context) await this.start(signal, false, true)
    const context = this.context
    check(context, reminder)
    if (!auth && !(await this.status(signal)).connected) {
      const home = await this.tab('home', signal, 'auth')
      if (purpose !== 'read' || !(await this.renewHome(home, signal))) {
        if (this.background && (interactive(site) || site === 'academic') && this.users <= 1)
          return this.verify(home, 'home', signal)
        throw new LoginRequired(this.background ? (this.loginIssue ?? reauth) : reminder)
      }
    }
    const existing = this.tabs.get(site)
    let page = existing ? await existing : undefined
    if (!page || page.isClosed()) {
      const pending = (async () => {
        const destination = await this.landing(site, signal)
        signal.throwIfAborted()
        const blank =
          site === 'home' && this.remembered
            ? context.pages().find((p) => p.url() === 'about:blank')
            : undefined
        const openedPage = blank ?? (await context.newPage())
        try {
          if (resumableSites.has(site)) await openedPage.addInitScript(observeIdInteraction)
          await openedPage.goto(destination, {
            waitUntil: 'domcontentloaded',
            timeout: Math.min(30000, this.config.queryTimeoutMs),
          })
        } catch {
          await openedPage.close().catch(() => {})
          throw new Notice('学校页面未能打开，请检查校园网和系统开放时间。')
        }
        // Try the existing OJ authorization before starting an interactive SSO flow.
        if (!(site === 'oj' && this.background))
          await enterService(site, openedPage, new URL(sites[site]).origin, signal).catch(async (e) => {
            if (context === this.context && !openedPage.isClosed())
              this.tabs.set(site, Promise.resolve(openedPage))
            if (e instanceof Notice) throw e
            signal.throwIfAborted()
            return requireUser(openedPage, site)
          })
        if (site === 'home' && (this.background || this.restoring)) {
          await this.restoreHome(openedPage, signal)
        }
        return openedPage
      })()
      this.tabs.set(site, pending)
      try {
        page = await pending
      } catch (e) {
        if (this.tabs.get(site) === pending) this.tabs.delete(site)
        throw e
      }
    }
    signal.throwIfAborted()
    check(context === this.context, reminder)
    if (!auth && !(await this.serviceReady(page, site, signal))) {
      if (purpose !== 'read' || !(await this.resumeRead(page, site, signal)))
        return this.verify(page, site, signal)
    }
    if (!auth && site === 'network' && logicalUrl(new URL(page.url())).pathname === '/login')
      return this.verify(page, site, signal)
    return page
  }
  // Existing service tabs can still show an ID form after the portal signs in.
  // Re-enter via a fixed GET, never reload the current URL or repeat a business request.
  private readonly resumedTabs = new WeakSet<Page>()
  private readonly resuming = new WeakMap<Page, Promise<boolean>>()
  private async resumeRead(page: Page, site: Site, signal: AbortSignal) {
    let pending = this.resuming.get(page)
    if (!pending) {
      pending = this.resumeService(page, site, signal).finally(() => this.resuming.delete(page))
      this.resuming.set(page, pending)
    }
    const ready = await pending
    signal.throwIfAborted()
    check(this.context === page.context() && !this.closing, reminder)
    return ready
  }
  private async resumeService(page: Page, site: Site, signal: AbortSignal) {
    if (
      !resumableSites.has(site) ||
      this.resumedTabs.has(page) ||
      logicalUrl(new URL(page.url())).origin !== 'https://id.tsinghua.edu.cn' ||
      !(await page.evaluate(nativeLogin, 'idle' as const).catch(() => false))
    )
      return false
    signal.throwIfAborted()
    check(this.context === page.context() && !this.closing, reminder)
    this.resumedTabs.add(page)
    try {
      const destination = await this.landing(site, signal)
      signal.throwIfAborted()
      await page.goto(destination, {
        waitUntil: 'domcontentloaded',
        timeout: Math.min(12000, this.config.queryTimeoutMs),
        signal,
      })
      await enterService(site, page, new URL(sites[site]).origin, signal)
    } catch {
      signal.throwIfAborted()
      return false
    }
    return this.serviceReady(page, site, signal, true)
  }
  private async serviceReady(page: Page, site: Site, signal: AbortSignal, resumed = false) {
    signal.throwIfAborted()
    if (!matches(site, new URL(page.url()))) {
      // A short-lived sign-in form may still redirect automatically.
      const form = await onLoginForm(page).catch(() => false)
      if (!form || this.background || resumed)
        await page
          .waitForURL((url) => matches(site, url), {
            waitUntil: 'domcontentloaded',
            timeout: resumed ? 3500 : form ? 1500 : 6500,
            signal,
          })
          .catch((error) => {
            if (error.name !== 'TimeoutError') throw error
          })
    }
    signal.throwIfAborted()
    check(!page.isClosed() && this.context === page.context(), reminder)
    return matches(site, new URL(page.url()))
  }
  async show(site: Site, path: string, signal: AbortSignal) {
    const url = new URL(path, sites[site])
    check(url.origin === new URL(sites[site]).origin, '无效的校园地址。')
    await this.foreground(signal)
    const page = await this.tab(site, signal)
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.bringToFront()
    if (site === 'seat' && url.pathname === '/web/seat3') await this.handOff(site, page)
  }
  get sportsWebOnly() {
    return !!this.sportsWebTab && !this.sportsWebTab.isClosed()
  }
  async readSports(request: Query, signal: AbortSignal, remember = true) {
    const page = await this.tab('sport', signal)
    if (remember) this.sportsWebTab = page
    const started = performance.now()
    const records = request.action === 'mine' || request.action === 'lotteries'
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await sportsPage(page, request, signal, this.onVenueStep)
        if (records) this.onVenueStep?.('体育网页记录', result.partial ? '部分失败' : '已返回', started)
        return result
      } catch (e) {
        signal.throwIfAborted()
        if (records) this.onVenueStep?.('体育网页记录', '失败', started)
        if (e instanceof Notice) throw e
        check(!page.isClosed(), '体育页面已关闭，请重新查询。')
        if (
          !attempt &&
          (request.action === 'search' || request.action === 'catalog') &&
          e instanceof Error &&
          /navigation|context was destroyed|detached|Timeout/i.test(e.message)
        )
          continue
        throw new Notice('未能读取体育页面，请等场馆菜单加载完成后重新查询。')
      }
    }
  }
  // Handed-off tabs may contain the user's selection or a pending payment.
  // Subsequent reads must use a fresh tab within the same signed-in context.
  private async handOff(site: 'seat' | 'sport', page: Page) {
    const current = this.tabs.get(site)
    if (current && (await current) === page && this.tabs.get(site) === current) {
      this.tabs.delete(site)
      if (site === 'sport') this.sportsWebTab = undefined
    }
  }
  async openSportService(id: SportService, signal: AbortSignal) {
    await this.foreground(signal)
    const page = await this.tab('sport', signal)
    await openSportService(page, id, signal)
    await this.handOff('sport', page)
  }
  async openSport(
    id: string,
    title: string,
    date: string,
    start: string,
    end: string,
    signal: AbortSignal,
    target?: CourtTarget,
  ) {
    await this.foreground(signal)
    const page = await this.tab('sport', signal)
    await openSport(page, id, title, date, start, end, signal, target)
    await this.handOff('sport', page)
  }
  async reconnectSeat(signal: AbortSignal) {
    const page = await this.tab('seat', signal)
    await page.goto(await this.landing('seat', signal), { waitUntil: 'domcontentloaded', timeout: 20000 })
    await page
      .waitForURL((url) => matches('seat', url) && !url.pathname.includes('/cas/'), {
        waitUntil: 'domcontentloaded',
        timeout: 9000,
      })
      .catch(() => {})
    signal.throwIfAborted()
    if (!matches('seat', new URL(page.url()))) return requireUser(page, 'seat')
  }
  async cancelSeat(id: string, signal: AbortSignal) {
    check(/^\d+$/.test(id), '无法核对座位编号。')
    await this.show('seat', '/user/index/book', signal)
    const page = await this.tab('seat', signal)
    const cancel = page.locator('#list_' + id).getByText(/^取消(预约)?$/)
    check((await cancel.count()) === 1, '校方未提供唯一的取消入口。')
    signal.throwIfAborted()
    const handle = (d: import('playwright').Dialog) => {
      void (/取消/.test(d.message()) && d.type() === 'confirm' ? d.accept() : d.dismiss()).catch(() => {})
    }
    page.on('dialog', handle)
    try {
      await cancel.click({ timeout: 5000 })
      const modal = page
        .locator('[role=dialog]:visible,.modal:visible,.layui-layer:visible')
        .filter({ hasText: '取消' })
      if ((await modal.count()) === 1)
        await modal.getByText(/^(确认|确定|确认取消)$/).click({ timeout: 3000 })
      await page
        .getByText(/取消成功|已成功取消/)
        .first()
        .waitFor({ timeout: 6000 })
    } finally {
      page.off('dialog', handle)
    }
  }
  async visible(site: 'card', signal: AbortSignal) {
    const page = await this.tab(site, signal)
    const url = new URL('/userinfo', sites.card)
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20000 })
    if (!matches(site, new URL(page.url()))) return requireUser(page, site)
    // A skeleton with a balance label appears before the numeric amount.
    const value = await page
      .waitForFunction(
        () => {
          const found = document.body.innerText.match(
            /(?:校园卡余额|卡余额|账户余额|可用余额|余额)\s*[：:]?\s*[￥¥]?\s*-?\d+(?:\.\d{1,2})?(?![\d.])\s*元?/,
          )
          return found?.[0] || false
        },
        undefined,
        { timeout: 9500 },
      )
      .then((h) => h.jsonValue())
      .catch(() => false)
    signal.throwIfAborted()
    if (typeof value !== 'string') return requireUser(page, site)
    return value
  }
  async network(signal: AbortSignal) {
    const page = await this.tab('network', signal)
    await page.goto(sites.network, { waitUntil: 'domcontentloaded', timeout: 18000 })
    signal.throwIfAborted()
    if (!matches('network', new URL(page.url()))) return this.verify(page, 'network', signal)
    const grid = page.locator('#w3-container table').first()
    const account = grid.locator('td[data-col-seq]').first()
    const prompt = page.locator('input[type=password]:visible').first()
    await account
      .or(prompt)
      .first()
      .waitFor({ timeout: 4000, signal })
      .catch((e) => {
        if (e.name !== 'TimeoutError') throw e
      })
    signal.throwIfAborted()
    if (
      !matches('network', new URL(page.url())) ||
      (await prompt.isVisible()) ||
      logicalUrl(new URL(page.url())).pathname === '/login'
    )
      return this.verify(page, 'network', signal)
    check(await account.isVisible(), '校园网自助服务未显示账户概览，请稍后重查。')
    // Only return the account summary, never the table of connected devices.
    return grid.evaluate((el) => '<div id="w3-container">' + el.outerHTML + '</div>')
  }
  text(site: Site, path: string, signal: AbortSignal, opts: Options = {}) {
    return this.read(site, path, signal, opts, (text) => text)
  }
  private async read<T>(
    site: Site,
    path: string,
    signal: AbortSignal,
    opts: Options,
    decode: (raw: string) => T | typeof needsSignIn,
  ): Promise<T> {
    check(path.startsWith('/') && !path.startsWith('//') && !path.includes('\\'), '无效的校园地址。')
    const started = performance.now()
    const page = await this.tab(site, signal, opts.body || opts.form ? 'open' : 'read')
    if (performance.now() - started >= 250) {
      if (site === 'seat') this.onVenueStep?.('座位页面准备','已就绪', started)
      if (site === 'sport' || site === 'space')
        this.onVenueStep?.(site === 'sport' ? '体育页面准备' : '研讨间页面准备', '已就绪', started)
    }
    const current = logicalUrl(new URL(page.url()))
    const origin = current.origin
    check(matches(site, current) && new URL(path, origin).origin === origin, '无效的校园地址。')
    const timeout = Math.min(opts.timeout ?? Infinity, this.config.queryTimeoutMs)
    const stop = () => {
      void page.close().catch(() => {})
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      const request = async () =>
        page.evaluate(
          async ({ path, origin, root, opts, timeout, manualRedirect, sportsRead }) => {
            if (!(location.origin + location.pathname + '/').startsWith(root)) throw Error('origin changed')
            const target = new URL(path, origin)
            const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' }
            if (
              origin === 'https://pro.yuketang.cn' &&
              (target.pathname.startsWith('/mooc-api/v1/lms/exercise/get_exercise_list/') ||
                target.pathname === '/v/exam/cover')
            )
              headers.XTBZ = 'ykt'
            if (opts.csrf) {
              const el = document.querySelector<HTMLInputElement>('input[name="_csrf"]')
              const meta = document.querySelector<HTMLMetaElement>('meta[name="_csrf"]')
              const anchor = document.querySelector<HTMLAnchorElement>('a[href*="_csrf="]')
              // INFO and Learn can supply the anti-CSRF field only through the
              // page's XSRF-TOKEN. Use it in this same-origin request only.
              const field = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/)?.[1]
              const csrf =
                el?.value ||
                meta?.content ||
                (anchor ? new URL(anchor.href).searchParams.get('_csrf') : null) ||
                (field && decodeURIComponent(field))
              if (!csrf) return { code: 401, text: '' }
              target.searchParams.set('_csrf', csrf)
            }
            const method = opts.body || opts.form ? 'POST' : 'GET'
            if (opts.client) {
              // When a site provides its own request client, let the site's code handle its session.
              const requestClient = () => {
                const app = (document.querySelector('#app') as any)?.__vue__
                return app?.$http ?? app?.$axios
              }
              // Only known reads can use the school client while unrelated assets load.
              const early = method === 'GET' || sportsRead
              const ready = () =>
                document.readyState === 'complete' ||
                (early && typeof requestClient()?.request === 'function')
              if (!ready()) {
                await new Promise<void>((resolve) => {
                  const finish = () => {
                    clearTimeout(deadline)
                    clearInterval(poll)
                    window.removeEventListener('load', finish)
                    resolve()
                  }
                  const deadline = setTimeout(finish, 2500)
                  const poll =
                    early
                      ? setInterval(() => {
                          if (ready()) finish()
                        }, 75)
                      : undefined
                  window.addEventListener('load', finish, { once: true })
                })
              }
              const http = requestClient()
              if (typeof http?.request === 'function') {
                const response = await http.request({ url: target.href, method, data: opts.body, timeout })
                const value = response?.config && response?.status ? response.data : response
                return { code: 200, text: JSON.stringify(value) ?? '' }
              }
            }
            if (opts.body) headers['Content-Type'] = 'application/json'
            const resp = await fetch(target, {
              method,
              headers,
              credentials: 'same-origin',
              mode: 'same-origin',
              redirect: manualRedirect ? 'manual' : 'error',
              signal: AbortSignal.timeout(timeout),
              body: opts.form
                ? new URLSearchParams(opts.form)
                : opts.body
                  ? JSON.stringify(opts.body)
                  : undefined,
            })
            if (manualRedirect && resp.type === 'opaqueredirect') return { code: 401, text: '' }
            if (
              target.pathname === '/v2/api/activity/room-tickets' &&
              [200, 201].includes(resp.status) &&
              method === 'POST'
            ) {
              const id = resp.headers.get('location')?.split('/').at(-1)
              if (id) return { code: 201, text: JSON.stringify({ id }) }
            }
            if (resp.status === 204)
              return { code: 204, text: method === 'POST' && opts.body ? '{"empty":true}' : '' }
            const contentType = resp.headers.get('content-type') || ''
            const program =
              method === 'GET' &&
              /^https?:\/\/zhjw\.cic\.tsinghua\.edu\.cn$/.test(origin) &&
              /^\/jhBks\.vjhBksPyfakcbBs\.do\?m=index2&theModule=pyfa&p_fajhh=\d{1,24}$/.test(path)
            // Detailed plans contain megabytes of unrelated markup. Keep the ordinary 8 MiB cap
            // and reduce only this fixed, read-only response inside an inert template.
            const limit = (program ? 16 : 8) * 1024 * 1024
            if (Number(resp.headers.get('content-length')) > limit) return { code: 413, text: '' }
            const encoding =
              /gbk|gb2312|gb18030/i.test(contentType) || (opts.gbk && !/utf-?8/i.test(contentType))
                ? 'gb18030'
                : 'utf-8'
            const decoder = new TextDecoder(encoding)
            const reader = resp.body?.getReader()
            let text = ''
            let bytes = 0
            while (reader) {
              const part = await reader.read()
              if (part.done) break
              bytes += part.value.byteLength
              if (bytes > limit) {
                await reader.cancel()
                return { code: 413, text: '' }
              }
              text += decoder.decode(part.value, { stream: true })
            }
            text += decoder.decode()
            if (!program) return { code: resp.status, text }
            if (!resp.ok) return { code: resp.status, text: '' }
            if (
              /电子身份服务系统|id\.tsinghua\.edu\.cn\/f\/login|type\s*=\s*["']password["']/i.test(
                text.slice(0, 12000),
              )
            )
              return { code: 401, text: '' }
            const template = document.createElement('template')
            template.innerHTML = text
            const table = document.createElement('table')
            const rows = template.content.querySelectorAll<HTMLTableRowElement>('#content_1 table tr.trr2')
            if (rows.length > 10000) return { code: 413, text: '' }
            for (const row of rows) {
              const clean = table.insertRow()
              clean.className = 'trr2'
              const cells = Array.from(row.cells)
              // Only course group, type, code, title and credit columns are needed.
              const first = cells.length === 5 || cells.length >= 9
              for (const cell of cells.slice(0, first ? 5 : 3)) {
                cell
                  .querySelectorAll('script,style,input,button,select,textarea')
                  .forEach((el) => el.remove())
                const value = cell.textContent?.trim() ?? ''
                if (value.length > 512) return { code: 413, text: '' }
                clean.insertCell().textContent = value
              }
            }
            return { code: resp.status, text: '<div id="content_1">' + table.outerHTML + '</div>' }
          },
          {
            origin,
            root: serviceRoot(new URL(page.url()), origin),
            sportsRead: site === 'sport' && !!opts.body && !opts.form && sportsReads.has(path),
            path,
            opts,
            timeout,
            manualRedirect:
              (site === 'home' ||
                site === 'course' ||
                site === 'space' ||
                site === 'rain' ||
                site === 'oj' ||
                site === 'dorm') &&
              !opts.body &&
              !opts.form,
          },
        )
      const first = await request().catch(async (error) => {
        // The library CAS landing page, like Rain, can navigate after DOMContentLoaded.
        // Replay a single interrupted GET only after the same service has settled.
        const readOnly =
          site === 'rain' ||
          (site === 'seat' && path.startsWith('/api.php/v3areas/')) ||
          (site === 'academic' && /^\/jhBks\.vjhBksPyfa(?:b|kcb)Bs\.do\?m=(?:grPyfabks|index2)&/.test(path))
        if (
          !readOnly ||
          opts.body ||
          opts.form ||
          !(error instanceof Error) ||
          !/execution context was destroyed|cannot find context with specified id/i.test(error.message)
        )
          throw error
        signal.throwIfAborted()
        // The old execution context can disappear before Playwright observes
        // the new document. A load-state check alone can still see the old one.
        if (logicalUrl(new URL(page.url())).href === current.href)
          await page
            .waitForEvent('framenavigated', {
              predicate: (frame) => frame === page.mainFrame(),
              timeout: 1500,
              signal,
            })
            .catch((e) => {
              if (e.name !== 'TimeoutError') throw e
            })
        await page.waitForLoadState('domcontentloaded', { timeout: 5000, signal })
        signal.throwIfAborted()
        if (
          page.isClosed() ||
          page.context() !== this.context ||
          logicalUrl(new URL(page.url())).origin !== origin ||
          !matches(site, new URL(page.url()))
        )
          throw error
        return request()
      })
      const parse = (result: Awaited<typeof first>) => {
        signal.throwIfAborted()
        if (
          [401, 403].includes(result.code) ||
          /电子身份服务系统|id\.tsinghua\.edu\.cn\/f\/login|type\s*=\s*["']password["']/i.test(
            result.text.slice(0, 12000),
          )
        ) {
          return needsSignIn
        }
        if (site === 'room' && !opts.body && [400, 404].includes(result.code)) return requireUser(page, site)
        if (result.code === 413 && !opts.body && !opts.form)
          throw new Notice('校方返回的内容过大（413），无法安全读取整页。')
        check(
          result.code >= 200 && result.code < 300,
          '学校未确认请求（HTTP ' + result.code + '），请检查服务权限和开放时间。',
        )
        return decode(result.text)
      }
      if (
        site === 'course' &&
        !opts.body &&
        !opts.form &&
        /登录超时|尚未登录|请重新登录/.test(first.text.slice(0, 12000))
      )
        return this.verify(page, site, signal)
      const value = parse(first)
      if (site === 'space' && !opts.body && !opts.form && value && typeof value === 'object') {
        const reply = value as { msg?: unknown; message?: unknown }
        const notice = reply.msg ?? reply.message
        if (typeof notice === 'string' && bindEmail.test(notice))
          return this.verify(page, site, signal, emailPrompt)
      }
      if (value !== needsSignIn) return value
      if (
        site === 'home' &&
        first.code === 401 &&
        !opts.body &&
        !opts.form &&
        (await this.renewHome(page, signal, true))
      ) {
        signal.throwIfAborted()
        const retried = parse(await request())
        if (retried !== needsSignIn) return retried
      }
      // Retry only this read, once, after the official OJ entry redirects back.
      // Never navigate to a redirect supplied by an API response or replay a write.
      if (
        site === 'oj' &&
        path === '/api/course/list' &&
        !opts.body &&
        !opts.form &&
        this.background &&
        this.context === page.context() &&
        this.users <= 1 &&
        !this.switching &&
        (await enterService(site, page, origin, signal)) &&
        (await this.serviceReady(page, site, signal))
      ) {
        const retried = parse(await request())
        if (retried !== needsSignIn) return retried
      }
      return this.verify(page, site, signal)
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  async json(site: Site, path: string, signal: AbortSignal, opts: Options = {}): Promise<any> {
    return this.read(site, path, signal, opts, (raw) => {
      if (!raw && opts.body) throw new Notice('学校没有返回操作回执，请核对记录。')
      const external = site === 'rain' || site === 'oj' || site === 'space'
      if (external && /^\s*<(?:!doctype\s+html|html|form|script)\b/i.test(raw)) return needsSignIn
      let data
      try {
        data = JSON.parse(raw)
      } catch {
        throw new Notice(
          site === 'room' ? roomAccess : '学校未返回可读取的数据，请检查校园窗口中的授权状态。',
        )
      }
      if (
        external &&
        ([401, 403].includes(Number(data?.code)) ||
          (site === 'rain' && (Number(data?.errcode) === 401000 || Number(data?.code) === 50000)))
      )
        return needsSignIn
      if (site === 'rain' && data?.errcode != null && Number(data.errcode) !== 0)
        throw new Notice('雨课堂未能提供数据，请稍后重查。')
      return data
    })
  }
}
