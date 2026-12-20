import { reservationAreas, resumeInput, taskFields, compileTask } from './task-input.ts'
import { z } from 'zod'
import type { Board } from './board.ts'
import { buildingAt } from './facts.ts'
import { campusQuery } from './campus.ts'
import { beijing, titles, semester, type CampusResult } from './shared.ts'
import { agendaSources, branchLabel } from './read-results.ts'
import {
  checkInput,
  numberRange,
  day,
  clockSchema,
  libraryId,
  message,
  InputError,
  query,
  LoginRequired,
} from './input.ts'

// Keep the public tools small. The combined request is read-only and never issues refs.
export const campusTool = campusQuery.extend({
  topic: z
    .enum([...campusQuery.shape.topic.options, 'plan', 'services', 'records', 'task'])
    .describe(
      '传sources选task。records单项，agenda课表，calendar校历，courses当前学堂课程无需参数，homework需courseId，news资讯',
    ),
  filter: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{C}<>]+$/u)
    .optional()
    .describe('task填学堂完整课名或全部课程，records结果筛选，馆藏检索必填，课程库信息按课名检索教务'),
  keyword: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('task标题词，services 搜 INFO，records 用事项全名或 services 返回的 records 查询词'),
  refresh: z.boolean().optional().describe('明确要求刷新时用于公开清单、学分与计划完成、考试或文素讲座'),
  sync: z
    .boolean()
    .optional()
    .describe('services明确要求同步本人目录、calendar补查学期或双来源records查校内。文素讲座等勿传'),
  page: campusQuery.shape.page.describe('仅有nextPage才翻页，1–100，保留原条件和keyword'),
  scope: z.literal('directory').optional().describe('仅 services：本地查能力，不读记录或开窗'),
  noticeId: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .optional()
    .describe('notices 列表返回的公告标识，传入查正文'),
  libraries: z.array(libraryId).min(1).max(6).optional().describe('plan分馆1–6个'),
  sport: query.shape.keyword.describe('plan必填，如北体乒乓球'),
  ...taskFields,
})
// The DSH parameter root must remain an object. Narrow per-topic inputs here
// before reaching a browser, even when the host only validates the flat schema.
const coursesInput = campusTool.pick({ page: true }).extend({ topic: z.literal('courses') })
const courseListInput = campusTool.pick({ page: true }).extend({
  topic: z.enum(['homework', 'files']),
  courseId: campusQuery.shape.courseId.unwrap(),
})
const noticeInput = campusTool
  .pick({ courseId: true, noticeId: true, page: true })
  .extend({ topic: z.literal('notices'), courseId: campusQuery.shape.courseId.unwrap() })
const newsInput = campusTool.pick({ newsId: true, page: true }).extend({ topic: z.literal('news') })
const newsBatch = campusTool
  .pick({ newsPages: true })
  .extend({ topic: z.literal('news'), newsPages: taskFields.newsPages.unwrap() })
const recordInput = campusTool
  .pick({
    keyword: true,
    filter: true,
    page: true,
    semester: true,
    date: true,
    courseId: true,
    sync: true,
    refresh: true,
  })
  .extend({ topic: z.literal('records') })
const directoryInput = z.strictObject({
  topic: z.literal('services'),
  keyword: campusTool.shape.keyword,
  sync: campusTool.shape.sync,
  page: campusTool.shape.page,
  scope: campusTool.shape.scope,
})
const planInput = z.strictObject({
  topic: z.literal('plan'),
  date: day,
  libraries: campusTool.shape.libraries.unwrap(),
  sport: query.shape.keyword.unwrap(),
  rain: campusQuery.shape.rain,
  oj: campusQuery.shape.oj,
})
export function readLabel(input: unknown, study: boolean) {
  const arg = input as Record<string, unknown> | null
  return study
    ? 'one_thu_campus ' + (campusTool.shape.topic.safeParse(arg?.topic).data ?? 'topic')
    : 'one_thu_search ' +
        (query.shape.area.safeParse(arg?.area).data ?? 'area') +
        '/' +
        (query.shape.action.safeParse(arg?.action).data ?? 'action')
}
// Only use validated operation names and public constants in repair examples.
// A missing prerequisite gets the lookup call, never a made-up ID or a private value.
export function readExample(input: unknown, study: boolean) {
  const value = input as Record<string, unknown> | null
  if (study) {
    if (value?.topic === 'exam') return { topic: 'records', keyword: '考试安排', date: beijing() }
    const topic = campusTool.shape.topic.safeParse(value?.topic).data
    switch (topic) {
      case 'task': {
        const sources = taskFields.sources.safeParse(value?.sources).data
        if (sources?.length && !value?.exclude && sources.every((name) => Object.hasOwn(reservationAreas, name)))
          return { topic, sources: [...new Set(sources)] }
        const first = Array.isArray(value?.sources) ? value.sources[0] : undefined
        const source = taskFields.sources.unwrap().element.safeParse(first)
        return { topic: 'services', scope: 'directory', keyword: source.data ?? '学堂待交' }
      }
      case 'news':
        return value?.newsPages !== undefined ? { topic, newsPages: 2 } : { topic }
      case 'plan':
        return { topic, date: beijing(1), libraries: ['北馆', '西馆'], sport: '北体乒乓球' }
      case 'records':
        if (value?.keyword === '学分进度' && value.semester) return { topic, keyword: '学分进度' }
        if (value?.keyword === '作业') return { topic: 'agenda', date: beijing() }
        if (value?.keyword === '考试安排') return { topic, keyword: '考试安排', date: beijing() }
        if (value?.keyword === '馆藏检索') return { topic, keyword: '馆藏检索', filter: '线性代数' }
        if (value?.keyword === '作业详情' || value?.keyword === '课程讨论') return { topic: 'courses' }
        return { topic }
      case 'services':
        return value?.scope === 'directory'
          ? { topic, scope: 'directory', keyword: '考试安排' }
          : { topic, keyword: '考试安排' }
      case 'classrooms':
        return { topic: 'buildings' }
      case 'homework':
      case 'files':
      case 'notices':
        return { topic: 'courses' }
      case 'calendar':
      case 'agenda':
        return { topic, date: beijing() }
      default:
        return { topic: topic ?? 'records' }
    }
  }
  const area = query.shape.area.safeParse(value?.area).data
  const action = query.shape.action.safeParse(value?.action).data
  if (!area) return { area: 'course', action: 'status' }
  if (action === 'status' || action === 'login') return { area, action }
  if (action === 'verify') return { area: area === 'space' ? 'space' : 'course', action }
  if (action === 'catalog' || action === 'lotteries') return { area: 'sport', action }
  if (action === 'drafts') return { area: 'room', action }
  if (action === 'ratings')
    return {
      area: 'course',
      action: value?.section ? 'search' : 'ratings',
      keyword: '微积分',
      semester: semester(),
    }
  if (action === 'timetable' || (action === 'mine' && area === 'course'))
    return { area: 'course', action, semester: semester() }
  if (action === 'mine') return { area, action }
  if (area === 'course') return { area, action: 'search', semester: semester(), keyword: '微积分' }
  const search = { area, action: 'search', date: beijing(1) }
  if (area === 'sport') {
    if (value?.summaryOnly && !value.keyword) return { area, action: 'catalog' }
    return { ...search, keyword: '乒乓球' }
  }
  if (area === 'seat') return { ...search, library: '北馆' }
  if (area === 'space') return { ...search, people: 2, start: '14:00', end: '17:00', durationMinutes: 60 }
  return search
}
function parse<S extends z.ZodRawShape>(schema: z.ZodObject<S>, value: unknown, help = '') {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  // Never echo unrecognized keys, values or the original validation error.
  const fields = new Set<string>()
  for (const issue of result.error.issues) {
    const key = issue.path[0]
    if (typeof key === 'string' && Object.hasOwn(schema.shape, key)) fields.add(key)
  }
  const hint = fields.size ? '字段 ' + [...fields].join('、') : '参数，删除不适用字段'
  const ranges = [...fields].map((key) => numberRange(key, schema.shape[key])).join('')
  const formats = [
    fields.has('date') ? 'date 需有效北京日期 YYYY-MM-DD。' : '',
    fields.has('courseId') ? 'courseId 用 courses 返回的字符串。' : '',
    ranges && ranges + '超限请询问，勿擅自改成示例值。',
  ]
  throw new InputError('请核对' + hint + '。' + formats.join('') + help)
}
export function searchInput(input: unknown) {
  const q = parse(query, input)
  if (q.area === 'seat' && q.action === 'mine') {
    checkInput(
      Object.keys(q).every((key) => ['area', 'action', 'page'].includes(key)),
      'seat/mine 查本人预约列表，不按馆或日期查询。请去掉 library、date 等筛选字段，仅可加 page。勿逐馆重查。',
    )
  }
  const missing: string[] = []
  if (q.area === 'course' && ['mine', 'timetable', 'search'].includes(q.action) && !q.semester)
    missing.push('semester')
  if (q.action === 'ratings' && q.area === 'course') {
    if (!q.keyword) missing.push('keyword')
    if (q.section && !q.semester) missing.push('semester')
    if (q.section && !q.courseCode) missing.push('courseCode')
  }
  if (q.action === 'search') {
    if (q.area !== 'course' && !q.date) missing.push('date')
    if (q.area === 'seat' && !q.library) missing.push('library')
    if ((q.area === 'sport' || q.area === 'course') && !q.keyword) missing.push('keyword')
    if (q.area === 'space') {
      if (q.start && !q.end) missing.push('end')
      if (q.end && !q.start) missing.push('start')
    }
  }
  checkInput(
    !missing.length,
    '缺少 ' +
      missing.join('、') +
      '。' +
      (q.action === 'ratings' && q.section
        ? '指定教学班请先查课，沿用 semester、课名 keyword、courseCode 和 section。'
        : q.area === 'sport' && q.action === 'search' && !q.keyword
          ? '体育汇总也需 keyword 填用户指定的运动。项目不明先查 catalog 或询问。'
          : ''),
  )
  return q
}
export function studyInput(input: unknown) {
  const topic = (input as { topic?: unknown } | null)?.topic
  checkInput(topic !== 'exam', '考试用 records 加 keyword=考试安排。按日沿用用户日期，按学期传 semester，二选一。')
  if (topic === 'task') {
    if (Object.hasOwn(input as object, 'snapshot'))
      return parse(resumeInput, input, '请原样使用 resume，不混传查询条件。')
    return { topic, plan: compileTask(input) } as const
  }
  checkInput(
    !input || typeof input !== 'object' || !Object.hasOwn(input, 'sources'),
    'sources 只用于 topic=task。只问入口请用 services，不读取业务。',
  )
  if (topic === 'courses')
    return parse(
      coursesInput,
      input,
      'courses 仅列当前学堂课程，只可加 page，不传 date 或 semester。按学期查已选课用 one_thu_search 的 course/mine。',
    )
  if (topic === 'homework' || topic === 'files')
    return parse(
      courseListInput,
      input,
      '先查 courses 取 courseId。单课列表仅可加 page，不传 date 或 semester。' +
        (topic === 'homework' ? '按日查学堂待交用 task，sources 选学堂待交，沿用请求日，days=1。' : ''),
    )
  if (topic === 'notices') return parse(noticeInput, input, '先用 courses 取 courseId，再用 notices 查列表。')
  if (topic === 'news') {
    if (Object.hasOwn(input as object, 'newsPages')) {
      const { newsPages } = parse(newsBatch, input, 'newsPages 取前 1–5 页列表，不可与 page 或 newsId 混传。')
      return {
        topic: 'task',
        plan: compileTask({ topic: 'task', sources: ['清华新闻'], newsPages }, true),
      } as const
    }
    return parse(newsInput, input, 'news 用 page 翻页，读单篇加列表返回的 newsId。')
  }
  if (topic === 'plan')
    return parse(
      planInput,
      input,
      'plan 需 date、libraries 数组和 sport 字符串。只查日程用 agenda，学期计划用 records 加 keyword，单查座位用 one_thu_search 的 seat。',
    )
  if (topic === 'records') {
    const data = parse(recordInput, input)
    checkInput(
      data.keyword !== '作业',
      '作业列表不用 records。七日待交用 agenda，跨平台待交用 task，单课先 courses 取 courseId 再查 homework，说明用 records 的作业详情。',
    )
    checkInput(
      data.keyword || Object.keys(data).length === 1,
      'records 查单项需 keyword，filter 只筛选结果。查清单只传 topic，不带 date、page 等字段。',
    )
    return data
  }
  if (topic === 'services') {
    const data = parse(directoryInput, input)
    checkInput(
      !data.scope || (!!data.keyword && !data.sync),
      'scope=directory 必填 keyword，不能同步本人目录。',
    )
    checkInput(
      data.keyword || (data.page ?? 1) === 1,
      'services 分类总览不翻页。按分类查请传 keyword，只在有 nextPage 时沿用原条件翻页。',
    )
    return data
  }
  const q = parse(campusQuery, input)
  if (q.topic === 'classrooms')
    checkInput(q.building, '缺少 building，请先查 buildings，取其 building 和 week 后查 classrooms。')
  checkInput(
    !q.date ||
      q.topic === 'calendar' ||
      q.topic === 'agenda' ||
      (q.topic === 'classrooms' && q.building && buildingAt(q.building) && !q.week && !q.weekday),
    q.topic === 'classrooms'
      ? '请用 buildings 核对楼名。可用 week、weekday 和 period 筛选，date 仅用于已识别楼名且不与周次混传。'
      : q.topic === 'buildings'
        ? 'buildings 列教学楼，不传 date。查指定日空教室用 classrooms 加 building 和 date。'
        : '该查询不使用 date。',
  )
  return q
}

// Chat lists stay metadata-only. Only the requested notice enters the transcript.
export function noticeResult(result: CampusResult, noticeId?: string, page = 1) {
  const { entries, notes, ...coverage } = result
  if (!noticeId) {
    const start = (page - 1) * 60
    checkInput(!start || start < entries.length, '公告页码超出范围，请从第 1 页查询。')
    return {
      ...coverage,
      notes,
      total: entries.length,
      page,
      entries: entries
        .slice(start, start + 60)
        .map(({ kind, title, time, detail, noticeId }) => ({ kind, title, time, detail, noticeId })),
      nextPage: start + 60 < entries.length ? page + 1 : undefined,
      hint: entries.length ? '读正文请沿用 courseId，加目标 noticeId，正文从第 1 页开始。' : undefined,
    }
  }
  const matches = entries.filter((entry) => entry.noticeId === noticeId)
  checkInput(matches.length === 1, '公告未唯一匹配，请用同一 courseId 重查 notices 列表。')
  return bodyPage({ ...coverage, notes, entries: matches }, page, '网络学堂')
}

export function newsResult(result: CampusResult, newsId?: string, page = 1) {
  if (newsId) return bodyPage(result, page, '信息门户')
  const nextPage = result.entries.length === 20 ? page + 1 : undefined
  return {
    ...result,
    page,
    contentScope: 'headlines',
    total: result.entries.length,
    nextPage,
    hint: result.entries.length
      ? '推荐前用 topic=news 加候选 newsId 逐篇读正文，正文从第 1 页开始。' +
        (nextPage ? '未翻完时注明实际浏览的标题页范围。' : '')
      : undefined,
  }
}

function bodyPage({ entries: [entry], notes, ...coverage }: CampusResult, page: number, source: string) {
  const chars = Array.from(entry.body ?? '')
  const start = (page - 1) * 4000
  checkInput(!start || start < chars.length, '正文页码超出范围，请从第 1 页查询。')
  return {
    ...coverage,
    notes,
    total: 1,
    page,
    contentScope: !entry.body?.trim() ? 'unavailable' : entry.bodyIssue ? 'partial_body' : 'body',
    entries: [{ ...entry, body: chars.slice(start, start + 4000).join('') || undefined }],
    nextPage: start + 4000 < chars.length ? page + 1 : undefined,
    incompleteSources: entry.bodyIssue ? [entry.bodySource ?? source] : coverage.incompleteSources,
  }
}

export function readMessage(e: unknown) {
  return e instanceof z.ZodError ? '学校返回结构异常，未能核对数据。' : message(e)
}
export async function dayPlan(
  q: z.infer<typeof planInput>,
  board: Board,
  owner: object,
  parent: AbortSignal,
  agenda: (input: unknown, signal: AbortSignal) => Promise<CampusResult>,
) {
  const signal = board.sessionSignal(parent)
  const { date, rain, oj } = q
  const failures: string[] = []
  const elapsedMs: Record<string, number> = {}
  async function part<T>(key: string, load: () => Promise<T>) {
    const start = performance.now()
    signal.throwIfAborted()
    try {
      const data = await load()
      signal.throwIfAborted()
      return data
    } catch (e) {
      signal.throwIfAborted()
      if (e instanceof LoginRequired) throw e
      failures.push(key + ' · ' + readMessage(e))
    } finally {
      elapsedMs[key] = Math.round(performance.now() - start)
    }
  }
  const data = await part('agenda', () => agenda({ topic: 'agenda', date, rain, oj }, signal))
  const incomplete = new Set(data ? data.incompleteSources : agendaSources(q))
  if (data?.scheduleIncomplete) failures.push('agenda · 教务日程未完整加载，详见 agenda.notes。')
  const agendaItems =
    data?.entries.filter(
      (e) => e.kind === '作业' || e.time.startsWith(date) || !day.safeParse(e.time.slice(0, 10)).success,
    ) ?? []
  const blocks = agendaItems
    .filter((e) => e.kind !== '作业')
    .map((e) => ({ start: e.time.slice(11, 16), end: e.endTime }))
  const verified =
    !!data &&
    !data.scheduleIncomplete &&
    blocks.every(
      (b) =>
        clockSchema.safeParse(b.start).success && clockSchema.safeParse(b.end).success && b.start < b.end!,
    )
  // The agenda establishes the session. Separate tabs may overlap, but seat
  // libraries renew a shared page. Drain both branches before releasing the plan.
  async function readSeats() {
    const seats = []
    const libraries = [...new Set(q.libraries)]
    const reads = await part('seat', () => board.seatPlan(owner, date, libraries, signal))
    for (const [index, library] of libraries.entries()) {
      const name = branchLabel(library)
      const key = 'seat/' + library
      const item = reads?.[index]
      if (item) elapsedMs[key] = item.elapsed
      const snapshot = item?.snapshot
      if (!snapshot) {
        if (item) {
          if (item.error instanceof LoginRequired) throw item.error
          failures.push(key + ' · ' + readMessage(item.error))
        }
        incomplete.add(name)
        continue
      }
      if (snapshot.incompleteSources?.length) incomplete.add(name)
      const rows = (snapshot.rows ?? [])
        .filter((r) => r.snapshot)
        .sort((a, b) => b.snapshot!.available - a.snapshot!.available)
      if (!rows.length || rows.length > 5) incomplete.add(name)
      seats.push({
        library: name,
        total: rows.length,
        ...(rows.length > 5
          ? { expand: { area: 'seat', action: 'search', date, library, seatSnapshot: snapshot.seatSnapshot } }
          : {}),
        observedAt: snapshot.observedAt,
        areas: rows.slice(0, 5).map((r) => ({
          floor: r.floor,
          name: r.title,
          ...r.snapshot,
          snapshotQuality: r.snapshotQuality,
        })),
        note:
          [
            snapshot.incompleteSources?.length ? snapshot.message : '',
            !rows.length ? '未查到可核对的统计。' : rows.length > 5 ? '仅列已核实余量最高的五个区域。' : '',
          ]
            .filter(Boolean)
            .join('') || undefined,
      })
    }
    return seats
  }
  const [seatResult, sportResult] = await Promise.allSettled([
    readSeats(),
    part('sport/search', () =>
      board.read(
        owner,
        { area: 'sport', action: 'search', date, keyword: q.sport, summaryOnly: true },
        signal,
        'snapshot',
      ),
    ),
  ])
  signal.throwIfAborted()
  if (seatResult.status === 'rejected') throw seatResult.reason
  if (sportResult.status === 'rejected') throw sportResult.reason
  const seats = seatResult.value
  const sport = sportResult.value
  if (!sport) incomplete.add(titles.sport)
  for (const source of sport?.incompleteSources ?? []) incomplete.add(source)
  if (agendaItems.length > 60) {
    for (const source of agendaSources(q)) incomplete.add(source)
  }
  if (verified) {
    for (const group of sport?.summary ?? [])
      for (const slot of group.times) {
        const [start, end] = slot.period.split('–')
        slot.scheduleConflict = blocks.some((block) => block.start < end && start < block.end!)
      }
  }
  const occupied = verified ? blocks.map((b) => b.start + '–' + b.end) : undefined
  return {
    date,
    agenda: {
      entries: agendaItems.slice(0, 60),
      total: agendaItems.length,
      courseScan: data?.courseScan,
      ...(agendaItems.length > 60 ? { expand: { topic: 'agenda', date, rain, oj } } : {}),
      notes: data?.notes,
      occupied,
      warning: !verified
        ? '当日课表或时间不全，不可判定无冲突。'
        : agendaItems.length > 60
          ? '日程仅列前60条。'
          : undefined,
    },
    seats,
    seatRule: '正文和时间表均写查询时显示的快照，目标时刻实际余座待确认。不可断言全天有座。',
    sport,
    rule: '排除 scheduleConflict 或 started 为真的场次。保留整场，运动计划另列。仅查询，未预约。同楼须双方 buildingInfo.id 已知且匹配，不能推断零通勤。',
    failures,
    incompleteSources: incomplete.size ? [...incomplete] : undefined,
    elapsedMs,
  }
}
