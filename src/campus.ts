import { z } from 'zod'
import { readInOrder, ReadQueue } from './read-queue.ts'
import { ListPages } from './read-results.ts'
import {
  buildingAt,
  checkOccurrences,
  eventFacts,
  factId,
  identityHint,
  meterReading,
  quality,
  type MeterSample,
} from './facts.ts'
import { beijing, beijingIso, classPeriods, formatClock, markIncomplete, type CampusEntry, type CampusResult } from './shared.ts'
import {
  recordsSchema,
  check,
  checkInput,
  StaleNewsId,
  day,
  semester,
  LoginRequired,
  isAccessError,
  UnverifiedList,
  message,
} from './input.ts'
import {
  combineTerms,
  eventsBetween,
  milestoneDate,
  officialCalendar,
  schoolWeek,
  shiftDate,
  termEvents,
  weekCount,
  type Term,
} from './academic-calendar.ts'

export const campusQuery = z.strictObject({
  topic: z.enum([
    'agenda',
    'calendar',
    'courses',
    'homework',
    'notices',
    'files',
    'rain',
    'oj',
    'card',
    'electricity',
    'network',
    'news',
    'buildings',
    'classrooms',
  ]),
  date: day
    .optional()
    .describe(
      '北京YYYY-MM-DD。task仅课表、学堂待交、雨课堂、OJ和考试安排。另用于agenda/calendar/plan/classrooms及指定records',
    ),
  semester: semester
    .optional()
    .describe('如2026-2027-1，限calendar、学期计划、考试安排。courses和学分进度勿传'),
  sync: z.boolean().optional().describe('calendar超出公开范围时选填，联网补查网络学堂学期'),
  courseId: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,89}$/)
    .optional()
    .describe('homework/notices/files及作业详情、课程讨论必填。先查courses取值'),
  rain: z.boolean().optional().describe('仅agenda/plan。task用来源雨课堂'),
  oj: z.boolean().optional().describe('仅agenda/plan。task用来源OJ'),
  building: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\p{L}\p{N} ().（）_-]+$/u)
    .optional(),
  week: z.int().min(1).max(60).optional().describe('教学周1–60'),
  weekday: z.int().min(1).max(7).optional().describe('周一至日1–7'),
  period: z.int().min(1).max(6).optional().describe('大节1–6'),
  threshold: z.number().min(0).max(99999).optional().describe('校园卡预警线0–99999元'),
  page: z.int().min(1).max(100).optional().describe('按 nextPage 续查'),
  newsId: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .optional()
    .describe('news 列表返回的资讯标识，传入读单篇正文'),
})
// Only used by the read-only task executor. Each selected source runs separately.
export type TaskWindow = { from: string; to: string }
export type CampusQuery = z.infer<typeof campusQuery>
type Op = Exclude<CampusQuery['topic'], 'agenda'> | 'schedule' | 'pending' | 'newsDetail'
export type Read = (op: Op, args: unknown[], operationSignal: AbortSignal) => Promise<any>
const text = (x: unknown) =>
  typeof x === 'string' || typeof x === 'number'
    ? String(x)
        .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .slice(0, 200)
        .trim()
    : ''
const join = (...parts: unknown[]) => parts.map(text).filter(Boolean).join(' · ')
const rows = (x: any) => recordsSchema.parse(x.rows)
const minutes = (x: unknown) => text(x).replace('T', ' ').slice(0, 16)
const due = (items: Record<string, any>[], source: string): CampusEntry[] =>
  items.map((r) => ({
    kind: '作业',
    id: r.id ?? factId(source, r.courseName, r.title, r.deadline),
    completion: {
      value:
        r.status || (r.graded ? '已批改' : r.submitted ? '已交' : r.submitted === false ? '未交' : '待核对'),
      ...quality(r.status === '状态待核对' || (r.submitted == null && !r.graded)),
    },
    title: text(r.title),
    detail: join(
      source === '雨课堂' && r.exam ? '雨课堂试卷' : source,
      r.courseName,
      source === '雨课堂' && r.status
        ? r.status
        : r.graded
          ? '已批改'
          : r.submitted
            ? '已交'
            : '待交或待核对',
    ),
    time: minutes(r.deadline),
    pending: !r.submitted && !r.graded,
  }))
const validId = (id: unknown) => campusQuery.shape.courseId.unwrap().parse(String(id ?? ''))

function calendarResult(request: CampusQuery, extra?: Term[]): CampusResult {
  const terms = combineTerms(extra)
  const notes: string[] = []
  let date = request.date ?? beijing()
  if (request.semester || request.week) {
    const term = request.semester
      ? terms.find((item) => item.semester === request.semester)
      : schoolWeek(date, terms).term
    check(term, '没有该学期的校历，请核对学期，或同步网络学堂已公布的学期。')
    const week = request.week ?? 1
    check(week <= weekCount(term), '所选学期共 ' + weekCount(term) + ' 周，请核对周次。')
    date = shiftDate(term.first, 7 * (week - 1))
  }
  const calendar = schoolWeek(date, terms)
  const { term, monday, sunday, breakName } = calendar
  const wholeTerm = request.semester && !request.week && term
  const to = wholeTerm ? term.last : sunday
  const events = wholeTerm ? termEvents(term) : eventsBetween(monday, sunday)
  if (!wholeTerm && !request.week && (term?.source === '清华校历' || breakName))
    events.push(
      ...eventsBetween(shiftDate(to, 1), shiftDate(to, 90))
        .filter((event) => event.start > to)
        .slice(0, 3),
    )
  const entries = events.map((event) => ({
    kind: '校历',
    time: milestoneDate(event),
    title: event.title,
    detail: event.start > to ? '后续安排' : '',
  }))
  if (!term && !breakName) notes.push('暂无该日期的教学周数据，不能据此判断是否放假。')
  if (term?.source === '网络学堂') notes.push('按网络学堂学期日期推算周次，假期和调课请核对校方通知。')
  notes.push('校历安排以学校最新通知为准。' + officialCalendar)
  return { calendar, ...(extra ? { terms: extra } : {}), entries, notes }
}

export class Campus {
  readonly pages = new ListPages()
  private readonly abort = new AbortController()
  private session = new AbortController()
  private lastReading?: MeterSample
  // This authorization index contains only metadata for entries seen during this login.
  private readonly news = new Map<string, { id: string; title: string; entry: CampusEntry }>()
  invalidate() {
    this.pages.clear()
    this.lastReading = undefined
    this.news.clear()
    this.session.abort()
    this.session = new AbortController()
  }
  private readonly queue = new ReadQueue()
  constructor(private readonly read: Read) {}
  close() {
    this.pages.clear()
    this.lastReading = undefined
    this.news.clear()
    this.abort.abort()
  }
  async query(input: unknown, signal: AbortSignal, taskWindow?: TaskWindow): Promise<CampusResult> {
    const { request, operationSignal, read } = this.prepare(input, signal, taskWindow)
    if (request.topic === 'calendar' && !request.sync) {
      operationSignal.throwIfAborted()
      return calendarResult(request)
    }
    return this.queue.run(operationSignal, read)
  }
  // Task courses share a verified Learn session. Keep the tab exclusively
  // until both reads settle, including on cancellation or a login challenge.
  async coursePair(
    topic: 'homework' | 'notices' | 'files',
    ids: string[],
    signal: AbortSignal,
    range?: TaskWindow,
  ) {
    check(ids.length > 0 && ids.length <= 2, '每批仅可读取一至两门课程。')
    const pair = ids.map((courseId) => this.prepare({ topic, courseId }, signal, range))
    return this.queue.run(pair[0].operationSignal, () => Promise.allSettled(pair.map((item) => item.read())))
  }
  private prepare(input: unknown, signal: AbortSignal, taskWindow?: TaskWindow) {
    const request = campusQuery.parse(input)
    checkInput(!request.newsId || request.topic === 'news', 'newsId 仅用于 news 资讯正文。')
    checkInput(
      request.topic === 'calendar' || (request.semester === undefined && request.sync === undefined),
      'semester 和 sync 仅用于周历校历。',
    )
    if (request.topic === 'calendar') {
      checkInput(
        !request.date || !(request.semester || request.week),
        'calendar 的 date 不可与 semester 或 week 同传。',
      )
      checkInput(
        !request.date || (request.date >= '1900-01-01' && request.date <= '2100-12-31'),
        '请选择 1900 至 2100 年的日期。',
      )
      checkInput(
        Object.keys(request).every((key) =>
          ['topic', 'date', 'semester', 'week', 'sync', 'page'].includes(key),
        ),
        '周历仅支持日期、学期、周次和同步选项。',
      )
    }
    const operationSignal = AbortSignal.any([
      signal,
      this.abort.signal,
      this.session.signal,
      AbortSignal.timeout(180000),
    ])
    const call = (op: Op, ...args: unknown[]) => {
      operationSignal.throwIfAborted()
      return this.read(op, args, operationSignal)
    }
    const read = async (): Promise<CampusResult> => {
      const notes: string[] = [],
        entries: CampusEntry[] = []
      const result: CampusResult = { notes, entries }
      const external = async (source: 'rain' | 'oj', ...range: string[]) => {
        const data = await call(source, ...range)
        const assignments = rows(data)
        if (data.partial) {
          const label = source === 'rain' ? '雨课堂' : 'OJ'
          markIncomplete(result, label)
          notes.push(label + '仅显示部分作业。')
        }
        const notice = '未明确标记已交的作业会显示为待核对，请在课程页面确认。'
        if (source === 'rain') {
          if (data.incompleteStatus || assignments.some((row) => row.status === '状态待核对')) {
            markIncomplete(result, '雨课堂')
            notes.push('雨课堂部分提交状态无法核实，请在课程页面确认。')
          }
        } else if (!notes.includes(notice)) notes.push(notice)
        return due(assignments, source === 'rain' ? '雨课堂' : 'OJ')
      }
      switch (request.topic) {
        case 'calendar': {
          const extra = await call('calendar')
          operationSignal.throwIfAborted()
          return calendarResult(request, extra)
        }
        case 'agenda': {
          const from = taskWindow?.from ?? request.date ?? beijing(),
            to = taskWindow?.to ?? shiftDate(from, 6)
          result.calendar = schoolWeek(from)
          for (const event of eventsBetween(from, to))
            notes.push('校历 · ' + milestoneDate(event) + ' · ' + event.title)
          const part = async (label: string, load: () => Promise<CampusEntry[]>, source = label) => {
            try {
              entries.push(...(await load()))
            } catch (e) {
              if (e instanceof LoginRequired) throw e
              operationSignal.throwIfAborted()
              if (label === '课程') result.scheduleIncomplete = true
              markIncomplete(result, source)
              notes.push(
                label + '未完整加载。' + (e instanceof z.ZodError ? '学校返回结构异常。' : message(e)),
              )
            }
          }
          await part('课程', async () => {
            // The calendar can include adjacent days. Unknown dates must not create a free-time guarantee.
            const schedule = recordsSchema.parse(await call('schedule', from, to))
            const events = schedule.map((r) => {
              const kind = /个人|日程|自定义/.test(String(r.category))
                ? '日程'
                : /考试/.test(String(r.category))
                  ? '考试'
                  : '课程'
              return {
                kind,
                ...eventFacts(
                  kind,
                  r.date,
                  text(r.courseName),
                  text(r.startTime),
                  text(r.endTime),
                  text(r.location),
                  { occurrenceId: r.occurrenceId, courseNumber: r.courseNumber },
                ),
                title: text(r.courseName),
                time: [text(r.date), text(r.startTime)].filter(Boolean).join(' '),
                ...(r.endTime ? { endTime: text(r.endTime) } : {}),
                detail: join(
                  r.endTime
                    ? '至 ' + text(r.endTime)
                    : r.startSection
                      ? '第 ' + text(r.startSection) + ' 节'
                      : '',
                  r.location,
                  r.teacher,
                  r.weekText,
                ),
              }
            })
            const visible = checkOccurrences(events).filter((_, index) => {
              const date = schedule[index].date
              if (day.safeParse(date).success) return date >= from && date <= to
              result.scheduleIncomplete = true
              return false
            })
            if (result.scheduleIncomplete) {
              markIncomplete(result, '课程')
              notes.push('部分教务日程日期缺失或无效，未计入本周，请核对校方日历。')
            }
            if (visible.some((event) => event.identity.needsVerification)) notes.push(identityHint)
            return visible
          })
          // A task requesting only the schedule must not also open Learn.
          if (taskWindow) break
          await part('网络学堂', async () => {
            const courses = await call('courses')
            if (courses.terms?.length) result.calendar = schoolWeek(from, combineTerms(courses.terms))
            const list = rows(courses)
            const candidates = list.filter((r) => r.summary?.pendingHomework !== 0)
            const all = [...new Map(candidates.map((course) => [String(course.id), course])).values()]
            const skipped = new Set(list.map((r) => String(r.id))).size - all.length
            // Never more than two school requests in flight.
            const limit = 100
            result.courseScan = { candidates: all.length, checked: 0, skipped }
            if (skipped || courses.complete === false) markIncomplete(result, '网络学堂')
            if (all.length > limit) {
              markIncomplete(result, '网络学堂')
              notes.push('待查课程超过 100 门。请用 courses 翻页并按 courseId 补查 homework。')
            }
            const selected = all.slice(0, limit)
            let blocked = false
            const batch = await readInOrder(selected, operationSignal, async (course) => {
              if (blocked) return
              try {
                const data = await call('pending', validId(course.id))
                const assignments = due(rows(data), text(course.name))
                const incomplete = data.complete === false || assignments.some((a) => a.completion?.needsVerification)
                return { assignments, incomplete }
              } catch (error) {
                if (error instanceof LoginRequired) throw error
                if (isAccessError(error)) blocked = true
                return { error }
              }
            })
            for (const [index, item] of batch.entries()) {
              if (!item) break
              await part(
                '课程「' + text(selected[index].name) + '」的作业',
                async () => {
                  if ('error' in item) throw item.error
                  if (item.incomplete) markIncomplete(result, '网络学堂')
                  else result.courseScan!.checked++
                  return item.assignments
                },
                '网络学堂',
              )
            }
            if (skipped) notes.push('网络学堂有 ' + skipped + ' 门课标注待交数为零，未逐门核实。')
            return []
          })
          if (request.rain) await part('雨课堂', () => external('rain', from, to))
          if (request.oj) await part('OJ', () => external('oj'))
          result.entries = entries
            .filter(
              (e) =>
                e.kind !== '作业' ||
                (e.pending && (!e.time || (e.time.slice(0, 10) >= from && e.time.slice(0, 10) <= to))),
            )
            .sort((a, b) => a.time.localeCompare(b.time))
          break
        }
        case 'courses': {
          const data = await call('courses')
          if (data.complete === false) markIncomplete(result, '网络学堂')
          for (const course of rows(data))
            entries.push({
              kind: '学堂',
              title: text(course.name),
              courseId: validId(course.id),
              time: '',
              detail: join(
                course.teacherName,
                course.courseNumber,
                course.summary?.pendingHomework != null ? '待交 ' + text(course.summary.pendingHomework) : '',
                ...(Array.isArray(course.timeAndLocation) ? course.timeAndLocation : []),
              ),
            })
          break
        }
        case 'homework':
        case 'notices':
        case 'files': {
          check(request.courseId, '请先用 courses 取得 courseId，再查询课程详情。')
          const data = await call(
            taskWindow && request.topic === 'homework' ? 'pending' : request.topic,
            request.courseId,
          )
          if (data.complete === false) {
            markIncomplete(result, '网络学堂')
            notes.push(
              request.topic === 'homework'
                ? '部分作业状态列表未提供可核对的总数或分页不全。保留已读条目，缺席不能推断已交，请在网络学堂核对。'
                : '来源未保证列表完整，请在网络学堂核对。',
            )
          }
          if (request.topic === 'homework') {
            const work = due(rows(data), '学堂')
            if (work.some((item) => item.completion?.needsVerification)) markIncomplete(result, '网络学堂')
            entries.push(...work)
          } else
            for (const resource of rows(data))
              entries.push(
                request.topic === 'notices'
                  ? {
                      kind: '公告',
                      time: minutes(resource.publishTime),
                      title: text(resource.title),
                      detail: join(resource.publisher, resource.important ? '重要' : ''),
                      noticeId: resource.noticeId,
                      id: resource.noticeId,
                      body: resource.body,
                      bodyIssue: resource.bodyIssue,
                    }
                  : {
                      kind: '课件',
                      time: minutes(resource.uploadTime),
                      title: text(resource.title),
                      detail: join(resource.fileType, resource.size),
                    },
              )
          break
        }
        case 'rain':
        case 'oj':
          entries.push(
            ...(await external(
              request.topic,
              ...(taskWindow && request.topic === 'rain' ? [taskWindow.from, taskWindow.to] : []),
            )),
          )
          break
        case 'card': {
          const card = await call('card')
          const balance = z.number().parse(card.balance)
          result.balance = balance
          result.balanceReading = {
            value: balance,
            observedAt: beijingIso() + '+08:00',
            measuredAt: null,
            ...quality(false),
          }
          const threshold = request.threshold ?? 20
          result.low = balance < threshold
          entries.push({
            kind: '校园卡',
            time: '',
            title: balance.toFixed(2) + ' 元',
            detail: join(card.cardStatus, '预警线 ' + threshold + ' 元', result.low ? '余额偏低' : ''),
          })
          break
        }
        case 'electricity': {
          const account = await call('electricity')
          operationSignal.throwIfAborted()
          const value = z.number().parse(account.remainder)
          const previous = Number.isFinite(account.yesterday)
            ? { value: account.yesterday, measuredAt: beijing(-1) }
            : this.lastReading
          const remainder = meterReading(value, text(account.updateTime), previous)
          if (remainder.needsVerification) {
            markIncomplete(result, '宿舍电费')
            notes.push('当前电量待核验。摘要须保留抄表时间和异常提示，不可据此建议充值或断言欠费。')
          }
          if (
            value > 0 &&
            !remainder.anomaly &&
            remainder.measuredAt &&
            (!this.lastReading?.measuredAt || remainder.measuredAt >= this.lastReading.measuredAt)
          )
            this.lastReading = { value, measuredAt: remainder.measuredAt }
          const uncertain = remainder.anomaly || remainder.stale || value === 0
          entries.push({
            kind: '宿舍电费',
            remainder,
            time: remainder.measuredAt ?? '',
            title: uncertain ? '当前剩余电量待核验' : '剩余 ' + value + ' 度',
            detail: join(
              uncertain ? '页面读数 ' + value + ' 度' : '上次抄表记录',
              previous && remainder.needsVerification ? '此前读数 ' + previous.value + ' 度' : '',
              remainder.stale ? '抄表早于今日' : !remainder.measuredAt ? '抄表时间不明' : '',
              remainder.anomaly ? '读数或时间异常' : '',
            ),
          })
          break
        }
        case 'network': {
          const network = await call('network')
          if (!text(network.accountBalance))
            throw new UnverifiedList('未核实校园网账户状态，请检查自助服务页。')
          if (!text(network.usedBytes)) {
            markIncomplete(result, '校园网')
            notes.push('未核实流量用量，不能按零用量处理。')
          }
          entries.push({
            kind: '校园网',
            usage: {
              value: text(network.usedBytes),
              observedAt: beijingIso() + '+08:00',
              measuredAt: null,
              ...quality(!text(network.usedBytes)),
            },
            time: text(network.settlementDate),
            title: '余额 ' + text(network.accountBalance),
            detail: join(network.productName, network.usedBytes, network.usedSeconds),
          })
          break
        }
        case 'news': {
          if (request.newsId) {
            const selected = this.news.get(request.newsId)
            if (!selected) throw new StaleNewsId('资讯标识已失效。重查覆盖原题目的 news 列表，核对标题，仅用新列表返回的 newsId。')
            const { body, bodyIssue, attachments, bodySource, bodyMethod } = await call(
              'newsDetail',
              selected.id,
              selected.title,
            )
            entries.push({ ...selected.entry, body, bodyIssue, attachments, bodySource, bodyMethod })
            if (bodyIssue) markIncomplete(result, bodySource ?? '信息门户')
            break
          }
          const articles = recordsSchema.parse(await call('news', request.page ?? 1))
          operationSignal.throwIfAborted()
          for (const article of articles) {
            const entry: CampusEntry = {
              kind: '新闻',
              title: text(article.name),
              time: text(article.date),
              detail: join(article.source, article.topped ? '置顶' : ''),
            }
            if (article.id && entry.title) {
              const key = factId(article.id, article.name)
              entry.newsId = key
              entry.id = factId('news', article.id)
              this.news.delete(key)
              this.news.set(key, { id: article.id, title: article.name, entry: { ...entry } })
              if (this.news.size > 400) this.news.delete(this.news.keys().next().value!)
            } else entry.bodyIssue = '缺少资讯标识或标题，请在信息门户查看。'
            entries.push(entry)
          }
          break
        }
        case 'buildings':
          for (const building of recordsSchema.parse(await call('buildings')))
            entries.push({
              kind: '教学楼',
              buildingInfo:
                buildingAt(text(building.name), true) ?? buildingAt(text(building.searchName), true),
              title: text(building.name),
              time: '',
              detail: '第 ' + text(building.weekNumber) + ' 周',
              building: text(building.searchName),
              week: building.weekNumber,
            })
          break
        case 'classrooms': {
          checkInput(request.building, '缺少 building，请先用 buildings 取得楼名和教学周。')
          let { building, week, weekday } = request
          if (request.date) {
            checkInput(!week && !weekday, '空教室的 date 与 week、weekday 不能混传。')
            const calendar = schoolWeek(request.date)
            checkInput(
              calendar.week && calendar.term?.semester === schoolWeek(beijing()).term?.semester,
              'date 未落在可核对的当前学期，请用 buildings 核对开放教学周。',
            )
            week = calendar.week
            weekday = new Date(request.date).getUTCDay() || 7
          }
          if (week === undefined || request.date) {
            const matches = recordsSchema
              .parse(await call('buildings'))
              .filter(
                (row) =>
                  row.searchName === building ||
                  row.name === building ||
                  (request.date &&
                    buildingAt(building)?.id &&
                    buildingAt(text(row.name))?.id === buildingAt(building)?.id),
              )
            checkInput(matches.length === 1, '楼名未唯一匹配，请用 buildings 返回的 building 和 week。')
            building = campusQuery.shape.building.unwrap().parse(matches[0].searchName)
            week ??= campusQuery.shape.week.unwrap().parse(matches[0].weekNumber)
            if (!request.date) notes.push('未指定 week，按教务系统返回的第 ' + week + ' 周查询。')
          }
          const timetable = await call('classrooms', building, week)
          check(+timetable.currentWeekNumber === week, '教学周不符，请刷新后确认。')
          if (request.date && weekday) {
            const header = text(timetable.datesOfCurrentWeek?.[weekday - 1])
            const parts = header.match(/^(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?$/)
            check(
              parts &&
                (!parts[1] || parts[1] === request.date.slice(0, 4)) &&
                parts[2].padStart(2, '0') + '-' + parts[3].padStart(2, '0') === request.date.slice(5),
              '教务表头日期与 date 未能匹配，不可据此判断空教室。',
            )
            notes.push(request.date + ' 已核对第 ' + week + ' 周，周' + '一二三四五六日'[weekday - 1] + '。')
          }
          const periods = request.period ? [request.period] : classPeriods.map((_, i) => i + 1)
          result.periodTimes = Object.fromEntries(periods.map((p) => {
            const [start, end] = classPeriods[p - 1]
            return [p, { start: formatClock(start), end: formatClock(end) }]
          }))
          notes.push('periodTimes 是常规大节时间（北京时间），仅核对指定楼和时段，未定位用户或计算距离。')
          for (const room of recordsSchema.parse(timetable.classroomStates)) {
            check(room.status?.length === 7 * classPeriods.length, '无法识别教室占用状态。')
            for (let i = 0; i < 7; i++) {
              if (weekday && weekday !== i + 1) continue
              const slots = periods.filter(
                (p) => room.status[i * classPeriods.length + p - 1] === 5,
              )
              if (slots.length)
                entries.push({
                  kind: '空教室',
                  buildingInfo: buildingAt(request.building) ?? buildingAt(building),
                  time: join(timetable.datesOfCurrentWeek[i], '周' + '一二三四五六日'[i]),
                  title: text(room.name),
                  detail: '第 ' + slots.join('、') + ' 大节空闲',
                })
            }
          }
        }
      }
      operationSignal.throwIfAborted()
      return result
    }
    return { request, operationSignal, read }
  }
}
