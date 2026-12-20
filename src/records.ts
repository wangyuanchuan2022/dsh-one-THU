import { checkInput, day, clockSchema, message, UnverifiedList } from './input.ts'
import { progress, termPlan, personalProgram, transcript, checkProgramAccess } from './curriculum.ts'
import { countdown, discussions, dormSpace, exams, fitness, homework } from './study-records.ts'
import { catalog, publicJobs } from './catalog.ts'
import { readService } from './record-pages.ts'
import { recordRegistry, resolveRecord } from './capabilities.ts'
export { resolveRecord } from './capabilities.ts'
import { infoGroups } from './info-catalog.ts'
import { publicRecord } from './public-records.ts'
import { markIncomplete, semester } from './shared.ts'
import {
  coreGroups,
  publicViews,
  dateColumns,
  datedRecords,
  usesServicePage,
  type Sheet,
  type RecordName,
  type RecordRequest,
  type RecordPage,
} from './record-types.ts'
import type { Board } from './board.ts'
import { canRefresh, type RecordCache } from './record-cache.ts'
import { eventFacts, identityHint, quality } from './facts.ts'

// This memo belongs to one task only, including failures. The three views
// must describe the same report, even if the school changes it mid-query.
export type RecordBatch = { progress?: Promise<string>; examThrough?: string }
async function readSheet(
  board: Board,
  name: RecordName,
  q: RecordRequest,
  signal: AbortSignal,
  batch?: RecordBatch,
): Promise<Sheet> {
  const portal = board.courses.portal
  const academic = (path: string) => portal.text('academic', path, signal, { gbk: true })
  const progressPage = () =>
    academic(
      '/jhBks.by_fascjgmxb_gr.do?m=queryFaScjgmx_gr&xsViewFlag=pyfa&pathContent=' +
        encodeURIComponent('培养方案完成情况'),
    )
  switch (name) {
    case '学分进度':
    case '未完成课组':
    case '方案课程':
      return progress(await (batch ? (batch.progress ??= progressPage()) : progressPage()), name)
    case '个人培养方案':
      try {
        return await personalProgram(portal, signal)
      } catch (error) {
        checkProgramAccess(error, signal)
        // The completion report lists in-plan courses but cannot identify each program version.
        try {
          const alternate = progress(await progressPage(), '方案课程')
          const rows = alternate.rows
            .filter(([type]) => type !== '方案外')
            .map((row) => ['', ...row.slice(0, 5)])
          if (rows.length)
            return {
              source: alternate.source + ' · 方案内课程',
              columns: ['方案序号', ...alternate.columns.slice(0, 5)],
              rows,
              incompleteSources: ['个人培养方案', ...(alternate.incompleteSources ?? [])],
              note:
                '个人方案详情未能读取。' +
                message(error) +
                '仅列完成情况页可核对的方案内课程，序号留空。无法确认完整清单、分版本要求或毕业资格。',
            }
        } catch (other) {
          checkProgramAccess(other, signal)
          throw new UnverifiedList(
            '个人培养方案读取失败。' + message(error) + '完成情况页也未读到。' + message(other),
          )
        }
        throw new UnverifiedList('个人培养方案与完成情况页均未能核实方案内课程。' + message(error))
      }
    case '学期计划':
      return board.withCourseRead(signal, async (current) => {
        const term = q.semester ?? semester()
        const sheet = termPlan(
          await portal.text(
            'course',
            '/jhBks.vjhBksPyfakcbBs.do?m=showBksZxZdxjxjhXmxqkclist&p_xnxq=' + term,
            current,
            { gbk: true },
          ),
          term,
        )
        // A task may only open the selected sources. The optional enrollment
        // comparison belongs to the dedicated records query.
        if (batch) {
          sheet.note += ' 组合查询只读学期计划，未对照已选课程。'
          return sheet
        }
        try {
          const selected = await board.courses.query(
            { area: 'course', action: 'mine', semester: term },
            current,
          )
          const sections = new Map<string, string[]>()
          for (const { course } of selected.rows ?? []) {
            if (course) sections.set(course.code, [...(sections.get(course.code) ?? []), course.seq])
          }
          sheet.columns.push('本学期已选课序号')
          for (const row of sheet.rows) row.push(sections.get(row[3])?.join('、') || '未匹配')
          sheet.note += ' 只按同课号对照，未匹配不等于未修。'
        } catch (e) {
          current.throwIfAborted()
          markIncomplete(sheet, '已选课程')
          sheet.note += ' 已选课未能对照。' + message(e)
        }
        return sheet
      })
    case '全部成绩':
      return transcript(await academic('/cj.cjCjbAll.do?m=bks_cjdcx&cjdlx=zw&flag=di1'))
    case '考试安排':
      return exams(portal, signal, q.date, q.semester, batch?.examThrough)
    case '倒计时':
      return countdown(
        await portal.json('home', '/b/info/gxfw_fg/common/deadline/list', signal, { csrf: true }),
      )
    case '体测成绩':
      return fitness(await academic('/tyjx.tyjx_tc_xscjb.do?m=jsonCj'))
    case '作业详情':
      return homework(portal, q.courseId!, signal, q.filter)
    case '课程讨论':
      return discussions(portal, q.courseId!, signal)
    case '宿舍公共空间':
    case '我的空间预约': {
      const mine = name === '我的空间预约'
      return dormSpace(
        await portal.text('dorm', mine ? '/kongjian/kj_yuyue_my.aspx' : '/kongjian/kj_yuyue.aspx', signal),
        mine,
      )
    }
    case '馆藏检索':
      return catalog(portal.publicBrowser, q.filter!, signal)
    default:
      return readService(portal, name, signal, name === '课程库信息' ? q.filter : undefined)
  }
}
export function validateRecord(q: RecordRequest) {
  const name = resolveRecord(q.keyword)
  const spec = recordRegistry.get(name)!
  checkInput(
    spec.course ? !!q.courseId : !q.courseId,
    spec.course ? '缺少 courseId，请先用 courses 获取课程。' : '此查询不使用 courseId。',
  )
  checkInput(!spec.filter || q.filter, '馆藏检索需要 filter，如“线性代数”。')
  checkInput(
    q.sync === undefined || spec.sync,
    '只有提供公开与校内两种来源的项目可指定 sync。' +
      (name === '文素讲座' ? '文素讲座没有备用来源。若已失败，请停止重试，标为未核实。' : '请省略 sync。'),
  )
  checkInput(
    q.refresh === undefined || (!q.sync && (name === '招聘信息' || spec.sync || canRefresh(name))),
    'refresh 仅用于公开清单、学分进度、未完成课组、方案课程、教学计划完成情况、考试安排和文素讲座。',
  )
  checkInput(!q.date || !q.semester, 'date 与 semester 二选一。')
  checkInput(!q.date || spec.date, '此事项不支持 date。只有需要整份结果时才去掉 date，不能据此断言当日情况。')
  checkInput(
    !q.semester || spec.semester,
    'semester 仅用于学期计划和考试安排。' +
      (name === '学分进度' ? '学分进度是累计值，不能用作单学期结果。' : ''),
  )
  return name
}
export function pageSheet(
  sheet: Sheet,
  name: RecordName,
  page = 1,
  filter?: string,
  observedAt = Date.now(),
  size = 12,
): RecordPage {
  const words = filter?.normalize('NFKC').toLowerCase().split(/\s+/) ?? []
  const periods = sheet.columns.indexOf('常规时段')
  if (name === '餐饮服务' && periods >= 0) {
    const times = words.filter((word) => /^\d+:\d+$/.test(word))
    if (times.length) {
      const at = times[0].padStart(5, '0')
      checkInput(
        times.length === 1 && clockSchema.safeParse(at).success,
        '餐饮服务请只传一个有效时间，例如 12:15。',
      )
      words.splice(words.indexOf(times[0]), 1)
      sheet = {
        ...sheet,
        rows: sheet.rows.filter((row) =>
          row[periods].split('、').some((period) => {
            const [start, end] = period.split('–')
            return start <= at && at < end
          }),
        ),
        note: sheet.note + '按常规时段筛选 ' + at + '，不含结束时刻。',
      }
    }
  }
  const groupRows = name === '方案课程' && filter ? sheet.rows.filter((row) => row[1] === filter) : []
  const rows = groupRows.length
    ? groupRows
    : words.length
      ? sheet.rows.filter((row) => {
          const line = row.join(' ').normalize('NFKC').toLowerCase()
          return words.every((w) => line.includes(w))
        })
      : sheet.rows
  const start = (page - 1) * size
  checkInput(
    page === 1 || start < rows.length,
    '该页超出已读取的结果。仅有 nextPage 才继续，缺失时停止翻页。',
  )
  const limit = name === '作业详情' ? 1200 : 160
  const cut = (value: string) => (value.length > limit ? value.slice(0, limit) + '…' : value)
  const visible = rows.slice(start, start + size)
  if (visible.some((row) => row.some((value) => value.length > limit))) {
    sheet = {
      ...sheet,
      incompleteSources: [...(sheet.incompleteSources ?? [])],
      note: sheet.note + '部分单元格已截断，请核对校方原文。',
    }
    markIncomplete(sheet, name)
  }
  // Copy only exact, visible, unambiguous names. Never infer completion from credit totals.
  let completedGroupNames: string[] | undefined
  if (name === '学分进度' && !sheet.incompleteSources?.length) {
    const names = new Set(visible.filter((r) => r[2] === '完成').map((r) => r[1]))
    for (const row of sheet.rows) if (row[2] !== '完成') names.delete(row[1])
    if (names.size <= 24) completedGroupNames = [...names]
  }
  const ids = sheet.rowIds
  return {
    ...sheet,
    quality: quality(!!sheet.incompleteSources?.length),
    rowIds: ids ? visible.map((row) => ids[sheet.rows.indexOf(row)]) : undefined,
    events:
      name === '考试安排'
        ? visible.map(([date, title, start, end, place]) =>
            eventFacts('考试', date, title, start, end, place),
          )
        : undefined,
    note: name === '考试安排' && visible.length ? sheet.note + identityHint : sheet.note,
    name,
    observedAt: new Date(observedAt).toISOString(),
    matches: rows.length,
    rowCount: visible.length,
    completedGroupNames,
    ...(rows.length > size ? { pages: Math.ceil(rows.length / size) } : {}),
    page,
    rows: visible.map((row) => row.map(cut)),
    next: start + size < rows.length ? page + 1 : undefined,
  }
}
function onDate(sheet: Sheet, name: RecordName, date?: string): Sheet {
  if (!date || !usesServicePage(name) || !sheet.rows.length) return sheet
  const fields = dateColumns[name] ?? []
  const indices = fields.map((field) => sheet.columns.indexOf(field)).filter((i) => i >= 0)
  let unknown = 0
  const rows = sheet.rows.filter((row) => {
    for (const index of indices) {
      const value = row[index]?.normalize('NFKC') ?? ''
      const matches = [...value.matchAll(/(?<!\d)(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})(?!\d)日?/g)]
      if (!matches.length) continue
      const dates = new Set(
        matches.map((m) => [m[1], m[2].padStart(2, '0'), m[3].padStart(2, '0')].join('-')),
      )
      if (dates.size !== 1 || !day.safeParse([...dates][0]).success) break
      return dates.has(date)
    }
    unknown++
    return false
  })
  if (unknown === sheet.rows.length)
    throw new UnverifiedList(name + '未显示可核实的' + fields[0] + '，请去掉 date 核对原表。')
  sheet.note += '仅在已读取的行中按 ' + date + ' 筛选。'
  if (unknown) {
    markIncomplete(sheet, name)
    sheet.note += unknown + ' 条日期不明或跨日，已略过。'
  }
  return { ...sheet, rows }
}
// One unfiltered snapshot per anonymous source. Keep generations separate so a
// slow older response cannot overwrite a manual refresh, even when refresh fails.
type PublicSnapshot = { sheet?: Sheet; observedAt?: number }
const publicSnapshots = new WeakMap<Board, Map<RecordName, PublicSnapshot>>()
async function publicPage(
  board: Board,
  name: RecordName,
  q: RecordRequest,
  signal: AbortSignal,
  load: () => Promise<Sheet>,
) {
  let cache = publicSnapshots.get(board)
  if (!cache) publicSnapshots.set(board, (cache = new Map()))
  const previous = cache.get(name)
  const now = Date.now()
  if (
    !q.refresh &&
    previous?.sheet &&
    previous.observedAt !== undefined &&
    now >= previous.observedAt &&
    now - previous.observedAt < 60000
  ) {
    const sheet = structuredClone(previous.sheet)
    sheet.note = '公开缓存，60 秒内有效。refresh=true 可刷新。' + sheet.note
    return {
      ...pageSheet(onDate(sheet, name, q.date), name, q.page, q.filter, previous.observedAt),
      cached: true,
    }
  }
  const snapshot: PublicSnapshot = {}
  cache.set(name, snapshot)
  const sheet = await load()
  signal.throwIfAborted()
  const observedAt = Date.now()
  if (!sheet.incompleteSources?.length && sheet.rows.length) {
    snapshot.observedAt = observedAt
    snapshot.sheet = structuredClone(sheet)
  }
  return pageSheet(onDate(sheet, name, q.date), name, q.page, q.filter, observedAt)
}
export async function queryRecords(
  board: Board,
  q: RecordRequest,
  request: AbortSignal,
  batch?: RecordBatch,
  cache?: RecordCache,
) {
  const name = validateRecord(q)
  const signal = board.sessionSignal(request)
  signal.throwIfAborted()
  if (name === '招聘信息') return publicPage(board, name, q, signal, () => publicJobs(signal))
  if (usesServicePage(name) && publicViews[name] && !q.sync)
    return publicPage(board, name, q, signal, () => publicRecord(name, signal))
  async function load() {
    // withCourseRead already owns the portal. A second hold would block SSO recovery.
    const release = ['学期计划', '馆藏检索'].includes(name) ? undefined : board.courses.portal.hold()
    try {
      return await readSheet(board, name, q, signal, batch)
    } finally {
      release?.()
    }
  }
  if (batch && name !== '文素讲座') cache?.discard(name)
  // A task's academic views always share one fresh report, never mixed snapshots.
  const { sheet, at, cached } =
    cache && canRefresh(name) && (!batch || name === '文素讲座')
      ? await cache.read(name, q, signal, load)
      : { sheet: await load(), at: Date.now(), cached: false }
  signal.throwIfAborted()
  const result = pageSheet(
    onDate(sheet, name, q.date),
    name,
    q.page,
    name === '馆藏检索' || name === '作业详情' || name === '课程库信息' ? undefined : q.filter,
    at,
    batch ? 1200 : 12,
  )
  return cached ? { ...result, cached: true } : result
}
export const recordIndex = {
  groups: coreGroups,
  info: Object.fromEntries(
    Object.entries(infoGroups).map(([group, names]) => [group.slice(7), names.length]),
  ),
  hint:
    'keyword 选一项，filter 筛选，page 翻页。补充事项用 services 加 scope=directory、keyword 找查询词。仅下方 date 列表中的事项支持日期。作业详情/课程讨论需 courseId。' +
    Object.keys(publicViews).join('、') +
    '默认公开资料，sync=true 查校内列表。校内字段以当前页为限，未核实不等于无记录。',
  date: datedRecords,
}
