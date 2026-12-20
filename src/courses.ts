import { load } from 'cheerio/slim'
import iconv from 'iconv-lite'
import { check, ServiceClosed, courseFormCodes, type Query, type Choice } from './input.ts'
import {
  classPeriods,
  courseCategories,
  rankName,
  type Course,
  type CourseCategory,
  type Result,
  type Op,
  type Span,
  type Row,
} from './shared.ts'
import type { Portal } from './portal.ts'

const catalog = '/xkBks.vxkBksJxjhBs.do'
const registration = '/xkBks.vxkBksXkbBs.do'
export function periods(time: string): Span[] {
  const result = new Map<number, Span>()
  for (const match of time.matchAll(/(?:^|[^0-9])([1-7])\s*[-—–]\s*([1-6])\s*[(（][^)）]*[)）]/g)) {
    const [begin, end] = classPeriods[Number(match[2]) - 1]
    result.set(+match[1] * 1440 + begin, { day: +match[1], begin, end })
  }
  for (const match of time.matchAll(
    /(?:周|星期)([一二三四五六日天])\s*(\d{1,2}):(\d{2})\s*[-至–]\s*(\d{1,2}):(\d{2})/g,
  )) {
    if (+match[3] >= 60 || +match[5] >= 60) continue
    const day = '一二三四五六日'.indexOf(match[1]) + 1 || 7
    const begin = +match[2] * 60 + +match[3],
      end = +match[4] * 60 + +match[5]
    if (begin < end && end <= 1440) result.set(day * 1440 + begin, { day, begin, end })
  }
  return [...result.values()]
}
export function encodeSchool(value: string) {
  const bytes = iconv.encode(value, 'gbk')
  check(iconv.decode(bytes, 'gbk') === value, '关键词中含教务系统无法编码的字符。')
  return Array.from(bytes, (b) => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('')
}
// Registration restrictions and departments are never evidence of category.
function category(label: string): CourseCategory | undefined {
  const value = label.replace(/\s/g, '').replace(/课程?$/, '')
  return (Object.keys(courseCategories) as CourseCategory[]).find((key) => courseCategories[key] === value)
}
function documentFor(body: string, semester: string) {
  const $ = load(body)
  const term = $('input[name=p_xnxq]').attr('value')
  check(!term || term === semester, '教务返回了其他学期，请重新核对。')
  check(
    !/电子身份服务系统|accessDenied|登录超时|尚未登录|请重新登录/.test(body),
    '教务未连接，请检查统一认证。',
  )
  return $
}
const num = (s: string) => (/^-?\d+$/.test(s) ? Number(s) : undefined)
export function courseList(html: string, semester: string, selected: boolean): Result {
  const $ = documentFor(html, semester)
  const rows: Row[] = []
  const header = $('tr.trr1')
    .first()
    .children('td,th')
    .toArray()
    .map((t) => $(t).text().replace(/\s/g, ''))
  for (const tr of $('tr.trr2').toArray()) {
    const cells = $(tr)
      .children('td')
      .toArray()
      .map((c) => $(c).text().replace(/\s+/g, ' ').trim())
    const field = (match: RegExp, fallback: number) => {
      const idx = header.findIndex((h) => match.test(h))
      return cells[idx < 0 ? fallback : idx] || ''
    }
    const input = $(tr).find('input[name=p_del_id]')
    const key = input.attr('value')?.split(';')
    if (key?.[0]) check(key[0] === semester, '课程学期不符，已停止。')
    const code = key?.[1] || field(/^(课程号|课号)$/, selected ? 3 : 1)
    const seq = key?.[2] || field(/课序/, selected ? 5 : 2)
    const name = field(/课程名|^课名$/, selected ? 4 : 3)
    check(
      /^(?=.*\d)[0-9a-zA-Z]{1,24}$/.test(code) && /^\d{1,5}$/.test(seq) && name && name !== code,
      '无法确认课程号、课序或名称，请核对教务页面。',
    )
    const time = field(/上课时间|时间地点/, selected ? 6 : 10)
    const teacher = field(/教师/, selected ? 7 : 5)
    const credits = Number.parseFloat(field(/学分/, selected ? 8 : 4)) || 0
    const flag = category(
      field(/^(?:课程属性|课程类别|选课类别|课程性质)$/, !header.length && selected ? 1 : -1),
    )
    const restriction = selected ? '' : field(/^选课文字说明$/, -1).slice(0, 140)
    const course: Course = { code, seq, name, teacher, credits, time, flag, spans: periods(time) }
    const actions: Op[] = []
    let info: string
    if (selected) {
      const rank = field(/志愿/, 2)
      const rankDigit = rank.match(/第\s*([一二三123])\s*志愿/)?.[1]
      course.rank = /优先/.test(rank)
        ? 0
        : rankDigit
          ? Number(rankDigit) || ' 一二三'.indexOf(rankDigit)
          : null
      course.locked = !key || input.is('[disabled]') || /不可退/.test(cells[0])
      if (!course.locked) actions.push('drop')
      if (course.rank) actions.push('rank')
      info = [
        flag ? courseCategories[flag] : '类别待核对',
        rankName(course.rank),
        course.locked ? '不可退选' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    } else {
      course.capacity = num(field(/本科.*容量|^容量$/, 6))
      course.remaining = num(field(/本科.*余量|^余量$/, 7))
      info = '余量 ' + (course.remaining ?? '待核对') + ' / ' + (course.capacity ?? '待核对')
      if (!flag) info += ' · 请选择类别'
      actions.push('enroll')
    }
    rows.push({
      ref: '',
      title: name,
      detail: [code + ' / ' + seq, teacher, credits + ' 学分', time, restriction].filter(Boolean).join(' · '),
      info,
      course,
      actions,
    })
  }
  if (!rows.length) {
    if (
      /(?:选课系统|选课服务|选课阶段|本轮选课|当前选课|选课时间)(?:目前|当前|暂时)?(?:尚未开放|未开放|已关闭|已结束|尚未开始)|不在选课时间(?:内|段)/.test(
        $.root().clone().find('script,style').remove().end().text().replace(/\s/g, ''),
      )
    )
      throw new ServiceClosed('本科选课未开放，校方页面明确提示该业务当前不可用。按日期查课表可用七日日程。')
  }
  const empty = /暂无记录|没有记录|共\s*0\s*条|没有符合|无匹配|未查到|暂无已选/.test($.root().text())
  check(
    rows.length ||
      empty ||
      (selected && $('input[name=token]').length && /已选课程/.test(html) && header.length > 0),
    '未能识别教务列表，请核对学期、连接和开放时间。',
  )
  return { rows, connected: true, pages: Number(html.match(/共\s*(\d+)\s*页/)?.[1]) || undefined }
}

const enrollFields = {
  required: ['saveBxKc', 'p_bxk_id', 'p_bxk_xkzy'],
  restricted: ['saveXxKc', 'p_xxk_id', 'p_xxk_xkzy'],
  elective: ['saveRxKc', 'p_rx_id', 'p_rx_xkzy'],
  sports: ['saveTyKc', 'p_rxTy_id', 'p_rxTy_xkzy'],
}
const mineUrl = (semester: string) => registration + '?m=yxSearchTab&tokenPriFlag=yx&p_xnxq=' + semester
export class Courses {
  constructor(readonly portal: Portal) {}
  async close() {
    await this.portal.close()
  }
  async query(request: Query, signal: AbortSignal): Promise<Result> {
    check(request.semester, '请选择学期。')
    let url = mineUrl(request.semester)
    if (request.action === 'search') {
      check(request.keyword, '请填写课程名称、课号或教师。')
      const key = { name: 'p_kcm', teacher: 'p_zjjsxm', code: 'p_kch' }[request.by ?? 'name']
      const filter = ['p_kch', 'p_kcm', 'p_zjjsxm'].map(
        (name) => name + '=' + (name === key ? encodeSchool(request.keyword!) : ''),
      )
      url =
        catalog +
        '?m=kkxxSearch&p_xnxq=' +
        request.semester +
        '&' +
        filter.join('&') +
        '&p_bkskyl_ig=' +
        (request.available ? '0' : '') +
        '&page=' +
        (request.page ?? 1)
    }
    const data = await this.portal.text('course', url, signal, { gbk: true })
    return courseList(data, request.semester, request.action !== 'search')
  }
  async change(
    semester: string,
    course: Course,
    operation: Op,
    item: Choice,
    waitlist: boolean,
    signal: AbortSignal,
  ) {
    const id = [semester, course.code, course.seq, ''].join(';')
    let before = mineUrl(semester)
    const form: Record<string, string> = { p_xnxq: semester, page: '', tokenPriFlag: 'yx' }
    if (operation === 'enroll') {
      check(item.flag && item.rank, '请选择类别与志愿。')
      const formCode = courseFormCodes[item.flag]
      const [method, target, priority] = enrollFields[item.flag]
      before = registration + '?m=' + formCode + 'Search&tokenPriFlag=' + formCode + '&p_xnxq=' + semester
      Object.assign(form, { m: method, tokenPriFlag: formCode, [target]: id, [priority]: String(item.rank) })
      if (item.flag === 'elective') {
        Object.assign(form, { is_zyrxk: '1', p_rxklxm: '' })
        before += '&is_zyrxk=1'
      }
      if (item.flag === 'sports') form.rxTyType = ''
    } else if (operation === 'drop')
      Object.assign(form, { m: 'deleteYxk', p_del_id: id, tk: '', jhzy_kch: '', jhzy_kxh: '', jhzy_zy: '' })
    else {
      check(operation === 'rank' && item.rank, '无效的志愿操作。')
      Object.assign(form, {
        m: 'changeZY',
        tk: '',
        jhzy_kch: course.code,
        jhzy_kxh: course.seq,
        jhzy_zy: String(item.rank),
      })
    }
    const post = async (formPage: string, fields: Record<string, string>) => {
      const $ = documentFor(formPage, semester)
      const token = $('input[name=token]').first().attr('value')
      check(token, '未读取到有效的教务表单。')
      if (fields.m === 'deleteYxk')
        check(
          $('input[name=p_del_id]:not([disabled])')
            .toArray()
            .some((x) => $(x).attr('value') === id),
          '当前课程不能退选。',
        )
      return this.portal.text('course', registration, signal, { form: { ...fields, token }, gbk: true })
    }
    const page = await this.portal.text('course', before, signal, { gbk: true })
    let receipt = await post(page, form)
    if (operation === 'enroll' && receipt.includes('是否排队') && receipt.includes('saveBksKcDl')) {
      check(waitlist, '未授权候补，已停止。')
      receipt = await post(receipt, { ...form, m: 'saveBksKcDl' })
    }
    const msg =
      receipt.match(/(?:showMsg|alert)\s*\(\s*["']([^"'\n]+)["']/)?.[1] ?? load(receipt).root().text().trim()
    check(
      !/失败|冲突|不允许|未成功|拒绝|不能|不符合|无效|已满|不足|过期/.test(msg),
      '教务未接受操作，请核对课程状态和学校提示。',
    )
    if (operation === 'rank') {
      const updated = await this.query({ area: 'course', action: 'mine', semester }, signal)
      check(
        updated.rows?.some(
          (row) =>
            row.course?.code === course.code &&
            Number(row.course.seq) === Number(course.seq) &&
            row.course.rank === item.rank,
        ),
        '志愿回查未确认。',
      )
      return '志愿已调整'
    }
    if (operation === 'enroll' && waitlist && /^(?:加入队列成功|已加入候补队列)[。！!]*$/.test(msg))
      return '已加入候补'
    check(
      (operation === 'drop' ? /^(?:该课程)?(?:退选|退课|删除)成功[。！!]*$/ : /^选课成功[。！!]*$/).test(msg),
      '教务没有返回明确的成功回执，请先核对已选课程。',
    )
    return operation === 'drop' ? '已退选' : '选课成功'
  }
}
