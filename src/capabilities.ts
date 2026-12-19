import { taskRoutes } from './task-input.ts'
import { checkInput, InputError } from './input.ts'
import {
  datedRecords,
  entryNames,
  publicViews,
  recordAliases,
  recordGroups,
  recordNames,
  requiresCourse,
  type RecordName,
} from './record-types.ts'
import { titles } from './shared.ts'

// Only exact names in this map can select a reader. Search words below are
// discovery hints, not aliases granting access to a student's records.
const exact = new Map<string, RecordName>()
for (const name of recordNames) {
  exact.set(name, name)
  if (entryNames[name]) exact.set(entryNames[name], name)
}
for (const [alias, name] of Object.entries(recordAliases)) exact.set(alias, name)

const discoveryWords: Partial<Record<RecordName, string>> = {
  当前借阅: '借书 还书 什么时候还 哪天得还 借着的书 图书到期',
  预约到书: '预约的书 到馆 到书',
  文素讲座: '文化素质报告 听过几场 文化素质讲座',
  文素论文: '文化素质论文',
  文素学分: '文化素质学分',
  网上报修: '报修进度 水管维修 宿舍维修 维修工单 水管坏了',
  亲友来访人员报备: '爸妈来学校 父母来访 亲友入校 家人进校',
  交费信息: '欠费 学费 缴费情况 欠学校',
  未完成课组: '毕业还差 还差哪些课组 学分缺口',
  学分进度: '毕业还差 毕业要求 培养方案完成情况',
}

export const recordRegistry = new Map(
  recordNames.map(
    (name) =>
      [
        name,
        {
          course: requiresCourse(name),
          filter: name === '馆藏检索',
          date: datedRecords.includes(name),
          semester: name === '考试安排' || name === '学期计划',
          sync: Object.hasOwn(publicViews, name),
          approval: name.endsWith('汇款认领'),
        },
      ] as const,
  ),
)

export function resolveRecord(keyword: string): RecordName {
  checkInput(
    keyword !== '汇款认领',
    '同名事项请选择「科研·汇款认领」或「财务·汇款认领」。只看入口用 services。',
  )
  const name = exact.get(keyword)
  if (!name) {
    const candidates = suggestedRecords(keyword).slice(0, 3)
    throw new InputError(
      '未识别查询项目，请用 services 加 scope=directory 和 keyword 找查询词。' +
        (candidates.length ? '可能相关的目录项有' + candidates.join('、') + '。含混先问，勿逐个读取。' : ''),
    )
  }
  return name
}

// The same pairs drive discovery and the model-facing topic description.
export const campusSources = {
  agenda: '七日课表和待交',
  calendar: '校历',
  courses: '网络学堂课程',
  homework: '学堂作业',
  notices: '学堂公告',
  files: '课件',
  rain: '雨课堂',
  oj: 'OJ',
  card: '校园卡',
  electricity: '宿舍电费',
  network: '校园网',
  news: '校内资讯',
  buildings: '教学楼',
  classrooms: '空教室',
  plan: '自习运动日程',
  services: '办事目录',
  records: '查询事项',
} as const
export const frequentRecords = (
  [
    '学分进度',
    '未完成课组',
    '考试安排',
    '全部成绩',
    '体测成绩',
    '当前借阅',
    '预约到书',
    '文素讲座',
    '网上报修',
    '亲友来访人员报备',
    '交费信息',
    '学费发票',
  ] satisfies RecordName[]
).join('、')
export const lifeTopics = (['card', 'electricity', 'network', 'news'] as const)
  .map((topic) => topic + campusSources[topic])
  .join('，')

type Card = { route: string; terms: string[]; record?: RecordName }
const cards: Card[] = []
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
function add(route: string, words: string, record?: RecordName) {
  const labels = words + ' ' + (taskRoutes.get(route) ?? '')
  cards.push({ route, record, terms: [...new Set(labels.split(/\s+/).filter(Boolean).map(normalize))] })
}
for (const [group, names] of Object.entries(recordGroups)) {
  for (const name of names) {
    const labels = [...exact].filter(([, target]) => target === name).map(([alias]) => alias)
    add('records/' + name, [...labels, group.replace('INFO · ', ''), discoveryWords[name]].join(' '), name)
  }
}
const topicHints: Partial<Record<keyof typeof campusSources, string>> = {
  agenda: '课表 近期作业 截止 待交 DDL',
  news: '清华新闻 校园通知 活动信息',
  card: '余额 饭卡 一卡通',
  electricity: '电量 寝室 宿舍的电 剩多少度',
  classrooms: '空闲教室 教室 自习室',
  plan: '自习打球 日程安排',
}
for (const [topic, label] of Object.entries(campusSources))
  add('campus/' + topic, label + ' ' + (topicHints[topic as keyof typeof campusSources] ?? ''))
for (const [area, label] of Object.entries(titles)) {
  const terms = {
    course: '找课 搜课',
    sport: '打球 乒乓球 羽毛球 场地',
    seat: '北馆 西馆 余座 座位 看书',
    space: '小房间 讨论室 研讨间',
    room: '学生活动室',
  }[area]
  add('search/' + area + '/search', label + ' ' + terms)
  add('search/' + area + '/mine', label + ' ' + (area === 'course' ? '已选课' : '我的预约 预约记录'))
}
add('search/course/ratings', '课程评分 课程评价 教评 口碑 往届同学 社区评分')
add('search/course/timetable', '常规周课表 周课表')
add('search/sport/catalog', '体育场馆目录')
add('search/sport/lotteries', '体育抽签')
add('search/room/drafts', '活动室草稿')

function matches(keyword: string) {
  const q = normalize(keyword)
  return cards
    .map((card) => {
      let score = card.record === keyword ? 10000 : 0
      for (const term of card.terms) {
        if (q === term) score += 100
        else if (term.length >= 2 && q.includes(term)) score += term.length * 2
        else if (term.includes(q)) score += 1
      }
      return { card, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
}
export function suggestedRecords(keyword: string) {
  const target = exact.get(keyword)
  if (target) return [target]
  return matches(keyword)
    .flatMap(({ card }) => (card.record ? [card.record] : []))
    .slice(0, 8)
}
export function discover(keyword: string, page = 1) {
  const ranked = matches(keyword)
  const offset = (page - 1) * 10
  checkInput(!offset || offset < ranked.length, '目录页码超出范围，请从第 1 页查询。')
  const candidates = ranked.slice(offset, offset + 10).map(({ card }) => {
    const target = { route: card.route, taskSource: taskRoutes.get(card.route) }
    if (!card.record) return target
    const spec = recordRegistry.get(card.record)!
    return {
      ...target,
      required: spec.course ? 'courseId' : spec.filter ? 'filter' : undefined,
      date: spec.date || undefined,
      semester: spec.semester || undefined,
      approval: spec.approval || undefined,
    }
  })
  return {
    scope: 'directory',
    candidates,
    total: ranked.length,
    page,
    nextPage: offset + 10 < ranked.length ? page + 1 : undefined,
    hint: '仅目录，未读记录。taskSource 可放入 task 的 sources。records/事项用topic=records加keyword，campus/主题用topic，search/领域/动作用one_thu_search。只看入口到此停止；含混先问，禁止遍历候选。',
  }
}
