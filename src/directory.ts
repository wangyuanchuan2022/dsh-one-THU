import { infoLookup, infoNames, infoTarget } from './info-catalog.ts'

// Only service labels and public landing pages belong here. Never cache a user's
// menu, links from INFO, application identifiers or login redirects.
export type Service = { category: string; name: string }
export function groupServices(list: Service[]) {
  const groups = new Map<string, Service[]>()
  for (const item of list) {
    if (!groups.has(item.category)) groups.set(item.category, [])
    groups.get(item.category)!.push(item)
  }
  return groups
}
// Copying a dynamic link can expose only the official menu and a text
// fragment. A regular click invokes the actual menu in the dedicated session.
export const serviceHref = (entry: Service) =>
  schoolAddress(entry) ??
  'https://info.tsinghua.edu.cn/f/info/portal_fg/student/yyfwxxindex#:~:text=' +
    encodeURIComponent(entry.name)

const common: Record<string, string[]> = {
  学习: [
    '考试安排',
    '全部成绩',
    '培养方案完成情况',
    '体测成绩查询',
    '阳光长跑成绩查询',
    '培养方案及计划',
    '教学计划完成情况',
    '课程替代',
    '缓考申请',
    '转专业申请',
    '免试推研',
    '二学位辅修申请',
    '毕业及学位申请（主修专业）',
    '申请辅修学位',
    '开放交流时间',
    '定向生办理在读证明申请',
    '定向生办理成绩单、排名证明申请',
    'SRT',
    '文化素质课已听讲座',
    '文化素质课申请查询',
    '文化素质课论文查询',
    '奖励资助申请',
    '国际本科生奖学金',
    '境外短期研修信息',
    '公派境外修读课程认定',
    '本科生申请休学',
    '教学楼研讨间预约',
    '学习发展中心小班辅导预约',
    '学习发展中心咨询预约与反馈',
    '学习发展中心工作坊预约',
    '胜因院22号预约',
    '算力平台',
    '体质测试',
    '学生申诉申请材料提交',
    '教室状况查看',
    '课表',
    '开课信息',
    '本科生选课',
    '网络学堂',
  ],
  校园生活: ['网上挂号', '餐饮服务', '网上报修', '住宿服务', '体育场馆预约'],
  财务: ['交费信息', '助学金查询', '收费标准', '电子发票(票据)下载'],
  公共服务: [
    '亲友来访人员报备',
    '临时来访报备',
    '网络账号管理',
    '校园卡综合服务',
    '研读间/研讨间预约',
    '马杯体育竞赛系统',
    '会议室预定',
  ],
  在线服务: ['国内学生住宿申请及调整'],
  就业离校: ['就业信息(招聘信息)', '就业手续办理', '离校办理'],
  外事: ['学生海外学习短期项目申请'],
  实验设备: ['实验室安全管理', '仪器共享服务平台'],
  人事: ['查询档案去向'],
}
const publicSites = new Map([
  ['清华大学图书馆', 'https://lib.tsinghua.edu.cn/'],
  ['用户电子身份服务', 'https://id.tsinghua.edu.cn/'],
  ['MAIC 自适应课堂', 'https://www.maic.tsinghua.edu.cn/login'],
  ['公共资源预约管理平台', 'https://qzsyyyxt.tsinghua.edu.cn/mobile/'],
])
const direct = new Map([
  ['清华云盘', 'https://cloud.tsinghua.edu.cn/'],
  ['调查问卷系统', 'https://wenjuan.tsinghua.edu.cn/'],
  ['借书权限开通', 'https://tempcard.lib.tsinghua.edu.cn/dispatcher?classid=perApply'],
  ['信息化用户服务', 'https://its.tsinghua.edu.cn/'],
  ['代码托管服务', 'https://git.tsinghua.edu.cn/'],
])
export function schoolAddress({ category, name }: Service) {
  return category === '校方网站'
    ? publicSites.get(name)
    : category === '公共服务'
      ? direct.get(name)
      : undefined
}
const aliases = new Map([
  ['清华大学图书馆', '水木搜索 我的图书馆 续借 借阅 借书 馆藏 图书到期 还书 预约图书'],
  ['用户电子身份服务', '清华ID 统一身份认证 账号 密码 MFA 双因素认证'],
  ['考试安排', '期末考试 考场 座次 考试时间 考试日程'],
  ['全部成绩', '查分 绩点 GPA 成绩查询 电子成绩单'],
  ['培养方案完成情况', '毕业要求 毕业进度 学分缺口 剩余学分 还差多少学分'],
  ['学生课程学习反馈', '评教 教学评价 课程评价 填写教评'],
  ['阳光长跑成绩查询', '跑步 校园跑 锻炼'],
  ['文化素质课已听讲座', '文素讲座 听讲座记录'],
  ['网上挂号', '校医院 看病 门诊 医院预约'],
  ['网上报修', '宿舍维修 后勤 宿舍报修 水电维修'],
  ['餐饮服务', '食堂 吃饭'],
  ['亲友来访人员报备', '访客预约 家人进校 亲友入校'],
  ['交费信息', '缴费记录 学费查询 住宿费查询'],
  ['网上交费', '交学费 缴费'],
  ['国内学生住宿申请及调整', '调宿 换宿舍 宿舍申请'],
  ['奖励资助申请', '奖学金 助学金 申请资助'],
  ['在线服务系统', 'THOS 一站式 网上办事大厅 审批'],
  ['电子资源校外访问', '数据库 校外访问 文献 论文'],
  ['代码托管服务', 'git gitlab'],
  ['在线协作LaTeX编辑', 'overleaf'],
  ['软件资源', '正版软件 office'],
  ['清华邮箱', '邮件 email mail'],
  ['清华云盘', '网盘 cloud'],
  ['就业信息(招聘信息)', '找工作 实习 招聘会'],
  ['教学楼研讨间预约', '教室 讨论室'],
  ['研读间/研讨间预约', '图书馆研讨间 讨论室'],
  ['SRT', '科研训练'],
  ['算力平台', 'GPU 计算资源'],
])
const native = new Map([
  ['课表', '学习日程 → 七日日程'],
  ['开课信息', '本科选课 → 查课'],
  ['本科生选课', '本科选课'],
  ['网络学堂', '学习日程 → 网络学堂'],
  ['教室状况查看', '校园生活 → 空教室'],
  ['体育场馆预约', '体育场馆'],
  ['研读间/研讨间预约', '研讨间'],
  ['校园卡综合服务', '校园生活 → 校园卡（余额）'],
  ['网络账号管理', '校园生活 → 校园网（查询）'],
])
export const nativePath = (entry: Service) => native.get(entry.name)
const commonEntries = Object.entries(common).flatMap(([category, names]) =>
  names.map((name) => ({ category, name })),
)
export function recordKey(entry: Service) {
  return (
    infoLookup(entry) ??
    (!nativePath(entry) &&
    Object.hasOwn(common, entry.category) &&
    common[entry.category].includes(entry.name)
      ? entry.name
      : undefined)
  )
}
commonEntries.push(...infoNames.map(infoTarget))
const supplements = Array.from(publicSites.keys(), (name) => ({ category: '校方网站', name }))
export function serviceList(live?: Service[]) {
  return [...(live ?? commonEntries), ...supplements]
}
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '')
export function findServices(list: Service[], keyword = '', category = '') {
  if (!category && list.some((s) => s.category === keyword)) return list.filter((s) => s.category === keyword)
  const words = keyword.trim().split(/\s+/).map(normalize)
  return list
    .filter((entry) => {
      if (category && entry.category !== category) return false
      const address = schoolAddress(entry)
      const terms = normalize(
        [entry.name, entry.category, aliases.get(entry.name), address && new URL(address).hostname].join(' '),
      )
      return words.every((word) => terms.includes(word))
    })
    .sort((a, b) => Number(b.name === keyword) - Number(a.name === keyword))
}
