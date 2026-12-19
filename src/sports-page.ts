import type { Page, Request } from 'playwright'
import { check, Notice, ServiceVerification, type Query } from './input.ts'
import { beijing, sportServices, type SportService } from './shared.ts'
import { backgroundAuth, requireUser } from './handoff.ts'

const home = 'https://www.sports.tsinghua.edu.cn/venue/#/home'
const api = new URL('/venue/site/api/', home).href
const scenes = '.list .text'
const slotsPaths = ['reserve/current/page', 'reserve/cross/detail']
const menuChanged = '校方场馆菜单未能展开，请回到体育首页核对运动名称后重查。'
const dayClosed = '学校尚未开放该日期，请选择其他日期。'
const wrongDay = '学校返回的日期与查询不一致，未展示其他日期的时段。'
const wrongScene = '学校返回的场馆与所选场馆不一致，请重新查询。'
const unavailable = '未能读取场馆时段，请在校园窗口查看场馆提示后重查。'
const same = (page: Page) => new URL(page.url()).origin === new URL(home).origin
const onDay = (value: unknown, date: string) => String(value).replaceAll('-', '') === date.replaceAll('-', '')
type Data = Record<string, any>
export type VenueTiming = (
  stage:
    | '座位页面准备'
    | '座位目录'
    | '座位楼层'
    | '座位重新连接'
    | '体育接口'
    | '体育网页菜单'
    | '体育网页场次'
    | '体育网页记录'
    | '研讨间接口'
    | '体育页面准备'
    | '研讨间页面准备',
  outcome: '已返回' | '部分失败' | '失败' | '转校方网页' | '已就绪',
  started: number,
) => void

async function verify(page: Page, operationSignal: AbortSignal) {
  operationSignal.throwIfAborted()
  if (!same(page) || (await page.getByText('统一身份认证登录', { exact: true }).first().isVisible()))
    return requireUser(page, 'sport')
}

// Only observe requests started by the current navigation. A late response
// from the previous query must not be mistaken for the newly selected day.
async function readData(
  page: Page,
  paths: string[],
  trigger: () => Promise<unknown>,
  operationSignal: AbortSignal,
  more = false,
) {
  await verify(page, operationSignal)
  const own = new Set<Request>()
  let start!: (value: boolean) => void, failRead!: () => void
  const started = new Promise<boolean>((resolve) => {
    start = resolve
  })
  const failed = new Promise<null>((resolve) => {
    failRead = () => resolve(null)
  })
  const fail = (r: Request) => {
    if (own.has(r)) failRead()
  }
  const track = (r: Request) => {
    if (paths.some((path) => r.url().split('?')[0] === api + path)) {
      own.add(r)
      start(true)
    }
  }
  const controller = new AbortController()
  const signal = AbortSignal.any([operationSignal, controller.signal])
  const error = paths === slotsPaths ? unavailable : '未能读取体育个人中心记录，请在校园窗口检查登录状态。'
  page.on('request', track)
  page.on('requestfailed', fail)
  const pending = page
    .waitForResponse((r) => own.has(r.request()), { timeout: 10500, signal })
    .catch(() => null)
  try {
    const triggered = await trigger()
    if (more) {
      if (triggered === false) {
        await verify(page, operationSignal)
        return null
      }
      const timer = setTimeout(() => start(false), 1100)
      try {
        if (!(await started)) {
          await verify(page, operationSignal)
          return null
        }
      } finally {
        clearTimeout(timer)
      }
    }
    const response = await Promise.race([pending, failed])
    await verify(page, operationSignal)
    if (response && [401, 403].includes(response.status())) return requireUser(page, 'sport')
    check(response && response.ok(), error)
    const payload = await response.json().catch(() => null)
    check(payload?.code === 0 && !payload.errorCode && payload.data != null, error)
    operationSignal.throwIfAborted()
    if (paths === slotsPaths && Array.isArray(payload.data) && payload.total != null)
      return { records: payload.data, total: payload.total }
    return payload.data
  } catch (e) {
    operationSignal.throwIfAborted()
    if (e instanceof Notice) throw e
    await verify(page, operationSignal)
    throw new Notice(error)
  } finally {
    controller.abort()
    page.off('request', track)
    page.off('requestfailed', fail)
  }
}

const names = (page: Page) => page.locator(scenes).filter({ visible: true })
const byName = (page: Page, name: string) => names(page).and(page.getByText(name, { exact: true }))
async function homePage(page: Page, operationSignal: AbortSignal) {
  operationSignal.throwIfAborted()
  if (page.url() !== 'about:blank') await verify(page, operationSignal)
  // Hash-only SPA navigation keeps outstanding work alive. If the last
  // court list arrived before its calendar, let that render finish before
  // opening another venue, otherwise two calendars can briefly coexist.
  if (new URL(page.url()).hash.startsWith('#/reserveList')) {
    await page
      .locator('.date-item')
      .first()
      .waitFor({ state: 'attached', timeout: 1500, signal: operationSignal })
      .catch(() => {})
    await verify(page, operationSignal)
  }
  const personal = new URL(page.url()).hash.startsWith('#/personal')
  if (page.url() !== home) await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 18000 })
  // The personal page has its own identically named header. A hash change
  // completes before the SPA unmounts it. Never click the departing header.
  if (personal) {
    await page
      .getByText('抽签管理', { exact: true })
      .first()
      .waitFor({ state: 'hidden', timeout: 5000, signal: operationSignal })
      .catch(() => {})
    await verify(page, operationSignal)
  }
  await verify(page, operationSignal)
}
async function menu(page: Page, operationSignal: AbortSignal) {
  await homePage(page, operationSignal)
  const items = names(page)
  if (!(await items.count())) {
    const entry = page.getByText('场地预约', { exact: true }).filter({ visible: true })
    // Use one auto-waiting locator action. A separate count can observe
    // the short interval between the two headers and reject a valid page.
    await entry.click({ timeout: 6500, signal: operationSignal }).catch(async () => {
      await verify(page, operationSignal)
      throw new Notice(menuChanged)
    })
  }
  await items
    .first()
    .waitFor({ timeout: 5000, signal: operationSignal })
    .catch(() => {})
  await verify(page, operationSignal)
  const labels = (await items.allInnerTexts()).map((x) => x.trim()).filter(Boolean)
  check(labels.length, menuChanged)
  return labels
}

// The site's table-tennis subvenue has a different spelling from its
// category. Only normalize for matching, keeping the official title and ID.
export const normalizeSport = (value: string) =>
  value
    .replaceAll('兵乓', '乒乓')
    .replace(/[（）]/g, (c) => (c === '（' ? '(' : ')'))
    .replace(/\s+/g, '')
const menuBoxSelector = '.wrapper > .box'
const menuBoxes = (page: Page) =>
  page.locator(menuBoxSelector).filter({ visible: true, has: page.locator(scenes) })
async function sportsMenu(page: Page, operationSignal: AbortSignal) {
  const initial = await menu(page, operationSignal)
  const boxes = menuBoxes(page)
  const categories = (await boxes.count())
    ? (await boxes.first().locator(scenes).allInnerTexts()).map((t) => t.trim()).filter(Boolean)
    : initial
  const grouped = !!(await boxes.count())
  const show = async (label: string) => {
    if (!grouped) return [label]
    const parent = boxes
      .first()
      .locator(scenes)
      .and(page.getByText(label, { exact: true }))
    check((await parent.count()) === 1, menuChanged)
    await parent.hover({ timeout: 3200, signal: operationSignal })
    // The previous column can stay visible while the hover handler runs.
    // Wait for the requested sport, including the site's alternate spelling.
    const children = boxes.nth(1).locator(scenes).filter({ visible: true })
    // The menu updates asynchronously. Poll inside the page instead of waiting
    // for a progressively slower locator retry after a short hover delay.
    await page
      .waitForFunction(
        ({ label, selector, boxSelector }) => {
          const next = [...document.querySelectorAll(boxSelector)].filter(
            (box) => box.getClientRects().length && box.querySelector(selector),
          )[1]
          return next && [...next.querySelectorAll<HTMLElement>(selector)].some(
            (item) => item.getClientRects().length && item.innerText.replaceAll('兵乓', '乒乓').includes(label),
          )
        },
        { label: label.replaceAll('兵乓', '乒乓'), selector: scenes, boxSelector: menuBoxSelector },
        { timeout: 2800, polling: 40, signal: operationSignal },
      )
      .then((handle) => handle.dispose())
      .catch((error) => {
        if (error.name !== 'TimeoutError') throw error
      })
    await verify(page, operationSignal)
    const labels = (await children.allInnerTexts())
      .map((n) => n.trim())
      .filter((n) => normalizeSport(n).includes(normalizeSport(label)))
    check(labels.length, menuChanged)
    return [...new Set(labels)]
  }
  return { show, categories, grouped }
}
const services = Object.keys(sportServices) as SportService[]
async function catalog(page: Page, operationSignal: AbortSignal) {
  const { show, categories } = await sportsMenu(page, operationSignal)
  const groups = []
  let partial = categories.length > 30
  for (const category of categories.slice(0, 30)) {
    try {
      groups.push({ category, venues: await show(category) })
    } catch (e) {
      await verify(page, operationSignal)
      if (!(e instanceof Notice) || e.message !== menuChanged) throw e
      groups.push({ category, venues: [] })
      partial = true
    }
  }
  const entries: SportService[] = []
  for (const id of services) {
    if ((await page.getByText(sportServices[id], { exact: true }).filter({ visible: true }).count()) === 1)
      entries.push(id)
  }
  return { groups, entries, partial }
}
export async function openSportService(page: Page, id: SportService, operationSignal: AbortSignal) {
  lastScene.delete(page)
  await homePage(page, operationSignal)
  const title = sportServices[id]
  check(title && services.includes(id), '未知的体育服务。')
  const link = page.getByText(title, { exact: true }).filter({ visible: true })
  await link.click({ timeout: 5000, signal: operationSignal }).catch(() => {
    throw new Notice('校方当前未显示该入口，请刷新场馆目录。')
  })
  await page
    .waitForURL(
      (url) =>
        url.origin === new URL(home).origin &&
        url.hash.split('?')[0] === (id === 'training' ? '#/type' : '#/league'),
      { timeout: 6500, signal: operationSignal },
    )
    .catch(() => {})
  await verify(page, operationSignal)
  const heading = page
    .getByText(id === 'training' ? /训练、辅导课报名系统使用须知|辅导课$/ : title, { exact: true })
    .first()
  await heading.waitFor({ state: 'attached', timeout: 4000, signal: operationSignal }).catch(() => {})
  await verify(page, operationSignal)
  check(
    new URL(page.url()).hash.split('?')[0] === (id === 'training' ? '#/type' : '#/league') &&
      (await heading.count()),
    '未能核对所选服务，请在校园窗口查看。',
  )
  await page.bringToFront()
}
async function options(page: Page, keyword: string, operationSignal: AbortSignal) {
  const { show, categories, grouped } = await sportsMenu(page, operationSignal)
  const term = normalizeSport(keyword)
  const category =
    categories
      .filter((label) => term.includes(normalizeSport(label)))
      .sort((a, b) => b.length - a.length)[0] ??
    categories.find((label) => normalizeSport(label).includes(term))
  if (grouped) {
    if (category) {
      const labels = await show(category)
      const matched =
        [category, category + '场', category + '馆'].map(normalizeSport).includes(term) ||
        normalizeSport(category).includes(term)
          ? labels
          : labels.filter((n) => normalizeSport(n).includes(term))
      check(matched.length, '该运动下没有匹配的场馆，请检查具体名称或只输入运动项目。')
      return [...new Set(matched)]
    }
    // A building-only query can match several different sports. Inspect
    // the menu without opening court pages, then restore the first group.
    const matches = new Map<string, string>()
    for (const label of categories.slice(0, 20)) {
      for (const n of await show(label)) if (normalizeSport(n).includes(term)) matches.set(n, label)
    }
    const first = matches.values().next().value
    check(first, '没有匹配的运动或场馆，请核对官网名称。')
    await show(first)
    return [...matches.keys()]
  }
  check(category, '没有匹配的运动，请在关键词中包含运动名称，例如「气膜馆羽毛球」。')
  const parent = byName(page, category)
  check((await parent.count()) === 1, menuChanged)
  await parent.hover({ timeout: 3200, signal: operationSignal })
  await page
    .waitForFunction(
      ({ sel, label }) =>
        [...document.querySelectorAll<HTMLElement>(sel)].some(
          (e) =>
            e.offsetHeight &&
            e.innerText.trim() !== label &&
            e.innerText.replaceAll('兵乓', '乒乓').includes(label.replaceAll('兵乓', '乒乓')),
        ),
      { sel: scenes, label: category },
      { timeout: 1400, signal: operationSignal },
    )
    .catch(() => {})
  operationSignal.throwIfAborted()
  const labels = (await names(page).allInnerTexts()).map((x) => x.trim()).filter((n) => n !== category)
  const children = labels.filter((n) =>
    normalizeSport(n).includes([category + '场', category + '馆'].includes(term) ? category : term),
  )
  if (children.length) return [...new Set(children)]
  check(normalizeSport(category).includes(term), '该运动下没有匹配的场馆，请检查具体名称或只输入运动项目。')
  return [category]
}

export type CourtTarget = { court?: string; siteId?: string; sessionId?: string; mode?: string }
type Slot = CourtTarget & {
  sceneName: string
  sceneUuid: string
  date: string
  beginTime: string
  endTime: string
  blocked?: boolean
}
export function courtSessions(courts: Data[], date: string, uuid: string, name: string, strict = true) {
  const slots: Slot[] = []
  for (const court of courts) {
    check(!court.sceneUuid || court.sceneUuid === uuid, wrongScene)
    check(Array.isArray(court.sessionVo), unavailable)
    for (const session of court.sessionVo) {
      if (!strict && !onDay(session.beginDate, date)) continue
      check(onDay(session.beginDate, date), wrongDay)
      const use = session.sceneUseType ?? court.sceneUseType
      slots.push({
        sceneName: name,
        sceneUuid: uuid,
        date,
        beginTime: session.beginTime,
        endTime: session.endTime,
        court: court.siteName,
        siteId: court.uuid ?? court.siteUuid,
        sessionId: session.uuid,
        mode: use === 'SPORT_GROUP' ? '包场' : use === 'SPORT_PERSON' ? '散客' : undefined,
        blocked: session.reserveStatus?.reserveStatus !== 'Y',
      })
    }
  }
  return slots
}
export function availableSessions(courts: Data[], date: string, uuid: string, name: string) {
  return courtSessions(courts, date, uuid, name).filter((slot) => !slot.blocked)
}
// Web and direct responses must use identical date, venue and status rules.
export function groupSessions(source: Data[], date: string, uuid: string, name: string): Slot[] {
  const groups = source.filter((g) => onDay(g.currentDate, date))
  check(groups.length || !source.length, dayClosed)
  return groups.flatMap((g) => {
    check(!g.sceneUuid || g.sceneUuid === uuid, wrongScene)
    if (g.reserveStatus?.reserveStatus !== 'Y') return []
    const times: Data[] = g.openRule?.openTime?.length ? g.openRule.openTime : [g]
    return times.map((t) => ({
      sceneName: name,
      sceneUuid: uuid,
      date,
      mode: '入场',
      beginTime: t.startTime ?? t.beginTime,
      endTime: t.endTime,
    }))
  })
}
function list(data: any): Data[] {
  const result = data?.records ?? data
  check(Array.isArray(result), '学校没有返回可核对的列表，请重新查询。')
  return result
}
function scene(page: Page) {
  const uuid = new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('uuid')
  check(uuid && /^[\w-]{1,96}$/.test(uuid), wrongScene)
  return uuid
}

// The school lazily renders more courts when the court list reaches its bottom.
// Trigger only the scroll container that holds the last named court. Never press a slot.
async function courtPages(
  page: Page,
  first: any,
  uuid: string,
  date: string,
  name: string,
  operationSignal: AbortSignal,
) {
  const courts = list(first).slice()
  const entries = () => courtSessions(courts, date, uuid, name)
  let total = Number(first.total ?? NaN)
  const known = new Set(courts.map((c) => c.uuid ?? c.siteName))
  for (let i = 0; i < 12; i++) {
    const last = courts.at(-1)?.siteName
    if (!last || total <= courts.length) return { items: entries(), partial: total > courts.length }
    const label = page.getByText(last, { exact: true }).filter({ visible: true })
    let scrolled = false
    let next
    try {
      await label.first().waitFor({ timeout: 2200, signal: operationSignal })
      if ((await label.count()) !== 1) break
      next = await readData(
        page,
        slotsPaths,
        async () => {
          scrolled = await label.evaluate((el) => {
            for (let parent = el.parentElement; parent; parent = parent.parentElement) {
              if (
                parent.scrollHeight > parent.clientHeight &&
                /auto|scroll/.test(getComputedStyle(parent).overflowY)
              ) {
                parent.scrollTop = parent.scrollHeight
                return true
              }
            }
            if (document.scrollingElement && document.scrollingElement.scrollHeight > innerHeight) {
              window.scrollTo(0, document.scrollingElement.scrollHeight)
              return true
            }
            return false
          })
          return scrolled
        },
        operationSignal,
        true,
      )
    } catch (e) {
      await verify(page, operationSignal)
      if (e instanceof Notice && e.message !== unavailable) throw e
      break
    }
    check(scene(page) === uuid, wrongScene)
    if (!next)
      return {
        items: entries(),
        partial: total > courts.length || (!scrolled && !Number.isFinite(total) && courts.length >= 9),
      }
    const batch = list(next)
    if (!batch.length) return { items: entries(), partial: total > courts.length }
    const added = batch.filter((c) => !known.has(c.uuid ?? c.siteName))
    if (!added.length) break
    for (const c of added) known.add(c.uuid ?? c.siteName)
    courts.push(...added)
    if (Number.isFinite(Number(next.total))) total = Number(next.total)
  }
  return { items: entries(), partial: true }
}
async function slots(
  page: Page,
  name: string,
  date: string,
  operationSignal: AbortSignal,
  expected?: string,
) {
  const boxes = menuBoxes(page)
  const target = (await boxes.count())
    ? boxes
        .nth(1)
        .locator(scenes)
        .and(page.getByText(name, { exact: true }))
    : byName(page, name)
  check((await target.count()) === 1, menuChanged)
  const data = await readData(
    page,
    slotsPaths,
    () => target.click({ timeout: 4000, signal: operationSignal }),
    operationSignal,
  )
  return readDate(page, name, date, operationSignal, data, expected)
}

const dateChoice = (page: Page, date: string) => {
  const [month, day] = date.slice(5).split('-').map(Number)
  const pattern = new RegExp('(?:^|[^0-9])0?' + month + '[./月-]0?' + day + '(?:[^0-9]|$)')
  return page.locator('.date-item').filter({ hasText: pattern, visible: true })
}
async function readDate(
  page: Page,
  name: string,
  date: string,
  operationSignal: AbortSignal,
  data: any,
  expected?: string,
) {
  // A list response arrives before the school's date switch is enabled.
  // The page silently ignores clicks until the filter and court loaders clear.
  const masks =
    '.main-filter-left-li-tabs-loading,.main-filter-right-li-tabs-loading,.sitePicture-container .el-loading-mask'
  const busy = page.locator(masks).filter({ visible: true }).first()
  const covers = (value: any) =>
    Array.isArray(value?.groupReserveVos)
      ? value.groupReserveVos.some((g: Data) => onDay(g.currentDate, date))
      : list(value).some((c) => c.sessionVo?.some((t: Data) => onDay(t.beginDate, date)))
  const ready = async () => {
    // A complete, dated read needs no further interaction. Still wait for
    // controls before switching dates, scrolling or handing a court to the user.
    if (
      !expected && data?.records?.length && Number(data.total) === data.records.length &&
      covers(data)
    ) return verify(page, operationSignal)
    // Poll inside the page so a short animation does not incur locator backoff.
    if (await busy.isVisible())
      await page
        .waitForFunction(
          (selector) => !Array.from(document.querySelectorAll(selector)).some((el) => {
            const box = el.getBoundingClientRect()
            return box.width && box.height && getComputedStyle(el).visibility === 'visible'
          }),
          masks,
          { polling: 50, timeout: 6000, signal: operationSignal },
        )
        .then((handle) => handle.dispose())
        .catch((error) => {
          if (error.name !== 'TimeoutError') throw error
        })
    await verify(page, operationSignal)
    check(!(await busy.isVisible()), '场馆仍在加载，请等体育页面加载完成后重查。')
  }
  await ready()
  const uuid = scene(page)
  check(!expected || uuid === expected, wrongScene)
  if (
    data === undefined ||
    (!covers(data) &&
      (date !== beijing() ||
        Array.isArray(data.groupReserveVos) ||
        list(data).some((c) => c.sessionVo?.length)))
  ) {
    const choice = dateChoice(page, date)
    await choice
      .first()
      .waitFor({ timeout: 4000, signal: operationSignal })
      .catch(() => {})
    await verify(page, operationSignal)
    const count = await choice.count()
    check(count <= 1, '校方页面显示多组日期，无法确定场馆。请刷新体育页面后重查。')
    check(
      count &&
        (await choice.isEnabled()) &&
        !(await choice.evaluate((e) => e.classList.contains('disabled'))),
      dayClosed,
    )
    data = await readData(
      page,
      slotsPaths,
      () => choice.click({ timeout: 4000, signal: operationSignal }),
      operationSignal,
    )
    await ready()
    check(scene(page) === uuid, wrongScene)
  }
  if (Array.isArray(data.groupReserveVos))
    return { items: groupSessions(data.groupReserveVos, date, uuid, name), partial: false }
  return courtPages(page, data, uuid, date, name, operationSignal)
}

export async function openSport(
  page: Page,
  id: string,
  title: string,
  date: string,
  start: string,
  end: string,
  operationSignal: AbortSignal,
  expected?: CourtTarget,
) {
  lastScene.delete(page)
  const choices = await options(page, title, operationSignal)
  check(choices.includes(title), wrongScene)
  const latest = await slots(page, title, date, operationSignal, id)
  const identified = expected?.court || expected?.siteId || expected?.sessionId
  const matching = latest.items.filter(
    (t) =>
      (identified || !t.blocked) &&
      t.beginTime?.slice(0, 5) === start &&
      t.endTime?.slice(0, 5) === end &&
      (!expected || (t.court?.trim() === expected.court && (!expected.mode || t.mode === expected.mode))),
  )
  check(
    Date.parse(date + 'T' + end + ':00+08:00') > Date.now() &&
      matching.length > 0 &&
      matching.every(
        (t) =>
          !t.blocked &&
          (!expected?.siteId || String(t.siteId) === expected.siteId) &&
          (!expected?.sessionId || String(t.sessionId) === expected.sessionId),
      ),
    '该场地或时段的余量已变化，请重新查询。',
  )
  await verify(page, operationSignal)
  await page.bringToFront()
  if (expected?.court) {
    const label = page.getByText(expected.court, { exact: true }).filter({ visible: true })
    await label
      .first()
      .waitFor({ timeout: 3000, signal: operationSignal })
      .catch(() => {})
    await verify(page, operationSignal)
    check((await label.count()) === 1, '该场地未能在校方页面唯一定位，请重新查询。')
    await label
      .evaluate(
        (el, { start, end }) => {
          let focus = el
          for (
            let parent = el.parentElement;
            parent && parent !== document.body;
            parent = parent.parentElement
          ) {
            if (
              parent.classList.contains('sitePicture-container') ||
              parent.querySelectorAll('section').length > 1
            )
              break
            const matches = [...parent.querySelectorAll<HTMLElement>('*')].filter(
              (n) =>
                n.offsetHeight &&
                !n.childElementCount &&
                n.innerText
                  .trim()
                  .replace(/\s+/g, '')
                  .replace(/[~～–至]/, '-') ===
                  start + '-' + end,
            )
            if (matches.length) {
              if (matches.length === 1) focus = matches[0]
              break
            }
          }
          focus.scrollIntoView({ block: 'center' })
          focus.animate(
            [
              { outline: '3px solid #c87308', outlineOffset: '3px' },
              { outline: '3px solid #c87308', outlineOffset: '3px' },
            ],
            8000,
          )
        },
        { start, end },
      )
      .catch(() => {
        throw new Notice('场地页面已切换，请重新查询。')
      })
  }
  await verify(page, operationSignal)
  check(scene(page) === id, wrongScene)
}

// Reuse navigation, never availability. Only the last single-venue search can
// switch days in place. Same-day refresh and all action checks re-enter via the menu.
type LastScene = { keyword: string; name: string; uuid: string; date: string; url: string; expires: number }
const lastScene = new WeakMap<Page, LastScene>()
export async function sportsPage(page: Page, request: Query, operationSignal: AbortSignal, timing?: VenueTiming) {
  const last = lastScene.get(page)
  lastScene.delete(page)
  if (request.action === 'catalog') return catalog(page, operationSignal)
  if (request.action === 'mine' || request.action === 'lotteries') {
    const openPersonal = () =>
      readData(
        page,
        ['reserve/reserveRecord'],
        async () => {
          if (new URL(page.url()).hash.startsWith('#/personal'))
            return page.reload({ waitUntil: 'domcontentloaded' })
          return page
            .getByText('个人中心', { exact: true })
            .filter({ visible: true })
            .first()
            .click({ timeout: 6500, signal: operationSignal })
        },
        operationSignal,
      )
    if (request.action === 'mine') {
      const mine = await openPersonal()
      const orders = list(mine).map((o) => ({
        resvUuid: o.resvUuid,
        sceneName: o.sceneName,
        resvTime: o.resvTime,
        resvStatus: o.resvStatus,
        resvStatusName: o.resvStatusName,
        webOnly: true,
      }))
      return { orders, partial: mine.total > orders.length, webOnly: true }
    }
    const draws = await readData(
      page,
      ['lottery/instance/list'],
      async () => {
        // The site restores the last personal tab and can start the draw
        // request before the orders response has even been processed.
        await openPersonal()
        await verify(page, operationSignal)
        const tab = page.getByText('抽签管理', { exact: true }).filter({ visible: true }).first()
        await tab.waitFor({ timeout: 4500, signal: operationSignal })
        if (
          !(await tab.evaluate(
            (e) => e.classList.contains('active') || e.getAttribute('aria-selected') === 'true',
          ))
        ) {
          await tab.click({ timeout: 4500, signal: operationSignal })
        }
      },
      operationSignal,
    )
    return {
      mine: list(draws).map((o) => ({ ...o, title: o.lotteryTitle, venue: o.reserveSiteName })),
      partial: draws.total > list(draws).length,
    }
  }
  check(request.action === 'search' && request.keyword && request.date, '请提供运动名称和日期。')
  const keyword = normalizeSport(request.keyword)
  if (
    last &&
    last.expires > Date.now() &&
    last.url === page.url() &&
    last.date !== request.date &&
    (last.keyword === keyword || normalizeSport(last.name) === keyword) &&
    (await dateChoice(page, request.date).count()) === 1 &&
    !(await dateChoice(page, request.date)
      .evaluate((e) => e.matches('.active,.selected,[aria-selected="true"]'))
      .catch(() => true))
  ) {
    await verify(page, operationSignal)
    const result = await readDate(page, last.name, request.date, operationSignal, undefined, last.uuid)
    if (!result.partial) lastScene.set(page, { ...last, date: request.date, url: page.url() })
    return { available: result.items, errors: result.partial ? [last.name] : [], partial: result.partial, webOnly: true }
  }
  const menuStart = performance.now()
  const choices = await options(page, request.keyword, operationSignal)
  timing?.('体育网页菜单', '已返回', menuStart)
  const names = choices.slice(0, 4)
  const date = request.date
  const results: Array<Awaited<ReturnType<typeof slots>> | undefined> = []
  const stop = new AbortController()
  const signal = AbortSignal.any([operationSignal, stop.signal])
  const startup = new AbortController()
  let cursor = 0
  let firstError: Notice | undefined
  async function readVenues(tab: Page) {
    while (cursor < names.length && !signal.aborted) {
      const index = cursor++
      if (cursor === names.length) startup.abort()
      const name = names[index]
      const started = performance.now()
      try {
        if (index) await options(tab, name, signal)
        const result = await slots(tab, name, date, signal)
        timing?.('体育网页场次', result.partial ? '部分失败' : '已返回', started)
        results[index] = result
      } catch (e) {
        signal.throwIfAborted()
        timing?.('体育网页场次', '失败', started)
        if (e instanceof ServiceVerification) throw e
        if (!same(tab)) return requireUser(tab, 'sport')
        firstError ??= e instanceof Notice ? e : new Notice(unavailable)
        if (!new URL(tab.url()).hash.startsWith('#/reserveList')) break
      }
    }
  }

  // One calendar per tab. Only use a temporary tab if the background session
  // already has access. Never sign in, copy credentials or hand off this tab.
  async function assist() {
    let extra: Page | undefined
    try {
      try {
        // Stop waiting for an unused tab once every venue has an owner.
        // Active calendar reads use the service signal and still drain.
        const ready = AbortSignal.any([signal, startup.signal])
        extra = await page.context().newPage()
        ready.throwIfAborted()
        await extra.goto(home, { waitUntil: 'domcontentloaded', timeout: 3500, signal: ready })
        if (!same(extra)) return
        await extra.getByText('个人中心', { exact: true }).first().waitFor({ timeout: 1500, signal: ready })
        if (!same(extra) || await extra.getByText('统一身份认证登录', { exact: true }).first().isVisible()) return
      } catch {
        // No venue has been taken from the queue. The main tab continues alone.
        return
      }
      await readVenues(extra)
    } finally {
      await extra?.close().catch(() => {})
    }
  }
  const workers: Promise<void>[] = [readVenues(page)]
  if (names.length > 1 && backgroundAuth.has(page.context())) workers.push(assist())
  // Drain both readers before returning control of this service to another query.
  await Promise.all(workers.map((worker) => worker.catch((error) => stop.abort(error))))
  signal.throwIfAborted()
  if (!results.some(Boolean)) throw firstError ?? new Notice(unavailable)
  const available = results.flatMap((result) => result?.items ?? [])
  const errors = names.filter((_, index) => !results[index] || results[index]?.partial)
  const partial = choices.length > 4 || results.some((result) => result?.partial)
  if (
    choices.length === 1 &&
    !partial &&
    available.some((t) => t.court) &&
    new URL(page.url()).hash.startsWith('#/reserveList') &&
    available[0].sceneUuid === scene(page)
  ) {
    lastScene.set(page, {
      keyword,
      name: names[0],
      date,
      uuid: scene(page),
      url: page.url(),
      expires: Date.now() + 60000,
    })
  }
  return { available, errors, partial, webOnly: true }
}
