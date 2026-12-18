import { createHash } from 'node:crypto'
import { beijingIso } from './shared.ts'
import { clockSchema, day } from './input.ts'

// Public comparison keys, never operation refs. Do not hash completion state,
// query time or list position into identities.
export function factId(...parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)
}

const buildings = [
  ['meng-minwei-arts', '蒙民伟楼(艺教)', '蒙民伟楼（艺教）', '蒙民伟楼(艺术教育中心)'],
  ...Array.from('一二三四五六', (number, index) => [
    'teaching-' + (index + 1),
    number + '教',
    '第' + number + '教学楼',
    number + '教楼',
  ]),
]
const normalize = (value: string) => value.normalize('NFKC').replace(/\s/g, '')
export function buildingAt(raw: string, includeAliases = false) {
  const place = normalize(raw)
  for (const [id, name, ...aliases] of buildings) {
    for (const alias of [name, ...aliases]) {
      const prefix = normalize(alias)
      if (!place.startsWith(prefix)) continue
      const room = place.slice(prefix.length)
      if (room && !/^-?[A-Za-z0-9-]*\d[A-Za-z0-9-]*室?$/.test(room)) continue
      return {
        id,
        name,
        ...(room ? { room } : {}),
        ...(includeAliases ? { aliases: [name, ...aliases] } : {}),
      }
    }
  }
}

export function sameBuilding(a: string, b: string) {
  const left = buildingAt(a),
    right = buildingAt(b)
  return left && right ? left.id === right.id : null
}

// A recurring weekly lesson has clocks but no particular occurrence to expire.
export function interval(date: string, start: string, end: string, now = Date.now()) {
  if (
    !day.safeParse(date).success ||
    !clockSchema.safeParse(start).success ||
    !clockSchema.safeParse(end).success ||
    start === end
  )
    return undefined
  const crossesMidnight = end < start
  const from = Date.parse(date + 'T' + start + ':00+08:00')
  const until = Date.parse(date + 'T' + end + ':00+08:00') + (crossesMidnight ? 86400000 : 0)
  return {
    start,
    end,
    crossesMidnight,
    expired: now >= until,
    remainingMinutes: Math.max(0, Math.ceil((until - Math.max(from, now)) / 60000)),
  }
}

export function eventFacts(
  kind: string,
  date: string,
  title: string,
  start: string,
  end: string,
  place: string,
) {
  const building = buildingAt(place)
  return {
    id: factId(kind, date, title, start, end, building?.id ?? normalize(place), building?.room),
    interval: interval(date, start, end),
    location: place || undefined,
    buildingInfo: building,
  }
}

export function quality(
  needsVerification: boolean,
  stale: boolean | null = null,
  anomaly: boolean | null = null,
) {
  return {
    anomaly,
    stale,
    needsVerification,
    completeness: needsVerification ? ('partial' as const) : ('complete' as const),
  }
}

function meterTime(input: string) {
  const parts = input
    .trim()
    .match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  if (!parts) return null
  const pad = (s: string) => s.padStart(2, '0')
  const date = [parts[1], pad(parts[2]), pad(parts[3])].join('-')
  if (!day.safeParse(date).success) return null
  if (!parts[4]) return date
  const clock = pad(parts[4]) + ':' + parts[5]
  if (!clockSchema.safeParse(clock).success || Number(parts[6] ?? 0) >= 60) return null
  return date + 'T' + clock + ':' + (parts[6] ?? '00') + '+08:00'
}

export type MeterSample = { value: number; measuredAt: string | null }
export function meterReading(value: number, time: string, previous?: MeterSample, now = Date.now()) {
  const measuredAt = meterTime(time)
  const today = beijingIso(now).slice(0, 10)
  const stale = measuredAt ? measuredAt.slice(0, 10) < today : null
  const future = measuredAt && (measuredAt.length === 10 ? measuredAt > today : Date.parse(measuredAt) > now)
  // A zero by itself is not evidence of either a depletion or a jump.
  const anomaly =
    future || value < 0 || (value === 0 && (stale || (previous && previous.value > 0)))
      ? true
      : previous
        ? false
        : null
  const needsVerification = stale !== false || anomaly === true || value === 0
  return {
    value,
    unit: '度',
    measuredAt,
    observedAt: beijingIso(now) + '+08:00',
    ...quality(needsVerification, stale, anomaly),
    ...(previous ? { previous } : {}),
  }
}
