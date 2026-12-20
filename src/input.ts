import { z } from 'zod'
import { activities, titles, courseCategories, operations, libraries } from './shared.ts'

export class Notice extends Error {}
export class InputError extends Notice {}
export class StaleNewsId extends InputError {}
export class SessionChanging extends Notice {}
export class InvalidAction extends Notice {
  constructor(
    readonly stage: 'reference' | 'confirmation',
    message: string,
  ) {
    super(message)
  }
}
export function checkAction(test: unknown, stage: InvalidAction['stage'], reason: string): asserts test {
  if (!test) throw new InvalidAction(stage, reason)
}
export class UnverifiedList extends Notice {}
export function checkInput(test: unknown, msg: string): asserts test {
  if (!test) throw new InputError(msg)
}
export class LoginRequired extends Notice {}
export class ServiceVerification extends Notice {}
export class ServiceClosed extends Notice {}
export class ServicePermission extends Notice {}
export function isAccessError(error: unknown) {
  return (
    error instanceof LoginRequired ||
    error instanceof ServiceVerification ||
    error instanceof ServicePermission ||
    error instanceof ServiceClosed
  )
}
export function failureKind(error: unknown) {
  if (error instanceof InputError) return 'input'
  if (error instanceof UnverifiedList) return 'unverified'
  if (error instanceof LoginRequired) return 'portal'
  if (error instanceof ServiceVerification) return 'verification'
  if (error instanceof ServiceClosed) return 'closed'
  if (error instanceof ServicePermission) return 'permission'
  if (error instanceof z.ZodError || error instanceof SyntaxError) return 'response'
  if (error instanceof Error) {
    if (/TimeoutError|timed? ?out|timeout|超时/i.test(error.name + ' ' + error.message)) return 'timeout'
    if (/NetworkError|Failed to fetch|ERR_(?:CONNECTION|NAME_NOT_RESOLVED)/i.test(error.message))
      return 'network'
  }
  return 'other'
}
export function check(test: unknown, msg: string): asserts test {
  if (!test) throw new Notice(msg)
}
export function message(e: unknown) {
  if (e instanceof Notice) return e.message
  if (e instanceof z.ZodError)
    return (
      '请核对参数 ' +
      e.issues.map((i) => i.path.join('.') || ('keys' in i ? i.keys.join(',') : '') || '格式').join('、')
    )
  const kind = failureKind(e)
  if (kind === 'timeout') return '校园请求超时，请稍后重查。'
  if (kind === 'response') return '校园响应格式异常，未取得可核对的数据。'
  if (kind === 'network') return '校园请求连接失败，请检查网络。'
  return '服务未返回可验证的结果，请检查登录状态、校园网和浏览器。'
}

const field = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^(?!-)[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/)
export const recordsSchema = z.array(z.record(z.string(), z.any()))
export const day = z.iso.date()
export const clockSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
export const venueClockSchema = z
  .string()
  .transform((value) => (value.length === 8 && value.endsWith(':00') ? value.slice(0, 5) : value))
  .pipe(clockSchema)

// School timestamps without an offset refer to Beijing, even on a computer abroad.
export function venueTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const raw = String(value).trim()
  if (/^\d{10,13}$/.test(raw)) return Number(raw) * (raw.length === 10 ? 1000 : 1)
  const match =
    /^(\d{4}-\d\d-\d\d)[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)(Z|[+-]\d\d:?\d\d)?$/i.exec(
      raw.replaceAll('/', '-'),
    )
  if (!match || !day.safeParse(match[1]).success) return
  const timestamp = Date.parse(match[1] + 'T' + match[2] + (match[3] ?? '+08:00'))
  if (Number.isFinite(timestamp)) return timestamp
}

const keys = <T extends object>(o: T) =>
  Object.keys(o) as [Extract<keyof T, string>, ...Extract<keyof T, string>[]]
const area = z.enum(keys(titles))
export const semester = z
  .string()
  .regex(/^\d{4}-\d{4}-[123]$/)
  .refine((s) => +s.slice(0, 4) + 1 === +s.slice(5, 9))
// Raw school identifiers are confined to the transport layer. Accept older saved tool calls.
export const courseFormCodes = { required: 'bx', restricted: 'xx', elective: 'rx', sports: 'ty' } as const
const legacyCategories = new Map(
  Object.entries(courseFormCodes).map(([category, code]) => [String(code), category]),
)
const courseCategory = z.preprocess(
  (value) => (typeof value === 'string' ? (legacyCategories.get(value) ?? value) : value),
  z.enum(keys(courseCategories)),
)
const searchField = z.preprocess(
  (value) => (value === 'kcm' ? 'name' : value === 'kch' ? 'code' : value),
  z.enum(['name', 'teacher', 'code']),
)
const branchNames: Record<string, string> = {
  北馆: '35',
  西馆: '64',
  文科: '89',
  法律: '6',
  美术: '19',
  金融: '29',
}
export const libraryId = z
  .enum([...Object.keys(libraries), ...Object.keys(branchNames)] as [string, ...string[]])
  .transform((value) => branchNames[value] ?? value)
export const query = z.strictObject({
  area: area.describe('course选课和评价，sport体育，seat图书馆座位，space研讨间，room活动室'),
  action: z.enum([
    'login',
    'status',
    'verify',
    'search',
    'mine',
    'drafts',
    'lotteries',
    'timetable',
    'catalog',
    'ratings',
  ]),
  semester: semester.optional().describe('2026-2027-1，秋1春2夏3'),
  section: z
    .string()
    .regex(/^\d{1,5}$/)
    .optional()
    .describe('课序号如01，保留前导零'),
  courseCode: z
    .string()
    .regex(/^[0-9a-zA-Z]{1,24}$/)
    .optional(),
  by: searchField.optional().describe('课名/教师/课号'),
  keyword: field.optional().describe('sport/search 必填运动项目，含汇总。course/search 和 ratings 必填'),
  court: field.optional().describe('官网场号如乒16'),
  start: clockSchema.optional().describe('HH:mm'),
  end: clockSchema.optional(),
  people: z.int().min(1).max(1000).optional().describe('总人数含本人'),
  durationMinutes: z.int().min(1).max(1440).optional(),
  limit: z.int().min(1).max(25).optional().describe('研讨间数1–25'),
  summaryOnly: z.boolean().optional().describe('仅sport/search，仍需date和keyword。无ref，勿分页'),
  page: z.int().min(1).max(200).optional().describe('列表页码1–200，按nextPage续查'),
  date: day.optional().describe('北京YYYY-MM-DD'),
  library: libraryId.optional().describe('仅seat/search单馆余座'),
  seatSnapshot: z.string().uuid().optional().describe('仅原样展开plan余座，无ref。刷新或选座勿传'),
  available: z.boolean().optional().describe('只查有余量的课程'),
})
const ref = z.string().uuid()
export const mutation = z.strictObject({
  operation: z.enum(keys(operations)),
  items: z
    .array(
      z.strictObject({
        ref: ref.describe('用同会话最新查询的UUID。refExpiresAt前有效，失效须重查'),
        flag: courseCategory.optional().describe('依次为必修/限选/任选/体育'),
        rank: z.int().min(1).max(3).optional().describe('志愿1–3'),
      }),
    )
    .min(1)
    .max(12),
  waitlist: z.boolean().optional().describe('选课候补，默认否'),
  start: clockSchema.optional(),
  end: clockSchema.optional(),
  members: z
    .array(z.string().regex(/^\d{5,16}$/))
    .max(30)
    .optional()
    .describe('研讨间其他成员学号'),
  organizer: field.optional(),
  participants: z.int().min(1).max(1000).optional(),
  subject: field.optional(),
  usage: field.optional(),
  type: z.enum(activities).optional(),
})
export const confirmation = z.strictObject({ ticket: z.string().uuid() })
export type Query = z.infer<typeof query>
export type Change = z.infer<typeof mutation>
export type Choice = Change['items'][number]
export const config = z.strictObject({
  browser: z.enum(['chrome', 'msedge', 'chromium', 'auto']).default('auto'),
  queryTimeoutMs: z.int().min(5000).max(300000).default(90000),
})
export type Settings = z.infer<typeof config>
// Only call with schema-owned field names. Never include the rejected value.
export function numberRange(key: string, field: unknown) {
  const rule = field instanceof z.ZodOptional ? field.unwrap() : field
  if (!(rule instanceof z.ZodNumber) || rule.minValue == null || rule.maxValue == null) return ''
  const range = key + ' 用 ' + rule.minValue + '–' + rule.maxValue + (rule.isInt ? ' 的整数。' : ' 的数值。')
  if (key === 'people') return '请先向本人确认人数，并说明房间容量未知，尚未查询。仅接口校验要求 ' + range
  if (key === 'participants')
    return range + '这是接口的参数范围，尚未查询房间容量，请勿推断场地人数限制。'
  if (key === 'durationMinutes') return range + '仅限查询参数，实际可预约时长待核实。'
  return range
}
export function toolSchema(schema: z.ZodType) {
  const full = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' })
  // DSH supports a subset of JSON Schema. Full validation happens again at the service boundary.
  return JSON.parse(
    JSON.stringify(full, (k, v) =>
      [
        '$schema',
        'pattern',
        'format',
        'exclusiveMinimum',
        'exclusiveMaximum',
        'minimum',
        'maximum',
        'minLength',
        'maxLength',
        'minItems',
        'maxItems',
      ].includes(k)
        ? undefined
        : v,
    ),
  )
}
