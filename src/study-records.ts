import { readInOrder } from './read-queue.ts'
import { load } from 'cheerio/slim'
import { check, recordsSchema, clockSchema, day } from './input.ts'
import { assignmentList, pageRows, schoolReader, formatSchoolTime } from './school.ts'
import { publishedTerms, schoolWeek, shiftDate } from './academic-calendar.ts'
import { beijing } from './shared.ts'
import type { Portal } from './portal.ts'
import type { Sheet } from './record-types.ts'

function plain(value: unknown) {
  if (typeof value === 'number') return String(value)
  if (typeof value !== 'string') return ''
  const $ = load(value)
  $('script,style,textarea,input,form,iframe,object').remove()
  $('br,p,li').after(' ')
  return $.root().text().replace(/\s+/g, ' ').trim()
}
export async function exams(
  portal: Portal,
  signal: AbortSignal,
  date?: string,
  semester?: string,
  examThrough?: string,
): Promise<Sheet> {
  const term = semester ? publishedTerms.find((t) => t.semester === semester) : schoolWeek(beijing()).term
  const first = date ?? term?.first,
    last = examThrough ?? date ?? term?.last
  check(first && last, '没有已核对的学期边界，请用 date 查询考试日期。')
  check(
    !examThrough ||
      (date && !semester && day.safeParse(last).success && last >= date &&
        Date.parse(last) - Date.parse(date) <= 6 * 86_400_000),
    '考试范围须从指定日期起连续 1–7 天。',
  )
  const windows: string[][] = []
  const read = schoolReader(portal)
  // Long ranges can return a JSP timeout instead of the requested JSONP.
  for (let start = first; start <= last; start = shiftDate(start, 42)) {
    signal.throwIfAborted()
    const through = date ? last : shiftDate(start, 41)
    if (through >= last) {
      windows.push([start, last])
      break
    }
    windows.push([start, through])
  }
  const load = async (window: string[]) => {
    const chunk: ReturnType<typeof import('./school.ts').schoolSchedule> = await read('schedule', window, signal)
    check(
      chunk.every((r) => r.courseName && day.safeParse(r.date).success),
      '校方日历字段不完整，无法确认考试。',
    )
    // A bounded request can return a wider calendar. Validate before narrowing the response.
    return chunk.filter((row) => {
      if (row.category.trim() !== '考试' || (date && (row.date < first || row.date > last))) return false
      check(row.date >= first && row.date <= last, '教务返回了未知的考试日期，请核对。')
      return true
    })
  }
  // Establish the academic session before issuing more than one read.
  const items = await load(windows[0])
  for (const chunk of await readInOrder(windows.slice(1), signal, load)) items.push(...chunk)
  const time = (raw: string) => {
    return clockSchema.safeParse(raw).success ? raw : ''
  }
  const rows = items
    .map((r) => [r.date, r.courseName, time(r.startTime), time(r.endTime), plain(r.location)])
    .sort((a, b) => (a[0] + a[2]).localeCompare(b[0] + b[2]))
  const distinct = Array.from(new Map(rows.map((row) => [JSON.stringify(row), row])).values())
  const overlaps = distinct.map(([date, , start, end], i) =>
    distinct.some(
      ([day, , from, to], j) =>
        i !== j && date === day && start && end && from && to && start < to && from < end,
    ),
  )
  return {
    source: '教务日历 · ' + first + (first === last ? '' : ' 至 ' + last),
    columns: ['日期', '考试', '开始', '结束', '地点', '时间冲突提示'],
    rows: distinct.map((r, i) => [...r, overlaps[i] ? '与其他考试重叠' : '']),
    note: '只列校方日历明确标为考试的条目。空白或无记录不能排除另行安排，考场与临时调整以通知为准。',
  }
}
export function countdown(response: unknown): Sheet {
  const rows = pageRows(response)
    .map((item) => {
      const title = plain(item.djsbt ?? item.bt)
      check(title, '门户倒计时返回格式已变。')
      return [title, formatSchoolTime(item.djskssj), formatSchoolTime(item.djsjzsj)]
    })
    .sort((a, b) => (a[2] || '~').localeCompare(b[2] || '~'))
  return {
    source: 'INFO · 倒计时提醒',
    columns: ['事项', '开始', '截止'],
    rows,
    note: '北京时间。校级提醒不等同于个人待办。',
  }
}
export async function homework(
  portal: Portal,
  course: string,
  signal: AbortSignal,
  filter?: string,
): Promise<Sheet> {
  const { items, complete } = await assignmentList(portal, course, signal)
  const matching = items.filter(
    ({ item }) => !filter || plain(item.bt).toLowerCase().includes(filter.toLowerCase()),
  )
  const rows = matching.map(({ item, state }) => [
    plain(item.bt),
    state === 'Wj' ? '未交' : state === 'Ypg' ? '已批改' : '已交待批',
    formatSchoolTime(item.jzsjStr || item.jzsj),
    formatSchoolTime(item.scsjStr || item.scsj),
    formatSchoolTime(item.pysjStr || item.pysj),
    item.sfbj === '是' ? formatSchoolTime(item.bjjzsjStr || item.bjjzsj) || '允许补交' : '',
  ])
  const columns = ['作业', '状态', '截止', '提交时间', '批改时间', '补交截止']
  let note = (complete ? '已核对各状态列表总数。' : '按网络学堂列表状态，未保证完整。') + '用 filter 指定唯一标题可读说明。'
  if (filter && matching.length === 1) {
    const id = String(matching[0].item.zyid ?? '')
    check(/^[\w.-]{1,100}$/.test(id), '无法确认该条作业标识。')
    const detail = await portal.json('learn', '/b/wlxt/kczy/zy/student/detail', signal, {
      csrf: true,
      form: { id },
    })
    const body = detail?.msg ?? detail?.message
    check(
      typeof body === 'string' && detail?.success !== false && detail?.result !== 'error',
      '网络学堂未返回作业说明。',
    )
    const $ = load(body)
    const files = $('a[href*="wjid"]')
      .toArray()
      .map((a) => $(a).text().trim())
      .filter(Boolean)
    columns.push('作业说明', '说明中的附件')
    rows[0].push(plain(body), files.join('、'))
    note = '仅作业说明及其中标注的附件名，未读取答案、评语或文件内容。'
  }
  return {
    source: '网络学堂 · 作业详情', columns, rows, note, rowIds: matching.map((item) => item.id),
    incompleteSources: complete ? undefined : ['网络学堂'],
  }
}
export async function discussions(portal: Portal, course: string, signal: AbortSignal): Promise<Sheet> {
  const list = async (path: string, form: Record<string, string>) => {
    const value = await portal.json('learn', '/b/wlxt/bbs/' + path, signal, { csrf: true, form })
    return pageRows(typeof value === 'string' ? JSON.parse(value) : value)
  }
  const boards = await list('bbs_bqb/student/bqListByWlkcid', { wlkcid: course })
  const rows: string[][] = []
  for (const board of boards.slice(0, 6)) {
    const boardId = String(board.bqid ?? board.id ?? '')
    check(/^[\w.-]{1,100}$/.test(boardId), '未识别讨论板块。')
    const params = {
      sEcho: 1,
      iColumns: 7,
      sColumns: ',,,,,,',
      iDisplayStart: 0,
      iDisplayLength: '30',
      iSortingCols: 0,
      wlkcid: course,
      bqid: boardId,
    }
    const criteria: { name: string; value: unknown }[] = Object.entries(params).map(([name, value]) => ({
      name,
      value,
    }))
    ;['function', 'bt', 'fbrxm', 'fbsj', 'hfcs', 'zhhfsj', 'function'].forEach((field, index) => {
      criteria.push(
        { name: 'mDataProp_' + index, value: field },
        { name: 'bSortable_' + index, value: index !== 0 },
      )
    })
    const topics = await list('bbs_tltb/student/ybtlPageList', { aoData: JSON.stringify(criteria) })
    for (const topic of topics) {
      const title = plain(topic.bt)
      check(title, '未识别讨论区条目。')
      rows.push([
        plain(board.bqmc ?? board.bqtitle ?? board.title ?? board.mc),
        title,
        formatSchoolTime(topic.fbsj),
        plain(topic.hfcs ?? topic.hfcsnum ?? topic.hfcsl),
      ])
    }
  }
  return {
    source: '网络学堂 · 课程讨论',
    columns: ['板块', '题目', '发布时间', '回复数'],
    rows,
    note: '前六个板块每个最多首 30 条，未打开回复或学生提交内容。',
  }
}
export function fitness(html: string): Sheet {
  const data = JSON.parse(
    html
      .trim()
      .replace(/^\(([\s\S]*)\);?$/, '$1')
      .replaceAll("'", '"'),
  )
  const [item] = recordsSchema.parse([data])
  const fields = { 总分: 'zf', 标准分: 'bzf', 附加分: 'fjf', 长跑附加分: 'cpfjf', 体育课成绩: 'tykcj' }
  const rows = Object.entries(fields).flatMap(([label, key]) => {
    const value = String(item[key] ?? '').trim()
    return /^\d{1,3}(\.\d+)?$/.test(value) ? [[label, value]] : []
  })
  check(rows.length && String(item.success) !== 'false', '体测未返回可核对的总分或分项。')
  return {
    source: '教务 · 体测成绩',
    columns: ['项目', '校方分值'],
    rows,
    note: '不展示身体测量数据，不推断达标或长跑次数。',
  }
}
export function dormSpace(html: string, mine: boolean): Sheet {
  const $ = load(html)
  let rows: string[][]
  if (mine) {
    const table = $('table')
      .filter((_, t) => /公共空间\s*预约时间\s*状态/.test($(t).text()))
      .last()
    rows = table
      .find('tr')
      .toArray()
      .map((r) =>
        $(r)
          .children('td')
          .slice(0, 3)
          .toArray()
          .map((c) => $(c).text().trim()),
      )
      .filter((row) => row.length === 3 && /\d{4}[-年/]/.test(row[1]))
  } else {
    const selector = (n: number) =>
      $('[id$="RadioButtonList' + n + '"] input:checked')
        .next('label')
        .text()
        .trim()
    const selection = [selector(1), selector(2)].filter(Boolean).join(' ') || $('[id$=lblinfo]').text().trim()
    rows = $('[id*=Repeater1][id*=lbltime]')
      .toArray()
      .map((el) => {
        const row = $(el).closest('tr')
        return [
          selection,
          row.find('[id*=lbld_date]').text().trim(),
          $(el).text().trim(),
          row.find('[id*=lblstate]').text().trim(),
        ]
      })
      .filter((r) => r.every(Boolean))
  }
  check(rows.length, '未读到宿舍空间列表。若学校要求阅读协议，请本人确认后再查。')
  return {
    source: '学生社区 · 宿舍公共空间',
    columns: mine ? ['公共空间', '预约时间', '状态'] : ['校方当前选择', '日期', '时段', '状态'],
    rows,
    note: mine
      ? '仅列学校当前显示的记录。'
      : '只查校方默认选中的房间与日期，不代表其他空间。未接受协议或预约。',
  }
}
