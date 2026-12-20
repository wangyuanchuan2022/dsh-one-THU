import type { Campus, CampusQuery, TaskWindow } from './campus.ts'
import type { RecordBatch } from './records.ts'
import type { RecordPage, RecordRequest } from './record-types.ts'
import type { CampusEntry, CampusResult, Result, Venue } from './shared.ts'
import { day, failureKind, isAccessError, LoginRequired, UnverifiedList } from './input.ts'
import { readMessage } from './read-tools.ts'
import {
  courseTopics,
  reservationAreas,
  utilityTopics,
  type TaskPlan,
  type TaskSource,
} from './task-input.ts'
import { TaskReport, incomplete, type Progress } from './task-pages.ts'

type Readers = {
  coursePair: Campus['coursePair']
  campus: (query: CampusQuery, signal: AbortSignal, taskWindow?: TaskWindow) => Promise<CampusResult>
  records: (query: RecordRequest, signal: AbortSignal, batch: RecordBatch) => Promise<RecordPage>
  mine: (area: Venue, signal: AbortSignal) => Promise<Result>
}
const normalized = (text: string) => text.normalize('NFKC').toLowerCase().trim()
function matches(entry: CampusEntry, plan: TaskPlan) {
  return !plan.keyword || normalized(entry.title).includes(normalized(plan.keyword))
}
function due(entry: CampusEntry, range: TaskWindow, state: Progress) {
  if (!entry.pending) return false
  const date = entry.time.slice(0, 10)
  if (!day.safeParse(date).success) {
    incomplete(state, '有待交事项的截止日期不明，单列核对。')
    return true
  }
  if (date < range.from || date > range.to) return false
  if (entry.completion?.needsVerification) incomplete(state, '部分提交状态待核实。')
  return true
}
function checkSource(state: Progress, result: CampusResult) {
  if (result.incompleteSources?.length)
    incomplete(state, result.incompleteSources.join('、') + '有未核实内容。')
  for (const note of result.notes)
    if (!state.notes.includes(note) && state.notes.length < 6) state.notes.push(note.slice(0, 400))
}

export async function runTask(plan: TaskPlan, read: Readers, parent: AbortSignal) {
  const report = new TaskReport(plan)
  const signal = AbortSignal.any([parent, AbortSignal.timeout(180000)])
  const batch: RecordBatch = { examThrough: plan.examCoverage?.to }
  let courses: Promise<CampusResult> | undefined
  let loginRequired = false
  function failed(state: Progress, error: unknown, context = '') {
    parent.throwIfAborted()
    if (error instanceof LoginRequired) loginRequired = true
    state.kind ??= failureKind(error)
    incomplete(state, context + readMessage(error))
  }
  function put(source: TaskSource, state: Progress, entry: object) {
    if (!report.add(source, entry)) return false
    state.count = (state.count ?? 0) + 1
    return true
  }
  // List mode removes bodies even when the school bundles them with the list.
  function article(source: TaskSource, state: Progress, entry: CampusEntry) {
    const { body, attachments, bodyMethod, bodySource, bodyIssue, ...header } = entry
    if (plan.depth === 'list') return put(source, state, header)
    if (!body?.trim() || bodyIssue) incomplete(state, bodyIssue || '未核实正文。')
    const chars = Array.from(body ?? '')
    const parts = Math.max(1, Math.ceil(chars.length / 3000))
    for (let part = 0; part < parts; part++) {
      if (
        !report.add(source, {
          ...header,
          bodySource,
          bodyMethod,
          bodyIssue,
          attachments: part === 0 ? attachments : undefined,
          body: chars.slice(part * 3000, part * 3000 + 3000).join('') || undefined,
          ...(parts > 1 ? { part: part + 1, parts } : {}),
        })
      )
        return false
    }
    state.count = (state.count ?? 0) + 1
    return true
  }
  async function news(state: Progress) {
    const seen = new Set<string>()
    state.details = 0
    if (plan.depth === 'list') state.notes.push('仅标题列表，未读取正文。推荐前按候选 newsId 逐篇查 news。')
    for (let page = 1; page <= plan.newsPages!; page++) {
      const data = await read.campus({ topic: 'news', page }, signal)
      checkSource(state, data)
      state.pagesRead = page
      let fresh = 0
      for (const row of data.entries) {
        if (row.newsId && seen.has(row.newsId)) continue
        if (row.newsId) seen.add(row.newsId)
        fresh++
        if (!row.title) incomplete(state, '有资讯缺少标题，无法核对是否匹配。')
        if (!matches(row, plan)) continue
        let detail = row
        if (plan.depth === 'body' && row.newsId) {
          if (state.details >= 5) {
            detail = { ...row, bodyIssue: '本次最多展开5篇新闻，请用 newsId 单查。' }
          } else {
            state.details++
            try {
              const result = await read.campus({ topic: 'news', newsId: row.newsId }, signal)
              checkSource(state, result)
              detail = result.entries[0]
            } catch (error) {
              failed(state, error)
              detail = { ...row, bodyIssue: '未读取到正文，请按 newsId 核对。' }
            }
          }
        }
        if (!article('清华新闻', state, detail) || loginRequired || signal.aborted) return
      }
      if (data.entries.length < 20) break
      if (!fresh) {
        incomplete(state, '来源重复返回同页，请核对后续页。')
        break
      }
    }
  }
  async function learn(source: keyof typeof courseTopics, state: Progress) {
    const topic = courseTopics[source]
    // The list dependency is shared even if it fails. Never guess an ID from a course name.
    const list = await (courses ??= read.campus({ topic: 'courses' }, signal))
    checkSource(state, list)
    const byId = new Map<string, string>()
    for (const entry of list.entries) {
      if (!entry.courseId) throw new UnverifiedList('学堂课程缺少标识。')
      const previous = byId.get(entry.courseId)
      if (previous !== undefined && previous !== entry.title)
        throw new UnverifiedList('同一课程标识对应多个课名，请核对课程。')
      byId.set(entry.courseId, entry.title)
    }
    const selected = [...byId].filter(
      ([, name]) =>
        !plan.filter || plan.filter === '全部课程' || normalized(name) === normalized(plan.filter),
    )
    if (plan.filter && plan.filter !== '全部课程' && selected.length !== 1)
      throw new UnverifiedList('未唯一匹配课名，请用 courses 核对并按 courseId 单查。')
    state.courses = selected.length
    state.checked = 0
    const limit = topic === 'homework' ? 100 : 20
    if (selected.length > limit) incomplete(state, '课程过多，请用 courses 核对剩余课程并按 courseId 单查。')
    const targets = selected.slice(0, limit)
    for (let i = 0; i < targets.length; i += 2) {
      signal.throwIfAborted()
      const pair = targets.slice(i, i + 2)
      const results = await read.coursePair(
        topic,
        pair.map(([courseId]) => courseId),
        signal,
        topic === 'homework' ? plan.range : undefined,
      )
      let stop = false
      for (const [j, item] of results.entries()) {
        const [courseId, course] = pair[j]
        try {
          if (item.status === 'rejected') throw item.reason
          const result = item.value
          checkSource(state, result)
          for (const row of result.entries) {
            if (topic === 'notices') {
              if (!row.title) incomplete(state, '有公告缺少标题，无法核对是否匹配。')
              if (
                matches(row, plan) &&
                !article(source, state, { ...row, courseId, detail: course + ' · ' + row.detail })
              )
                return
            } else if (topic === 'files' || due(row, plan.range!, state)) {
              if (!put(source, state, { ...row, courseId, course })) return
            }
          }
          if (!result.incompleteSources?.length) state.checked++
        } catch (error) {
          failed(state, error, '课程「' + course + '」')
          if (isAccessError(error)) stop = true
        }
      }
      if (stop) break
    }
  }
  async function collect(source: TaskSource, state: Progress) {
    if (source === '清华新闻') return news(state)
    if (source in courseTopics) return learn(source as keyof typeof courseTopics, state)
    if (source in reservationAreas) {
      const result = await read.mine(reservationAreas[source as keyof typeof reservationAreas], signal)
      if (!result.rows) throw new UnverifiedList(result.message || '没有可核对的预约列表。')
      if (result.incompleteSources?.length) incomplete(state, '预约列表可能未显示全部记录。')
      if (result.message) state.notes.push(result.message)
      for (const { title, detail, info, start, end } of result.rows)
        if (!put(source, state, { title, detail, info, start, end })) break
      return
    }
    if (source === '课表' || source === '雨课堂' || source === 'OJ' || source in utilityTopics) {
      const topic =
        source === '课表'
          ? 'agenda'
          : source === '雨课堂'
            ? 'rain'
            : source === 'OJ'
              ? 'oj'
              : utilityTopics[source as keyof typeof utilityTopics]
      const result = await read.campus(
        { topic },
        signal,
        topic === 'agenda' || topic === 'rain' ? plan.range : undefined,
      )
      checkSource(state, result)
      if (result.balanceReading) state.meta = { balanceReading: result.balanceReading, low: result.low }
      for (const entry of result.entries) {
        if ((topic === 'rain' || topic === 'oj') && !due(entry, plan.range!, state)) continue
        if (!put(source, state, entry)) break
      }
      return
    }
    const { rows, events, rowIds, next, page, rowCount, ...meta } = await read.records(
      {
        topic: 'records',
        keyword: source,
        date: source === '考试安排' ? plan.examDate : undefined,
        semester: source === '学期计划' || source === '考试安排' ? plan.semester : undefined,
      },
      signal,
      batch,
    )
    if (source === '考试安排' && plan.range && plan.examCoverage && plan.examCoverage.to !== plan.range.to)
      state.notes.push('考试只覆盖 scope.examCoverage。days 不限定考试，查多天请用 date 和 examDays。')
    if (meta.countsOnly) incomplete(state, '门户仅提供分系统数量，未取得逐项明细。')
    else if (next || meta.incompleteSources?.length) incomplete(state, '仅取得部分记录，请单查核对。')
    state.meta = meta
    for (const [i, values] of rows.entries()) {
      if (!put(source, state, { values, event: events?.[i], id: rowIds?.[i] })) break
    }
  }
  // One request-wide deadline. An unavailable site never removes a completed sibling.
  for (const source of plan.requested) {
    parent.throwIfAborted()
    const state = report.start(source)
    if (loginRequired || signal.aborted) {
      state.status = 'unverified'
      state.notes.push(loginRequired ? '门户待登录，未继续访问。' : '任务超时，未访问。')
      continue
    }
    const started = performance.now()
    try {
      await collect(source, state)
      if (state.status === 'ok') state.count ??= 0
    } catch (error) {
      failed(state, error)
      if (!state.count) state.status = 'unverified'
    } finally {
      state.latencyMs = Math.round(performance.now() - started)
    }
  }
  parent.throwIfAborted()
  return report
}
