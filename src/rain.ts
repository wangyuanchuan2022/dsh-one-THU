import { readInOrder } from './read-queue.ts'
import { recordsSchema, isAccessError } from './input.ts'
import type { Portal } from './portal.ts'
import { factId } from './facts.ts'

type Status = '已批改' | '已交' | '未交' | '部分完成' | '状态待核对'
type Fields = Record<string, any>
const unverified = '状态待核对'
const count = (value: unknown) => {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
const scored = (value: unknown) => {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value)
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}
// Per-question evidence only. The platform can repeat the whole sheet's
// attempt counter on unanswered questions.
function answered(fields?: Fields) {
  if (!fields) return false
  if ([3, 4].includes(Number(fields.status))) return true
  const time = fields.submit_time
  if (
    Number(time) > 0 ||
    (typeof time === 'string' && /^\d{4}-\d\d-\d\d/.test(time) && Number.isFinite(Date.parse(time)))
  )
    return true
  const answer = fields.my_answer
  return (
    (typeof answer?.content === 'string' && !!answer.content.replace(/<[^>]*>|&nbsp;/gi, '').trim()) ||
    (Array.isArray(answer?.attachment) && answer.attachment.length > 0) ||
    (Array.isArray(answer?.pics) &&
      answer.pics.some((pic: Fields) => /^https?:\/\//i.test(pic?.url || pic?.fileUrl || '')))
  )
}
function exerciseStatus(data: Fields): Status {
  const problems = data?.problems
  const total = count(data?.problem_count)
  const completed = count(data?.answer_count)
  if (!Array.isArray(problems) || !problems.length) {
    if (completed === 0) return '未交'
    if (!total || completed === undefined || completed > total) return unverified
    return completed === total ? '已交' : '部分完成'
  }
  if (total && total !== problems.length) return unverified
  let done = 0,
    graded = 0
  for (const problem of problems) {
    if (!problem || typeof problem !== 'object' || Array.isArray(problem)) return unverified
    const user = problem.user
    if (answered(user) || answered(problem)) done++
    if (Number(user?.status) === 4 && scored(user.my_score)) graded++
  }
  if (graded === problems.length) return '已批改'
  if (done === problems.length) return '已交'
  if (done) return '部分完成'
  // Some courses omit all per-question state. Require a complete count.
  if (completed === undefined || completed > problems.length) return unverified
  return completed === problems.length ? '已交' : completed ? '部分完成' : '未交'
}
function examStatus(data: Fields): Status {
  const total = count(data?.problem_count)
  const remaining = count(data?.result?.unfinished_count)
  if (!total || remaining === undefined || remaining > total) return unverified
  if (remaining) return remaining === total ? '未交' : '部分完成'
  return data.result.score_finish !== false && scored(data.result.score) ? '已批改' : '已交'
}
const validId = (value: unknown) =>
  (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value)) ||
  (Number.isSafeInteger(value) && Number(value) >= 0)
export async function rainAssignments(
  portal: Portal,
  signal: AbortSignal,
  range: unknown[],
  name: (value: unknown) => string,
  localTime: (value: unknown) => string,
) {
  const [from, to] = range
  const courses = recordsSchema.parse(
    (await portal.json('rain', '/v2/api/web/courses/list?identity=2', signal)).data?.list,
  )
  const items = []
  let incompleteStatus = false
  let partial = courses.length > 20
  const statuses = new Map<string, Status>()
  let failures = 0
  for (const course of courses.slice(0, 20)) {
    signal.throwIfAborted()
    if (!validId(course.classroom_id)) {
      partial = true
      continue
    }
    const classroom = course.classroom_id
    const data = await portal.json(
      'rain',
      '/v2/api/web/logs/learn/' + classroom + '?page=0&offset=200&sort=0&actype=-1',
      signal,
    )
    const events = recordsSchema.parse(data.data?.activities)
    partial ||= events.length >= 200
    const tasks = []
    const pending = new Map<string, number>()
    for (const event of events) {
      const type = Number(event.type)
      if (type !== 19 && type !== 20) continue
      const content = event.content ?? {}
      const deadline = localTime(content.score_d)
      if (
        deadline &&
        typeof from === 'string' &&
        typeof to === 'string' &&
        (deadline.slice(0, 10) < from || deadline.slice(0, 10) > to)
      )
        continue
      const fallback: Status =
        content.submitted === true ? '已交' : content.submitted === false ? '未交' : unverified
      const leaf = content.leaf_type_id
      let path: string | undefined
      if (validId(leaf)) {
        const sku = validId(content.sku_id) ? '&sku_id=' + content.sku_id : ''
        path =
          type === 19
            ? '/mooc-api/v1/lms/exercise/get_exercise_list/' +
              leaf +
              '/?classroom_id=' +
              classroom +
              '&term=latest&uv_id=2598'
            : '/v/exam/cover?exam_id=' + leaf + '&classroom_id=' + classroom + sku
        if (!statuses.has(path) && statuses.size + pending.size < 60) pending.set(path, type)
      }
      tasks.push({
        path,
        fallback,
        id: factId('rain', classroom, type, leaf ?? event.id ?? [event.title || content.title, deadline]),
        exam: type === 20,
        title: name(event.title || content.title || content.name || '作业'),
        courseName: name(course.name),
        deadline,
      })
    }
    // Reserve at most the remaining failure budget, and account for the
    // responses in source order. A third consecutive failure ends enrichment.
    const details = [...pending]
    for (let i = 0; i < details.length && failures < 3;) {
      const pair = details.slice(i, i + Math.min(2, 3 - failures))
      const results = await readInOrder(pair, signal, async ([path, type]) => {
        try {
          const detail = await portal.json('rain', path, signal, { timeout: 6000 })
          return type === 19 ? exerciseStatus(detail?.data) : examStatus(detail?.data)
        } catch (error) {
          if (isAccessError(error)) throw error
          return undefined
        }
      })
      for (const [j, result] of results.entries()) {
        failures = result ? 0 : failures + 1
        if (!result) incompleteStatus = true
        statuses.set(pair[j][0], result ?? unverified)
      }
      i += pair.length
    }
    for (const { path, fallback, ...task } of tasks) {
      const verified = path && statuses.get(path)
      if (path && !verified) incompleteStatus = true
      const status = verified && verified !== unverified ? verified : fallback
      items.push({
        ...task,
        status,
        submitted: status === '已交' || status === '已批改',
        graded: status === '已批改',
      })
    }
  }
  return { rows: items, partial, incompleteStatus }
}
