import { load } from 'cheerio/slim'
import { check, isAccessError, message } from './input.ts'
import { readInOrder } from './read-queue.ts'
import type { Portal } from './portal.ts'
import type { Sheet } from './record-types.ts'

const clean = (value: string) => value.trim().replace(/\s+/g, ' ')
const number = (value: string) => (/^\d{1,4}(?:\.\d{1,3})?$/.test(value) ? Number(value) : undefined)
function remaining(required: string, completed: string) {
  const need = number(required),
    done = number(completed)
  return need === undefined || done === undefined
    ? ''
    : String(Math.max(0, Math.round((need - done) * 1000) / 1000))
}
function state(label: string) {
  if (/^(选课|在读|在修|已选)$/.test(label)) return '在修'
  if (/^(未修|未通过|不及格|W|F|I|NP|缓考)$/.test(label)) return '未完成'
  if (/^(已修|通过|及格|合格|优|良|中|P|[A-D][+-]?)$/.test(label)) return '已通过'
  const value = number(label)
  return value !== undefined && value <= 100 ? (value >= 60 ? '已通过' : '未完成') : '待核对'
}
const codePattern = /^[\dA-Z]{5,10}$/i
const courseColumns = ['属性', '课组', '课号', '课程', '学分']
const noRows = '未识别教务系统的课程记录，请核对校方授权、方案和表格。'
function tableRows(html: string, selector: string, expand = false) {
  const $ = load(html)
  $('script,style,form input').remove()
  const spans = new Map<number, { end: number; value: string }>()
  return $(selector)
    .toArray()
    .map((row, i) => {
      const values: string[] = []
      for (const cell of $(row).children('td,th').toArray()) {
        while (spans.has(values.length) && spans.get(values.length)!.end > i)
          values.push(spans.get(values.length)!.value)
        const value = clean($(cell).text())
        const height = Number($(cell).attr('rowspan'))
        if (expand && Number.isInteger(height) && height > 1)
          spans.set(values.length, { value, end: i + height })
        values.push(value)
      }
      return values
    })
}
export function progress(html: string, view: '学分进度' | '未完成课组' | '方案课程'): Sheet {
  const summary: Record<string, string | number> = {}
  const text = load(html).root().text().replace(/\s/g, '')
  for (const [key, pattern] of Object.entries({
    方案内: /方案内实际完成.{0,22}?总学分[：:]([\d.]+)/,
    必修: /必修完成总学分[：:]([\d.]+)/,
    限选: /限选完成总学分[：:]([\d.]+)/,
    任选: /任选[（(]方案内[）)]完成总学分[：:]([\d.]+)/,
    方案外: /方案外课程完成总学分[：:]([\d.]+)/,
  })) {
    const value = number(pattern.exec(text)?.[1] ?? '')
    if (value !== undefined) summary[key] = value
  }
  const groups: string[][] = [],
    courses: string[][] = []
  let type = '',
    group = '',
    skipped = 0,
    complete = ''
  for (const row of tableRows(html, '.table-striped tr')) {
    if (!row.length || row.some((cell) => /^(课号|课程号|课程代码|课程名称)$/.test(cell))) continue
    let fields: string[] = []
    // Rows with merged cells omit the category, the group or both.
    if (row.length === 12 || row.length === 11) {
      if (row.length === 12) type = row.shift()!
      group = row[0]
      const [required, done, count, taken, flag] = row.slice(6)
      complete = flag === '是' ? '完成' : flag === '否' ? '未完成' : '待核对'
      if (
        !group ||
        !type ||
        (![required, done, count, taken].some((s) => number(s) !== undefined) && complete === '待核对')
      ) {
        group = ''
        skipped++
        continue
      }
      groups.push([
        type,
        group,
        complete,
        ...[required, done].map((s) => (number(s) === undefined ? '' : s)),
        remaining(required, done),
        ...[count, taken].map((s) => (number(s) === undefined ? '' : s)),
        remaining(count, taken),
      ])
      fields = row.slice(1, 6)
    } else if (row.length === 5 && group) fields = row
    else if (row.length === 10) {
      type = '方案外'
      group = '方案外课程'
      complete = ''
      if (!codePattern.test(row[0])) continue
      fields = [row[0], row[2], row[3], row[5]]
    } else {
      skipped++
      group = ''
      continue
    }
    const [code, title, credits, label] = fields
    if (codePattern.test(code) && title)
      courses.push([
        type,
        group,
        code,
        title,
        number(credits) === undefined ? '' : credits,
        state(label),
        complete,
      ])
    else if (code || title) skipped++
  }
  const detail = view === '方案课程'
  check(groups.length && (!detail || courses.length), noRows)
  summary['已完成课组'] = groups.filter((r) => r[2] === '完成').length
  summary['未完成课组'] = groups.filter((r) => r[2] === '未完成').length
  summary['待核对课组'] = groups.filter((r) => r[2] === '待核对').length
  return {
    source: '教务 · 培养方案完成情况',
    incompleteSources: skipped ? ['培养方案完成情况'] : undefined,
    summary,
    summaryUnits: Object.fromEntries(Object.keys(summary).map((key) => [key, key.endsWith('课组') ? '组' : '学分'])),
    columns: detail
      ? [...courseColumns, '修读状态', '课组状态']
      : ['属性', '课组', '课组状态', '要求学分', '已认学分', '差学分', '要求门数', '已修门数', '差门数'],
    rows: detail ? courses : view === '未完成课组' ? groups.filter((r) => r[2] !== '完成') : groups,
    note:
      (skipped ? '有 ' + skipped + ' 行格式不明，结果可能不全。' : '') +
      (detail ? '' : '按完整课组名和课组状态逐行核对。学分不能推算课程门数或名称，明细查方案课程。') +
      '总学分按校方原值，课组可能重叠，缺口不可相加。空白表示未知。在修不计作已通过，未修选项不一定必修，不判定毕业资格。',
  }
}
function programRows(html: string) {
  let skipped = 0
  const rows: string[][] = []
  let group = '',
    type = ''
  for (const cells of tableRows(html, '#content_1 table tr.trr2')) {
    // The detailed program table adds recommendation columns after the credits.
    if (
      (cells.length === 5 || cells.length >= 9) &&
      codePattern.test(cells[2]) &&
      !codePattern.test(cells[0])
    ) {
      group = cells.shift()!
      type = cells.shift() || type
    } else check(cells.length >= 3 && codePattern.test(cells[0]), noRows)
    const [code, name, credits] = cells
    check(group && type && codePattern.test(code), noRows)
    // The official list can contain a course code with neither title nor credits.
    if (!name && !credits) {
      skipped++
      continue
    }
    check(name, noRows)
    rows.push([type, group, code, name, number(credits) === undefined ? '' : credits])
  }
  check(rows.length, noRows)
  return { rows, skipped }
}
export function programCatalog(html: string): string[][] {
  return programRows(html).rows
}
export function checkProgramAccess(error: unknown, signal: AbortSignal) {
  signal.throwIfAborted()
  if (isAccessError(error)) throw error
}
export async function personalProgram(portal: Portal, signal: AbortSignal): Promise<Sheet> {
  const list = await portal.text(
    'academic',
    '/jhBks.vjhBksPyfabBs.do?m=grPyfabks&theRole=&theModule=pyfa&pathContent=' +
      encodeURIComponent('个人培养方案'),
    signal,
    { gbk: true },
  )
  const ids = new Set<string>()
  // The school may reorder or insert parameters. Never navigate to the returned link.
  for (const [, query] of list.replaceAll('&amp;', '&').matchAll(/\?([^?'"<>\s#]{1,2048})/g)) {
    const params = new URLSearchParams(query)
    const id = params.get('fajhh')
    if (
      params.get('m') === 'pyfakzFrame' &&
      params.getAll('m').length === 1 &&
      params.getAll('fajhh').length === 1 &&
      id &&
      /^\d{1,24}$/.test(id)
    )
      ids.add(id)
  }
  check(ids.size && ids.size <= 6, '未能确认个人培养方案列表，请核对教务页面。')
  const rows: string[][] = []
  const missing: string[] = []
  let skipped = 0
  let firstFailure: unknown
  const plans = await readInOrder([...ids], signal, async (id) => {
    try {
      const data = await portal.text(
        'academic',
        '/jhBks.vjhBksPyfakcbBs.do?m=index2&theModule=pyfa&p_fajhh=' + id,
        signal,
        { gbk: true },
      )
      return programRows(data)
    } catch (error) {
      checkProgramAccess(error, signal)
      return { error }
    }
  })
  for (const [index, plan] of plans.entries()) {
    if ('error' in plan) {
      firstFailure ??= plan.error
      missing.push('方案' + (index + 1))
      continue
    }
    skipped += plan.skipped
    for (const row of plan.rows) rows.push([String(index + 1), ...row])
  }
  if (!rows.length) throw firstFailure
  return {
    source: '教务 · 个人培养方案',
    incompleteSources: skipped ? [...missing, '个人培养方案'] : missing.length ? missing : undefined,
    columns: ['方案序号', ...courseColumns],
    rows,
    note:
      (missing.length ? missing.join('、') + '未读取。' + message(firstFailure) : '') +
      (skipped ? skipped + ' 行仅有课号，缺少课程名称及学分，已略过。' : '') +
      '按本人方案列表顺序分列，不合并不同版本。查已认定学分请用学分进度。',
  }
}
export function termPlan(html: string, term: string): Sheet {
  const rows: string[][] = []
  let headers: string[] = [],
    unknown = 0,
    year = '',
    season = ''
  for (const cells of tableRows(html, 'table#kcTable tr', true)) {
    if (cells.some((c) => /^(课号|课程号|课程代码|课程名称)$/.test(c))) {
      headers = cells
      continue
    }
    const index = cells.findIndex((c) => /^\d{8}$/.test(c))
    year = cells.find((c) => /\d{4}-\d{4}学年/.test(c)) || year
    season = cells.find((c) => /^[秋春夏](学期)?$/.test(c)) || season
    if (index < 0) continue
    const at = (pattern: RegExp) =>
      headers.length === cells.length ? cells[headers.findIndex((h) => pattern.test(h))] : undefined
    const name = at(/^(课程名称|课程名|课名|课程中文名)$/) ?? cells[index + 1]
    if (!name || /^(必修|限选|任选|[\d.]+)$/.test(name)) {
      unknown++
      continue
    }
    const credits = at(/^学分$/) ?? cells[index + 2]
    rows.push([
      year + season,
      cells.find((c) => /^(必修|限选|任选)$/.test(c)) ?? '',
      at(/课组/) ?? '',
      cells[index],
      name,
      number(credits) === undefined ? '' : credits,
    ])
  }
  check(rows.length, noRows)
  return {
    source: '选课 · 学期计划 ' + term,
    incompleteSources: unknown ? ['学期计划'] : undefined,
    columns: ['建议学期', ...courseColumns],
    rows,
    note:
      (unknown ? '部分课程未识别。' : '') +
      '计划仅供选课参考。以已选课程核对选中情况，以教务学分进度核对认定结果。',
  }
}
export function transcript(html: string): Sheet {
  const rows: string[][] = []
  for (const cells of tableRows(html, 'tr')) {
    const [name, credit, grade, point, term] =
      cells.length === 6 && codePattern.test(cells[0])
        ? cells.slice(1)
        : cells.length >= 12
          ? [cells[3], cells[5], cells[7], cells[9], cells[11]]
          : []
    if (!name || number(credit) === undefined || !/^\d{4}(?:[-–]\d{4})?(?:学年)?[-– ]?[春夏秋冬]/.test(term))
      continue
    rows.push([term, name, credit, grade, number(point) === undefined ? '' : point])
  }
  check(rows.length, '未识别本人成绩表，请核对教务系统授权及成绩表格式。')
  return {
    source: '教务 · 全部成绩',
    columns: ['学期', '课程', '学分', '成绩', '绩点'],
    rows,
    note: '按学校原始行显示，保留重修记录。空白不代表零分，不折算 GPA。',
  }
}
