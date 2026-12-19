import { readInOrder } from './read-queue.ts'
import { beijingIso, type CampusEntry } from './shared.ts'
import { calendarKey, factId } from './facts.ts'
import { load } from 'cheerio/slim'
import { z } from 'zod'
import { recordsSchema, check, Notice, day, semester } from './input.ts'
import { rainAssignments } from './rain.ts'
import { mondayOf, shiftDate, type Term } from './academic-calendar.ts'
import { encodeSchool } from './courses.ts'
import type { Portal } from './portal.ts'
import type { Read } from './campus.ts'
import { publicHtml } from './catalog.ts'
import { localNewsOCR } from './news-ocr.ts'

const schoolId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,100}$/)
const part = (x: unknown) => encodeURIComponent(schoolId.parse(String(x ?? '')))
const name = (x: unknown) =>
  load(String(x ?? ''))
    .root()
    .text()
    .trim()
export const formatSchoolTime = (source: unknown) => {
  const raw = String(source ?? '').trim()
  if (!raw) return ''
  if (/^\d{10}(\d{3})?$/.test(raw) || /(Z|[+-]\d\d:\d\d)$/.test(raw)) {
    const timestamp = /^\d+$/.test(raw) ? Number(raw) * (raw.length === 10 ? 1000 : 1) : Date.parse(raw)
    if (Number.isFinite(timestamp)) return beijingIso(timestamp).slice(0, 16).replace('T', ' ')
  }
  return raw.replaceAll('/', '-').replace('T', ' ').slice(0, 16)
}
export const pageRows = (data: any) => {
  const list = Array.isArray(data) ? data : (data?.object ?? data?.resultList)
  return recordsSchema.parse(list?.aaData ?? list?.resultsList ?? list)
}
// Project only verified term boundaries. Never pass portal metadata into a calendar.
export function learningTerms(response: any): Term[] {
  const candidates = [response?.result, ...(Array.isArray(response?.resultList) ? response.resultList : [])]
  const terms: Term[] = []
  const calendarDate = (raw: unknown) => {
    const value = String(raw ?? '')
      .trim()
      .replace(/^\/?Date\((\d{10,13})(?:[+-]\d{4})?\)\/?$/, '$1')
    if (
      !/^(?:\d{10}(?:\d{3})?|\d{4}[-/]\d{2}[-/]\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?)$/.test(
        value,
      )
    )
      return
    const date = day.safeParse(formatSchoolTime(value).slice(0, 10))
    if (date.success && date.data >= '1900-01-01' && date.data <= '2100-12-31') return date.data
  }
  for (const term of candidates.slice(0, 12)) {
    const id = semester.safeParse(term?.id ?? term?.xnxq)
    if (!id.success) continue
    const start = calendarDate(term.kssj),
      end = calendarDate(term.jssj)
    if (!start || !end) continue
    const weekday = new Date(start).getUTCDay()
    const first = mondayOf(weekday === 6 || weekday === 0 ? shiftDate(start, 2) : start)
    const year = id.data.slice(id.data.endsWith('-1') ? 0 : 5, id.data.endsWith('-1') ? 4 : 9)
    if (!first.startsWith(year + '-') || end < first || end >= shiftDate(first, 7 * 30)) continue
    if (terms.some((item) => item.semester === id.data || (item.first <= end && item.last >= first))) continue
    terms.push({ semester: id.data, first, last: end, source: '网络学堂' })
  }
  return terms
}
// The list already carries ggnr as UTF-8 HTML in Base64. Do not open the detail
// page (it can mark a notice read), fetch attachments or forward raw markup.
function noticeBody(value: unknown) {
  const unavailable = { bodyIssue: '未取得可读正文，请在网络学堂核对原公告。' }
  if (typeof value !== 'string' || !value.trim()) return unavailable
  if (value.length > 1024 * 1024) return { bodyIssue: '公告内容过大，请在网络学堂查看。' }
  const encoded = value.replace(/\s/g, '').replaceAll('-', '+').replaceAll('_', '/')
  const bytes = Buffer.from(encoded, 'base64')
  // Buffer.from silently ignores non-alphabet characters. Reject corrupted bodies.
  const canonical = bytes.toString('base64')
  if (encoded !== canonical && encoded !== canonical.replace(/={1,2}$/, '')) return unavailable
  let html: string
  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return unavailable
  }
  const content = readableBody(html, '网络学堂')
  return content.body || content.bodyIssue ? content : unavailable
}

function visibleArticle(html: string) {
  const $ = load(html)
  $(
    'head,script,style,noscript,template,iframe,object,embed,svg,[hidden],[aria-hidden=true]',
  ).remove()
  $('[style]')
    .filter((_, el) => /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test($(el).attr('style')!))
    .remove()
  return $
}

function readableBody(html: string, source: '网络学堂' | '信息门户' | '我们的家园') {
  const $ = visibleArticle(html)
  $('form,input,textarea').remove()
  const images = $('img').length > 0
  $('br,p,li,div,tr,h1,h2,h3,h4,h5,h6').after('\n')
  $('td,th').after(' ')
  const plain = $.root()
    .text()
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n[ \n]*/g, '\n')
    .trim()
  const issues = []
  if (images) issues.push('含图片，请在' + source + '查看原图。')
  if (plain.length <= 32000) return { body: plain || undefined, bodyIssue: issues.join('') || undefined }
  const chars = Array.from(plain)
  if (chars.length > 32000) issues.push('正文超过 32000 字，余下内容请在' + source + '查看。')
  return { body: chars.slice(0, 32000).join(''), bodyIssue: issues.join('') || undefined }
}

const newsRoot = '/b/info/xxfb_fg/xnzx/template/'
// The portal can escape an entire HTML fragment twice. Decode only wrappers,
// keeping literal entities inside actual markup for the final text parser.
function newsHtml(value: unknown) {
  let html = typeof value === 'string' ? value : ''
  for (let i = 0; i < 2 && !/<[a-z!/]/i.test(html) && /&(?:amp;)*(?:lt|#60|#x3c);/i.test(html); i++)
    html = load(html).root().text()
  return html
}
const newsTitle = (value: unknown) => name(newsHtml(value)).replace(/\s+/g, ' ')
const articleTitle = (row: Record<string, unknown>) =>
  newsTitle(row.bt) || newsTitle(row.bt_show) || newsTitle(row.bt_en)

const community = '我们的家园'

// Only INFO's matching article route can select a MyHome notice. Never use
// a URL from the news body, a tool argument, an image link or another redirect.
type LinkedArticle = Pick<CampusEntry, 'body' | 'bodyIssue' | 'bodySource' | 'bodyMethod'>
async function communityNews(
  portal: Portal,
  id: string,
  title: string,
  date: unknown,
  signal: AbortSignal,
): Promise<LinkedArticle | undefined> {
  const target = await portal.newsRoute(id, signal)
  const match =
    /^(https?):\/\/myhome\.tsinghua\.edu\.cn\/Netweb_List\/News_notice_Detail\.aspx\?code=(\d{1,10})$/.exec(
      target ?? '',
    )
  if (!match) return
  const [, protocol, code] = match
  const url = protocol + '://myhome.tsinghua.edu.cn/Netweb_List/News_notice_Detail.aspx?code=' + code
  const $ = visibleArticle(await publicHtml(url, signal, community, 'gb18030', true))
  const field = (suffix: string) => $('[id="News_notice_DetailCtrl1_lbl' + suffix + '"]')
  const heading = field('Title'),
    published = field('add_time'),
    content = field('quality_content')
  const clean = (s: string) => s.normalize('NFKC').replace(/\s/g, '')
  const stamp = published.text().match(/(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})/)
  const time = stamp
    ?.slice(1)
    .map((n) => n.padStart(2, '0'))
    .join('')
  const expected = formatSchoolTime(date)
  const table = content.closest('table')
  if (
    [heading, published, content].some((node) => node.length !== 1) ||
    !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(expected) ||
    time !== expected.replace(/\D/g, '') ||
    clean(heading.text()) !== clean(title) ||
    !table.is(heading.closest('table')) ||
    !table.is(published.closest('table')) ||
    table.find('input[type=password]').length
  )
    return { bodyIssue: '原文标题、发布时间或正文区域未匹配，请在信息门户核对。' }

  content.find('form').remove()
  const text = readableBody(content.html() ?? '', community)
  const issues: string[] = []
  if (protocol === 'http') issues.push('原文站使用 HTTP 传输，请核对校方原文。')
  if (field('attachment').find('a').length || field('attachment1').find('a').length)
    issues.push('原文含附件，未读取附件内容。')
  if (text.body) {
    if (text.bodyIssue) issues.push(text.bodyIssue)
    return {
      body: text.body,
      bodyMethod: 'text',
      bodySource: community,
      bodyIssue: issues.join('') || undefined,
    }
  }
  const images = content.find('img')
  const src = images.length === 1 ? images.attr('src') : undefined
  if (!src?.startsWith('data:image/png;base64,'))
    return { bodyIssue: '原文未提供可读取的文字或单张内嵌 PNG，请在「我们的家园」查看。' }
  const body = await localNewsOCR(portal, src, signal).catch(() => {
    signal.throwIfAborted()
    return undefined
  })
  if (!body || !/[\p{L}\d]{2}/u.test(body))
    return { bodyIssue: '原文是图片，本机未能识别。请核对 Windows 中文 OCR 或在「我们的家园」查看原图。' }
  const chars = Array.from(body)
  if (chars.length > 32000) issues.push('识别文字超过 32000 字，已截断。')
  return {
    body: chars.slice(0, 32000).join(''),
    bodyMethod: 'ocr',
    bodySource: community,
    bodyIssue: '本机图片识别，时间、地点和数字可能有误。' + issues.join(''),
  }
}

async function newsContent(
  dto: Record<string, unknown>,
  portal: Portal,
  id: string,
  title: string,
  signal: AbortSignal,
) {
  const issues = new Set<string>()
  let body: string | undefined
  let linkOnly = false
  let bodySource: string | undefined, bodyMethod: CampusEntry['bodyMethod']
  // Only inspect the three body fields. A null value, hidden markup or an
  // image-only version must not mask a readable version of the same article.
  for (const value of [dto.nr, dto.nr_show, dto.nr_en]) {
    if (typeof value !== 'string') continue
    if (value.length > 1024 * 1024) {
      issues.add('资讯正文过大，请在信息门户查看。')
      continue
    }
    if (!value.trim()) continue
    const parsed = readableBody(newsHtml(value), '信息门户')
    if (parsed.bodyIssue) issues.add(parsed.bodyIssue)
    if (!parsed.body || /^(?:null|undefined|\[object Object\])$/i.test(parsed.body)) continue
    if (/^https?:\/\/\S+$/i.test(parsed.body)) {
      linkOnly = true
      continue
    }
    body = parsed.body
    break
  }
  const files = Array.isArray(dto.fjs_template) ? dto.fjs_template : []
  const attachments = files
    .slice(0, 20)
    .map((file) => newsTitle(file?.wjmc).slice(0, 160))
    .filter(Boolean)
  if (!body) {
    const redirect = typeof dto.zxurl === 'string' && /^(?:https?:\/\/|\/)/i.test(dto.zxurl.trim())
    const route = '/f/info/route?id=' + id
    const linked: LinkedArticle | undefined =
      dto.xxid === id && (dto.zxurl === route || dto.zxurl === 'https://info.tsinghua.edu.cn' + route)
        ? await communityNews(portal, id, title, dto.fbsj, signal).catch(() => {
            signal.throwIfAborted()
            return { bodyIssue: '未能读取校方跳转原文，请稍后重试或在信息门户核对。' }
          })
        : undefined
    if (linked) {
      body = linked.body
      bodySource = linked.bodySource
      bodyMethod = linked.bodyMethod
      if (linked.bodyIssue) issues.add(linked.bodyIssue)
    } else if (linkOnly || redirect || (Array.isArray(dto.ljs_template) && dto.ljs_template.length))
      issues.add('资讯含跳转链接，门户未提供可读正文，请在信息门户打开原文。')
    else if (!issues.size && !files.length) issues.add('未取得可读正文，请在信息门户核对原文。')
  }
  if (files.length) issues.add('含附件，仅列出前 20 个可识别名称，未读附件内容。')
  return {
    body,
    bodyMethod,
    bodySource,
    attachments: attachments.length ? attachments : undefined,
    bodyIssue: [...issues].join('') || undefined,
  }
}

async function newsDetail(portal: Portal, id: unknown, title: unknown, signal: AbortSignal) {
  const response = await portal.json('home', newsRoot + 'detail?xxid=' + part(id) + '&preview=', signal, {
    csrf: true,
  })
  const dto = response?.object?.xxDto
  check(
    dto && (dto.xxid == null || String(dto.xxid) === id) && title && articleTitle(dto) === title,
    '资讯详情未匹配，请刷新清华新闻列表后重查，外链资讯请在信息门户核对。',
  )
  return newsContent(dto, portal, String(id), String(title), signal)
}

async function learning(portal: Portal, operation: string, id: unknown, signal: AbortSignal) {
  const get = (path: string, form?: Record<string, string>) =>
    portal.json('learn', '/b/' + path, signal, { csrf: true, form })
  if (operation === 'courses' || operation === 'calendar') {
    const response = await get('kc/zhjw_v_code_xnxq/getCurrentAndNextSemester')
    const terms = learningTerms(response)
    if (operation === 'calendar') {
      check(terms.length, '网络学堂未返回可核对的学期日期。')
      return terms
    }
    const term = response.result
    const current = part(term?.id ?? term?.xnxq ?? term)
    const result = await get(
      'wlxt/kc/v_wlkc_xs_xkb_kcb_extend/student/loadCourseBySemesterId/' + current + '/zh',
    )
    return {
      terms,
      rows: pageRows(result).map((r) => ({
        id: part(r.wlkcid),
        name: name(r.kcm || r.zywkcm),
        teacherName: name(r.jsm),
        courseNumber: r.kch,
        timeAndLocation: [name(r.sjddb)],
        summary: { pendingHomework: /^\d+$/.test(String(r.wjzys)) ? Number(r.wjzys) : undefined },
      })),
    }
  }
  const course = part(id)
  if (operation === 'files') {
    const raw = await get(
      'wlxt/kj/wlkc_kjxxb/student/kjxxbByWlkcidAndSizeForStudent?wlkcid=' + course + '&size=200',
    )
    const items = pageRows(raw)
    return {
      complete: items.length < 200,
      rows: items.map((f) => ({
        title: name(f.bt || f.kjbt),
        uploadTime: formatSchoolTime(f.scsj || f.fxsj),
        fileType: f.wjlx,
        size: f.fileSize,
      })),
    }
  }
  const request = (path: string, more: Record<string, number> = {}) => {
    const criteria = Object.entries({ wlkcid: course, ...more }).map(([name, value]) => ({ name, value }))
    return get(path, { aoData: JSON.stringify(criteria) }).then(pageRows)
  }
  const items = []
  if (operation === 'notices') {
    for (const bucket of ['Wgq', 'Ygq']) {
      for (let offset = 0; offset < 500; offset += 100) {
        const group = await request('wlxt/kcgg/wlkc_ggb/student/pageListXsby' + bucket, {
          iDisplayStart: offset,
          iDisplayLength: 100,
        })
        for (const notice of group) {
          if (notice.wlkcid != null && String(notice.wlkcid) !== course) continue
          const title = name(notice.bt || notice.ggbt)
          const publishTime = formatSchoolTime(notice.fbsjStr || notice.fbsj)
          // Bind a selection to the course and notice, never its position in a changing list.
          const noticeId = factId(course, notice.ggid || notice.id || [title, publishTime, notice.ggnr])
          items.push({
            noticeId,
            title,
            publishTime,
            publisher: notice.fbrxm,
            important: Number(notice.sfqd) === 1,
            ...noticeBody(notice.ggnr),
          })
        }
        if (group.length < 100) break
        if (offset === 400) return { rows: items, complete: false }
      }
    }
    return { rows: items }
  }
  const assignments = await assignmentList(portal, course, signal, operation === 'pending')
  return {
    complete: assignments.complete,
    rows: assignments.items.map(({ item, state, id }) => ({
      id,
      title: name(item.bt),
      deadline: formatSchoolTime(item.jzsjStr || item.jzsj),
      submitted: state !== 'Wj',
      graded: state === 'Ypg',
    })),
  }
}
export async function assignmentList(portal: Portal, course: string, signal: AbortSignal, pending = false) {
  const ids = new Set<string>()
  const items = []
  let complete = true
  for (const state of pending ? ['Wj'] : ['Ypg', 'Yjwg', 'Wj']) {
    let offset = 0
    let total: number | undefined
    for (let page = 0; page < 5; page++) {
      signal.throwIfAborted()
      const params = [
        { name: 'wlkcid', value: course },
        { name: 'iDisplayStart', value: offset },
        { name: 'iDisplayLength', value: 100 },
      ]
      const response = await portal.json('learn', '/b/wlxt/kczy/zy/student/zyList' + state, signal, {
        csrf: true,
        form: { aoData: JSON.stringify(params) },
      })
      const group = pageRows(response)
      const data = response?.object ?? response?.resultList ?? response
      const count = data?.iTotalDisplayRecords ?? data?.iTotalRecords ?? data?.recordsFiltered
      const expected = /^\d+$/.test(String(count)) ? Number(count) : undefined
      const before = items.length
      for (const assignment of group) {
        if (assignment.wlkcid != null && String(assignment.wlkcid) !== course) {
          complete = false
          continue
        }
        const key = assignment.zyid || assignment.xszyid
        const id = factId(
          'learn',
          course,
          key ? String(key) : [name(assignment.bt), assignment.jzsjStr || assignment.jzsj],
        )
        if (ids.has(id)) {
          complete = false
          if (key) continue
        }
        ids.add(id)
        items.push({ item: assignment, state, id })
      }
      offset += group.length
      if (expected === undefined || (total !== undefined && total !== expected) || offset > expected) {
        complete = false
        break
      }
      if (offset === expected) break
      if (items.length === before || page === 4) {
        complete = false
        break
      }
      total = expected
    }
  }
  return { items, complete }
}

async function ojAssignments(portal: Portal, signal: AbortSignal) {
  const items = []
  let partial = false
  const courses = await portal.json('oj', '/api/course/list', signal)
  for (const course of recordsSchema.parse(courses.courses ?? courses.data?.courses)) {
    const base = '/api/course/' + part(course._id)
    const ranked = await portal.json('oj', base + '/rank', signal)
    const contests = recordsSchema.parse((ranked.courseRank ?? ranked.data?.courseRank)?.contests)
    const selected = contests.slice(0, 40 - items.length)
    partial = selected.length < contests.length
    const rows = await readInOrder(selected, signal, async (contestEntry) => {
      const result = await portal.json('oj', base + '/contest/' + part(contestEntry._id) + '/context', signal)
      const contest = result.context ?? result.data?.context
      check(contest?.schedule, 'OJ 未返回作业时间。')
      return {
        id: factId('oj', course._id, contestEntry._id),
        title: name(contestEntry.title || contest.metadata?.title),
        courseName: name(course.title),
        deadline: formatSchoolTime(contest.schedule.effectiveEndAt ?? contest.schedule.endAt),
        submitted: contest.status?.submitted === true,
      }
    })
    items.push(...rows)
    if (partial) break
  }
  return { rows: items, partial }
}

export function schoolSchedule(raw: string) {
  const json = raw.trim().replace(/^m\s*\(([\s\S]+)\)\s*;?$/, '$1')
  const clock = (value: unknown) =>
    String(value ?? '')
      .trim()
      .replace('：', ':')
      .replace(/^(\d):/, '0$1:')
      .replace(/^(\d{2})(\d{2})$/, '$1:$2')
      .slice(0, 5)
  return recordsSchema.parse(JSON.parse(json)).map((r) => {
    const category = String(r.fl || r.FL || '课程').trim()
    // grrlID identifies a personal calendar item. Its meaning for ordinary
    // classes and exams is not established, even when it happens to be present.
    const personal = /^(个人日历|个人日程)$/.test(category)
    return {
      category,
      occurrenceId: personal ? calendarKey(r.grrlID) : undefined,
      courseNumber: personal ? undefined : calendarKey(r.kch ?? r.KCH),
      courseName: name(r.nr || r.NR || r.kcm || r.KCM),
      teacher: r.jsxm ?? r.JSXM,
      date: String(r.nq || r.NQ || r.PXRQ || '').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'),
      startTime: clock(r.kssj || r.KSSJ),
      endTime: clock(r.jssj || r.JSSJ),
      location: r.dd ?? r.DD ?? r.JSMC,
      weekText: r.zc ?? r.ZC,
      startSection: String(r.jc || r.JC || '').split('-')[0],
    }
  })
}
export function buildings(html: string) {
  const $ = load(html)
  const result = []
  for (const link of $('a[href*="classroom="]').toArray()) {
    const href = $(link).attr('href')!
    const searchName = href.match(/[?&]classroom=([^&]+)/)?.[1]
    const weekNumber = Number(href.match(/[?&]weeknumber=(\d+)/)?.[1])
    const label = $(link).text().trim()
    if (label && searchName && weekNumber)
      result.push({ name: label, searchName: searchName.includes('%') ? label : searchName, weekNumber })
  }
  check(result.length, '未能读取教学楼列表，请检查校园网和访问权限。')
  return result
}
export function roomTable(html: string) {
  const $ = load(html)
  // The live page selects a week in its initialization script. Read the
  // literal, never execute school HTML or infer the week from the request.
  const assigned = $('script')
    .text()
    .match(/\bweeknumber\.value\s*=\s*["']?(\d{1,2})\b/)?.[1]
  const week = Number(
    assigned ?? $('#weeknumber option[selected]').attr('value') ?? $('input[name=weeknumber]').attr('value'),
  )
  const offered = $('#weeknumber option')
    .toArray()
    .map((el) => Number($(el).attr('value')))
  check(!offered.length || offered.includes(week), '无法确认教学周，请重新选择。')
  const dates = $('td[colspan="6"],th[colspan="6"]')
    .slice(0, 7)
    .toArray()
    .map(
      (t) =>
        $(t)
          .text()
          .match(/\d{1,4}[-/.月]\d{1,2}(?:[-/.]\d{1,2})?/)?.[0] || '',
    )
  const rooms = []
  for (const tr of $('#scrollContent tr').toArray()) {
    const cells = $(tr).children('td').toArray()
    if (cells.length !== 43) continue
    const status = cells.slice(1).map((cell) => {
      // colBound is the separator at the end of a day, not a reservation.
      const classes = ($(cell).attr('class') ?? '').split(/\s+/)
      const occupied = classes.some((c) => c && c !== 'colBound') || $(cell).text().trim()
      return occupied ? 0 : 5
    })
    rooms.push({
      name: $(cells[0])
        .text()
        .replace(/\s*[:：]\s*$/, '')
        .trim(),
      status,
    })
  }
  check(week && rooms.length, '无法确认教学周或教室空闲状态。')
  return { currentWeekNumber: week, classroomStates: rooms, datesOfCurrentWeek: dates }
}

export function cardSummary(text: string) {
  const amount = text.match(
    /(?:校园卡余额|卡余额|账户余额|可用余额|余额)\s*[：:]?\s*[￥¥]?\s*(-?\d+(?:\.\d{1,2})?)(?![\d.])\s*元?/,
  )
  check(amount, '校园卡网页没有显示可核对的余额，请检查校园窗口。')
  return { balance: Number(amount[1]) }
}

export function schoolReader(portal: Portal): Read {
  return async (topic, args, signal) => {
    const [arg, second] = args
    switch (topic) {
      case 'calendar':
      case 'courses':
      case 'files':
      case 'notices':
      case 'homework':
      case 'pending':
        return learning(portal, topic, arg, signal)
      case 'rain':
        return rainAssignments(portal, signal, args, name, formatSchoolTime)
      case 'oj':
        return ojAssignments(portal, signal)
      case 'schedule': {
        const compact = (d: unknown) => String(d).replaceAll('-', '')
        const route =
          '/jxmh_out.do?m=bks_jxrl_all&jsoncallback=m&p_start_date=' +
          compact(arg) +
          '&p_end_date=' +
          compact(second)
        return schoolSchedule(await portal.text('academic', route, signal, { gbk: true }))
      }
      case 'buildings':
        return buildings(
          await portal.text('academic', '/portal3rd.do?url=/portal3rd.do&m=jasJy_Xs_Js_index', signal, {
            gbk: true,
          }),
        )
      case 'classrooms':
        return roomTable(
          await portal.text(
            'academic',
            '/pk.classroomctrl.do?m=qyClassroomState&classroom=' +
              encodeSchool(String(arg)) +
              '&weeknumber=' +
              second,
            signal,
            { gbk: true },
          ),
        )
      case 'card':
        return cardSummary(await portal.visible('card', signal))
      case 'electricity': {
        const $ = load(
          await portal.text('dorm', '/Netweb_List/Netweb_Home_electricity_Detail.aspx', signal, {
            gbk: true,
          }),
        )
        const reading = $('[id$="DetailCtrl1_lblele"]')
        const amount = reading.text().trim()
        check(
          reading.length === 1 && /^-?\d+(?:\.\d+)?$/.test(amount),
          '电费页面未显示唯一可核对的剩余电量。',
        )
        const yesterday = $('tr')
          .toArray()
          .flatMap((row) => {
            const cells = $(row)
              .children('td,th')
              .toArray()
              .map((cell) => $(cell).text().trim())
            const index = cells.findIndex((label) => /^昨日剩余电量[：:]?$/.test(label))
            const value = index < 0 ? undefined : cells[index + 1]?.match(/^(\d+(?:\.\d+)?)\s*度?$/)?.[1]
            return value ? [Number(value)] : []
          })
        return {
          remainder: Number(amount),
          yesterday: yesterday.length === 1 ? yesterday[0] : undefined,
          updateTime: $('[id$="DetailCtrl1_lbltime"]').first().text().trim(),
        }
      }
      case 'network': {
        const $ = load(await portal.network(signal))
        const first = $('#w3-container tbody tr').first()
        const field = (seq: number) =>
          first
            .find('[data-col-seq="' + seq + '"]')
            .text()
            .trim()
        return {
          productName: field(1),
          usedBytes: field(3),
          usedSeconds: field(4),
          accountBalance: field(7),
          settlementDate: field(10),
        }
      }
      case 'newsDetail':
        return newsDetail(portal, arg, second, signal)
      case 'news': {
        const result = await portal.json(
          'home',
          newsRoot + 'more?oType=xs&lydw=&lmid=all&length=20&currentPage=' + arg,
          signal,
          { csrf: true },
        )
        return recordsSchema.parse(result.object?.dataList).map((r) => ({
          id: schoolId.safeParse(String(r.xxid ?? '')).data,
          name: articleTitle(r),
          source: r.dwmc_show,
          date: r.time,
          topped: String(r.yxzd).startsWith('1-'),
        }))
      }
      default:
        throw new Notice('暂不支持这项查询。')
    }
  }
}
