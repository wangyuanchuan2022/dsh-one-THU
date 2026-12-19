import { campusSources, resolveRecord } from './capabilities.ts'
import { checkInput, type Query } from './input.ts'
import { beijing, libraries, titles, type CampusResult, type Coverage } from './shared.ts'
import type { CampusQuery } from './campus.ts'
import type { studyInput } from './read-tools.ts'

type Study = Exclude<ReturnType<typeof studyInput>, { topic: 'task' }>
type Output = Coverage & { nextPage?: number; next?: number; pages?: number }

export function agendaSources(q: { rain?: boolean; oj?: boolean }) {
  return ['课程', '网络学堂', ...(q.rain ? ['雨课堂'] : []), ...(q.oj ? ['OJ'] : [])]
}
export const branchLabel = (id: string) => libraries[Number(id) as keyof typeof libraries]

function sources(q: Study | Query, data: Output) {
  if ('area' in q) {
    if (q.action === 'ratings') return q.semester ? ['官方教评', '社区评分'] : ['社区评分']
    return [titles[q.area]]
  }
  if (q.topic === 'agenda') return agendaSources(q)
  if (q.topic === 'plan') return [...agendaSources(q), ...new Set(q.libraries.map(branchLabel)), titles.sport]
  if (q.topic === 'records' && q.keyword) return [resolveRecord(q.keyword)]
  if (q.topic === 'news') return [data.incompleteSources?.[0] ?? '信息门户']
  if (['courses', 'notices', 'homework', 'files'].includes(q.topic)) return ['网络学堂']
  return [campusSources[q.topic]]
}

// Status describes the call. Complete describes the entire requested range
// contained in this response. A later page alone can never stand for the list.
export function coverage(q: Study | Query, data: object, status: string) {
  const result = data as Output
  const page = 'page' in q ? (q.page ?? 1) : 1
  const ceiling = 'area' in q ? 200 : 100
  const next = result.nextPage ?? result.next ?? (page < (result.pages ?? 0) ? page + 1 : undefined)
  const requested = sources(q, result)
  const missing = new Set(result.incompleteSources)
  if (next && next > ceiling) missing.add('翻页上限')
  if (status !== 'ok' && (requested.length === 1 || !missing.size)) {
    for (const source of requested) missing.add(source)
  }
  return {
    requested,
    ...('area' in q && q.area === 'seat' && q.action === 'mine'
      ? { recordScope: '校方个人座位预约列表，不分馆，勿逐馆重查。' }
      : {}),
    ...('topic' in q && q.topic === 'courses'
      ? { recordScope: '网络学堂课程。核对教务已选课用 one_thu_search 的 course/mine 加 semester。' }
      : {}),
    completed: requested.filter((source) => !missing.has(source)),
    missing: [...missing],
    complete: status === 'ok' && !missing.size && !next && page === 1,
    nextPage: next && next <= ceiling ? next : undefined,
    ...(next && next > ceiling ? { next: undefined, more: '已达翻页上限，请缩小范围。' } : {}),
  }
}

// One projected list OR a single requested long text per owner, in memory
// only. Never retain other notices, raw HTML, attachments or action refs.
type Snapshot = { key: string; at: number; value: CampusResult }
export class ListPages {
  private snapshots = new WeakMap<object, Snapshot>()
  clear() {
    this.snapshots = new WeakMap()
  }
  async read(owner: object, request: CampusQuery, signal: AbortSignal, load: () => Promise<CampusResult>) {
    const { page = 1, ...query } = request
    const data = await this.snapshot(
      owner,
      query,
      page,
      signal,
      load,
      (data) =>
        data.entries.length > 60 &&
        data.entries.length <= 6000 &&
        Buffer.byteLength(JSON.stringify(data)) <= 1024 * 1024,
    )
    const offset = (page - 1) * 60
    const total = data.entries.length
    checkInput(!offset || offset < total, '列表页码超出范围，请从第 1 页重查。')
    return {
      ...data,
      entries: data.entries.slice(offset, offset + 60),
      page,
      total,
      nextPage: offset + 60 < total ? page + 1 : undefined,
    }
  }
  async article(
    owner: object,
    request: CampusQuery & { noticeId?: string },
    signal: AbortSignal,
    load: () => Promise<CampusResult>,
  ) {
    const { page = 1, ...query } = request
    if (!request.noticeId && !request.newsId) {
      this.snapshots.delete(owner)
      return load()
    }
    return this.snapshot(
      owner,
      query,
      page,
      signal,
      async () => {
        const data = await load()
        if (!request.noticeId) return data
        return { ...data, entries: data.entries.filter((entry) => entry.noticeId === request.noticeId) }
      },
      (data) => {
        const [entry] = data.entries
        return (
          data.entries.length === 1 &&
          !data.incompleteSources?.length &&
          !entry.bodyIssue &&
          !entry.attachments?.length &&
          !!entry.body &&
          entry.body.length > 4000 &&
          Buffer.byteLength(JSON.stringify(data)) <= 256 * 1024 &&
          Array.from(entry.body).length > 4000
        )
      },
    )
  }
  private async snapshot(
    owner: object,
    query: object,
    page: number,
    signal: AbortSignal,
    load: () => Promise<CampusResult>,
    retain: (data: CampusResult) => boolean,
  ) {
    signal.throwIfAborted()
    const key = JSON.stringify([beijing(), query])
    const cache = this.snapshots
    const previous = cache.get(owner)
    const age = Date.now() - (previous?.at ?? 0)
    const snapshot = page > 1 && previous?.key === key && age >= 0 && age < 60000 ? previous : undefined
    if (previous?.key === key && !snapshot) cache.delete(owner)
    const data = snapshot?.value ?? (await load())
    signal.throwIfAborted()
    checkInput(cache === this.snapshots, '会话已切换，请重新查询。')
    if (!snapshot && retain(data)) {
      cache.set(owner, { key, at: Date.now(), value: data })
      const ref = new WeakRef(owner)
      const entry = new WeakRef(cache.get(owner)!)
      const store = new WeakRef(cache)
      setTimeout(() => {
        const agent = ref.deref()
        const current = store.deref()
        if (agent && current && current.get(agent) === entry.deref()) current.delete(agent)
      }, 60000).unref()
    }
    return {
      ...data,
      ...(snapshot ? { cached: true, observedAt: new Date(snapshot.at).toISOString() } : {}),
      ...(page > 1 && !snapshot ? { more: '已重新读取来源，跨页合并前请核对首尾是否变化。' } : {}),
    }
  }
}
