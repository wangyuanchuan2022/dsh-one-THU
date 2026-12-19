import { z } from 'zod'
import { shiftDate } from './academic-calendar.ts'
import { checkInput, day, semester } from './input.ts'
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
export const taskFields = {
  sources: z.array(source).min(1).max(12).optional().describe('仅task，预约查本人，作业查待交和待核对'),
  exclude: z.array(z.string().max(32)).max(12).optional().describe('task排除优先'),
  days: z.int().min(1).max(7).optional().describe('课表待交1–7天，默认7'),
  depth: z.enum(['list', 'body']).optional().describe('正文加标题keyword'),
  newsPages: z.int().min(1).max(5).optional().describe('新闻前1–5页，默认1'),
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
  exclude: z.array(source).max(12).optional(),
  days: taskFields.days,
  date: day.optional(),
  semester: semester.optional(),
  depth: taskFields.depth,
  newsPages: taskFields.newsPages,
  keyword: z.string().trim().min(1).max(64).optional(),
  filter: z.string().trim().min(1).max(80).optional(),
})
export type TaskInput = z.infer<typeof taskInput>
export function compileTask(q: TaskInput) {
  const excluded = [...new Set(q.exclude)]
  const requested = [...new Set(q.sources)].filter((name) => !excluded.includes(name))
  checkInput(requested.length, '排除后没有来源，请先询问要查哪些事项。')
  const has = (...names: TaskSource[]) => names.some((name) => requested.includes(name))
  const weekly = has('课表', '学堂待交', '雨课堂', 'OJ')
  const articles = has('清华新闻', '学堂公告')
  checkInput(!q.date || weekly || has('考试安排'), 'date 只用于课表、待交和当日考试。')
  checkInput(!q.semester || has('学期计划', '考试安排'), 'semester 只限定学期计划和考试安排。')
  checkInput(!(q.semester && q.date && has('考试安排')), '查考试安排时，date 与 semester 二选一。')
  checkInput(!q.days || weekly, 'days 只用于课表和待交。')
  checkInput(!q.filter || has('学堂待交', '学堂公告', '课件'), 'filter 仅用于网络学堂课名。')
  checkInput(
    !has('学堂公告', '课件') || q.filter,
    '查公告或课件需 filter 填完整课名。仅明确要求所有课程时填“全部课程”。',
  )
  checkInput(!q.newsPages || has('清华新闻'), 'newsPages 仅用于清华新闻。')
  checkInput(!q.keyword || articles, 'keyword 仅匹配清华新闻和学堂公告标题。')
  checkInput(
    q.depth !== 'body' || (articles && q.keyword),
    '正文需选清华新闻或学堂公告，并用 keyword 限定标题。',
  )
  const from = q.date ?? beijing()
  const range = weekly ? { from, to: shiftDate(from, (q.days ?? 7) - 1) } : undefined
  checkInput(!range || day.safeParse(range.to).success, '日期范围超出支持的年份。')
  return {
    requested,
    excluded,
    range,
    examDate: has('考试安排') ? q.date : undefined,
    semester: q.semester,
    depth: q.depth ?? 'list',
    keyword: q.keyword,
    filter: q.filter,
    newsPages: has('清华新闻') ? (q.newsPages ?? 1) : undefined,
  }
}
export type TaskPlan = ReturnType<typeof compileTask>
