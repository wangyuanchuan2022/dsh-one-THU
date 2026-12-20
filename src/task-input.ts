import { z } from 'zod'
import { shiftDate } from './academic-calendar.ts'
import { checkInput, day, InputError, semester } from './input.ts'
import { beijing, type Venue } from './shared.ts'
import type { RecordName } from './record-types.ts'

export const reservationAreas = {
  体育预约: 'sport',
  研讨间预约: 'space',
  座位预约: 'seat',
  活动室预约: 'room',
} as const satisfies Record<string, Venue>
export const courseTopics = { 学堂待交: 'homework', 学堂公告: 'notices', 课件: 'files' } as const
export const utilityTopics = { 校园卡: 'card', 宿舍电费: 'electricity', 校园网: 'network' } as const
// An allowlist, never a wildcard over the directory or an operation name.
const recordSources = [
  '当前借阅',
  '预约到书',
  '门户待办',
  '倒计时',
  '学分进度',
  '未完成课组',
  '方案课程',
  '学期计划',
  '教学计划完成情况',
  '考试安排',
  '全部成绩',
  '体测成绩',
  '文素讲座',
  '文素论文',
  '文素学分',
  '交费信息',
  '学费发票',
] as const satisfies readonly RecordName[]
const keys = <T extends object>(value: T) => Object.keys(value) as (keyof T & string)[]
const source = z.enum([
  '课表',
  '雨课堂',
  'OJ',
  '清华新闻',
  ...keys(courseTopics),
  ...keys(reservationAreas),
  ...keys(utilityTopics),
  ...recordSources,
] as const)
export type TaskSource = z.infer<typeof source>
export const taskRoutes = new Map<string, TaskSource>([
  ['campus/agenda', '课表'],
  ['campus/news', '清华新闻'],
  ['campus/rain', '雨课堂'],
  ['campus/oj', 'OJ'],
  ...keys(courseTopics).map((s) => ['campus/' + courseTopics[s], s] as const),
  ...keys(utilityTopics).map((s) => ['campus/' + utilityTopics[s], s] as const),
  ...keys(reservationAreas).map((s) => ['search/' + reservationAreas[s] + '/mine', s] as const),
  ...recordSources.map((s) => ['records/' + s, s] as const),
])
const maxSources = 12
const windowSources = ['课表', '学堂待交', '雨课堂', 'OJ'] as const
const windowLabel = windowSources.join('、')
export const taskFields = {
  sources: z
    .array(source)
    .min(1)
    .max(maxSources)
    .optional()
    .describe(
      '仅task，每次1–' +
        maxSources +
        '项，超限分批。雨课堂、OJ直接列入，勿传rain/oj。预约查本人，作业查待交和待核对',
    ),
  exclude: z
    .array(z.string().max(32))
    .max(maxSources)
    .optional()
    .describe('task排除优先，沿用sources枚举，最多' + maxSources + '项'),
  days: z
    .int()
    .min(1)
    .max(7)
    .optional()
    .describe('仅task的' + windowLabel + '，1–7天默认7，不限定考试和其他记录'),
  examDays: z.int().min(1).max(7).optional().describe('仅task考试安排，须传date，含当天1–7天，默认仅该日'),
  depth: z.enum(['list', 'body']).optional().describe('正文加标题keyword'),
  newsPages: z
    .int()
    .min(1)
    .max(5)
    .optional()
    .describe('news或task含清华新闻时读前1–5页列表。勿与page、newsId混传'),
  snapshot: z.string().uuid().optional().describe('用resume续查'),
}
export const resumeInput = z.strictObject({
  topic: z.literal('task'),
  snapshot: taskFields.snapshot.unwrap(),
  page: z.int().min(2).max(100),
})
export const taskInput = z.strictObject({
  topic: z.literal('task'),
  sources: taskFields.sources.unwrap(),
  exclude: z.array(source).max(maxSources).optional(),
  days: taskFields.days,
  examDays: taskFields.examDays,
  date: day.optional(),
  semester: semester.optional(),
  depth: taskFields.depth,
  newsPages: taskFields.newsPages,
  keyword: z.string().trim().min(1).max(64).optional(),
  filter: z.string().trim().min(1).max(80).optional(),
})
// Report independent mistakes together. Never echo caller-supplied names, filters or unknown keys.
function schemaProblems(raw: Record<string, unknown>, issues: z.core.$ZodIssue[]) {
  const problems = new Set<string>()
  for (const issue of issues) {
    const field = issue.path[0]
    if (issue.code === 'unrecognized_keys') {
      if (issue.keys.some((k) => k === 'rain' || k === 'oj'))
        problems.add('task 不传 rain/oj 开关。按需将雨课堂、OJ写入 sources，排除项写入 exclude。')
      if (issue.keys.some((k) => k !== 'rain' && k !== 'oj')) problems.add('删除 task 不适用的字段。')
    } else if (field === 'sources' || field === 'exclude') {
      const list = raw[field]
      if (issue.code === 'too_big' && Array.isArray(list))
        problems.add(
          field + ' 收到 ' + list.length + ' 项，最多 ' + maxSources + ' 项。按需分批并保留排除范围。',
        )
      else if (issue.path.length > 1) problems.add(field + ' 仅接受枚举中的来源名称。')
      else
        problems.add(
          field + ' 需' + (field === 'sources' ? '非空' : '') + '数组，最多 ' + maxSources + ' 项。',
        )
    } else if (typeof field === 'string' && Object.hasOwn(taskInput.shape, field)) {
      const format: Record<string, string> = {
        date: 'YYYY-MM-DD',
        days: '1–7 的整数',
        examDays: '1–7 的整数',
        newsPages: '1–5 的整数',
        semester: '如 2026-2027-1',
      }
      problems.add('请核对字段 ' + field + (format[field] ? '，' + format[field] : '') + '。')
    } else problems.add('请核对 task 参数。')
  }
  return problems
}

export function compileTask(input: unknown, asNewsList = false) {
  const raw = (input ?? {}) as Record<string, unknown>
  const parsed = taskInput.safeParse(input)
  const problems = schemaProblems(raw, parsed.error?.issues ?? [])
  // Use only recognized sources for further diagnostics, never for partial execution.
  const names = (list: unknown) =>
    Array.isArray(list) ? list.filter((s): s is TaskSource => source.options.includes(s)) : []
  const selection = parsed.success
    ? parsed.data
    : { sources: names(raw.sources), exclude: names(raw.exclude) }
  const excluded = [...new Set(selection.exclude)]
  const requested = [...new Set(selection.sources)].filter((name) => !excluded.includes(name))
  const has = (...names: TaskSource[]) => names.some((name) => requested.includes(name))
  const selectedWindow = requested.filter((name) => windowSources.some((s) => name === s))
  const weekly = selectedWindow.length > 0
  const articles = has('清华新闻', '学堂公告')
  if (parsed.success && !requested.length) problems.add('排除后没有来源，请先询问要查哪些事项。')
  if (requested.length) {
    if (raw.examDays !== undefined && (!has('考试安排') || !raw.date || raw.semester))
      problems.add('examDays 仅用于考试安排，须传 date 且不传 semester。')
    if (raw.date && !weekly && !has('考试安排'))
      problems.add('date 仅限' + windowLabel + '和考试安排。其他记录不能按此日期筛选。')
    if (raw.days && !weekly) problems.add('days 仅限' + windowLabel + '。考试范围用 date 和 examDays，其他记录不支持天数。')
    if (raw.semester && !has('学期计划', '考试安排')) problems.add('semester 只限定学期计划和考试安排。')
    if (raw.semester && raw.date && has('考试安排')) problems.add('查考试安排时，date 与 semester 二选一。')
    if (raw.filter && !has('学堂待交', '学堂公告', '课件')) problems.add('filter 仅用于网络学堂课名。')
    if (has('学堂公告', '课件') && !raw.filter)
      problems.add('公告或课件需 filter 填完整课名。仅本人明确要求时填“全部课程”。')
    if (raw.newsPages && !has('清华新闻')) problems.add('newsPages 仅用于清华新闻。')
    if (raw.keyword && !articles) problems.add('keyword 仅匹配清华新闻和学堂公告标题。')
    if (raw.depth === 'body' && !(articles && raw.keyword))
      problems.add('正文需选清华新闻或学堂公告，并用 keyword 限定标题。')
  }
  if (!parsed.success || problems.size) throw new InputError([...problems].join(''))
  const q = parsed.data
  const from = q.date ?? beijing()
  const range = weekly ? { from, to: shiftDate(from, (q.days ?? 7) - 1) } : undefined
  checkInput(!range || day.safeParse(range.to).success, '日期范围超出支持的年份。')
  const examDate = has('考试安排') ? q.date : undefined
  const examThrough = examDate ? shiftDate(examDate, (q.examDays ?? 1) - 1) : undefined
  checkInput(!examThrough || day.safeParse(examThrough).success, '考试范围超出支持的年份。')
  return {
    requested,
    excluded,
    asNewsList,
    range,
    windowSources: weekly ? selectedWindow : undefined,
    examDate,
    examCoverage: examDate && examThrough ? { from: examDate, to: examThrough } : undefined,
    semester: q.semester,
    depth: q.depth ?? 'list',
    keyword: q.keyword,
    filter: q.filter,
    newsPages: has('清华新闻') ? (q.newsPages ?? 1) : undefined,
  }
}
export type TaskPlan = ReturnType<typeof compileTask>
