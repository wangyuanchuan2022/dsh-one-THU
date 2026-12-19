import { chromium } from 'playwright'
import { load } from 'cheerio/slim'
import { check, day, UnverifiedList } from './input.ts'
import type { Sheet } from './record-types.ts'
import type { Settings } from './input.ts'

const origin = 'https://discover.lib.tsinghua.edu.cn'
const recruitment = 'https://career.cic.tsinghua.edu.cn/xsglxt/f/jyxt/anony/xxfb'

// Only fixed public pages are passed here. Search terms never leave the process.
export async function publicHtml(
  url: string,
  signal: AbortSignal,
  source: string,
  encoding: string,
  requireHtml = false,
) {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  })
  const valid = response.ok && (!requireHtml ||
    (/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '') &&
      !response.headers.has('content-disposition')))
  if (!valid) await response.body?.cancel()
  check(valid, source + '暂不可用，请稍后重查。')
  const chunks: Buffer[] = []
  let size = 0
  for await (const bytes of response.body ?? []) {
    size += bytes.length
    check(size <= 2 * 1024 * 1024, source + '页面过大，请核对官网。')
    chunks.push(Buffer.from(bytes))
  }
  signal.throwIfAborted()
  return new TextDecoder(encoding, { fatal: true }).decode(Buffer.concat(chunks))
}

export async function publicPage(url: string, signal: AbortSignal, source: string, encoding = 'utf-8') {
  const $ = load(await publicHtml(url, signal, source, encoding))
  $('script,style,form,[hidden],input,button,textarea,select,[aria-hidden=true]').remove()
  return $
}
export async function publicJobs(signal: AbortSignal): Promise<Sheet> {
  const $ = await publicPage(recruitment, signal, '学生职业发展指导中心')
  const items = $('#todayList > li')
  const rows: string[][] = []
  for (const li of items.toArray().slice(0, 60)) {
    const date = $(li).children('span').first().text().trim()
    const title = $(li).find('a').first().text().replace(/\s+/g, ' ').trim()
    if (
      day.safeParse(date).success &&
      title &&
      title.length <= 220 &&
      !/https?:|@|\d{9}|[\u202a-\u202e]/i.test(title)
    )
      rows.push([date, title])
  }
  if (!rows.length) throw new UnverifiedList('未识别职业发展指导中心的招聘清单，不能据此判断没有招聘信息。')
  return {
    source: '学生职业发展指导中心 · 公开招聘信息',
    columns: ['页面日期', '招聘标题与发布单位'],
    rows,
    incompleteSources: rows.length < items.length ? ['招聘信息'] : undefined,
    note: '仅列官网公开首页，日期按页面原文。筛选限本页，不代表个人申请进度或岗位仍开放。',
  }
}
// This public search deliberately does not load the student's profile.
export async function catalog(
  browser: Settings['browser'],
  query: string,
  signal: AbortSignal,
): Promise<Sheet> {
  const channels = browser === 'auto' ? ['chrome', 'msedge', 'chromium'] : [browser]
  let instance
  for (const channel of channels) {
    signal.throwIfAborted()
    instance = await chromium
      .launch({
        channel: channel === 'chromium' ? undefined : channel,
        headless: true,
        chromiumSandbox: true,
      })
      .catch(() => undefined)
    if (instance) break
  }
  check(instance, '无法启动馆藏检索，请核对本机浏览器。')
  const close = () => {
    void instance?.close().catch(() => {})
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    const page = await instance.newPage({ acceptDownloads: false, serviceWorkers: 'block', locale: 'zh-CN' })
    page.setDefaultTimeout(15000)
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    const field = page.getByPlaceholder('请输入内容', { exact: true }).filter({ visible: true })
    await field.waitFor()
    check(new URL(page.url()).origin === origin, '无法核对水木搜索入口。')
    await field.fill(query)
    await field.press('Enter')
    const books = page.locator('.list-con .book-img-con:visible')
    await books
      .first()
      .or(page.getByText(/^(未检索到|未找到|没有找到).{0,50}结果/))
      .first()
      .waitFor({ timeout: 18000 })
    check(new URL(page.url()).origin === origin, '无法核对水木搜索结果。')
    const rows = await books.evaluateAll((items) =>
      items.slice(0, 60).flatMap((item) => {
        const get = (selector: string) =>
          (item.querySelector<HTMLElement>(selector)?.innerText ?? '').trim().replace(/\s+/g, ' ')
        const title = get('.data-title')
        return title
          ? [
              [
                title,
                get('.article-content .ellipsis2'),
                get('.article-content .ellipsis1'),
                get('.location-box .onshelf'),
                get('.location-box .lib'),
              ],
            ]
          : []
      }),
    )
    check(rows.length || !(await books.count()), '水木搜索结果结构发生变化。')
    return {
      source: '清华图书馆 · 水木搜索',
      columns: ['题名', '作者', '出版信息', '状态', '馆藏地与索书号'],
      rows,
      note: '按相关性列首屏结果。馆藏状态为查询时快照，不代表可借或续借资格。',
    }
  } finally {
    signal.removeEventListener('abort', close)
    await instance.close().catch(() => {})
  }
}
