import { check, LoginRequired, recordsSchema, ServiceVerification } from './input.ts'
import type { Portal } from './portal.ts'

type Areas = Record<string, any>[]
const concurrency = 3
type Work = {
  path: string
  resolve: (value: Areas) => void
  reject: (error: unknown) => void
}

// One plan owns one library tab. Direct queries create a private reader.
// A renewal is a navigation: stop dispatch, drain in-flight GETs and replay
// only the paths whose responses explicitly reported an expired session.
export type SeatBatch = { reader?: SeatReader }

export class SeatReader {
  private readonly pending: Work[] = []
  private readonly expired: Work[] = []
  private active = 0
  private renewed = false
  private failure?: { reason: unknown }

  constructor(
    private readonly portal: Portal,
    private readonly signal: AbortSignal,
    private readonly partial: boolean,
  ) {}

  get(path: string) {
    return new Promise<Areas>((resolve, reject) => {
      this.pending.push({ path, resolve, reject })
      this.dispatch()
    })
  }

  private stop(error: unknown) {
    this.failure ??= { reason: error }
  }

  private dispatch() {
    if (this.signal.aborted) this.stop(this.signal.reason)
    if (this.failure) {
      for (const work of [...this.expired.splice(0), ...this.pending.splice(0)])
        work.reject(this.failure.reason)
      return
    }
    if (this.expired.length) {
      if (!this.active) void this.renew()
      return
    }
    while (this.active < concurrency && this.pending.length) void this.run(this.pending.shift()!)
  }

  private async renew() {
    this.active++
    this.renewed = true
    const started = performance.now()
    try {
      await this.portal.reconnectSeat(this.signal)
      this.portal.onVenueStep?.('座位重新连接', '已就绪', started)
      this.pending.unshift(...this.expired.splice(0))
    } catch (error) {
      this.portal.onVenueStep?.('座位重新连接', '失败', started)
      this.stop(error)
    } finally {
      this.active--
      this.dispatch()
    }
  }

  private async run(work: Work) {
    this.active++
    const stage = work.path.includes('/date/') ? '座位楼层' : '座位目录'
    const started = performance.now()
    try {
      const result = await this.portal.json('seat', '/api.php/v3areas/' + work.path, this.signal)
      this.signal.throwIfAborted()
      if (!this.renewed && result?.status === 0 && /登录.*(超时|过期|失效)/.test(result.msg)) {
        this.expired.push(work)
        return
      }
      check(result?.status === 1, '无法加载图书馆楼层。')
      const areas = recordsSchema.parse(result.data?.list?.childArea)
      if (performance.now() - started >= 500) this.portal.onVenueStep?.(stage, '已返回', started)
      work.resolve(areas)
    } catch (error) {
      if (!this.signal.aborted) this.portal.onVenueStep?.(stage, '失败', started)
      if (!this.partial || error instanceof ServiceVerification || error instanceof LoginRequired)
        this.stop(error)
      work.reject(error)
    } finally {
      this.active--
      this.dispatch()
    }
  }

  // Limit queued work per branch. Project each response immediately so a slow
  // floor cannot keep the raw payloads of all preceding floors alive.
  async floors<T>(paths: string[], project: (areas: Areas, index: number) => T) {
    let cursor = 0
    const results: (T | undefined)[] = []
    const worker = async () => {
      while (cursor < paths.length && !this.failure) {
        const index = cursor++
        let areas: Areas
        try {
          areas = await this.get(paths[index])
        } catch (error) {
          if (this.failure) throw error
          continue
        }
        results[index] = project(areas, index)
      }
    }
    const done = await Promise.allSettled(Array.from({ length: Math.min(paths.length, concurrency) }, worker))
    this.signal.throwIfAborted()
    if (this.failure) throw this.failure.reason
    for (const item of done) if (item.status === 'rejected') throw item.reason
    return results.filter((floor): floor is T => floor !== undefined)
  }
}
