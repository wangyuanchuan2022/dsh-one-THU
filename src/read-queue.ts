import { check } from './input.ts'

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
