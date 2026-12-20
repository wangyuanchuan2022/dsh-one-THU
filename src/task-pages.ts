import { randomUUID } from 'node:crypto'
import { checkInput } from './input.ts'
import type { TaskPlan, TaskSource } from './task-input.ts'

type Results = Partial<Record<TaskSource, object[]>>
export type Progress = {
  status: 'ok' | 'partial' | 'unverified'
  count?: number
  notes: string[]
  checked?: number
  courses?: number
  pagesRead?: number
  details?: number
  kind?: string
  latencyMs?: number
  meta?: object
}
export function incomplete(progress: Progress, note: string) {
  if (progress.status === 'ok') progress.status = 'partial'
  if (!progress.notes.includes(note)) {
    if (progress.notes.length < 6) progress.notes.push(note.slice(0, 400))
    else if (progress.notes.length === 6) progress.notes.push('其他问题已省略，请按来源单独核对。')
  }
}

// Collect the projected rows once. Report delivery pages are independent of
// upstream pages. Never re-run a school request to deliver the tail.
export class TaskReport {
  readonly progress = {} as Partial<Record<TaskSource, Progress>>
  readonly pages: Results[] = [{}]
  private size = 0
  private pageBytes = 0
  private rows = 0
  constructor(readonly plan: TaskPlan) {}
  start(source: TaskSource) {
    const state: Progress = { status: 'ok', notes: [] }
    this.progress[source] = state
    return state
  }
  add(source: TaskSource, entry: object) {
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1
    const state = this.progress[source]!
    if (bytes > 18000 || this.size + bytes > 1024 * 1024) {
      incomplete(state, '超出任务容量，请缩小范围分项重查。')
      return false
    }
    if (this.rows >= 60 || this.pageBytes + bytes > 18000) {
      if (this.pages.length >= 100) {
        incomplete(state, '任务超过100页，请分项重查。')
        return false
      }
      this.pages.push({})
      this.rows = 0
      this.pageBytes = 0
    }
    const page = this.pages[this.pages.length - 1]
    const entries = (page[source] ??= [])
    entries.push(entry)
    this.size += bytes
    this.pageBytes += bytes
    this.rows++
    return true
  }
  page(page: number, snapshot?: string) {
    const { requested, excluded, asNewsList, ...scope } = this.plan
    const completed = requested.filter((key) => this.progress[key]?.status === 'ok')
    const missing = requested.filter((key) => this.progress[key]?.status !== 'ok')
    const pages = this.pages.length
    const nextPage = page < pages ? page + 1 : undefined
    const news = this.progress.清华新闻
    const entries = this.pages[page - 1].清华新闻 ?? []
    const content = asNewsList
      ? {
          entries,
          rowCount: entries.length,
          pageScope: 'pagesRead 是门户已读页数，pages 是本地标题分页。' +
            (nextPage ? '原样提交 resume（task）读取同一快照剩余标题，不重新访问门户。' : '已到本地快照末页。'),
          total: news?.count,
          pagesRead: news?.pagesRead,
          contentScope: 'headlines',
          kind: news?.kind,
          notes: news?.notes,
        }
      : { results: this.pages[page - 1], progress: this.progress }
    return {
      requested,
      excluded,
      scope,
      completed,
      missing,
      incompleteSources: missing.length ? missing : undefined,
      complete: pages === 1 && !missing.length,
      ...content,
      page,
      pages,
      nextPage,
      resume: nextPage ? { topic: 'task', snapshot, page: nextPage } : undefined,
    }
  }
}

type Saved = { report: TaskReport; id: string; at: number; session: AbortSignal }
export class TaskPages {
  private readonly cache = new WeakMap<object, Saved>()
  first(agent: object, report: TaskReport, session: AbortSignal) {
    session.throwIfAborted()
    if (report.pages.length === 1) return report.page(1)
    const id = randomUUID()
    this.cache.set(agent, { report, id, session, at: Date.now() })
    const ref = new WeakRef(agent)
    const clear = () => {
      const owner = ref.deref()
      if (owner && this.cache.get(owner)?.id === id) this.cache.delete(owner)
      session.removeEventListener('abort', clear)
      clearTimeout(timer)
    }
    const timer = setTimeout(clear, 120000)
    timer.unref()
    session.addEventListener('abort', clear, { once: true })
    return report.page(1, id)
  }
  resume(agent: object, id: string, page: number) {
    const saved = this.cache.get(agent)
    const age = Date.now() - (saved?.at ?? 0)
    checkInput(
      saved?.id === id && !saved.session.aborted && age >= 0 && age < 120000,
      '任务快照失效，请按原条件重新查询，不要拼接不同快照。',
    )
    checkInput(page >= 2 && page <= saved.report.pages.length, '请使用本次任务返回的 resume 续查。')
    return { ...saved.report.page(page, id), cached: true, observedAt: new Date(saved.at).toISOString() }
  }
}
