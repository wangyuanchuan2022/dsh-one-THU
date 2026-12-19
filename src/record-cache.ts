import { failureKind, Notice } from './input.ts'
import { beijing } from './shared.ts'
import type { RecordName, RecordRequest, Sheet } from './record-types.ts'

const snapshotMs = 120000
const cooldownMs = 30000
const views = new Set<RecordName>(['学分进度', '未完成课组', '方案课程', '教学计划完成情况', '考试安排'])
export const canRefresh = (name: RecordName) => views.has(name) || name === '文素讲座'
type Entry = { key: string; at: number; sheet?: Sheet; timer: NodeJS.Timeout }

// One agent and one campus identity. The enclosing ReadQueue serializes lookups.
// Only projected rows survive pagination. Never keep a page, exception or action ref.
export class RecordCache {
  private entries = new Map<RecordName, Entry>()
  constructor(readonly session: AbortSignal) {
    session.addEventListener(
      'abort',
      () => {
        for (const entry of this.entries.values()) clearTimeout(entry.timer)
        this.entries.clear()
      },
      { once: true },
    )
  }
  discard(name: RecordName) {
    const old = this.entries.get(name)
    if (old) clearTimeout(old.timer)
    this.entries.delete(name)
  }
  async read(name: RecordName, q: RecordRequest, signal: AbortSignal, load: () => Promise<Sheet>) {
    this.session.throwIfAborted()
    const key = JSON.stringify([beijing(), q.date, q.semester])
    const previous = this.entries.get(name)
    if (previous) {
      const age = Date.now() - previous.at
      if (
        !q.refresh &&
        previous.key === key &&
        age >= 0 &&
        age < (previous.sheet ? snapshotMs : cooldownMs)
      ) {
        if (!previous.sheet)
          throw new Notice('文素讲座刚才未能核实，30 秒内未重复访问。不能判断次数，请稍后核对。')
        return { sheet: previous.sheet, at: previous.at, cached: true }
      }
      this.discard(name)
    }
    try {
      const sheet = await load()
      signal.throwIfAborted()
      this.session.throwIfAborted()
      const at = Date.now()
      if (
        views.has(name) &&
        sheet.rows.length &&
        !sheet.incompleteSources?.length &&
        Buffer.byteLength(JSON.stringify(sheet)) <= 256 * 1024
      )
        this.save(name, key, at, sheet)
      return { sheet, at }
    } catch (error) {
      signal.throwIfAborted()
      this.session.throwIfAborted()
      if (name === '文素讲座' && failureKind(error) === 'other') this.save(name, key, Date.now())
      throw error
    }
  }
  private save(name: RecordName, key: string, at: number, sheet?: Sheet) {
    const timer = setTimeout(() => this.entries.delete(name), sheet ? snapshotMs : cooldownMs)
    timer.unref()
    this.entries.set(name, { key, at, sheet, timer })
  }
}
