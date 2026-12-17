import type { BrowserContext, Locator, Page } from 'playwright'
import { check, ServiceVerification } from './input.ts'
import type { Site } from './portal.ts'
import type { CampusLogin } from './windows-login.ts'
import { logicalUrl } from './webvpn.ts'

export const prompts: Partial<Record<Site, string>> = {
  course: '本科选课需要本人验证。请在校园窗口完成选课系统认证，再重查。教务日程授权与选课分开。',
  academic: '教务日程需要本人验证。请在校园窗口完成教务认证后重查。',
  dorm: '宿舍电费需要本人验证。请在校园窗口的宿舍服务页完成学校验证，再点击「查询宿舍电费」。',
  network: '校园网需要单独验证。请在校园窗口的校园网自助服务页完成登录和验证码，再刷新查询。',
  rain: '雨课堂需要单独验证。请在校园窗口的雨课堂页面扫码，再刷新查询。',
  room: '当前会话没有活动室网页授权。C 楼及南区活动室请按校方说明在「学生清华」小程序内申请或取消。',
  sport: '体育场馆需要校方验证。请在当前窗口完成场馆页面的验证后重查。',
  space: '研讨间需要图书馆授权。请在校园窗口确认，若提示绑定邮箱，请本人完成后重查。',
  seat: '图书馆座位会话已到期，请在当前校园窗口完成学校验证后重查。',
  card: '校园卡需要本人验证。请在当前窗口完成学校要求的验证，再刷新查询。',
  learn: '网络学堂需要确认身份。请在当前窗口完成学校要求的验证，再刷新查询。',
  oj: 'OJ 需要课程平台授权。请在校园窗口的 OJ 标签页完成清华身份验证后重查。',
}
// Only a known site key crosses the transition, never a page URL or its form.
export const backgroundAuth = new WeakMap<BrowserContext, { site?: Site }>()
export const emailPrompt =
  '研讨间系统要求绑定邮箱。请本人在校园窗口的个人中心核对并完成绑定后重查，尚未确认预约资格。'
export const bindEmail =
  /请(?:您)?(?:先|尽快|前往个人中心)?(?:完成)?绑定(?:电子)?邮箱|(?:未绑定|尚未绑定)(?:电子)?邮箱|邮箱(?:尚未|未)绑定/
export async function requireUser(page: Page, site: Site, reason?: string): Promise<never> {
  const pending = backgroundAuth.get(page.context())
  if (pending) {
    pending.site = site
    throw new ServiceVerification(
      (reason ?? prompts[site] ?? '该服务需要本人验证。') + ' 请点击「校园窗口」或使用 login 打开对应页面。',
    )
  }
  if (site === 'room' && logicalUrl(new URL(page.url())).origin === 'https://student.tsinghua.edu.cn') {
    // Use the official service guide (including the university's own QR code).
    // The signed-in web portal may still lack access to mobile reservations.
    const link = page
      .locator('div:visible')
      .filter({ hasText: /^C楼.南区预约$/ })
      .last()
      .locator('..')
      .locator('a')
    const target = await link
      .evaluateAll((nodes) => (nodes.length === 1 ? (nodes[0] as HTMLAnchorElement).href : ''))
      .catch(() => '')
    if (target && logicalUrl(new URL(target)).origin === 'https://student.tsinghua.edu.cn') {
      if (
        !(await page
          .getByText(/微信小程序/)
          .first()
          .isVisible())
      ) {
        await link.click({ timeout: 3500 }).catch(() => {})
        await page
          .getByText(/微信小程序/)
          .first()
          .waitFor({ timeout: 3000 })
          .catch(() => {})
      }
    }
  }
  await page.bringToFront().catch(() => {})
  throw new ServiceVerification(
    reason ?? prompts[site] ?? '学校尚未授权该服务，请在同一校园窗口核对访问权限。',
  )
}

// Only activate the site's own SSO entry. Do not fill identity forms, enter
// verification codes or accept terms. These all remain in the user's window.
export async function enterService(site: Site, page: Page, origin: string, signal: AbortSignal) {
  const here = () => logicalUrl(new URL(page.url())).origin === origin
  if (!here()) return
  signal.throwIfAborted()
  // An alternate signed-in header can replace the usual menu. This only shortens the
  // UI wait; the service response and any binding prompt are checked separately.
  async function waitForHeader(entry: Locator, timeout: number) {
    await entry
      .or(page.locator('a[href*="logout"],[aria-label="退出登录"]'))
      .filter({ visible: true })
      .first()
      .waitFor({ timeout, signal })
      .catch((error) => {
        if (error.name !== 'TimeoutError') throw error
      })
    signal.throwIfAborted()
  }
  if (site === 'room') {
    const enter = page.getByText('去登录', { exact: true })
    await waitForHeader(enter, 2200)
    if (here() && (await enter.count()) === 1 && (await enter.isVisible())) {
      signal.throwIfAborted()
      await enter.click({ timeout: 4000 })
      await page.waitForURL((u) => logicalUrl(u).origin !== origin, { timeout: 2500 }).catch(() => {})
    }
    return
  }
  if (site === 'oj') {
    const entry = await page
      .evaluate(async () => {
        const res = await fetch('/api/user/oauth/info', {
          mode: 'same-origin',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        })
        const { tsinghua } = await res.json()
        return tsinghua?.enable ? tsinghua.url : null
      })
      .catch(() => null)
    if (typeof entry !== 'string') return
    const url = new URL(entry)
    check(
      url.origin === 'https://id.tsinghua.edu.cn' &&
        !url.username &&
        !url.password &&
        url.pathname.startsWith('/do/off/ui/auth/login/form/'),
      'OJ 未提供清华统一认证入口。',
    )
    signal.throwIfAborted()
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20000, signal })
    return true
  }
  if (site === 'space') {
    await waitForHeader(page.getByText('个人中心', { exact: true }).or(page.getByText(bindEmail)), 8000)
    return
  }
  if (!['sport', 'card', 'learn'].includes(site)) return
  const entry =
    site === 'sport'
      ? page.getByText('统一身份认证登录', { exact: true })
      : site === 'learn'
        ? page.locator('input[type="button"][value*="登"],input[type="submit"][value*="登"]')
        : page.locator('a').filter({ hasText: /^\s*登\s*录\s*$/ })
  const button = entry.filter({ visible: true })
  if (site === 'sport') {
    // A signed-in header does not render the login button. The API and
    // page still independently enforce authorization after this wait.
    await waitForHeader(button.or(page.getByText('个人中心', { exact: true })), 3000)
  }
  signal.throwIfAborted()
  if (
    !here() ||
    (await button.count()) !== 1 ||
    (await page.locator('input[type="password"]:visible').count())
  )
    return
  if (site === 'learn' && !/^登\s*录$/.test((await button.inputValue()).trim())) return
  signal.throwIfAborted()
  await button.click({ timeout: 4500 })
  if (site === 'learn')
    await page
      .waitForURL(
        (u) => logicalUrl(u).origin !== origin || logicalUrl(u).pathname.includes('/student/'),
        {
          timeout: 8500,
          waitUntil: 'domcontentloaded',
        },
      )
      .catch(() => {})
  if (site === 'card')
    await page
      .getByText(/退\s*出/)
      .first()
      .waitFor({ timeout: 8500 })
      .catch(() => {})
  if (site === 'sport')
    await page
      .getByText('场地预约', { exact: true })
      .first()
      .waitFor({ timeout: 8500, state: 'attached' })
      .catch(() => {})
}

// Browser automation itself can mark a tab as activated. Watch only for
// interaction events, without reading or storing their targets or values.
export function observeIdInteraction() {
  if (location.origin !== 'https://id.tsinghua.edu.cn' || window.top !== window) return
  const key = Symbol.for('one-thu:idle-id')
  Object.defineProperty(window, key, { configurable: true, value: true })
  const touched = () => {
    Reflect.deleteProperty(window, key)
  }
  for (const event of ['pointerdown', 'keydown', 'input', 'submit'])
    window.addEventListener(event, touched, { capture: true, once: true })
}

// Runs on the pinned official form. Never return input values to the host.
export function nativeLogin(
  field: Element | 'idle',
  action?: 'suggest' | 'ready' | 'submit' | 'windows' | (CampusLogin & { replaceAccount?: boolean }),
): boolean {
  if (
    window.top !== window ||
    location.origin !== 'https://id.tsinghua.edu.cn' ||
    !location.pathname.startsWith('/do/off/ui/auth/login/form/')
  )
    return false
  const visible = (element: Element) =>
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'
  const user = document.querySelector<HTMLInputElement>('input#i_user[type=text]')
  const password = document.querySelector<HTMLInputElement>('input#i_pass[type=password]')
  const form = user?.form
  if (
    !user ||
    !password ||
    !form ||
    form !== password.form ||
    new URL(form.action).origin !== location.origin ||
    ![user, password].every(visible)
  )
    return false
  const blocked = () =>
    Array.from(document.querySelectorAll('input,textarea,select,[role=dialog],iframe,[role=alert]')).some(
      (element) =>
        visible(element) &&
        element !== user &&
        element !== password &&
        !element.matches('input[type=checkbox]:not(:required)'),
    )
  if (blocked()) return false
  if (field === 'idle') return Object.hasOwn(window, Symbol.for('one-thu:idle-id'))
  if (field !== user) return false
  if ([user, password].some((input) => input.disabled || input.readOnly)) return false
  const loginButtons = () =>
    Array.from(form.querySelectorAll<HTMLAnchorElement>('a.btn.btn-primary')).filter(
      (button) =>
        visible(button) &&
        /^登\s*录$/.test(button.innerText.trim()) &&
        !button.matches('[aria-disabled=true],.disabled') &&
        (!button.hasAttribute('href') ||
          button.getAttribute('href')?.startsWith('#') ||
          /^javascript:void\(0\);?$/i.test(button.getAttribute('href') ?? '')),
    )
  const buttons = loginButtons()
  if (buttons.length !== 1) return false
  const filled = (input: HTMLInputElement) => input.matches(':autofill:enabled')
  if (action === 'suggest') return !filled(user) && !filled(password)
  if (action === 'windows' || typeof action === 'object') {
    // INFO may remember the account alone without marking it as a Chrome autofill.
    // Only the opted-in background path can replace it, never a password or native fill.
    const challenge = () =>
      !!document.querySelector('dialog[open],[aria-modal=true],input[autocomplete=one-time-code]') ||
      /验证码|滑块验证|安全验证|动态口令|二次认证|短信验证|登录失败|密码错误/.test(document.body.innerText)
    if (
      !window.isSecureContext ||
      !document.hasFocus() ||
      document.querySelectorAll('#i_user,#i_pass').length !== 2 ||
      challenge() ||
      filled(user) ||
      filled(password) ||
      password.value.length > 0
    )
      return false
    if (action === 'windows') return true
    const { account, password: secret, replaceAccount } = action
    if (!account || !secret || (user.value.length && !replaceAccount)) return false
    let submitted = false
    let written = false
    try {
      const valid = () =>
        form.isConnected &&
        user.form === form &&
        password.form === form &&
        user === document.querySelector('input#i_user[type=text]:enabled') &&
        password === document.querySelector('input#i_pass[type=password]:enabled') &&
        new URL(form.action).origin === location.origin &&
        [user, password].every(visible) &&
        !blocked() &&
        !challenge()
      if (replaceAccount && user.value.length) user.value = ''
      for (const input of [user, password]) {
        if (!valid() || input.value.length || filled(input) || (input === password && user.value !== account))
          return false
        input.value = input === user ? account : secret
        if (input === password) written = true
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }
      // Input handlers may synchronously replace the form or trigger a challenge.
      const current = loginButtons()
      if (
        user.value !== account ||
        password.value !== secret ||
        !valid() ||
        !buttons[0].isConnected ||
        !form.contains(buttons[0]) ||
        form.querySelector(':invalid') ||
        current.length !== 1 ||
        current[0] !== buttons[0]
      )
        return false
      buttons[0].click()
      submitted = true
      return true
    } finally {
      if (!submitted) {
        if (user.value === account) user.value = ''
        if (written && password.value === secret) password.value = ''
      }
    }
  }
  if (!filled(user) || !filled(password) || form.querySelector(':invalid')) return false
  if (action === 'submit') buttons[0].click()
  return true
}
