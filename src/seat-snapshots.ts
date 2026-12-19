import { randomUUID } from 'node:crypto'
import { checkInput, type Query } from './input.ts'
import { beijing, type Result, type Row } from './shared.ts'

const lifetime = 120000
type Stored = {
  id: string
  at: number
  day: string
  data: Result & { rows: Row[] }
  timer: NodeJS.Timeout
}

// Only expand the exact plan the agent saw. An ordinary search always goes
// to the school and is the only way to obtain an actionable seat reference.
export class SeatSnapshots {
  private readonly entries = new WeakMap<object, Map<string, Stored>>()

  remember(owner: object, library: string, data: Result & { rows: Row[] }) {
    if (!data.observedAt || !data.date || data.rows.length <= 5 || data.rows.length > 500) return
    if (Buffer.byteLength(JSON.stringify(data)) > 256 * 1024) return
    const entries = this.entries.get(owner) ?? new Map<string, Stored>()
    this.entries.set(owner, entries)
    const id = randomUUID()
    const old = entries.get(library)
    if (old) clearTimeout(old.timer)
    const ref = new WeakRef(entries)
    const timer = setTimeout(() => {
      const current = ref.deref()
      if (current?.get(library)?.id === id) current.delete(library)
    }, lifetime).unref()
    entries.set(library, { id, at: Date.now(), day: beijing(), data, timer })
    return id
  }

  page(owner: object, q: Query) {
    checkInput(
      q.area === 'seat' &&
        q.action === 'search' &&
        q.date &&
        q.library &&
        Object.keys(q).every((key) =>
          ['area', 'action', 'date', 'library', 'seatSnapshot', 'page'].includes(key),
        ),
      '座位快照请沿用 plan 返回的 expand，只可加 page。',
    )
    const saved = this.entries.get(owner)?.get(q.library)
    const age = Date.now() - (saved?.at ?? 0)
    checkInput(
      saved &&
        saved.id === q.seatSnapshot &&
        saved.data.date === q.date &&
        saved.day === beijing() &&
        age >= 0 &&
        age < lifetime,
      '座位快照已失效或条件不符。查最新余座请去掉 seatSnapshot，从第 1 页重查该馆。',
    )
    const { rows, ...rest } = saved.data
    const page = q.page ?? 1
    const offset = (page - 1) * 25
    checkInput(offset < rows.length, '查询页码超出范围，请从第 1 页重新查询。')
    return {
      ...rest,
      cached: true,
      total: rows.length,
      page,
      pages: Math.ceil(rows.length / 25),
      rows: rows.slice(offset, offset + 25),
      message: (rest.message ?? '') + '展开的是原规划快照。刷新或选座请去掉 seatSnapshot，从第 1 页查询。',
    }
  }
}
