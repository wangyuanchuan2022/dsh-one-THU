import type { Coverage } from './shared.ts'
import { infoGroups, infoNames, isInfoName, type InfoName } from './info-catalog.ts'
// Public vocabulary shared by the sidebar and chat. No per-user results in UI storage.
export const coreGroups = {
  培养方案: [
    '学分进度',
    '未完成课组',
    '方案课程',
    '个人培养方案',
    '学期计划',
    '教学计划完成情况',
    '课程替代',
  ],
  考试与成绩: ['考试安排', '全部成绩', '缓考申请', '开放交流时间'],
  学习与待办: ['倒计时', '门户待办', '作业详情', '课程讨论', '文素讲座', '文素学分', '文素论文'],
  图书与空间: [
    '馆藏检索',
    '当前借阅',
    '预约到书',
    '宿舍公共空间',
    '我的空间预约',
    '教学楼研讨间预约',
    '胜因院22号预约',
    '会议室预定',
    '小班辅导',
    '工作坊',
    '咨询预约',
  ],
  体育: ['体测成绩', '阳光长跑', '体质测试', '马杯体育竞赛系统'],
  财务与资助: ['交费信息', '学费发票', '助学金查询', '收费标准', '奖励资助申请', '国际本科生奖学金'],
  生活服务: ['亲友来访人员报备', '临时来访报备', '网上报修', '住宿服务', '调宿申请', '餐饮服务', '门诊排班'],
  学籍与申请: [
    '转专业申请',
    '免试推研',
    '二学位辅修申请',
    '申请辅修学位',
    '毕业及学位申请',
    '本科生申请休学',
    '学生申诉',
    '在读证明进度',
    '成绩单申请进度',
    '公派境外修读课程认定',
  ],
  科研与交流: ['SRT', '算力平台', '实验室安全管理', '仪器共享服务平台', '境外短期研修信息', '海外项目'],
  就业与离校: ['招聘信息', '就业手续办理', '离校办理', '查询档案去向'],
} as const
export const recordGroups = { ...coreGroups, ...infoGroups }
export const recordNames = [...Object.values(coreGroups).flat(), ...infoNames]
export type RecordName = (typeof recordNames)[number]
const specializedReaders = [
  '学分进度',
  '未完成课组',
  '方案课程',
  '个人培养方案',
  '学期计划',
  '考试安排',
  '全部成绩',
  '倒计时',
  '作业详情',
  '课程讨论',
  '体测成绩',
  '宿舍公共空间',
  '我的空间预约',
  '馆藏检索',
  '学费发票',
  '招聘信息',
  '当前借阅',
  '文素讲座',
  '门户待办',
  'SRT',
] as const
export type ServiceName = Exclude<RecordName, InfoName | (typeof specializedReaders)[number]>
const specialized = new Set<RecordName>(specializedReaders)
export const usesServicePage = (name: RecordName): name is ServiceName =>
  !specialized.has(name) && !isInfoName(name)
// These queries have a separate anonymous source. Never mix it with the user's signed-in records.
export const publicViews: Partial<Record<ServiceName, string>> = {
  餐饮服务: '食堂及楼层的常规营业时段，不含临时调整。可输入时间（如 12:15），也可加餐厅名。',
  门诊排班: '校医院公开专家门诊时间及地点，不能据此确定实时号源。',
  小班辅导: '学习发展中心公布的蹭课课表，含日期、科目和地点。参加前请核对旁听要求。',
  工作坊: '学习发展中心公开主题目录，不代表还有预约名额。',
  仪器共享服务平台: '仅筛选校方公开首页当前分类的仪器名称和地点，不含全校其他分类或可约机时。',
}
const slotDates = [
  '预约日期',
  '日期',
  '开始时间',
  '预约时间',
  '时段',
  '时间',
  '预约时段',
  '时间段',
  '空闲时段',
  '可约时间',
]
const visitDates = ['访问日期', '来访日期', '预约日期', '来访时间', '入校时间', '到访时间', '来校日期']
// Ordered by meaning. In particular, a visit date is never its application date.
export const dateColumns: Partial<Record<ServiceName, readonly string[]>> = {
  教学楼研讨间预约: slotDates,
  胜因院22号预约: slotDates,
  会议室预定: slotDates,
  小班辅导: ['开始', '辅导时间', ...slotDates],
  咨询预约: ['咨询时间', ...slotDates],
  阳光长跑: ['跑步日期', '跑步时间', '打卡时间', '日期', '时间'],
  体质测试: ['测试日期', '测试时间', ...slotDates],
  马杯体育竞赛系统: ['比赛日期', '比赛时间', '赛事时间', '竞赛时间'],
  亲友来访人员报备: visitDates,
  临时来访报备: visitDates,
  网上报修: ['报修日期', '报修时间'],
}
export const datedRecords = ['考试安排', ...Object.keys(dateColumns)]
export type Sheet = Coverage & {
  countsOnly?: boolean
  rowIds?: string[]
  source: string
  columns: string[]
  rows: string[][]
  note: string
  summary?: Record<string, string | number>
  summaryUnits?: Record<string, string>
}
export type RecordPage = Sheet & {
  rowCount?: number
  completedGroupNames?: string[]
  quality?: ReturnType<typeof import('./facts.ts').quality>
  events?: ReturnType<typeof import('./facts.ts').eventFacts>[]
  name: RecordName
  page: number
  pages?: number
  next?: number
  matches: number
  observedAt: string
}
export type RecordRequest = {
  topic: 'records'
  keyword: string
  filter?: string
  page?: number
  semester?: string
  courseId?: string
  date?: string
  sync?: boolean
  refresh?: boolean
}
export const requiresCourse = (name: string) => name === '作业详情' || name === '课程讨论'
export const recordAliases: Record<string, RecordName> = {
  培养方案: '学分进度',
  培养方案完成情况: '学分进度',
  毕业进度: '学分进度',
  学分缺口: '未完成课组',
  课组完成情况: '学分进度',
  培养方案及计划: '个人培养方案',
  考试: '考试安排',
  成绩: '全部成绩',
  体测成绩查询: '体测成绩',
  待办: '门户待办',
  借阅: '当前借阅',
  馆藏: '馆藏检索',
  体测: '体测成绩',
  访客: '亲友来访人员报备',
  报修: '网上报修',
  学费: '交费信息',
  发票: '学费发票',
  讲座: '文素讲座',
  离校: '离校办理',
  借阅到期: '当前借阅',
  借阅到期日: '当前借阅',
  SRT项目: 'SRT',
  阳光跑步打卡: '阳光长跑',
  缴费: '交费信息',
  缴费记录: '交费信息',
  听讲座记录: '文素讲座',
}

export const entryNames: Partial<Record<RecordName, string>> = {
  文素讲座: '文化素质课已听讲座',
  文素学分: '文化素质课申请查询',
  文素论文: '文化素质课论文查询',
  小班辅导: '学习发展中心小班辅导预约',
  工作坊: '学习发展中心工作坊预约',
  咨询预约: '学习发展中心咨询预约与反馈',
  阳光长跑: '阳光长跑成绩查询',
  学费发票: '电子发票(票据)下载',
  调宿申请: '国内学生住宿申请及调整',
  门诊排班: '网上挂号',
  毕业及学位申请: '毕业及学位申请（主修专业）',
  学生申诉: '学生申诉申请材料提交',
  在读证明进度: '定向生办理在读证明申请',
  成绩单申请进度: '定向生办理成绩单、排名证明申请',
  海外项目: '学生海外学习短期项目申请',
  招聘信息: '就业信息(招聘信息)',
}
