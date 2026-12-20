import { emailPrompt } from './handoff.ts'
import { quality } from './facts.ts'
import type { SeatBatch } from './seat-reader.ts'
import { VenueAccess } from './venues.ts'
import type { Portal } from './portal.ts'
import { z } from 'zod'
import type { CourtTarget } from './sports-page.ts'
import {
  beijing,
  beijingIso,
  clockMinutes,
  compareCourt,
  titles,
  sportServices,
  type SportGrid,
  type SportService,
  type Op,
  type Row,
  type Result,
} from './shared.ts'
import {
  recordsSchema,
  check,
  checkInput,
  day,
  clockSchema,
  venueClockSchema,
  venueTimestamp,
  type Query,
  type Change,
} from './input.ts'

function count(raw: unknown) {
  const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
const compareVenue = new Intl.Collator('zh-CN').compare
const safeId = z
  .union([z.string(), z.number().int()])
  .transform(String)
  .pipe(z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,95}$/))
const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^(?!-)[^\u0000-\u001f\u202a-\u202e\u2066-\u2069]+$/)
// Read only the projected fields. Avoid cloning every untrusted field on each
// court/time pair. Check plain records here and validate values before use.
const slots = z.array(
  z.custom<Record<string, unknown>>(
    (value) =>
      value != null &&
      typeof value === 'object' &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null),
  ),
)
function parseRepeated(schema: z.ZodType<string>) {
  const values = new Map<unknown, string>()
  return (raw: unknown) => {
    const known = values.get(raw)
    if (known !== undefined) return known
    const parsed = schema.parse(raw)
    values.set(raw, parsed)
    return parsed
  }
}
function formatWindow(start: unknown, end: unknown, compact = false) {
  const begin = venueTimestamp(start),
    finish = venueTimestamp(end)
  if (begin === undefined || finish === undefined || begin >= finish) return
  const stamp = (timestamp: number) => beijingIso(timestamp).replace('T', ' ').replace(/:00$/, '')
  const from = stamp(begin),
    to = stamp(finish)
  if (from === to) return
  return from + ' – ' + (compact && from.slice(0, 10) === to.slice(0, 10) ? to.slice(11) : to)
}
// The sports service returns Beijing wall time, sometimes as a legacy label.
// Never apply the machine's timezone to timestamps without an offset.
function sportsOrderTime(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const text = value.trim()
    return text !== '[object Object]' && label.safeParse(text).success ? text : undefined
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { startTime, endTime } = value as Record<string, unknown>
  return formatWindow(startTime, endTime, true)
}
export type Option = {
  row: Row
  service?: SportService
  target?: CourtTarget
  id: string
  min?: number
  max?: number
  sysKind?: number
  instance?: string
  segment?: string
  from?: string
  to?: string
}
export type Search = Omit<Result, 'rows'> & { options?: Option[] }

function entry(
  id: unknown,
  title: unknown,
  detail: string,
  info: string,
  actions: Op[],
  extra: Partial<Row> = {},
): Option {
  return {
    id: safeId.parse(id),
    row: { ref: '', title: label.parse(title), detail, info, actions, ...extra },
  }
}

/** Only project known public fields. Never pass a raw response or user profile through to DSH. */
export function project(request: Query, data: any): Search {
  const options: Option[] = []
  let message: string | undefined
  const context: Result = {}
  if (
    data.partial ||
    (request.area === 'sport' && data.errors?.length) ||
    (request.area === 'space' && data.failed)
  )
    context.incompleteSources = [titles[request.area]]
  const grids = new Map<string, SportGrid>()
  if (request.area === 'sport' && (request.action === 'catalog' || Array.isArray(data.groups))) {
    const catalog = recordsSchema
      .parse(data.groups)
      .map((group) => ({ category: label.parse(group.category), venues: z.array(label).parse(group.venues) }))
    for (const service of Object.keys(sportServices) as SportService[]) {
      if (!data.entries?.includes(service)) continue
      const detail = {
        gym: '预约团课、付费团课',
        recovery: '体能训练与康复项目',
        training: '训练项目与辅导课报名',
      }[service]
      options.push({
        ...entry(service, sportServices[service], detail, '须知及报名由本人在校方页面办理', ['guide']),
        service,
      })
    }
    return {
      ...context,
      options,
      catalog,
      message: data.partial
        ? '部分场馆菜单未加载，请刷新目录。'
        : !catalog.length && !options.length
          ? '校方当前没有显示该入口。'
          : undefined,
    }
  }
  if (request.action === 'lotteries') {
    if (data.mine?.length >= 50) context.incompleteSources = [titles.sport]
    for (const draw of recordsSchema.parse(data.mine)) {
      const info = draw.lotteryDraw
        ? draw.winLottery
          ? '已中签 · 缴费期限 ' + draw.paymentTime
          : '未中签'
        : '待出签'
      options.push(
        entry(
          draw.instanceUuid,
          draw.title,
          [draw.venue, draw.lotteryTime + ' 出签'].filter(Boolean).join(' · '),
          info,
          [],
        ),
      )
    }
  } else if (request.action === 'mine' || request.action === 'drafts') {
    if (request.area === 'sport') {
      for (const order of recordsSchema.parse(data.webOnly ? data.orders : data)) {
        const detail = sportsOrderTime(order.resvTime)
        options.push(
          entry(
            order.resvUuid,
            order.sceneName || '体育场馆',
            detail ?? '预约时间待核对',
            '订单 ' + order.resvUuid + ' · 状态 ' + (order.resvStatusName ?? order.resvStatus ?? '待核对'),
            data.webOnly || order.webOnly || !detail ? [] : ['cancel'],
          ),
        )
      }
      if (options.length >= 50) {
        context.incompleteSources = [titles.sport]
        message = '只显示最近 50 条记录。'
      }
      if (data.webOnly || data.some((item: any) => item.webOnly))
        message = '已读取学校页面的预约记录。取消操作请在该页面核对并完成。'
    } else if (request.area === 'space') {
      for (const order of recordsSchema.parse(data.orders)) {
        const detail = formatWindow(order.resvBeginTime, order.resvEndTime)
        const room = order.resvDevInfoList?.[0] ?? order
        const states = [
          '预约成功',
          '未开始',
          '已开始',
          '未支付',
          '已违约',
          '已支付',
          '已签到',
          '已结束',
          '待审核',
          '未通过',
          '审核通过',
          '暂离',
        ]
        options.push(
          entry(
            order.uuid ?? order.resvId,
            room.devName || room.roomName || order.kindName || '研讨间',
            detail ?? '预约时间待核对',
            [order.resvId, states.filter((_, i) => order.resvStatus & (1 << i)).join('、')]
              .filter(Boolean)
              .join(' · '),
            detail ? ['cancel'] : [],
          ),
        )
      }
      if (data.total > options.length || (data.total == null && options.length >= 100)) {
        context.incompleteSources = [titles.space]
        message = '仅显示最近 ' + options.length + ' 条，请核对完整订单。'
      }
    } else if (request.area === 'seat') {
      for (const booking of recordsSchema.parse(data.bookings))
        options.push(
          entry(
            booking.id,
            booking.space,
            booking.start + ' – ' + booking.end,
            booking.status + ' · ' + booking.no,
            ['cancel'],
          ),
        )
    } else {
      for (const application of recordsSchema.parse(data.items)) {
        const slot = application.records?.[0]
        const detail = slot ? formatWindow(slot.start, slot.end) : String(application.created ?? '')
        const status = String(application.stage)
        const draft = request.action === 'drafts' && status === 'draft'
        options.push(
          entry(
            application.id,
            application.subject || '活动室申请',
            detail || '预约时间待核对',
            (draft ? '草稿' : status === 'pending' ? '申请中' : '已拒绝') + ' · ' + application.id,
            !detail ? [] : draft ? ['remove'] : status === 'pending' ? ['revoke'] : [],
          ),
        )
      }
      if (request.action === 'mine') message = '活动室接口列出申请中和被拒绝的记录。'
    }
  } else if (request.area === 'sport') {
    context.date = request.date
    context.bookingRule = '列日期、馆、场号和整场起止，不拆订。运动计划另列，费用勿推算。'
    const parseTime = parseRepeated(venueClockSchema),
      parseLabel = parseRepeated(label),
      parseId = parseRepeated(safeId)
    // A blocked slot stays blocked, independent of which page supplied the conflicting copy.
    const seen = new Map<string, Option | null>()
    let contradictory = false
    const identities = new Map<string, string>()
    // All rows refer to a single Beijing day. Comparing canonical HH:mm
    // also handles future and past dates without parsing each boundary.
    const now = beijingIso().slice(0, 16)
    for (const slot of slots.parse(data.available)) {
      if (slot.date !== request.date) continue
      const start = parseTime(slot.beginTime),
        end = parseTime(slot.endTime)
      const title = parseLabel(slot.sceneName)
      const court = slot.court == null ? undefined : parseLabel(slot.court)
      const mode = slot.mode ? parseLabel(slot.mode) : ''
      if ((request.court && court !== request.court) || (request.start && request.start !== start)) continue
      const id = parseId(slot.sceneUuid)
      const target: CourtTarget = {
        court,
        mode,
        siteId: slot.siteId == null ? undefined : parseId(slot.siteId),
        sessionId: slot.sessionId == null ? undefined : safeId.parse(slot.sessionId),
      }
      if (court) {
        // Validated labels and IDs exclude NUL, so compound keys cannot overlap.
        const group = title + '\0' + mode
        const grid: SportGrid = grids.get(group) ?? { title, mode, courts: [], periods: [] }
        const key = group + '\0' + court
        const identity = id + '\0' + (target.siteId ?? '')
        const previous = identities.get(key)
        check(!previous || previous === identity, '同名场地无法唯一识别，请在校方页面核对。')
        if (!previous) {
          identities.set(key, identity)
          grid.courts.push(court)
        }
        const period = start + '–' + end
        if (!grid.periods.includes(period)) grid.periods.push(period)
        grids.set(group, grid)
      }
      if (start >= end || request.date + 'T' + end <= now) continue
      // Anonymous capacity rows may describe different places in the same time window.
      if (slot.blocked && !court && !target.siteId && !target.sessionId) continue
      const key = [id, mode, court, start, end].join('\0')
      const previous = seen.get(key)
      if (slot.blocked || previous === null) {
        if (previous !== undefined && Boolean(slot.blocked) !== (previous === null)) contradictory = true
        seen.set(key, null)
        continue
      }
      if (previous) {
        check(previous.target?.sessionId === target.sessionId, '同一场地时段对应多条场次，请在校方页面核对。')
        continue
      }
      const started = request.date + 'T' + start <= now
      const info =
        (mode ? mode + ' · ' : '') +
        (started ? '已开始，请在官网核对能否入场 · ' : '') +
        (court ? '官网选场' : '具体场地和费用以校方页面为准')
      seen.set(key, {
        id,
        target,
        row: {
          ref: '',
          title,
          start,
          end,
          court,
          mode,
          started,
          info,
          actions: ['sport'],
          detail: request.date + ' · ' + start + ' – ' + end + (court ? ' · ' + court : ''),
        },
      })
    }
    for (const option of seen.values()) if (option) options.push(option)
    // Rank each distinct court once for repeated periods. Equal labels keep their source order.
    const ranks = new Map<string, number>()
    if (identities.size && identities.size < options.length) {
      const courts = [...new Set(options.map((o) => o.row.court ?? ''))].sort(compareCourt)
      let rank = 0
      for (const [index, court] of courts.entries()) {
        if (index && compareCourt(courts[index - 1], court)) rank++
        ranks.set(court, rank)
      }
    }
    options.sort(
      (a, b) =>
        Number(a.row.started) - Number(b.row.started) ||
        (a.row.start === b.row.start ? 0 : a.row.start! < b.row.start! ? -1 : 1) ||
        (a.row.title === b.row.title ? 0 : compareVenue(a.row.title, b.row.title)) ||
        (ranks.size
          ? ranks.get(a.row.court ?? '')! - ranks.get(b.row.court ?? '')!
          : compareCourt(a.row.court ?? '', b.row.court ?? '')),
    )
    for (const lottery of request.court || request.start ? [] : recordsSchema.parse(data.lottery ?? []))
      for (const plan of recordsSchema.parse(lottery.plans)) {
        if (
          recordsSchema.parse(plan.dates).some((d) => d.date === request.date && d.unAvailableStatus === 0)
        ) {
          options.push(
            entry(
              plan.lotteryUuid,
              plan.title,
              request.date + ' · ' + lottery.sceneName,
              '抽签 · ' + (plan.venue || plan.ident || ''),
              ['lottery'],
            ),
          )
          options.at(-1)!.instance = plan.instance
        }
      }
    if (data.errors?.length) {
      const missing = [...new Set<string>(data.errors)]
        .filter((name) => label.safeParse(name).success)
        .slice(0, 4)
      message =
        (missing.length ? missing.join('、') + ' 未能完整加载。' : '部分场馆查询失败。') +
        '结果可能不完整，请按具体场馆重查。'
    } else if (!options.length && !data.partial && !contradictory)
      message =
        request.court || request.start
          ? '未查到匹配该场号和时间的可选场次，请检查筛选条件。'
          : '所查日期暂无可预约时段。'
    if (contradictory) {
      context.incompleteSources = [titles.sport]
      message = (message ?? '') + '已排除校方可订状态冲突的场次，请到官网核对。'
    }
    if (data.webOnly) message = (message ?? '') + '仅列校方页面的普通时段，抽签请查看「抽签记录」。'
  } else if (request.area === 'seat') {
    context.date = request.date
    context.observedAt = beijingIso() + '+08:00'
    message = '区域余量为查询时快照，目标时段实际余座待确认。正文和时间表均不得写成全天或到场保证。'
    if (data.missingFloors) message += '有' + data.missingFloors + '个楼层未核实。'
    for (const lib of recordsSchema.parse(data.libraries))
      for (const floor of recordsSchema.parse(lib.floors))
        for (const seat of recordsSchema.parse(floor.sections)) {
          const available = count(seat.available),
            total = count(seat.total)
          const snapshot =
            seat.valid && available !== undefined && total !== undefined && available <= total
              ? { available, total }
              : undefined
          const active = seat.segment && snapshot && snapshot.available > 0
          options.push(
            entry(
              seat.id,
              seat.name,
              lib.name + ' · ' + floor.name + ' · ' + request.date,
              snapshot
                ? '查询时空座 ' +
                    snapshot.available +
                    ' / ' +
                    snapshot.total +
                    ' · 到场余座待确认' +
                    (!seat.segment ? ' · 暂不可在线预约' : '')
                : '余量待核对',
              active ? ['open'] : [],
              {
                snapshot,
                snapshotQuality: { ...quality(true), scope: 'atQuery', observedAt: context.observedAt },
                floor: label.parse(floor.name),
              },
            ),
          )
          Object.assign(options.at(-1)!, { segment: seat.segment, from: seat.from, to: seat.to })
        }
  } else {
    const space = request.area === 'space'
    const filtered = space && (request.people || request.start || request.durationMinutes || request.limit)
    const rooms = recordsSchema.parse(data.rooms)
    let unknown = 0
    let inRange = 0
    const ranges = new Map<string, { min: number; max: number; count: number }>()
    for (const room of rooms) {
      const min = count(room.minUser),
        max = count(room.maxUser)
      const known = min !== undefined && min > 0 && max !== undefined && max >= min
      if (space) {
        if (!known) unknown++
        else {
          const key = min + '-' + max
          const range = ranges.get(key)
          if (range) range.count++
          else ranges.set(key, { min, max, count: 1 })
        }
      }
      if (space && request.people) {
        if (!known || request.people < min! || request.people > max!) continue
        inRange++
      }
      const slots = space
        ? z
            .array(z.string())
            .parse(room.available)
            .map((v) => v.split('–'))
        : z.array(z.array(z.string())).parse(room.free[request.date!] ?? [])
      const title = label.parse(space ? room.devName : room.name)
      if (!space && request.keyword && ![title, room.location].join(' ').includes(request.keyword)) continue
      const roomType = space ? label.parse(room.kindName) : ''
      const detail = space
        ? roomType + ' · ' + (known ? min + '–' + max + ' 人' : '人数限制待核对')
        : (room.location || '') + ' · ' + room.capacity + ' 人'
      for (const pair of slots) {
        let start = clockSchema.parse(pair[0]),
          end = pair[1] === '24:00' ? '23:59' : clockSchema.parse(pair[1])
        if (space && request.start && request.end) {
          if (start < request.start) start = request.start
          if (end > request.end) end = request.end
        }
        if (
          start >= end ||
          (space && clockMinutes(end) - clockMinutes(start) < Math.max(30, request.durationMinutes ?? 30))
        )
          continue
        const id = safeId.parse(space ? room.devId : room.id)
        options.push({
          id,
          min: known ? min : undefined,
          max: space ? (known ? max : undefined) : room.capacity,
          sysKind: room.sysKind,
          row: {
            ref: '',
            title,
            detail,
            info: request.date + ' · ' + start + ' – ' + end,
            actions: space && data.needsEmail ? [] : ['reserve'],
            ...(space && known ? { minPeople: min, maxPeople: max } : {}),
            ...(space && (start !== pair[0] || end !== pair[1])
              ? { rawAvailable: { start: pair[0], end: pair[1] } }
              : {}),
            start,
            end,
          },
        })
      }
    }
    if (space) {
      context.date = request.date
      if (filtered)
        options.sort(
          (a, b) =>
            a.row.start!.localeCompare(b.row.start!) ||
            b.row.end!.localeCompare(a.row.end!) ||
            compareVenue(a.row.title, b.row.title),
        )
      if (request.limit) {
        const rooms = new Set<string>()
        const ranked: Option[] = []
        for (const option of options) {
          if (rooms.has(option.id)) continue
          rooms.add(option.id)
          ranked.push(option)
          if (ranked.length === request.limit) break
        }
        options.splice(0, options.length, ...ranked)
      }
      message =
        (!options.length ? '已核对的时段中没有匹配项。' : '') +
        (unknown ? '部分房间人数限制不明，不能按人数推荐。' : '') +
        (request.people
          ? '已按含本人共 ' + request.people + ' 人筛选。'
          : '推荐前须按含本人的总人数核对上下限。') +
        '空闲不代表本人具备预约资格，若校方提示绑定邮箱须先处理。'
      const scope: NonNullable<Result['spaceScope']> = {
        failedTypes: data.failed ?? 0,
        availability: request.start ? 'requestIntersection' : 'reported',
      }
      if (!options.length) {
        if (!rooms.length) scope.noMatchReason = data.failed || data.partial ? 'unverified' : 'empty'
        else if (!request.people || inRange) scope.noMatchReason = 'time'
        else scope.noMatchReason = unknown ? 'unverified' : 'capacity'
        if (ranges.size && ranges.size <= 12) scope.capacityRanges = [...ranges.values()]
      }
      if (scope.failedTypes || data.partial) {
        scope.guidance = '仅统计已读房间。换人数或时段不能补齐缺失类型。勿移除原条件推断有房。'
      }
      context.spaceScope = scope
      if (!options.length && request.people) {
        context.capacityCheck = {
          people: request.people,
          inRange,
          outOfRange: rooms.length - inRange - unknown,
          unknown,
        }
        message += inRange
          ? '已读房间有符合人数的，但未找到满足时段和连续时长的空闲。'
          : '已读房间中未确认有符合人数的，缩短时段无助于核实。勿自行增减人数。'
      }
      if (data.needsEmail) {
        context.serviceState = '待本人验证'
        message = emailPrompt + message
      }
    }
  }
  if (data.partial && !(request.area === 'sport' && data.errors?.length))
    message =
      (message ?? '') +
      (request.action === 'search'
        ? request.area === 'sport'
          ? '部分场馆或场地未加载，结果可能不完整。请按具体场馆重查。'
          : '结果仅展示部分匹配项，请输入更具体的名称。'
        : '当前仅显示一页记录，请在学校页面查看其余记录。')
  if (request.area === 'space' && data.failed)
    message = (message ?? '') + data.failed + ' 类房间未返回可核对的时段，已显示其他类型的结果。'
  return { ...context, options, message, ...(grids.size ? { grids: [...grids.values()] } : {}) }
}

export class Reservations {
  private access: VenueAccess
  constructor(portal: Portal) {
    this.access = new VenueAccess(portal)
  }
  async query(request: Query, signal: AbortSignal, snapshot = false, batch?: SeatBatch): Promise<Search> {
    check(request.area !== 'course', '请选择场馆。')
    if (request.action === 'search') {
      const date = day.parse(request.date)
      checkInput(date >= beijing(), '不能查询过去的日期。')
      if (request.area === 'seat') checkInput(date <= beijing(1), '自习座位仅支持今天和明天。')
    }
    return project(request, await this.access.read(request, signal, snapshot, batch))
  }
  async change(
    request: Query,
    option: Option,
    change: Change,
    commit: boolean,
    signal: AbortSignal,
  ): Promise<string> {
    if (commit && change.operation === 'reserve') {
      const fresh = await this.query({ ...request, limit: undefined }, signal)
      const match = fresh.options?.find(
        (live) =>
          live.id === option.id &&
          live.sysKind === option.sysKind &&
          live.row.actions.includes('reserve') &&
          live.row.title === option.row.title &&
          live.row.detail === option.row.detail &&
          live.row.start! <= change.start! &&
          live.row.end! >= change.end!,
      )
      check(match, '房间或时段已变化，请重新查询。')
      option = match
    }
    return this.access.change(request, option, change, commit, signal)
  }
}
