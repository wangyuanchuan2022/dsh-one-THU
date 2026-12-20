import { randomUUID } from 'node:crypto'
import { interval } from './facts.ts'
import { type Courses } from './courses.ts'
import { type Reservations, type Option } from './reservations.ts'
import {
  approvalDeadline,
  expiresAt,
  clockMinutes,
  courseCategories,
  operations,
  overlaps,
  rankName,
  titles,
  type Area,
  type Row,
  type Result,
  type SportGrid,
  type SportPeriod,
} from './shared.ts'
import {
  check,
  checkAction,
  checkInput,
  LoginRequired,
  mutation,
  query,
  message,
  type Change,
  type Query,
} from './input.ts'

import { RatingsReader } from './ratings.ts'
import type { SeatBatch } from './seat-reader.ts'
import { SeatSnapshots } from './seat-snapshots.ts'
import { ReadQueue } from './read-queue.ts'
import { week, scheduleWarnings, type Schedule } from './week.ts'

type Owner = object
type Target = { owner: Owner; request: Query; option: Option; expires: number }
type Plan = { targets: Target[]; change: Change; expires: number; warnings: string[] }
const match = (a: Row, b: Row) =>
  a.course!.code === b.course!.code && Number(a.course!.seq) === Number(b.course!.seq)
const clean = (s: string) => s.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 260)

// Only mint capabilities for rows actually delivered to the caller. The chat
// summary still covers all courts, without keeping the other targets alive.
function chatPage(
  options: Option[],
  { grids, ...rest }: Result,
  request: Query,
  warningFor = scheduleWarnings(),
) {
  const page = request.page ?? 1
  const date = request.date
  const now = Date.now()
  const summary = grids && courtSummary(grids, options, warningFor, date, now)
  if (request.summaryOnly) {
    // Keep draws / timed entry alongside the courts, without creating action targets.
    const others = options.filter((option) => !option.row.court)
    const additional = others.slice(0, 25).map(({ row }) => ({
      title: row.title,
      detail: row.detail,
      info: row.info,
      started: row.started || undefined,
      interval: date && row.start && row.end ? interval(date, row.start, row.end, now) : undefined,
      warning: warningFor(row.start, row.end) || undefined,
    }))
    return {
      result: {
        ...rest,
        date,
        total: options.length,
        summary,
        additional: additional.length ? additional : undefined,
        ...(others.length > additional.length
          ? {
              hint: '其他项目仅列前25条，请去掉summaryOnly翻页。',
              incompleteSources: [...new Set([...(rest.incompleteSources ?? []), titles.sport])],
            }
          : {}),
      },
      visible: [],
    }
  }
  const total = options.length
  // Course search is already paged upstream. Never slice its second page twice.
  const remote = request.area === 'course' && request.action === 'search'
  const offset = remote ? 0 : (page - 1) * 25
  checkInput(!offset || offset < total, '查询页码超出范围，请从第 1 页重新查询。')
  const pages = remote ? rest.pages : Math.ceil(total / 25)
  const result = {
    ...rest,
    total,
    ...(grids ? { date, summary } : {}),
    ...(grids || (pages && pages > 1) ? { page, pages } : {}),
    ...(remote && total > 25
      ? { incompleteSources: [...new Set([...(rest.incompleteSources ?? []), titles.course])] }
      : {}),
    hint:
      total <= 25
        ? undefined
        : remote
          ? '校方本页超过25条，请缩小检索范围。'
          : grids
            ? '每页25条，用page翻页或court+start精查。'
            : '每页25条，按nextPage续查。',
  }
  return { result, visible: options.slice(offset, offset + 25) }
}

function courtSummary(
  grids: SportGrid[],
  options: Option[],
  warningFor: ReturnType<typeof scheduleWarnings>,
  date: string | undefined,
  now: number,
) {
  // Labels are validated without NUL in the projection. Keep identically named venues in different modes apart.
  const groups = new Map(grids.map((g) => [g.title + '\0' + g.mode, new Map<string, SportPeriod>()]))
  for (const { row } of options) {
    if (!row.court) continue
    const periods = groups.get(row.title + '\0' + row.mode)
    check(periods, '未能核对场馆与预约模式。')
    const period = row.start + '–' + row.end
    let time = periods.get(period)
    if (!time) {
      time = {
        period,
        interval: date && row.start && row.end ? interval(date, row.start, row.end, now) : undefined,
        started: row.started || undefined,
        warning: warningFor(row.start, row.end) || undefined,
        courts: [],
      }
      periods.set(period, time)
    }
    time.courts.push(row.court)
  }
  return grids.map((grid) => ({
    venue: grid.title,
    mode: grid.mode || undefined,
    courtCount: grid.courts.length,
    times: [...groups.get(grid.title + '\0' + grid.mode)!.values()].sort((a, b) =>
      a.period.localeCompare(b.period),
    ),
  }))
}

export class Board {
  private ratings = new RatingsReader()
  private seatSnapshots = new SeatSnapshots()
  private nextRefExpiry = Infinity
  private readonly refs = new Map<string, Target>()
  private readonly waiting = new Map<string, Plan>()
  private readonly busy = new Set<Area>()
  private readonly reads = new Map<Area, ReadQueue>()
  private schedules = new WeakMap<Owner, Schedule>()
  private readonly abort = new AbortController()
  constructor(
    readonly courses: Courses,
    private venues: Reservations,
  ) {}
  private session = new AbortController()
  invalidate() {
    this.seatSnapshots = new SeatSnapshots()
    this.ratings = new RatingsReader()
    this.session.abort()
    this.session = new AbortController()
    this.refs.clear()
    this.nextRefExpiry = Infinity
    this.waiting.clear()
    this.schedules = new WeakMap()
  }
  async close() {
    this.abort.abort()
    this.invalidate()
    await this.courses.close()
  }
  private purge(area?: Area) {
    if (area === 'course') this.schedules = new WeakMap()
    const now = Date.now()
    // This lower bound only schedules cleanup. Writes independently check each target's expiry.
    if (area || this.nextRefExpiry <= now) {
      this.nextRefExpiry = Infinity
      for (const [key, target] of this.refs) {
        if (target.expires <= now || target.request.area === area) this.refs.delete(key)
        else this.nextRefExpiry = Math.min(this.nextRefExpiry, target.expires)
      }
    }
    for (const [key, plan] of this.waiting)
      if (plan.expires <= now || plan.targets[0].request.area === area) this.waiting.delete(key)
  }
  // A multi-service read must belong to one identity for its entire lifetime.
  sessionSignal(signal: AbortSignal) {
    return AbortSignal.any([signal, this.abort.signal, this.session.signal])
  }
  private async locked<T>(area: Area, signal: AbortSignal, fn: (operationSignal: AbortSignal) => Promise<T>) {
    this.purge()
    const operationSignal = this.sessionSignal(signal)
    operationSignal.throwIfAborted()
    check(!this.busy.has(area), '该系统有操作进行中，请等待完成。')
    const release = this.courses.portal?.hold?.()
    this.busy.add(area)
    try {
      return await fn(operationSignal)
    } finally {
      release?.()
      this.busy.delete(area)
    }
  }
  withCourseRead<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
    return this.queuedRead('course', signal, read)
  }
  private queuedRead<T>(area: Area, signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
    const queue = this.reads.get(area) ?? new ReadQueue()
    this.reads.set(area, queue)
    const current = this.sessionSignal(signal)
    return queue.run(current, () => this.locked(area, current, read))
  }
  // Keep the whole group under one seat lock, including CAS renewal and cancellation.
  async seatPlan(owner: Owner, date: string, libraries: string[], signal: AbortSignal) {
    const start = performance.now()
    return this.queuedRead('seat', signal, async (operationSignal) => {
      const batch: SeatBatch = {}
      const load = async (library: string) => {
        try {
          operationSignal.throwIfAborted()
          const request = query.parse({ area: 'seat', action: 'search', date, library })
          const { options = [], ...rest } = await this.venues.query(request, operationSignal, true, batch)
          operationSignal.throwIfAborted()
          const snapshot = this.seatSnapshot(owner, library, rest, options)
          return { snapshot, elapsed: Math.round(performance.now() - start) }
        } catch (error) {
          return { error, elapsed: Math.round(performance.now() - start) }
        }
      }
      const pending: ReturnType<typeof load>[] = []
      for (const library of libraries) {
        const next = load(library)
        pending.push(next)
        // An adapter without a shared GET scheduler must keep exclusive use
        // of the tab until its read (including any renewal) has finished.
        if (!batch.reader) {
          const result = await next
          if (result.error instanceof LoginRequired) throw result.error
        }
      }
      return Promise.all(pending)
    })
  }
  private seatSnapshot(owner: Owner, library: string, rest: Result, options: Option[]) {
    const data = { ...rest, rows: options.map(({ row }) => ({ ...row, ref: '', actions: [] })) }
    return { ...data, seatSnapshot: this.seatSnapshots.remember(owner, library, data) }
  }
  async read(
    owner: Owner,
    input: unknown,
    signal: AbortSignal,
    view: 'panel' | 'chat' | 'snapshot' = 'panel',
  ): Promise<Result> {
    const request = query.parse(input)
    if (request.seatSnapshot) {
      this.sessionSignal(signal).throwIfAborted()
      checkInput(view === 'chat', '仅对话中可展开原座位快照。')
      return this.seatSnapshots.page(owner, request)
    }
    checkInput(
      (!request.courseCode && !request.section) || request.action === 'ratings',
      'courseCode 与 section 仅适用于课程评分。',
    )
    checkInput(request.action !== 'ratings' || request.area === 'course', '仅课程支持评分查询。')
    checkInput(request.action !== 'catalog' || request.area === 'sport', '仅体育场馆支持场馆目录。')
    checkInput(
      (!request.court && (!request.start || request.area === 'space')) ||
        (request.area === 'sport' && request.action === 'search'),
      'court 仅用于体育场馆，start 仅用于体育或研讨间搜索。',
    )
    if (
      request.people ||
      request.durationMinutes ||
      request.end ||
      request.limit ||
      (request.area === 'space' && request.start)
    ) {
      checkInput(
        request.area === 'space' && request.action === 'search',
        'people、durationMinutes、end、limit 仅用于研讨间查询。',
      )
      checkInput(
        (!request.start && !request.end) || (request.start && request.end && request.start < request.end),
        '研讨间 start 和 end 须同时填写，且起点早于终点。',
      )
      if (request.start && request.end) {
        const windowMinutes = clockMinutes(request.end) - clockMinutes(request.start)
        const minimum = Math.max(30, request.durationMinutes ?? 30)
        checkInput(
          windowMinutes >= minimum,
          '研讨间窗口仅 ' + windowMinutes + ' 分钟，不足连续 ' + minimum +
            ' 分钟。请核对 start、end、durationMinutes，不能扣除转场后缩短用户确认的时长。',
        )
      }
    }
    checkInput(request.action !== 'timetable' || request.area === 'course', '仅课程支持周课表。')
    checkInput(request.action !== 'lotteries' || request.area === 'sport', '仅体育场馆支持抽签。')
    checkInput(request.action !== 'drafts' || request.area === 'room', '仅活动室支持草稿。')
    if (request.summaryOnly) {
      checkInput(
        request.area === 'sport' && request.action === 'search' && (request.page ?? 1) === 1,
        'summaryOnly仅用于体育空闲汇总，请省略page。',
      )
    }
    if (request.action === 'verify') {
      const site = request.area
      checkInput(site === 'course' || site === 'space', '仅支持打开选课或研讨间验证页。')
      return this.locked(site, signal, (s) => this.courses.portal.openVerification(site, s))
    }
    if (request.action === 'login') {
      const operationSignal = AbortSignal.any([signal, this.abort.signal])
      operationSignal.throwIfAborted()
      return this.courses.portal.login(operationSignal)
    }
    // Status only inspects the portal. It does not operate a course or venue tab.
    if (request.action === 'status') {
      this.purge()
      const operationSignal = this.sessionSignal(signal)
      operationSignal.throwIfAborted()
      const status = await this.courses.portal.status(operationSignal)
      operationSignal.throwIfAborted()
      return status
    }
    const run = view === 'panel' ? this.locked.bind(this) : this.queuedRead.bind(this)
    return run(request.area, signal, async (operationSignal) => {
      if (request.action === 'ratings')
        return this.ratings.query(this.courses, request, operationSignal, owner)
      let options: Option[] | undefined, rest: Result
      if (request.area === 'course') {
        const { rows, ...result } = await this.courses.query(
          request.action === 'timetable' ? { ...request, action: 'mine' } : request,
          operationSignal,
        )
        operationSignal.throwIfAborted()
        if (rows && (request.action === 'timetable' || request.action === 'mine')) {
          this.schedules.set(owner, {
            semester: request.semester!,
            courses: rows.map((row) => row.course!),
            expires: Date.now() + 1800000,
          })
          if (request.action === 'timetable')
            return {
              ...result,
              serviceState: '查询已授权' as const,
              schedule: week(rows),
              message:
                rows.length +
                ' 门已选课 · ' +
                rows.reduce((credits, row) => credits + row.course!.credits, 0) +
                ' 学分。按常规周排列，仅供核对，未扣除单双周、假期和调课。',
            }
        }
        if (rows && request.semester) this.ratings.remember(owner, request.semester, rows)
        options = rows?.map((row) => ({ row, id: row.course!.code + '-' + row.course!.seq }))
        rest = result
      } else {
        const { options: found, ...result } = await this.venues.query(
          request,
          operationSignal,
          view === 'snapshot',
        )
        operationSignal.throwIfAborted()
        options = found
        rest = result
      }
      if (!options) return rest
      if ((request.area === 'course' || request.area === 'space') && !rest.serviceState)
        rest.serviceState = '查询已授权'
      if (view === 'snapshot') {
        check(
          (request.action === 'mine' && request.area !== 'course') ||
            (request.action === 'search' &&
              (request.area === 'seat' || (request.area === 'sport' && request.summaryOnly))),
          '仅本人场馆记录、座位和体育查询支持快照。',
        )
        // The combined plan already has the dated agenda. Never carry over a regular weekly timetable.
        if (request.area === 'sport' && request.action === 'search')
          return chatPage(options, rest, request).result
        if (request.area === 'seat' && request.action === 'search' && request.library)
          return this.seatSnapshot(owner, request.library, rest, options)
        return { ...rest, rows: options.map((item) => ({ ...item.row, ref: '', actions: [] })) }
      }
      const warningFor = scheduleWarnings(this.schedules.get(owner), request.date)
      const { result, visible } =
        view === 'chat' ? chatPage(options, rest, request, warningFor) : { result: rest, visible: options }
      if (view === 'chat' && request.summaryOnly) return result
      const expires = Date.now() + 30 * 60000
      const rows = visible.map((option) => {
        const ref = randomUUID(),
          row = { ...option.row, ref }
        if (request.date && row.start && row.end) row.interval = interval(request.date, row.start, row.end)
        if (row.actions.length)
          this.refs.set(ref, { owner, request, option: { ...option, row: { ...row } }, expires })
        if (request.area !== 'course' && request.action === 'search' && !(view === 'chat' && row.court)) {
          const warning = warningFor(row.start, row.end)
          if (warning) row.info += ' · ' + warning
        }
        return row
      })
      if (this.refs.size) this.nextRefExpiry = Math.min(this.nextRefExpiry, expires)
      if (this.refs.size > 5000) {
        for (const key of this.refs.keys()) {
          this.refs.delete(key)
          if (this.refs.size <= 5000) break
        }
      }
      return {
        ...result,
        rows,
        ...(rows.some((row) => row.actions.length) ? { refExpiresAt: expiresAt(expires) } : {}),
      }
    })
  }

  private async verifyCourses(targets: Target[], change: Change, operationSignal: AbortSignal) {
    const semester = targets[0].request.semester!
    const { rows: mine } = await this.courses.query(
      { area: 'course', action: 'mine', semester },
      operationSignal,
    )
    check(mine, '无法读取已选课程。')
    const seen = new Set<string>(),
      conflicts: string[] = []
    const present = [...mine]
    for (const [
      i,
      {
        option: { row },
        request,
      },
    ] of targets.entries()) {
      const course = row.course!,
        item = change.items[i]
      check(request.semester === semester && course, '不可混合学期。')
      if (change.operation === 'enroll') {
        check(item.flag && item.rank, '请逐门指定课程类别和志愿。')
        if (!course.flag) conflicts.push(clean(course.name) + ' 的类别由本次选择指定，请核对教务要求。')
        else if (course.flag !== item.flag)
          conflicts.push(clean(course.name) + ' 的所选类别与教务显示不同，请确认。')
        check(
          !seen.has(course.code) && !mine.some((existing) => existing.course!.code === course.code),
          '同一课号重复或已有选课，请核对 ' + course.code,
        )
        const rankCount =
          present.filter(
            ({ course: existing }) => existing?.flag === item.flag && existing?.rank === item.rank,
          ).length + 1
        if (item.rank < 3 && rankCount > (item.rank === 1 || item.flag === 'sports' ? 1 : 2))
          conflicts.push(courseCategories[item.flag] + rankName(item.rank) + ' 数量可能超限，请核对。')
        seen.add(course.code)
        for (const existing of present)
          if (overlaps(course, existing.course!))
            conflicts.push(clean(row.title) + ' 与 ' + clean(existing.title) + ' 可能冲突')
        if (!course.spans.length) conflicts.push(clean(row.title) + ' 的上课时间需手动核对')
        present.push({ ...row, course: { ...course, flag: item.flag, rank: item.rank } })
      } else {
        const live = mine.find((existing) => match(row, existing))
        check(
          live?.actions.includes(change.operation) &&
            live.title === row.title &&
            live.info === row.info &&
            live.detail === row.detail,
          '已选状态已变化，请重新查询。',
        )
        if (change.operation === 'rank')
          check(item.rank && item.rank !== course.rank, '请选择不同的普通志愿。')
      }
    }
    return conflicts
  }

  async prepare(owner: Owner, input: unknown, signal: AbortSignal) {
    this.purge()
    const change = mutation.parse(input)
    const { operation, items } = change
    checkInput(items.length === 1 || operation === 'enroll', '除 enroll 外 items 每次只能传一项。')
    if (operation === 'reserve')
      checkInput(
        change.start && change.end && change.start < change.end,
        'reserve 在顶层填写 start 和 end，格式 HH:mm，开始须早于结束。',
      )
    const targets = items.map(({ ref, flag, rank }) => {
      const target = this.refs.get(ref)
      checkAction(
        target && target.expires > Date.now() && target.owner === owner,
        'reference',
        '目标不存在或已过期。请在当前对话按原条件重查，核对同一目标后使用新 ref，勿沿用旧引用。',
      )
      const allowedActions = target.option.row.actions
      checkInput(
        allowedActions.includes(operation),
        '此记录不支持该操作。' +
          (operation === 'open' && allowedActions.includes('sport')
            ? '体育场次用 sport 打开官网，open 仅用于自习选座。'
            : '请核对该目标最新查询结果中的 actions。') +
          '请先核对本人意图，勿自动改用其他操作。',
      )
      checkInput(
        operation !== 'enroll' || (flag && rank),
        'enroll 的 items 每项都需 ref、flag 和 rank，类别不明请询问本人。',
      )
      checkInput(operation !== 'rank' || rank, 'rank 的 items 项内需 ref 和新志愿 rank（1–3）。')
      checkInput(
        (!flag || operation === 'enroll') && (!rank || operation === 'rank' || operation === 'enroll'),
        'flag 仅用于 enroll，rank 仅用于 enroll 或 rank。',
      )
      return target
    })
    const { request, option } = targets[0]
    const allowed = [
      'operation',
      'items',
      ...(operation === 'enroll'
        ? ['waitlist']
        : operation === 'reserve'
          ? [
              'start',
              'end',
              ...(request.area === 'space'
                ? ['members']
                : ['subject', 'usage', 'organizer', 'type', 'participants']),
            ]
          : []),
    ]
    if (operation === 'reserve' && request.area === 'room')
      checkInput(
        change.subject && change.usage && change.organizer && change.type && change.participants,
        '活动室 reserve 还需顶层 subject、usage、organizer、type、participants。',
      )
    checkInput(
      Object.keys(change).every((k) => allowed.includes(k)),
      '操作包含不适用的参数。顶层仅允许 ' + allowed.join('、') + '。',
    )
    return this.locked(request.area, signal, async (operationSignal) => {
      const preview = [operations[operation], titles[request.area], request.semester]
        .filter(Boolean)
        .join(' · ')
      const lines = targets.map(({ option }, i) => {
        const { flag, rank } = items[i]
        return [
          clean(option.row.title),
          clean(option.row.detail),
          clean(option.row.info),
          option.row.course || operation === 'sport' || operation === 'guide'
            ? ''
            : '编号 ' + clean(option.id),
          flag ? courseCategories[flag] : '',
          rank ? '目标 ' + rankName(rank) : '',
        ]
          .filter(Boolean)
          .join(' / ')
      })
      const warnings =
        request.area === 'course' ? await this.verifyCourses(targets, change, operationSignal) : []
      if (request.area === 'course') {
        lines.push(...warnings)
        if (operation === 'enroll')
          lines.push(
            change.waitlist ? '满员时允许自动候补。' : '不自动加入候补。',
            '按清单顺序提交，遇到异常即停止，已成功的课程保留。',
          )
        if (operation === 'drop') lines.push('退选后可能无法恢复名额。')
      } else {
        if (operation === 'sport' || operation === 'reserve') {
          const warning = scheduleWarnings(this.schedules.get(owner), request.date)(
            change.start ?? option.row.start,
            change.end ?? option.row.end,
          )
          if (warning) lines.push('所选时段 · ' + warning)
        }
        if (operation === 'reserve') {
          lines.push('预约 ' + request.date + ' ' + change.start + ' – ' + change.end)
          lines.push(
            request.area === 'space'
              ? '本人及其他成员 ' + (change.members?.join('、') || '无')
              : [
                  change.subject,
                  change.type,
                  change.organizer,
                  change.participants + ' 人',
                  change.usage,
                ].join(' / '),
          )
        }
        if (operation === 'cancel') lines.push('取消可能无法撤销，并可能影响预约额度。')
        if (operation === 'remove' || operation === 'revoke') lines.push('删除草稿后将无法恢复。')
        const note = await this.venues.change(request, option, change, false, operationSignal)
        if (note) lines.push(note)
      }
      operationSignal.throwIfAborted()
      check(this.waiting.size < 50, '待确认操作过多，请稍后再试。')
      const ticket = randomUUID()
      this.assertCurrent(targets)
      const expires = Math.min(Date.now() + 120000, ...targets.map((t) => t.expires))
      lines.push(approvalDeadline(expires))
      this.waiting.set(ticket, { targets, change, expires, warnings })
      return { ticket, preview, lines }
    })
  }
  discard(owner: Owner, ticket: string) {
    if (this.waiting.get(ticket)?.targets[0].owner === owner) this.waiting.delete(ticket)
  }
  private assertCurrent(targets: Target[]) {
    const now = Date.now()
    checkAction(
      targets.every((t) => t.expires > now && this.refs.get(t.option.row.ref) === t),
      'reference',
      '查询结果已过期，请重新查询并核对同一目标。',
    )
  }
  async confirm(owner: Owner, ticket: string, signal: AbortSignal): Promise<Result> {
    const plan = this.waiting.get(ticket)
    this.purge()
    checkAction(
      plan && plan.targets[0].owner === owner,
      'confirmation',
      '确认单已使用或过期。请先核对官网状态，勿自动重复提交。',
    )
    checkAction(
      this.waiting.has(ticket),
      'confirmation',
      '确认单已过期，本次未执行。请重新核对目标并由本人再次确认。',
    )
    this.waiting.delete(ticket)
    const { targets, change } = plan,
      { request, option } = targets[0]
    this.assertCurrent(targets)
    return this.locked(request.area, signal, async (operationSignal) => {
      if (request.area === 'course') {
        const warnings = await this.verifyCourses(targets, change, operationSignal)
        check(
          warnings.every((w) => plan.warnings.includes(w)),
          '新增选课冲突或志愿限制，请重新预览。',
        )
      }
      if (['cancel', 'remove', 'revoke'].includes(change.operation)) {
        const current = await this.venues.query(request, operationSignal)
        check(
          current.options?.some(
            (candidate) =>
              candidate.id === option.id &&
              candidate.row.title === option.row.title &&
              candidate.row.detail === option.row.detail &&
              candidate.row.info === option.row.info &&
              candidate.row.actions.includes(change.operation),
          ),
          '找不到相同记录，请重新查询。',
        )
      }
      this.assertCurrent(targets)
      checkAction(
        plan.expires > Date.now(),
        'confirmation',
        '确认超时，本次未执行。请重新核对目标并由本人再次确认。',
      )
      operationSignal.throwIfAborted()
      this.purge(request.area)
      const completed: string[] = [],
        lines: string[] = []
      for (const [i, t] of targets.entries()) {
        const { row } = t.option
        if (plan.expires <= Date.now())
          return {
            completed,
            lines: [...lines, '确认单已过期，剩余操作未执行。'],
            message: '确认超时，请重新核对。',
          }
        try {
          operationSignal.throwIfAborted()
          const note =
            request.area === 'course'
              ? await this.courses.change(
                  request.semester!,
                  row.course!,
                  change.operation,
                  change.items[i],
                  !!change.waitlist,
                  operationSignal,
                )
              : await this.venues.change(request, option, change, true, operationSignal)
          lines.push(row.title + ' · ' + note)
          completed.push(row.ref)
        } catch (e) {
          lines.push(row.title + ' · ' + message(e))
          if (change.operation === 'sport' || change.operation === 'open' || change.operation === 'guide') {
            return { completed, lines, message: '未能核对学校页面，未提交预约。请重新查询。' }
          }
          if (i + 1 < targets.length) lines.push('其余 ' + (targets.length - i - 1) + ' 项未执行。')
          return { completed, lines, uncertain: true, message: '操作已停止，请先核对学校记录，未自动重试。' }
        }
      }
      return { completed, lines, message: lines.join('；') }
    })
  }
}
