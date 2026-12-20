import type { SchoolWeek, Term } from './academic-calendar.ts'
export const windowsTarget = 'DSH-OneTHU-id.tsinghua.edu.cn'
export const route = '/api/plugins/one-thu/request'
export const titles = {
  course: '本科选课',
  sport: '体育场馆',
  space: '研讨间',
  seat: '自习座位',
  room: '活动室',
}
export type Area = keyof typeof titles
export type Venue = Exclude<Area, 'course'>
export const courseCategories = { required: '必修', restricted: '限选', elective: '任选', sports: '体育' }
export const activities = [
  '学术报告',
  '社团活动',
  '党团活动',
  '体育赛事',
  '文化活动',
  '文艺活动',
  '其它活动',
] as const
export const libraries = {
  35: '北馆（李文正馆）',
  64: '西馆（逸夫馆）',
  89: '文科图书馆',
  6: '法律图书馆',
  19: '美术图书馆',
  29: '金融图书馆',
}
export const operations = {
  enroll: '提交选课',
  drop: '退选课程',
  rank: '修改志愿',
  reserve: '提交预约',
  lottery: '报名抽签',
  open: '前往选座',
  sport: '前往预约',
  guide: '打开校方入口',
  cancel: '取消预约',
  revoke: '撤销申请并删除草稿',
  remove: '删除草稿',
}
export type Op = keyof typeof operations
export type CourseCategory = keyof typeof courseCategories
export type Span = { day: number; begin: number; end: number }
export type Course = {
  code: string
  seq: string
  name: string
  time: string
  teacher: string
  credits: number
  flag?: CourseCategory
  remaining?: number
  capacity?: number
  rank?: number | null
  locked?: boolean
  spans: Span[]
}
export const sportServices = {
  gym: '健身中心',
  recovery: '体能训练和康复中心',
  training: '训练、辅导课',
}
export type SportService = keyof typeof sportServices
// Sorting can compare a court name thousands of times in a single query.
export const compareCourt = new Intl.Collator('zh-CN', { numeric: true }).compare
export type SportGrid = { title: string; mode: string; courts: string[]; periods: string[] }
export type Row = {
  interval?: ReturnType<typeof import('./facts.ts').interval>
  ref: string
  title: string
  detail: string
  info: string
  actions: Op[]
  rawAvailable?: { start: string; end: string }
  minPeople?: number
  maxPeople?: number
  floor?: string
  snapshot?: { available: number; total: number }
  snapshotQuality?: ReturnType<typeof import('./facts.ts').quality> & { scope: 'atQuery'; observedAt: string }
  court?: string
  mode?: string
  started?: boolean
  course?: Course
  start?: string
  end?: string
}
export type ReadTiming = { method: string; ms: number; outcome: string; time: string }
export type CampusEntry = Partial<ReturnType<typeof import('./facts.ts').eventFacts>> & {
  remainder?: ReturnType<typeof import('./facts.ts').meterReading>
  usage?: ReturnType<typeof import('./facts.ts').quality> & {
    value: string
    measuredAt: null
    observedAt: string
  }
  completion?: ReturnType<typeof import('./facts.ts').quality> & { value: string }
  endTime?: string
  kind: string
  title: string
  time: string
  detail: string
  pending?: boolean
  courseId?: string
  noticeId?: string
  newsId?: string
  attachments?: string[]
  body?: string
  bodyIssue?: string
  bodySource?: string
  bodyMethod?: 'text' | 'ocr'
  building?: string
  week?: number
}
// Only source labels belong here, never raw service messages or request parameters.
export type Coverage = {
  incompleteSources?: string[]
}
export function markIncomplete(result: Coverage, source: string) {
  const labels = (result.incompleteSources ??= [])
  if (!labels.includes(source)) labels.push(source)
}
export type CampusResult = Coverage & {
  periodTimes?: Record<number, { start: string; end: string }>
  courseScan?: { candidates: number; checked: number; skipped: number }
  scheduleIncomplete?: boolean
  calendar?: SchoolWeek
  terms?: Term[]
  entries: CampusEntry[]
  notes: string[]
  balance?: number
  balanceReading?: ReturnType<typeof import('./facts.ts').quality> & {
    value: number
    observedAt: string
    measuredAt: null
  }
  low?: boolean
}
export type Lesson = {
  day: string
  hours: string
  title: string
  detail: string
  start?: string
  end?: string
}
type Score = { teacher: string; mean: number; count: number }
export type Ratings = {
  section?: string
  teacher?: string
  name: string
  code?: string
  semester?: string
  officialIssue?: 'semester_required' | 'course_code_required' | 'service_unavailable' | 'unverified'
  official: (Score & { highPercent: number; counts: number[] })[]
  community: (Score & { department: string; communityId: string })[]
  notes: string[]
  source: string
}
export type SportPeriod = {
  interval?: ReturnType<typeof import('./facts.ts').interval>
  period: string
  started?: boolean
  warning?: string
  courts: string[]
  scheduleConflict?: boolean
}
export type Result = Coverage & {
  spaceScope?: {
    failedTypes: number
    availability: 'requestIntersection' | 'reported'
    noMatchReason?: 'capacity' | 'time' | 'unverified' | 'empty'
    capacityRanges?: { min: number; max: number; count: number }[]
    guidance?: string
  }
  capacityCheck?: { people: number; inRange: number; outOfRange: number; unknown: number }
  seatSnapshot?: string
  refExpiresAt?: string
  summary?: { venue: string; mode?: string; courtCount: number; times: SportPeriod[] }[]
  date?: string
  serviceState?: '查询已授权' | '待本人验证' | '未开放'
  observedAt?: string
  bookingRule?: string
  ratings?: Ratings
  rows?: Row[]
  grids?: SportGrid[]
  catalog?: { category: string; venues: string[] }[]
  message?: string
  pages?: number
  connected?: boolean
  remembered?: boolean
  autoLogin?: boolean
  windowsLogin?: boolean
  loginPaused?: boolean
  background?: boolean
  opened?: boolean
  schedule?: Lesson[]
  preview?: string
  lines?: string[]
  ticket?: string
  completed?: string[]
  uncertain?: boolean
}
export function beijingIso(timestamp = Date.now()) {
  return new Date(timestamp + 8 * 3600000).toISOString().slice(0, 19)
}

export function expiresAt(timestamp: number) {
  return beijingIso(timestamp) + '+08:00'
}

export function approvalDeadline(timestamp: number) {
  return '确认截止（北京时间）' + beijingIso(timestamp).replace('T', ' ') + '，超时请重新核对并确认。'
}

// Regular Beijing bell times, in minutes. Individual classes and special schedules can differ.
export const classPeriods = [
  [480, 575],
  [590, 735],
  [810, 905],
  [920, 1015],
  [1025, 1120],
  [1160, 1305],
] as const
export function formatClock(minutes: number) {
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
}

// Accept only clocks already checked at the input boundary.
export function clockMinutes(clock: string) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
}

export function beijing(offset = 0) {
  return beijingIso(Date.now() + offset * 86400000).slice(0, 10)
}
export function semester(date = beijing()) {
  const calendarYear = Number(date.slice(0, 4)),
    month = Number(date.slice(5, 7)),
    year = month >= 8 ? calendarYear : calendarYear - 1
  return year + '-' + (year + 1) + '-' + (month >= 8 || month === 1 ? 1 : 2)
}
export function rankName(n?: number | null) {
  return n === 0 ? '优先志愿' : n ? '第' + ' 一二三'[n] + '志愿' : '志愿待核对'
}
export function overlaps(x: Course, y: Course) {
  return x.spans.some((a) => y.spans.some((b) => a.day === b.day && a.begin < b.end && b.begin < a.end))
}
