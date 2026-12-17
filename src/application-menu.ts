import type { Page } from 'playwright'
import { check, LoginRequired, Notice } from './input.ts'
import { schoolAddress, type Service } from './directory.ts'
import { logicalUrl } from './webvpn.ts'

export const dashboard = 'https://info.tsinghua.edu.cn/f/info/gxfw_fg/common/index'
const unavailable = '未能读取 INFO 应用导航，请在校园窗口检查登录及门户页面。'
const changed = '当前目录中没有唯一对应的入口，请刷新门户目录后核对分类和名称。'
const stalled = '校方尚未显示跳转结果，请在校园窗口检查访问提示，插件不会自动重试。'

// INFO switches to a role-specific route when 应用导航 loads.
function onPortal(page: Page) {
  const url = logicalUrl(new URL(page.url()))
  return (
    url.origin === new URL(dashboard).origin &&
    (url.origin + url.pathname === dashboard ||
      /^\/f\/info\/portal_fg\/[a-z_]+\/yyfwxxindex$/.test(url.pathname))
  )
}

// A separate tab keeps the managed home page and unfinished forms intact.
// Read visible names only, never javascript: targets, per-user IDs or favorite controls.
export async function applicationMenu(page: Page, signal: AbortSignal, timeout: number) {
  if (!onPortal(page)) throw new LoginRequired('请在校园窗口完成 INFO 门户认证后重试。')
  const menu = page.locator('.nav-tabs li > a:visible').filter({ hasText: /^\s*应用导航\s*$/ })
  const groups = page.locator('li.alllist:visible')
  try {
    await menu.waitFor({ timeout, signal })
    signal.throwIfAborted()
    check(onPortal(page), unavailable)
    await menu.click({ timeout, signal })
    await page.locator('li.alllist > dd > a > span:visible').first().waitFor({ timeout, signal })
  } catch {
    signal.throwIfAborted()
    throw new Notice(unavailable)
  }
  check(onPortal(page), unavailable)
  const rows = await groups.evaluateAll((groups) => {
    const label = (el: Element | null) => {
      const text = (el as HTMLElement | null)?.innerText?.trim().replace(/\s+/g, ' ') ?? ''
      return text.length <= 96 && !/[\p{C}<>@\x60]|https?:|\d{5}/iu.test(text) ? text : ''
    }
    return groups.flatMap((group) => {
      const category = label(group.querySelector(':scope > dt.title'))
      if (!category || category.length > 24 || category === '校方网站') return []
      return Array.from(group.querySelectorAll(':scope > dd > a > span'))
        .filter((item) => item.getBoundingClientRect().width > 0)
        .map((item) => ({ category, name: label(item) }))
        .filter((item) => item.name)
    })
  })
  check(rows.length, unavailable)
  return rows
}

const exact = (text: string) =>
  new RegExp('^\\s*' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+') + '\\s*$')

export async function follow(page: Page, target: Service, signal: AbortSignal, timeout: number) {
  // Require one exact group/label on the live portal. The adjacent button changes favorites.
  const group = page.locator('li.alllist:visible').filter({
    has: page.locator('dt.title', { hasText: exact(target.category) }),
  })
  const item = group.locator(':scope > dd > a > span:visible').filter({ hasText: exact(target.name) })
  check((await item.count()) === 1 && onPortal(page), changed)
  signal.throwIfAborted()
  const initial = logicalUrl(new URL(page.url())).href
  const next = Promise.any([
    page.waitForEvent('popup', { timeout, signal }),
    page
      .waitForURL((url) => logicalUrl(url).href !== initial, { waitUntil: 'commit', timeout, signal })
      .then(() => page),
  ]).catch(() => undefined)
  await item.click({ timeout, signal, noWaitAfter: true })
  const dest = await next
  signal.throwIfAborted()
  check(dest, stalled)
  if (dest.url() === 'about:blank')
    await dest
      .waitForURL((url) => url.href !== 'about:blank', { waitUntil: 'commit', timeout, signal })
      .catch(() => {})
  if (dest !== page && !page.isClosed() && logicalUrl(new URL(page.url())).href === initial) await page.close().catch(() => {})
  return dest
}

export async function serviceWindow(home: Page, signal: AbortSignal, timeout: number, target?: Service) {
  const fixed = target && schoolAddress(target)
  check(fixed || target?.category !== '校方网站', changed)
  const page = await home.context().newPage()
  let handedOff = false
  try {
    signal.throwIfAborted()
    const response = await page.goto(fixed ?? dashboard, { waitUntil: 'domcontentloaded', timeout })
    signal.throwIfAborted()
    check(response?.ok(), '校方入口暂不可用，请核对校园网或稍后再试。')
    let destination = page
    if (!fixed) {
      const rows = await applicationMenu(page, signal, Math.min(timeout, 12000))
      if (!target) return { services: rows }
      check(
        rows.filter((r) => r.category === target.category && r.name === target.name).length === 1,
        changed,
      )
      handedOff = true
      destination = await follow(page, target, signal, Math.min(timeout, 10000))
    }
    signal.throwIfAborted()
    const url = logicalUrl(new URL(destination.url()))
    check(/^https?:$/.test(url.protocol) && !url.username && !url.password, stalled)
    await destination.bringToFront()
    handedOff = true
    if (!url.hostname.endsWith('.tsinghua.edu.cn'))
      return { status: 'stopped', message: '校方跳转到了校外站点，请先核对网址和身份，插件已停止操作。' }
    const verification = url.hostname === 'id.tsinghua.edu.cn' && target?.name !== '用户电子身份服务'
    return {
      status: verification ? 'verification' : 'opened',
      message: verification
        ? '已打开校方认证页，请在校园窗口完成验证。插件未提交业务。'
        : '已打开「' + target!.name + '」入口，权限和办理结果以校方页面为准。插件未提交业务。',
    }
  } finally {
    if (!handedOff) await page.close().catch(() => {})
  }
}
