import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Board } from './board.ts'
import { discover, suggestedRecords } from './capabilities.ts'
import { check, checkAction, type Change, query } from './input.ts'
import { approvalDeadline, expiresAt } from './shared.ts'
import {
  findServices,
  groupServices,
  nativePath,
  recordKey,
  schoolAddress,
  serviceList,
  type Service,
} from './directory.ts'

const visit = z.strictObject({
  category: query.shape.keyword.unwrap().max(24),
  name: query.shape.keyword.unwrap().max(96),
})
const guide = z.strictObject({
  operation: z.literal('guide'),
  items: z.array(z.strictObject({ ref: z.string().uuid() })).length(1),
})
type Grant = { ref: string; service: Service; expires: number; session: AbortSignal; claimed?: boolean }
type Lookup = { keyword?: string; sync?: boolean; page?: number; scope?: 'directory' }

export class Directory {
  private latest = new WeakMap<object, Grant>()
  constructor(private board: Board) {}

  async list(sync: boolean, signal: AbortSignal) {
    if (!sync) return serviceList()
    const session = this.board.sessionSignal(signal)
    const result = await this.board.courses.portal.directory(session)
    session.throwIfAborted()
    check(result.services?.length, '未取得门户目录，请重试。')
    return serviceList(result.services)
  }

  async search(owner: object, request: Lookup, signal: AbortSignal) {
    const { sync = false, keyword, page = 1 } = request
    signal.throwIfAborted()
    if (request.scope === 'directory') {
      check(keyword && !sync, '本地目录需要 keyword，不可联网同步。')
      return discover(keyword, page)
    }
    const list = await this.list(sync, signal)
    signal.throwIfAborted()
    this.latest.delete(owner)
    const source = sync ? 'INFO' : '常用'
    if (!keyword) {
      check(page === 1, '浏览分类时请省略 page，按分类名称传 keyword 可翻页。')
      return {
        source,
        total: list.length,
        categories: Object.fromEntries(
          [...groupServices(list)].map(([label, items]) => [label, items.length]),
        ),
        hint: '用分类或事项名称作 keyword 细查。',
      }
    }
    const entries = findServices(list, keyword)
    const offset = (page - 1) * 10
    const matches = entries.slice(offset, offset + 10)
    const groups = Object.fromEntries(
      [...groupServices(matches)].map(([category, items]) => [category, items.map((item) => item.name)]),
    )
    const exact = matches.filter((item) => item.name === keyword)
    const service =
      entries.length === 1
        ? matches[0]
        : exact.length === 1 && entries.filter((item) => item.name === keyword).length === 1
          ? exact[0]
          : undefined
    const grant = service
      ? {
          ref: randomUUID(),
          service,
          expires: Date.now() + 300000,
          session: this.board.sessionSignal(new AbortController().signal),
        }
      : undefined
    if (grant) this.latest.set(owner, grant)
    const records = matches.map(recordKey).filter(Boolean)
    if (!sync && page === 1 && (!records.length || !records.includes(keyword))) {
      const suggestions = suggestedRecords(keyword)
      if (!records.length || suggestions[0] === keyword)
        for (const key of suggestions) if (!records.includes(key)) records.push(key)
    }
    return {
      source,
      total: entries.length,
      groups,
      records: records.length ? records : undefined,
      next: offset + matches.length < entries.length ? page + 1 : undefined,
      ...(grant
        ? {
            ref: grant.ref,
            refExpiresAt: expiresAt(grant.expires),
            actions: ['guide'],
            target: entries.length > 1 ? grant.service.name : undefined,
            native: nativePath(grant.service),
          }
        : {}),
      hint:
        !matches.length && records.length
          ? '仅匹配到本地查询词，未读取个人数据。按需选择一项，含混先问。'
          : !matches.length
            ? page > 1
              ? '请从第 1 页查询。'
              : sync
                ? '换关键词试试。'
                : '可用 sync:true 查本人目录。'
            : records.length
              ? '用 topic=records，keyword 选 records 数组中的全名。未核实不能视为空。'
              : grant
                ? '可点链接。仅导航，权限以官网为准。'
                : '可点链接。要代开请按完整名称查询。',
    }
  }

  // The panel supplies only a label pair. The browser rechecks it on the real
  // portal or resolves an exact static school entry, never a caller-provided URL.
  async open(params: unknown, signal: AbortSignal) {
    const service = visit.parse(params)
    return this.board.courses.portal.directory(this.board.sessionSignal(signal), service)
  }

  // Keep the existing guide operation and its allowed-once decision. Ordinary
  // sports guide refs still go through Board.prepare and Board.confirm.
  take(owner: object, change: Change) {
    const grant = this.latest.get(owner)
    if (!grant || change.operation !== 'guide' || change.items[0].ref !== grant.ref) return
    guide.parse(change)
    const { service, expires, session } = grant
    const valid = () =>
      checkAction(
        !session.aborted && expires > Date.now() && this.latest.get(owner) === grant,
        'reference',
        '入口已过期，请重新查找。',
      )
    valid()
    checkAction(!grant.claimed, 'reference', '入口正在确认或已经过期，请重新查找。')
    grant.claimed = true
    const address = schoolAddress(service)
    return {
      discard: () => {
        if (this.latest.get(owner) === grant) this.latest.delete(owner)
      },
      reason: [
        '打开校方入口',
        service.category,
        service.name,
        address ? new URL(address).hostname : 'INFO 应用导航',
        '只打开网页，不提交业务',
        approvalDeadline(expires),
      ].join(' ｜ '),
      run: (signal: AbortSignal) => {
        valid()
        this.latest.delete(owner)
        return this.open(service, AbortSignal.any([signal, session]))
      },
    }
  }
}
