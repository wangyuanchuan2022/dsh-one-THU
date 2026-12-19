import { check, isAccessError } from './input.ts'

// Serialize reads sharing a school tab. A cancelled waiter never takes a slot.
// Do not enqueue confirmations or reuse a request across login sessions.
export class ReadQueue {
  private active = false
  private readonly waiters = new Set<() => void>()

  async run<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    if (this.active) {
      check(this.waiters.size < 16, '读取队列已满，请稍后重试。')
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          this.waiters.delete(start)
          reject(signal.reason)
        }
        const start = () => {
          signal.removeEventListener('abort', cancel)
          resolve()
        }
        this.waiters.add(start)
        signal.addEventListener('abort', cancel, { once: true })
      })
    }
    this.active = true
    try {
      signal.throwIfAborted()
      const result = await read()
      signal.throwIfAborted()
      return result
    } finally {
      const first = this.waiters.values().next().value
      if (first) {
        this.waiters.delete(first)
        first()
      } else this.active = false
    }
  }
}

// For independent reads after the service is ready. A fatal error stops
// dispatch, but both readers must drain before their caller releases the tab.
export async function readInOrder<I, O>(
  items: readonly I[],
  signal: AbortSignal,
  load: (item: I, index: number) => Promise<O>,
): Promise<O[]> {
  const results: O[] = []
  let next = 0
  const failures: unknown[] = []
  async function worker() {
    while (!failures.length && next < items.length) {
      const index = next++
      try {
        signal.throwIfAborted()
        results[index] = await load(items[index], index)
      } catch (reason) {
        failures.push(reason)
      }
    }
  }
  await Promise.all([worker(), worker()])
  signal.throwIfAborted()
  if (failures.length) throw failures.find(isAccessError) ?? failures[0]
  return results
}
