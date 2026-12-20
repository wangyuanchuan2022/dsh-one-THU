import { load } from 'cheerio/slim'
import type { Courses } from './courses.ts'
import { check, Notice, message, type Query } from './input.ts'
import type { Ratings, Row } from './shared.ts'

const publicIndex = 'https://thubook.help/data/with_comment_index.json'
const source = 'THU选课社区贡献者 · https://thubook.help/thucourse/ · CC BY-NC 4.0 · 按课程条目列示'
const clean = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const key = (x: unknown) => clean(x).replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')')
const round = (x: number) => Math.round(x * 100) / 100
type Entry = {
  communityId: string
  department: string
  teacher: string
  mean: number
  count: number
}
let saved: { until: number; byName: Map<string, Entry[]> } | undefined

async function readIndex(signal: AbortSignal) {
  signal.throwIfAborted()
  if (saved && saved.until > Date.now()) return saved.byName
  // One public resource. Never send the course, teacher, user or campus session.
  const response = await fetch(publicIndex, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
  })
  check(response.ok && response.body, '社区评分索引暂时不可用。')
  const chunks: Buffer[] = []
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.length
    check(size <= 2 * 1024 * 1024, '社区评分索引过大，已停止读取。')
    chunks.push(Buffer.from(bytes))
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8')).courses
  const byName = new Map<string, Entry[]>()
  const seen = new Set<string>()
  for (const entry of Object.values(data) as Record<string, unknown>[]) {
    const id = String(entry.sqid ?? ''),
      name = key(entry.kcm),
      teacher = clean(entry.jsm),
      department = clean(entry.kkdw)
    const mean = Number(entry.avg),
      count = Number(entry.count)
    check(
      name &&
        name.length <= 160 &&
        teacher &&
        teacher.length <= 100 &&
        department.length <= 120 &&
        /^[a-zA-Z0-9_-]{1,100}$/.test(id) &&
        !seen.has(id) &&
        mean >= 1 &&
        mean <= 5 &&
        Number.isSafeInteger(count) &&
        count > 0 &&
        count <= 10000000,
      '社区评分数据无法核对。',
    )
    seen.add(id)
    const row = { communityId: id, teacher, department, mean: round(mean), count }
    const matches = byName.get(name)
    if (matches) matches.push(row)
    else byName.set(name, [row])
  }
  check(byName.size, '社区未返回评分索引。')
  signal.throwIfAborted()
  // Trim the spare capacity of buckets grown by push before retaining them for 15 minutes.
  for (const [name, rows] of byName) if (rows.length > 1) byName.set(name, rows.slice())
  saved = { until: Date.now() + 900000, byName }
  return byName
}
export async function communityRatings(name: string, signal: AbortSignal) {
  const index = await readIndex(signal)
  signal.throwIfAborted()
  return index.get(key(name))?.map((entry) => ({ ...entry })) ?? []
}

// A community sqid is a separate identifier. Never substitute a school section number.
function forInstructor<T extends { teacher: string }>(
  rows: T[],
  teacher: string | undefined,
  source: string,
  notes: string[],
) {
  if (!teacher) return rows
  const matched = rows.filter((r) => key(r.teacher) === key(teacher))
  if (matched.length === 1) return matched
  if (rows.length)
    notes.push(source + (matched.length ? '有多个同名教师条目，无法唯一匹配。' : '没有匹配该班教师的记录。'))
  return []
}
const fields = Array.from({ length: 7 }, (_, i) => 'fs' + (i + 1))
type RecordRow = Record<string, unknown>
function table(html: string, semester: string) {
  const $ = load(html)
  const actual = $('input[name=p_xnxq]').attr('value')
  check(!actual || actual === semester, '教评学期不符。')
  const result: RecordRow[] = []
  for (const row of $('tr').toArray()) {
    const cells = $(row).children('td[field]')
    if (cells.filter('[field=kch]').length)
      result.push(Object.fromEntries(cells.toArray().map((c) => [$(c).attr('field'), $(c).text().trim()])))
  }
  if (result.length) return result
  for (const table of $('table').toArray()) {
    const rows = $(table).find('tr').toArray()
    for (const [i, r] of rows.entries()) {
      const labels = $(r)
        .children('th,td')
        .toArray()
        .map((c) => key($(c).text()))
      const col = [
        /^(课号|课程号)$/,
        /^(课名|课程名|课程名称)$/,
        /^(教师|教师名|教师姓名)$/,
        ...fields.map((_, i) => new RegExp('^分数' + (i + 1) + '$')),
      ].map((re) => labels.findIndex((l) => re.test(l)))
      if (col.includes(-1)) continue
      for (const tr of rows.slice(i + 1)) {
        const cells = $(tr)
          .children('td')
          .toArray()
          .map((c) => $(c).text().trim())
        if (cells.length === labels.length)
          result.push(Object.fromEntries(['kch', 'kcm', 'jsm', ...fields].map((f, n) => [f, cells[col[n]]])))
      }
      if (result.length) return result
    }
  }
  return []
}

export function teacherRatings(rows: RecordRow[], code: string, name: string) {
  const out: Ratings['official'] = []
  for (const row of rows) {
    if (String(row.kch) !== code || key(row.kcm) !== key(name)) continue
    const teacher = clean(row.jsm)
    const counts = fields.map((f) => (/^\d{1,7}$/.test(String(row[f])) ? Number(row[f]) : NaN))
    check(
      teacher && teacher.length <= 100 && counts.every(Number.isInteger),
      '校方教评分布不完整，无法计算均分。',
    )
    const count = counts.reduce((a, b) => a + b)
    if (!count) continue
    const mean = round(counts.reduce((total, n, i) => total + n * (i + 1), 0) / count)
    out.push({ teacher, mean, count, highPercent: round((100 * (counts[5] + counts[6])) / count), counts })
  }
  check(!rows.length || out.length, '校方未返回课号、课名和人数一致的有效教评。')
  return out
}

async function officialRatings(
  courses: Courses,
  semester: string,
  code: string,
  name: string,
  signal: AbortSignal,
) {
  const base = '/xkBks.xgpg_xspjyxkt.do?cm=xgpg_qbkcmycdzb'
  const suffix = '&p_xnxq=' + semester + '&p_xslb=bks'
  const query = { query_kch: code, query_kcm: '', query_jsm: '', query_kkdwnm: '', page: '1', rows: '100' }
  const read = (path: string, form?: Record<string, string>) =>
    courses.portal.text('course', path, signal, { form, gbk: true, timeout: 9000 })
  const view = await read(base + 'Show' + suffix + '&' + new URLSearchParams(query))
  check(
    !/尚未登录|请重新登录|登录超时|accessDenied|无权访问|未开放/.test(view),
    '请在选课系统核对教评权限与开放时间。',
  )
  const rows = table(view, semester)
  if (rows.length) return teacherRatings(rows, code, name)
  const data = JSON.parse(
    await read(base + 'Data' + suffix, {
      ...query,
      p_xnxq: semester,
      p_xslb: 'bks',
      cm: 'xgpg_qbkcmycdzbShow',
    }),
  )
  check(
    Array.isArray(data?.rows) &&
      data.rows.length <= 100 &&
      data.success !== false &&
      (!data.p_xnxq || data.p_xnxq === semester) &&
      (data.total == null || Number(data.total) === data.rows.length),
    '学校教评结果不完整，请在校方页面核对。',
  )
  return teacherRatings(data.rows, code, name)
}

export class RatingsReader {
  private cache = new Map<string, { until: number; rows: Ratings['official'] }>()
  private last = new WeakMap<object, { semester: string; until: number; rows: Row[] }>()
  remember(owner: object, semester: string, rows: Row[]) {
    this.last.set(owner, { semester, until: Date.now() + 1800000, rows })
  }
  private async instructor(courses: Courses, owner: object, request: Query, signal: AbortSignal) {
    const { semester, courseCode, section } = request
    if (!section) return
    check(courseCode && semester, '查询指定教学班需要学期和课号。')
    const match = (row: Row) =>
      row.course?.code === courseCode && row.course.seq === section && key(row.title) === key(request.keyword)
    const last = this.last.get(owner)
    let rows = last && last.semester === semester && last.until > Date.now() ? last.rows.filter(match) : []
    if (!rows.length) {
      const result = await courses.query(
        { area: 'course', action: 'search', semester, keyword: courseCode, by: 'code' },
        signal,
      )
      rows = result.rows?.filter(match) ?? []
    }
    const teacher = rows[0]?.course?.teacher?.trim()
    check(
      rows.length === 1 && teacher && !/^(待定|待聘|未定|待安排|暂无|[-—/]+)$/.test(teacher),
      '无法唯一核对该课序号的任课教师，请刷新查课结果。',
    )
    return teacher
  }
  async query(courses: Courses, request: Query, signal: AbortSignal, owner: object) {
    const name = request.keyword
    check(name && request.area === 'course', '评分查询需要课程全名。')
    signal.throwIfAborted()
    const semester = request.semester
    const teacher = await this.instructor(courses, owner, request, signal)
    let code = request.courseCode
    const notes: string[] = []
    let officialIssue: Ratings['officialIssue']
    const official = async () => {
      if (!semester) {
        officialIssue = 'semester_required'
        notes.push('查询官方教评还需提供学期。')
        return []
      }
      if (!code) {
        const result = await courses.query(
          { area: 'course', action: 'search', semester, keyword: name },
          signal,
        )
        const codes = new Set(
          result.rows?.filter((row) => key(row.title) === key(name)).map((row) => row.course!.code),
        )
        if (codes.size !== 1 || (result.pages ?? 1) !== 1) {
          officialIssue = 'course_code_required'
          throw new Notice('请查课后提供准确的 courseCode 以核对官方教评。')
        }
        code = [...codes][0]
      }
      check(/^(?!0000)\d{6,12}$/.test(code), '该课号不支持校内本科教评查询。')
      const id = [semester, code, key(name)].join('/')
      const cached = this.cache.get(id)
      if (cached && cached.until > Date.now()) return cached.rows
      const rows = await officialRatings(courses, semester, code, name, signal)
      signal.throwIfAborted()
      if (!rows.length) {
        notes.push('学校没有返回该课程的教评记录。')
        return rows
      }
      if (this.cache.size >= 40) this.cache.delete(this.cache.keys().next().value!)
      this.cache.set(id, { until: Date.now() + 600000, rows })
      return rows
    }
    const [school, publicData] = await Promise.allSettled([official(), communityRatings(name, signal)])
    signal.throwIfAborted()
    if (school.status === 'rejected') {
      const reason = message(school.reason)
      officialIssue ??= /HTTP 5\d\d\b/.test(reason) ? 'service_unavailable' : 'unverified'
      notes.push('官方教评不可用。' + reason)
    }
    if (publicData.status === 'rejected') notes.push('社区评分暂时无法读取，请稍后再查。')
    else if (!publicData.value.length) notes.push('社区暂无同名课程评分。')
    const ratings: Ratings = {
      name,
      teacher,
      section: request.section,
      code,
      semester,
      officialIssue,
      official: school.status === 'fulfilled' ? forInstructor(school.value, teacher, '校方教评', notes) : [],
      community:
        publicData.status === 'fulfilled' ? forInstructor(publicData.value, teacher, '社区', notes) : [],
      notes,
      source,
    }
    const incompleteSources = []
    if (school.status === 'rejected') incompleteSources.push('官方教评')
    if (publicData.status === 'rejected') incompleteSources.push('社区评分')
    return { ratings, incompleteSources: incompleteSources.length ? incompleteSources : undefined }
  }
}
