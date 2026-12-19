import React, { useMemo, useState } from 'react'
import {
  findServices,
  groupServices,
  nativePath,
  schoolAddress,
  serviceHref,
  serviceList,
  type Service,
} from './directory.ts'
import { useFilter } from './panel-state.ts'
import { infoLookup, infoTargets, type InfoName } from './info-catalog.ts'

type Props = {
  select?: (key: InfoName) => void
  load: () => Promise<Service[]>
  visit: (service: Service) => Promise<{ message: string }>
}
const common = serviceList()

type LinksProps = {
  select?: Props['select']
  entries: Service[]
  busy: boolean
  expanded: boolean
  open: (entry: Service) => void
  compact?: boolean
}
function Fold({
  label,
  expanded,
  render,
}: {
  label: string
  expanded: boolean
  render: () => React.ReactNode
}) {
  const [shown, setShown] = useState(expanded)
  return (
    <details open={shown} onToggle={(event) => setShown(event.currentTarget.open)}>
      <summary style={{ cursor: 'pointer' }}>{label}</summary>
      {shown && render()}
    </details>
  )
}
function ServiceGroups({ entries, busy, expanded, open, compact, select }: LinksProps) {
  return (
    <div className={compact ? 'ot-link-list' : 'ot-groups'}>
      {[...groupServices(entries)].map(([category, items]) => (
        <Fold
          key={category}
          label={category + ' · ' + items.length}
          expanded={expanded}
          render={() => (
            <div
              className="ot-entries"
              style={
                compact
                  ? { display: 'flex', gap: '6px 16px', flexWrap: 'wrap', padding: '4px 0 8px' }
                  : undefined
              }
            >
              {items.map((entry, i) => {
                const address = schoolAddress(entry),
                  path = nativePath(entry),
                  key = infoLookup(entry)
                function follow(event: React.MouseEvent) {
                  event.preventDefault()
                  if (!busy) open(entry)
                }
                const link = (
                  <a
                    key={i}
                    href={serviceHref(entry)}
                    rel="noreferrer noopener"
                    target="_blank"
                    title={path ? '插件内可用 · ' + path : '在校园窗口打开' + entry.name}
                    aria-label={'打开' + entry.name + '（' + category + '）'}
                    aria-disabled={busy}
                    onClick={follow}
                    style={
                      compact
                        ? { color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 3 }
                        : undefined
                    }
                  >
                    {compact ? (
                      entry.name
                    ) : (
                      <>
                        <b>{entry.name}</b>
                        <small>
                          {path
                            ? '插件内可用 · ' + path
                            : address
                              ? new URL(address).hostname
                              : 'INFO 应用导航'}
                        </small>
                        <span aria-hidden="true">↗</span>
                      </>
                    )}
                  </a>
                )
                if (!key || !select) return link
                return (
                  <div className="ot-query-entry" key={i}>
                    {link}
                    <button
                      type="button"
                      className="ot-text"
                      onClick={() => select(key)}
                      aria-label={'插件内查询' + key}
                    >
                      {infoTargets[key][1] === 'guide' ? '查看办理说明' : '插件内查询'}
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        />
      ))}
    </div>
  )
}

export function DirectoryPanel({ load, visit, select }: Props) {
  const [live, setLive] = useState<Service[]>()
  const [keyword, setKeyword] = useFilter('directory.keyword', '')
  const [category, setCategory] = useState('')
  const [pending, setPending] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const services = live ?? common
  const matches = findServices(services, keyword, category)
  function reset() {
    setNotice('')
    setError('')
  }
  async function run(entry?: Service) {
    if (pending) return
    setNotice('')
    setError('')
    setPending(entry ? '正在打开「' + entry.name + '」…' : '正在读取 INFO 应用导航…')
    try {
      if (entry) setNotice((await visit(entry)).message)
      else {
        setLive(await load())
        setCategory('')
      }
    } catch (e) {
      setError((e as Error).message)
      if (!entry) {
        setLive(undefined)
        setCategory('')
      }
    } finally {
      setPending('')
    }
  }
  return (
    <section className="ot-services">
      <div className="ot-row ot-head ot-flex">
        <h2>办事导航</h2>
        <button disabled={!!pending} onClick={() => run()}>
          {live ? '刷新门户目录' : '读取我的门户目录'}
        </button>
      </div>
      <fieldset disabled={!!pending}>
        <div className="ot-row ot-search">
          <select
            aria-label="服务分类"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value)
              reset()
            }}
          >
            <option value="">全部分类</option>
            {Array.from(new Set(services.map((s) => s.category)), (label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
          <input
            type="search"
            aria-label="查找办事入口"
            value={keyword}
            maxLength={64}
            placeholder="搜索考试、续借、报修等"
            onChange={(e) => {
              setKeyword(e.target.value)
              reset()
            }}
          />
        </div>
        <div className="ot-row ot-quick">
          {['成绩单', '毕业要求', '访客预约', '发票', '挂号', '续借', '云盘'].map((label) => (
            <button
              key={label}
              className="ot-text"
              onClick={() => {
                setCategory('')
                setKeyword(label)
                reset()
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="ot-row ot-count ot-flex">
          <small>
            {live ? '本人 INFO 目录' : '常用入口'}与校方网站 · {matches.length} 项
          </small>
          {(keyword || category) && (
            <button
              className="ot-text"
              onClick={() => {
                setKeyword('')
                setCategory('')
                reset()
              }}
            >
              清空筛选
            </button>
          )}
        </div>
        <p>点击名称打开官网。插件内查询可先核对条件，申请、缴费等由本人办理。</p>
        {pending || notice ? (
          <p className="ot-status" role="status">
            {pending || notice}
          </p>
        ) : null}
        {error && (
          <p className="ot-error" role="alert">
            {error}
          </p>
        )}
        {!matches.length && (
          <p>
            {live
              ? '没有匹配项，请换关键词或清空筛选。'
              : '常用入口中没有匹配项。可登录后读取我的门户目录，或换关键词。'}
          </p>
        )}
        <ServiceGroups
          key={JSON.stringify([keyword, category, !!live])}
          entries={matches}
          expanded={!!keyword || !!category}
          busy={!!pending}
          open={run}
          select={select}
        />
      </fieldset>
    </section>
  )
}

type CallBlock = {
  argsRaw?: string
  call?: { argsRaw?: string }
  content?: { type: string; text?: string }[]
  isError?: boolean
  error?: { code?: string }
  meta?: { stopped?: boolean }
}
type ViewProps = { tool: string; phase: string; block: CallBlock; inspect?: () => void }
const states: Record<string, string> = {
  input: '参数有误',
  unverified: '列表未核实',
  permission: '当前身份无权限',
  portal: '门户待登录',
  partial: '部分结果',
  verification: '待本人验证',
  closed: '未开放',
  opened: '已打开页面',
  denied: '未批准，未执行',
  uncertain: '结果待核对，请勿重试',
  stopped: '操作已停止',
}
function parsed(text?: string) {
  try {
    return JSON.parse(text ?? '')
  } catch {
    return undefined
  }
}

// The client renders named links, not a page of ticket-bearing URLs for the model.
// Preserve the original call for inspection even for unknown or failed topics.
export function CampusCall({ tool, phase, block, inspect, load, visit }: ViewProps & Props) {
  const args = block.call?.argsRaw ?? block.argsRaw
  const params = useMemo(() => parsed(args), [args])
  const [expanded, setExpanded] = useState(false)
  const topic = tool === 'one_thu_campus' ? params?.topic : undefined
  const method =
    tool === 'one_thu_search'
      ? [params?.area, params?.action].filter(Boolean).join('/')
      : (topic ?? params?.operation)
  const result = block.content?.map((c) => c.text).join('\n')
  const done = phase === 'result'
  const stopped = block.error?.code === 'interrupted' || block.meta?.stopped
  const value = useMemo(
    () => (done && !stopped ? parsed(result?.replace(/^Error:\s*/, '')) : undefined),
    [done, stopped, result],
  )
  const data = !block.isError && topic === 'services' && value?.scope !== 'directory' ? value : undefined
  const record =
    !block.isError &&
    topic === 'records' &&
    typeof value?.source === 'string' &&
    Array.isArray(value.columns) &&
    Array.isArray(value.rows)
      ? value
      : undefined
  const status =
    block.isError || (value?.status === 'unverified' && value.kind === 'permission')
      ? value?.kind
      : value?.status
  const state = stopped
    ? '已停止'
    : !done
      ? '处理中'
      : Object.hasOwn(states, status)
        ? states[status]
        : block.isError
          ? '失败'
          : '已返回'
  const summary = ['清华校园', [tool, typeof method === 'string' ? method : ''].join(' ').trim(), state]
  if (topic === 'task' && Array.isArray(value?.completed) && Array.isArray(value.requested)) {
    summary.push('已核实 ' + value.completed.length + '/' + value.requested.length + ' 项')
    if (value.pages > 1) summary.push('第 ' + value.page + '/' + value.pages + ' 页')
    if (Array.isArray(value.missing) && value.missing.length)
      summary.push('待核对 ' + value.missing.join('、'))
  }
  if (record)
    summary.push(
      record.source,
      '第 ' + record.page + ' 页',
      '本页 ' + record.rows.length + ' 条 / 共 ' + record.matches + ' 条',
    )
  else if (Number.isInteger(value?.total)) summary.push('共 ' + value.total + (data ? ' 项' : ' 条'))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState('')
  const [live, setLive] = useState<Service[]>()
  async function run(entry?: Service) {
    if (busy) return
    setBusy(true)
    setFailed('')
    setMessage('')
    try {
      if (entry) setMessage((await visit(entry)).message)
      else setLive(await load())
    } catch (e) {
      setFailed((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const entries: Service[] = !expanded
    ? []
    : data?.groups
      ? Object.entries(data.groups).flatMap(([category, names]) =>
          Array.isArray(names)
            ? names.filter((name) => typeof name === 'string').map((name) => ({ category, name }))
            : [],
        )
      : data?.categories && data.source === '常用'
        ? common
        : (live ?? [])
  return (
    <div
      style={{
        fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
        fontWeight: 400,
        lineHeight: 1.75,
        overflowWrap: 'anywhere',
        color: 'var(--dsw-alias-label-secondary)',
      }}
    >
      <details className="ot-tool-call" onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary
          style={{
            cursor: 'pointer',
            color: 'var(--dsw-alias-label-tertiary)',
            fontWeight: 400,
            lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
          }}
        >
          {summary.join(' · ')}
        </summary>
        {!expanded ? null : record ? (
          <>
            {record.summary && (
              <div>
                {Object.entries(record.summary)
                  .map(([k, v]) => k + ' ' + v)
                  .join(' · ')}
              </div>
            )}
            <div style={{ overflowX: 'auto' }}>
              <table style={{ whiteSpace: 'nowrap', borderSpacing: '12px 4px', textAlign: 'left' }}>
                <thead>
                  <tr>
                    {record.columns.map((col: unknown, i: number) => (
                      <th key={i}>{String(col)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {record.rows.filter(Array.isArray).map((row: unknown[], i: number) => (
                    <tr key={i}>
                      {row.map((cell, j) => (
                        <td key={j} style={{ whiteSpace: 'normal', minWidth: '5em' }}>
                          {String(cell === '' || cell == null ? '—' : cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>{String(record.note ?? '')}</small>
          </>
        ) : data ? (
          <div>
            <div>
              办事导航 · {data.source === 'INFO' ? '本人门户' : '常用入口'}及校方网站 · 共 {data.total} 项
              {data.next ? '，本页 ' + entries.length + ' 项' : ''}
            </div>
            {data.categories && data.source === 'INFO' && !live && (
              <button disabled={busy} onClick={() => run()}>
                读取当前门户并展开分类
              </button>
            )}
            <ServiceGroups compact entries={entries} busy={busy} open={run} expanded={!!data.groups} />
            {!entries.length && !data.categories && <div>{data.hint}</div>}
            {(busy || message) && <div role="status">{busy ? '正在连接校园窗口…' : message}</div>}
            {failed && <div role="alert">{failed}</div>}
          </div>
        ) : (
          <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto', margin: '4px 0' }}>
            {value ? JSON.stringify(value, null, 2) : result || args}
          </pre>
        )}
        {expanded && inspect && (
          <button
            style={{
              background: 'none',
              padding: 0,
              border: 0,
              color: 'inherit',
              font: 'inherit',
              textDecoration: 'underline',
              textUnderlineOffset: 3,
              cursor: 'pointer',
            }}
            onClick={inspect}
          >
            查看调用记录
          </button>
        )}
      </details>
      {block.isError && (
        <div role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>
          {typeof value?.message === 'string' ? value.message : result || '操作失败，请展开查看。'}
        </div>
      )}
    </div>
  )
}
