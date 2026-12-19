import { load } from 'cheerio/slim'
import { z } from 'zod'
import {
  recordsSchema,
  check,
  venueClockSchema,
  venueTimestamp,
  Notice,
  ServiceVerification,
  UnverifiedList,
  LoginRequired,
  type Change,
  type Query,
} from './input.ts'
import { groupSessions, courtSessions, normalizeSport } from './sports-page.ts'
import { beijing, clockMinutes, formatClock, libraries, sportServices } from './shared.ts'
import type { Portal } from './portal.ts'
import type { Option } from './reservations.ts'

type Data = Record<string, any>
const records = (r: any) =>
  recordsSchema.parse(Array.isArray(r) ? r : (r?.records ?? r?.value ?? r?.list ?? r?.dataList ?? r?.rows))
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)
const key = (value: unknown) => identifier.parse(String(value ?? ''))
const venueMinutes = (clock: string) => clockMinutes(venueClockSchema.parse(clock))
const midnight = (date: string) => Date.parse(date + 'T00:00:00+08:00')
function requireTimestamp(value: unknown) {
  const timestamp = venueTimestamp(value)
  check(timestamp !== undefined, '无法确认记录时间，已停止。')
  return timestamp
}

// Sweep the ordered booking boundaries independently for each opening window.
export function vacancy(date: string, windows: string[][], busy: Data[], advance = 0) {
  const base = midnight(date)
  const blocked = busy
    .map((b) => {
      const start = requireTimestamp(b.startTime ?? b.start),
        end = requireTimestamp(b.endTime ?? b.end)
      check(start < end, '占用记录时间错误。')
      return [Math.floor((start - base) / 60000), Math.ceil((end - base) / 60000)]
    })
    .sort(([a], [b]) => a - b)
  const slots: string[][] = []
  const earliest = Math.ceil((Date.now() - base) / 60000) + advance
  for (const [left, right] of windows) {
    let start = Math.max(venueMinutes(left), earliest)
    const end = right === '24:00' ? 1439 : venueMinutes(right)
    for (const [a, b] of blocked) {
      if (a >= end) break
      if (a - start >= 30) slots.push([formatClock(start), formatClock(a)])
      start = Math.max(start, b)
    }
    if (end - start >= 30) slots.push([formatClock(start), formatClock(end)])
  }
  return slots
}
export function seatBookings(html: string) {
  const $ = load(html)
  const bookings = $('tr[id^=list_]')
    .toArray()
    .map((row) => {
      const [no, space, start, end, status] = $(row)
        .children('td')
        .toArray()
        .map((cell) => $(cell).text().trim())
      check(space && start && end, '未能核对座位预约记录。')
      return { id: key($(row).attr('id')?.slice(5)), no, space, start, end, status }
    })
  check(
    bookings.length || /暂无预约|我的预约|预约记录/.test($('body').text() || $.root().text()),
    '座位预约记录不可用，请检查校园登录。',
  )
  return { bookings }
}

class WebSportsRequired extends Notice {}

// Share the previous one-venue peak of three requests across the whole search.
// Stop admitting work on an authorization change and drain all active reads
// before the caller navigates the shared tab or releases the operation lock.
function sportsReader(signal: AbortSignal) {
  const queue: Array<() => void> = []
  let active = 0
  let stop: Notice | undefined
  function checkActive() {
    signal.throwIfAborted()
    if (stop) throw stop
  }
  async function run<T>(read: () => Promise<T>): Promise<T> {
    if (active === 3) await new Promise<void>((resolve) => queue.push(resolve))
    else active++
    try {
      checkActive()
      return await read()
    } catch (error) {
      if (error instanceof LoginRequired || error instanceof ServiceVerification) stop = error
      if (error instanceof WebSportsRequired) stop ??= error
      throw error
    } finally {
      const next = queue.shift()
      if (next) next()
      else active--
    }
  }
  return { run, checkActive }
}

export class VenueAccess {
  constructor(private readonly portal: Portal) {}
  private async venue(site: 'space' | 'sport', path: string, signal: AbortSignal, body?: object) {
    const base = site === 'space' ? '/ic-web/' : '/venue/site/api/'
    const started = performance.now()
    const stage = site === 'sport' ? '体育接口' : '研讨间接口'
    try {
      const envelope = await this.portal.json(site, base + path, signal, { body, client: true })
      if (site === 'sport' && String(envelope?.errorCode) === '1130002')
        throw new WebSportsRequired('学校仅允许通过场馆页面操作，请在校园窗口核对。')
      check(
        envelope?.code === 0 && !envelope.errorCode && envelope.success !== false && !envelope.error,
        '校方场馆服务未确认请求，请检查校园窗口的授权和开放状态。',
      )
      if (performance.now() - started >= 500) this.portal.onVenueStep?.(stage, '已返回', started)
      return envelope.data
    } catch (error) {
      if (!signal.aborted)
        this.portal.onVenueStep?.(stage, error instanceof WebSportsRequired ? '转校方网页' : '失败', started)
      throw error
    }
  }
  private space(path: string, signal: AbortSignal) {
    return this.venue('space', path, signal)
  }
  // A false read is legitimate for e.g. lottery/scene. A negative receipt
  // must never be treated as success, even under an outer code of zero.
  private async submit(site: 'sport' | 'space', path: string, signal: AbortSignal, body: object) {
    const receipt = await this.venue(site, path, signal, body)
    check(
      receipt !== false && receipt?.success !== false && !receipt?.error && !receipt?.errorCode,
      '校方未确认操作成功，请核对最新记录。',
    )
  }
  private sport(path: string, signal: AbortSignal, body?: object) {
    return this.venue('sport', path, signal, body)
  }
  private async room(path: string, signal: AbortSignal, body?: object) {
    const response = await this.portal.json('room', '/v2/api/' + path, signal, { body })
    check(
      response &&
        response.success !== false &&
        !response.error &&
        (!response.code || [200, 201, 204].includes(response.code)),
      '活动室服务未接受请求，请核对网页访问权限。',
    )
    if (body) {
      check(
        response.empty === true ||
          response.success === true ||
          [0, 200, 201, 204].includes(response.code) ||
          (path === 'activity/room-tickets' && response.id),
        '活动室操作未收到明确回执，请核对申请和草稿。',
      )
    }
    return response
  }
  private async applications(states: string[], signal: AbortSignal) {
    const items: Data[] = []
    for (const state of states) {
      for (let offset = 0; offset < 500; offset += 50) {
        const batch = records(
          await this.room('activity/room-tickets?state=' + state + '&skip=' + offset + '&top=50', signal),
        )
        for (const item of batch) items.push({ ...item, stage: state })
        if (batch.length < 50) break
        check(offset < 450, '活动室申请过多，无法确认已取得所有记录。')
      }
    }
    return items
  }
  private async activityRooms(request: Query, signal: AbortSignal) {
    const date = request.date!
    check(date <= beijing(14), '活动室请查询两周内的日期。')
    const all = records(await this.room('activity/rooms', signal))
    const filtered = all.filter(
      (r) => !request.keyword || [r.name, r.location].join(' ').includes(request.keyword),
    )
    const rooms = []
    for (const room of filtered.slice(0, 24)) {
      const early = String(room.location).includes('胜因院22号')
      if (early && date < beijing(3)) continue
      const taken = records(await this.room('activity/rooms/' + key(room.id) + '/records', signal))
      const slots = vacancy(date, early ? [['09:00', '21:00']] : [['07:00', '23:00']], taken, early ? 0 : 240)
      rooms.push({
        id: room.id,
        name: room.name,
        capacity: room.capacity,
        location: room.location,
        free: { [date]: slots },
      })
    }
    return { rooms, partial: filtered.length > 24 }
  }
  private async spaces(request: Query, signal: AbortSignal) {
    const rooms = []
    const menu = records(await this.space('roomMenu', signal))
    let failed = 0,
      successful = 0
    for (const kind of menu) {
      if (request.keyword && !kind.kindName?.includes(request.keyword)) continue
      const sysKind = Number(kind.kindClass) || 1
      const params = new URLSearchParams({
        resvDates: request.date!.replaceAll('-', ''),
        kindIds: key(kind.kindId ?? kind.uuid),
        sysKind: String(sysKind),
      })
      let devices: Data[]
      try {
        devices = records(await this.space('reserve?' + params, signal))
        successful++
      } catch (e) {
        signal.throwIfAborted()
        if (!(e instanceof Notice) || e instanceof ServiceVerification || e instanceof LoginRequired) throw e
        failed++
        continue
      }
      for (const room of devices) {
        const hours =
          Array.isArray(room.openTimes) && room.openTimes.length
            ? room.openTimes.map((s: Data) => [s.openStartTime, s.openEndTime])
            : [[room.openStart, room.openEnd]]
        if (!hours[0][0] || !hours[0][1]) continue
        const free = vacancy(request.date!, hours, recordsSchema.parse(room.resvInfo ?? []))
        rooms.push({
          devId: room.devId,
          devName: room.devName,
          kindName: kind.kindName,
          sysKind,
          minUser: room.minUser,
          maxUser: room.maxUser,
          available: free.map((pair) => pair.join('–')),
        })
      }
    }
    if (failed && !successful)
      throw new UnverifiedList(
        '没有房间类型返回可核对的时段。' +
          failed +
          '类读取失败，尚未筛选人数和时间。不能判定无房，勿换时段重试，请核对服务和授权。',
      )
    return { rooms, failed, needsEmail: await this.portal.spaceNeedsEmail?.() }
  }
  private async seats(request: Query, signal: AbortSignal, snapshot: boolean) {
    const selected = request.library ?? '35'
    let refreshed = false
    const get = async (path: string) => {
      signal.throwIfAborted()
      const result = await this.portal.json('seat', '/api.php/v3areas/' + path, signal)
      if (!refreshed && result?.status === 0 && /登录.*(超时|过期|失效)/.test(result.msg)) return undefined
      check(result?.status === 1, '无法加载图书馆楼层。')
      return recordsSchema.parse(result.data?.list?.childArea)
    }
    // Every floor shares the same page. Drain outstanding reads before a CAS
    // navigation or failure, then replay only explicitly expired GETs once.
    let missingFloors = 0
    const areas = async (paths: string[], allowPartial = false) => {
      const values: Data[][] = []
      let pending = paths.map((_, index) => index)
      while (pending.length) {
        const results = await Promise.allSettled(pending.map((index) => get(paths[index])))
        signal.throwIfAborted()
        const expired: number[] = []
        for (const [index, result] of results.entries()) {
          if (result.status === 'rejected') {
            // A plan is read-only. A standalone query can issue booking references and must remain strict.
            if (
              !allowPartial ||
              result.reason instanceof ServiceVerification ||
              result.reason instanceof LoginRequired
            )
              throw result.reason
            missingFloors++
            continue
          }
          if (result.value === undefined) expired.push(pending[index])
          else values[pending[index]] = result.value
        }
        if (expired.length) {
          refreshed = true
          await this.portal.reconnectSeat(signal)
        }
        pending = expired
      }
      return values
    }
    const [directory] = await areas([selected])
    const enabled = directory.filter((floor) => floor.type === 0 && floor.isValid)
    const floors = []
    const batchSize = 3
    for (let offset = 0; offset < enabled.length; offset += batchSize) {
      const batch = enabled.slice(offset, offset + batchSize)
      const listings = await areas(
        batch.map((floor) => key(floor.id) + '/date/' + request.date),
        snapshot,
      )
      for (const [index, floor] of batch.entries()) {
        if (!listings[index]) continue
        const sections = []
        for (const seat of listings[index]) {
          if (seat.type !== 1) continue
          const period = seat.area_times?.data?.list?.[0]
          sections.push({
            name: seat.name,
            id: seat.id,
            valid: seat.isValid === 1,
            total: seat.TotalCount,
            available:
              /^\d+$/.test(String(seat.TotalCount)) && /^\d+$/.test(String(seat.UnavailableSpace))
                ? seat.TotalCount - seat.UnavailableSpace
                : undefined,
            segment: period?.id,
            from: period?.startTime,
            to: period?.endTime,
          })
        }
        floors.push({ name: floor.name, sections })
      }
    }
    check(!missingFloors || floors.length, '该馆所有楼层均未返回可核对的余量，请稍后重新查询。')
    return {
      partial: missingFloors > 0,
      missingFloors,
      libraries: [{ name: libraries[Number(selected) as keyof typeof libraries], floors }],
    }
  }
  private async draw(plan: string, date: string, signal: AbortSignal) {
    const data = await this.sport('lottery/plan/detail?lotteryUuid=' + key(plan), signal)
    const choice = recordsSchema
      .parse(data.instanceDetailVos)
      .find((x) => x.lotteryDevDate === date && x.unAvailableStatus === 0)
    return { title: data.lotteryTitle, venue: data.reserveSiteName, choice }
  }
  private async sports(request: Query, signal: AbortSignal) {
    check(request.keyword, '请填写运动或场馆。')
    let catalog
    try {
      catalog = await this.sport('site/scene/list', signal)
    } catch (e) {
      // Only the initial read can fall back on a browser transport failure.
      // A denied request, an interrupted session or a write must never retry.
      signal.throwIfAborted()
      if (
        e instanceof Notice ||
        !(e instanceof Error) ||
        !/page\.evaluate|Failed to fetch|NetworkError|Execution context was destroyed/i.test(e.message) ||
        /closed|401|403/i.test(e.message)
      )
        throw e
      return this.portal.readSports(request, signal, false)
    }
    const keyword = normalizeSport(request.keyword)
    const scenes = records(catalog).filter((scene) =>
      normalizeSport(String(scene.sceneName)).includes(keyword),
    )
    const includeDraws = !request.court && !request.start
    const { run, checkActive } = sportsReader(signal)
    const read = (path: string, body?: object) => run(() => this.sport(path, signal, body))
    const readScene = async (scene: Data) => {
      const available: Data[] = [],
        lottery: Data[] = [],
        errors: string[] = []
      const result = { available, lottery, errors, completed: false }
      const sceneUuid = key(scene.uuid),
        sceneName = scene.sceneName
      const checkDraw = () => read('lottery/scene?sceneUuid=' + sceneUuid)
      let drawStatus: PromiseSettledResult<unknown> | undefined
      // Only after successful metadata reads. Both calls must settle before
      // switching to the school page, even when one of the two fails.
      const readSlots = async (path: string, params: object) => {
        const [slots, draw] = await Promise.allSettled([
          read(path, params),
          includeDraws ? checkDraw() : undefined,
        ])
        signal.throwIfAborted()
        drawStatus = draw
        if (slots.status === 'rejected') throw slots.reason
        return slots.value
      }
      try {
        if (/游泳/.test(sceneName) || scene.resvKind === 'CROSS_RESERVE') {
          const cross = await readSlots('reserve/cross/detail', {
            siteUuid: sceneUuid,
            siteType: scene.siteType || scene.relatedType || 'DEV',
            reserveStartDate: request.date,
            reserveEndDate: request.date,
          })
          available.push(
            ...groupSessions(recordsSchema.parse(cross.groupReserveVos), request.date!, sceneUuid, sceneName),
          )
        } else {
          // Independent read-only metadata for one scene. Drain all requests before
          // switching to the official page or releasing the area's operation lock.
          const metadata = await Promise.allSettled([
            read('site/devKind/list?uuid=' + sceneUuid),
            read('site/chooseByType?siteType=BUILDING&sceneUuid=' + sceneUuid),
            read('site/scene/detail?uuid=' + sceneUuid),
          ])
          signal.throwIfAborted()
          const failures = metadata.filter((r) => r.status === 'rejected')
          if (failures.length)
            throw (failures.find((r) => !(r.reason instanceof WebSportsRequired)) ?? failures[0]).reason
          const [deviceList, buildingList, detail] = metadata.map((r) =>
            r.status === 'fulfilled' ? r.value : undefined,
          )
          const devices = records(deviceList),
            buildings = records(buildingList)
          const mask = Number(detail.sceneUseType)
          const slots = await readSlots('reserve/current/page', {
            sceneUuid,
            reserveDate: request.date,
            pageNum: 1,
            pageSize: 100,
            searchValue: '',
            siteKindId: '',
            devKindUuid: devices[0]?.uuid ?? '',
            siteType: scene.relatedType || 'DEV',
            resvKind: 'CURRENT_RESERVE',
            classTypeUuid: buildings[0]?.uuid ?? '',
            classTypeEnum: 'BUILDING',
            sceneUseType:
              mask & 1 ? 'NORMAL' : mask & 2 ? 'SPORT_GROUP' : mask & 4 ? 'SPORT_PERSON' : 'SPORT_GROUP',
          })
          const courts = records(slots)
          available.push(...courtSessions(courts, request.date!, sceneUuid, sceneName, false))
          if (
            slots.total > courts.length ||
            courts.length === 100 ||
            buildings.length > 1 ||
            devices.length > 1
          )
            errors.push(sceneName)
        }
        result.completed = true
      } catch {
        checkActive()
        errors.push(sceneName)
      }
      if (!includeDraws) return result
      try {
        if (drawStatus?.status === 'rejected') throw drawStatus.reason
        if (!(drawStatus ? drawStatus.value : await checkDraw())) return result
        const drawCatalog = await read('lottery/plans', {
          sceneUuid,
          siteIds: [],
          pageNum: 1,
          pageSize: 50,
          orderItems: 'lotterySort',
          orderRule: 'asc',
        })
        const plans = []
        for (const item of records(drawCatalog)) {
          const plan = await run(() => this.draw(item.lotteryUuid, request.date!, signal))
          if (plan.choice)
            plans.push({
              title: plan.title,
              venue: plan.venue,
              lotteryUuid: item.lotteryUuid,
              instance: plan.choice.instanceUuid,
              dates: [{ date: request.date, unAvailableStatus: 0 }],
            })
        }
        lottery.push({ sceneName, plans })
      } catch {
        checkActive()
        errors.push(sceneName)
      }
      return result
    }
    const settled = await Promise.allSettled(scenes.slice(0, 10).map(readScene))
    checkActive()
    const results = settled.map((item) => {
      if (item.status === 'rejected') throw item.reason
      return item.value
    })
    const available = results.flatMap((item) => item.available)
    const lottery = results.flatMap((item) => item.lottery)
    const errors = results.flatMap((item) => item.errors)
    check(
      !scenes.length || results.some((item) => item.completed) || lottery.some((x) => x.plans.length),
      '未能取得体育场馆时段，请检查校园窗口授权。',
    )
    return { available, lottery, errors, partial: scenes.length > 10 }
  }
  async read(request: Query, signal: AbortSignal, snapshot = false) {
    if (request.area === 'seat' && request.action === 'search') return this.seats(request, signal, snapshot)
    // Once this tab requires the official UI, avoid repeatedly issuing a
    // rejected direct read. The next tab/session negotiates independently.
    if (request.action === 'catalog') return this.portal.readSports(request, signal, false)
    if (
      request.area === 'sport' &&
      request.action === 'search' &&
      request.keyword &&
      Object.values(sportServices).some((n) => n === request.keyword)
    ) {
      const directory = await this.portal.readSports({ ...request, action: 'catalog' }, signal, false)
      check('entries' in directory, '未能核对体育服务入口。')
      return {
        ...directory,
        groups: [],
        entries: directory.entries?.filter((id) => sportServices[id] === request.keyword),
      }
    }
    if (request.area === 'sport' && this.portal.sportsWebOnly) return this.portal.readSports(request, signal)
    try {
      return await this.query(request, signal)
    } catch (e) {
      if (e instanceof WebSportsRequired && request.area === 'sport')
        return this.portal.readSports(request, signal)
      throw e
    }
  }
  private async query(request: Query, signal: AbortSignal): Promise<any> {
    if (request.action === 'lotteries') {
      const rows = records(await this.sport('lottery/instance/list?pageNum=1&pageSize=50', signal))
      return { mine: rows.map((r) => ({ ...r, title: r.lotteryTitle, venue: r.reserveSiteName })) }
    }
    if (request.action === 'drafts') return { items: await this.applications(['draft'], signal) }
    if (request.action === 'mine') {
      if (request.area === 'room') return { items: await this.applications(['pending', 'rejected'], signal) }
      if (request.area === 'seat')
        return seatBookings(await this.portal.text('seat', '/user/index/book', signal))
      if (request.area === 'sport')
        return records(await this.sport('reserve/reserveRecord', signal, { pageNum: 1, pageSize: 50 }))
      const filter = new URLSearchParams({
        beginDate: beijing(-30),
        endDate: beijing(30),
        needStatus: '',
        page: '1',
        pageNum: '100',
        orderKey: 'gmt_create',
        orderModel: 'desc',
      })
      const result = await this.space('reserve/resvInfo?' + filter, signal)
      return { orders: records(result), total: result.total }
    }
    if (request.area === 'room') return this.activityRooms(request, signal)
    if (request.area === 'sport') return this.sports(request, signal)
    check(request.area === 'space', '请选择场馆。')
    return this.spaces(request, signal)
  }
  async change(request: Query, option: Option, change: Change, commit: boolean, signal: AbortSignal) {
    const { id, row } = option,
      date = request.date!
    const operation = change.operation
    check(row.actions.includes(operation), '此目标不支持所选操作。')
    if (operation === 'guide') {
      check(option.service && row.title === sportServices[option.service], '请重新读取场馆目录。')
      if (!commit) return '只打开校方入口。使用须知、报名和付款请本人完成。'
      await this.portal.openSportService(option.service, signal)
      return '已打开校方入口，未接受须知或提交报名。'
    }
    if (operation === 'sport' || operation === 'open') {
      if (!commit)
        return operation === 'sport'
          ? '仅定位校方整场，插件不下单。费用以官网为准。'
          : '仅打开选座页面，到场余量待确认，插件不会选座。'
      if (operation === 'sport') {
        check(row.start && row.end, '缺少预约时段，请重新查询。')
        await this.portal.openSport(key(id), row.title, date, row.start, row.end, signal, option.target)
        return (
          '插件已打开校方页面并定位到整场 ' +
          date +
          ' ' +
          row.start +
          ' – ' +
          row.end +
          (row.court ? ' · ' + row.court : '') +
          '。插件未代为下单。之后在官网的操作以「我的预约」为准，可按需查询 sport/mine。'
        )
      } else {
        const params = new URLSearchParams({
          area: key(id),
          segment: key(option.segment),
          day: date,
          ...(option.from && option.to ? { startTime: option.from, endTime: option.to } : {}),
        })
        await this.portal.show('seat', '/web/seat3?' + params, signal)
      }
      return '已打开学校页面，请本人完成后查询预约记录。'
    }
    if (operation === 'cancel') {
      if (!commit) return ''
      if (request.area === 'seat') await this.portal.cancelSeat(key(id), signal)
      else if (request.area === 'sport')
        await this.submit('sport', 'reserve/cancelReserve', signal, { resvUuid: key(id) })
      else if (request.area === 'space')
        await this.submit('space', 'reserve/delete', signal, { uuid: key(id) })
      else throw new Notice('不支持的取消操作。')
      return '已取消预约'
    }
    if (operation === 'remove' || operation === 'revoke') {
      check(request.area === 'room', '无效的活动室目标。')
      if (!commit) return ''
      const ticket = 'activity/room-tickets/' + key(id)
      if (operation === 'revoke') await this.room(ticket + '/revoke', signal, { ticketId: id })
      try {
        await this.room(ticket + '/remove', signal, {})
      } catch {
        throw new Notice(
          operation === 'revoke' ? '申请已撤销，草稿删除未确认，请核对草稿箱。' : '删除结果未确认。',
        )
      }
      return operation === 'revoke' ? '已撤销并删除草稿' : '已删除草稿'
    }
    if (operation === 'lottery') {
      const { title, choice } = await this.draw(id, date, signal)
      check(choice && title === row.title && choice.instanceUuid === option.instance, '抽签场次已变化。')
      if (!commit) return '出签时间 ' + choice.lotteryTime + '，中签缴费期限 ' + choice.paymentTime
      await this.submit('sport', 'lottery/plan/instance', signal, {
        instanceUuids: [key(choice.instanceUuid)],
      })
      return '已报名抽签，等待出签。'
    }
    check(
      operation === 'reserve' &&
        change.start &&
        change.end &&
        change.start >= row.start! &&
        change.end <= row.end! &&
        change.start < change.end,
      '请选择空闲区间内的起止时间。',
    )
    check(midnight(date) + venueMinutes(change.start) * 60000 > Date.now(), '所选时段已过。')
    if (request.area === 'space') {
      const members = change.members ?? []
      check(new Set(members).size === members.length, '成员不能重复。')
      check(
        venueMinutes(change.end) - venueMinutes(change.start) >= Math.max(30, request.durationMinutes ?? 30),
        '预约须满足所查连续时长，且至少 30 分钟。',
      )
      check(
        option.min != null &&
          option.max != null &&
          members.length + 1 >= option.min &&
          members.length + 1 <= option.max &&
          (!request.people || members.length + 1 === request.people),
        '人数与房间要求不符。',
      )
      const self = await this.space('auth/userInfo', signal)
      const people = [key(self.accNo)]
      for (const id of members) {
        const candidates = records(await this.space('account/getMembers?page=1&pageNum=10&key=' + id, signal))
        const matched = candidates.filter((r) =>
          [r.logonName, r.studentId, r.card].some((field) => String(field) === id),
        )
        check(matched.length === 1, '无法准确核对成员学号。')
        people.push(key(matched[0].accNo))
      }
      check(new Set(people).size === people.length, '请勿重复填写本人或同一成员。')
      if (!commit) return '已核对 ' + people.length + ' 名参与人。'
      const numeric = Number(id)
      await this.submit('space', 'reserve', signal, {
        resvDev: [Number.isSafeInteger(numeric) && String(numeric) === id ? numeric : id],
        sysKind: option.sysKind,
        memberKind: 1,
        appAccNo: people[0],
        resvMember: people,
        resvBeginTime: date + ' ' + change.start + ':00',
        resvEndTime: date + ' ' + change.end + ':00',
        testName: '',
        memo: '',
        resvProperty: 0,
      })
      return '研讨间预约成功。'
    }
    check(
      request.area === 'room' &&
        change.organizer &&
        change.subject &&
        change.participants &&
        change.type &&
        change.usage,
      '请填全活动室申请信息。',
    )
    check(!option.max || change.participants <= option.max, '超过活动室容量。')
    check(venueMinutes(change.end) - venueMinutes(change.start) <= 120, '活动室单次使用不超过两小时。')
    const periods = records(await this.room('account/semesters', signal))
    const term = periods.find((r) => r.start?.slice(0, 10) <= date && r.end?.slice(0, 10) >= date)
    check(term?.id, '无法核对活动学期。')
    const pending = await this.applications(['pending'], signal)
    const base = midnight(date)
    check(
      !pending.some((t) =>
        t.records?.some((record: Data) => {
          const start = requireTimestamp(record.start)
          return start >= base && start < base + 86400000
        }),
      ),
      '当日已有待审申请。',
    )
    if (!commit) return '将创建草稿并送审。若送审中断，请先核对草稿和申请。'
    const types = {
      党团活动: 'party',
      社团活动: 'organization',
      体育赛事: 'sports',
      学术报告: 'academy',
      文化活动: 'culture',
      文艺活动: 'art',
      其它活动: 'others',
    }
    const record = {
      roomId: key(id),
      semesterId: term.id,
      type: 0,
      start: base + venueMinutes(change.start) * 60000,
      end: base + venueMinutes(change.end) * 60000,
    }
    const ticket = await this.room('activity/room-tickets', signal, {
      organizer: change.organizer,
      subject: change.subject,
      usage: change.usage,
      activityType: types[change.type],
      records: [record],
      participantCount: String(change.participants),
      coOrganizer: '',
      activityTarget: 'school',
      needMeal: false,
      needFilm: false,
      isBigEvent: false,
    })
    const created = key(ticket.id)
    try {
      await this.room('activity/room-tickets/' + created + '/apply', signal, {})
    } catch {
      throw new Notice('申请 ' + created + ' 送审未确认，请核对申请和草稿。')
    }
    return '已提交申请 ' + created + '，等待审核。'
  }
}
