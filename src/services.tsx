import React, { useState, useEffect, useRef } from 'react'
import { beijing, type CampusResult } from './shared.ts'
import { useFilter } from './panel-state.ts'
import { CalendarPanel } from './calendar-panel.tsx'
import { combineTerms, publishedTerms, schoolWeek, termName, weekLabel } from './academic-calendar.ts'
import type { CampusQuery } from './campus.ts'

const study = { agenda: '七日日程', calendar: '周历校历', courses: '网络学堂', rain: '雨课堂', oj: 'OJ 作业' }
const life = {
  card: '校园卡',
  electricity: '宿舍电费',
  network: '校园网',
  news: '清华新闻',
  buildings: '空教室',
}
const sub = { homework: '作业', notices: '公告', files: '课件' }
const labels = { ...study, ...life, ...sub, classrooms: '空教室' }
const thresholdKey = 'one-thu.cardThreshold'
const storedLimit = () => {
  try {
    return localStorage.getItem(thresholdKey) || '20'
  } catch {
    return '20'
  }
}
type Topic = CampusQuery['topic']
type Props = {
  mode: 'study' | 'life'
  active: boolean
  connected: boolean
  load: (request: CampusQuery) => Promise<CampusResult>
}

export function Services({ mode, active, connected, load }: Props) {
  const academic = mode === 'study'
  const [topic, setTopic] = useFilter<Topic>(mode + '.topic', academic ? 'agenda' : 'card', (topic) =>
    Object.hasOwn(sub, topic) ? 'courses' : topic === 'classrooms' ? 'buildings' : topic,
  )
  const [terms, setTerms] = useState(publishedTerms)
  const [date, setDate] = useFilter(mode + '.date', beijing())
  const [rain, setRain] = useFilter(mode + '.rain', false),
    [oj, setOj] = useFilter(mode + '.oj', false)
  const [display, setDisplay] = useFilter(mode + '.density', '实用')
  const [threshold, setThreshold] = useState(storedLimit)
  const [balance, setBalance] = useState<number>()
  const [result, setResult] = useState<CampusResult>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Error & { loginRequired?: boolean }>()
  useEffect(() => {
    if (connected) setFailure((previous) => (previous?.loginRequired ? undefined : previous))
  }, [connected])
  const [scope, setScope] = useState<CampusQuery>({ topic })
  const [caption, setCaption] = useState('')
  const last = useRef(0)
  const working = useRef(false)
  const detail = Object.hasOwn(sub, topic)
  const parent = detail ? 'courses' : topic === 'classrooms' ? 'buildings' : topic
  const agenda = topic === 'agenda'
  const clear = () => {
    setResult(undefined)
    setFailure(undefined)
  }
  async function query(request: CampusQuery, caption = '') {
    if (working.current) return
    if (request.newsId) setFailure(undefined)
    else {
      setTopic(request.topic)
      setScope(request)
      setCaption(caption)
      clear()
    }
    if (request.topic === 'calendar') return
    working.current = true
    setBusy(true)
    try {
      if (request.topic === 'card') {
        if (!threshold || Number(threshold) < 0 || Number(threshold) > 99999)
          throw Error('请输入 0 到 99999 元之间的预警线。')
        try {
          localStorage.setItem(thresholdKey, threshold)
        } catch {}
        last.current = Date.now()
      }
      const data = await load({
        ...request,
        ...(request.topic === 'agenda'
          ? { date: request.date ?? date, rain, oj }
          : request.topic === 'card'
            ? { threshold: Number(threshold) }
            : {}),
      })
      const term = data.calendar?.term
      if (term?.source === '网络学堂') setTerms((previous) => combineTerms([term, ...previous]))
      if (request.newsId) {
        const [article] = data.entries
        if (article?.newsId !== request.newsId) throw Error('未匹配到所选资讯，请刷新列表。')
        setResult((previous) => previous && ({
          ...previous, entries: previous.entries.map((entry) => entry.newsId === request.newsId ? article : entry),
        }))
      } else setResult(data)
      if (request.topic === 'card') setBalance(data.balance)
    } catch (e) {
      setFailure(e as Error)
    } finally {
      setBusy(false)
      working.current = false
    }
  }
  // After an explicit balance query, refresh only while this card page is visible.
  useEffect(() => {
    if (!active || topic !== 'card' || balance === undefined) return
    const refresh = () => {
      if (!document.hidden && Date.now() - last.current >= 300000) void query({ topic: 'card' })
    }
    const timer = setInterval(refresh, 300000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active, topic, balance, threshold])
  if (!active) return null
  const week = schoolWeek(date || beijing(), terms)
  return (
    <section>
      <div className="ot-head ot-row">
        <h2>{academic ? '学习与日程' : '校园生活'}</h2>
        <small>校园服务 · 只读</small>
      </div>
      <fieldset disabled={busy}>
        <div className="ot-row ot-seg ot-flex">
          {Object.entries(academic ? study : life).map(([key, label]) => (
            <button key={key} aria-pressed={parent === key} onClick={() => query({ topic: key as Topic })}>
              {label}
            </button>
          ))}
        </div>
        {topic === 'calendar' ? (
          <CalendarPanel
            initial={date}
            terms={terms}
            onTerms={(extra) => setTerms(combineTerms(extra))}
            load={load}
            onAgenda={(monday) => {
              setDate(monday)
              void query({ topic: 'agenda', date: monday })
            }}
          />
        ) : (
          <div className="ot-row ot-flex ot-filters">
            {agenda && (
              <>
                <input
                  aria-label="起始日期"
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value)
                    clear()
                  }}
                />
                <label className="ot-row">
                  <input
                    type="checkbox"
                    checked={rain}
                    onChange={(e) => {
                      setRain(e.target.checked)
                      clear()
                    }}
                  />
                  雨课堂
                </label>
                <label className="ot-row">
                  <input
                    type="checkbox"
                    checked={oj}
                    onChange={(e) => {
                      setOj(e.target.checked)
                      clear()
                    }}
                  />
                  OJ
                </label>
                <div className="ot-row ot-seg">
                  {['极简', '实用', '完整'].map((name) => (
                    <button key={name} aria-pressed={display === name} onClick={() => setDisplay(name)}>
                      {name}
                    </button>
                  ))}
                </div>
              </>
            )}
            {detail && (
              <>
                <b>{caption}</b>
                {Object.entries(sub).map(([key, label]) => (
                  <button
                    key={key}
                    aria-pressed={topic === key}
                    onClick={() => query({ ...scope, topic: key as Topic }, caption)}
                  >
                    {label}
                  </button>
                ))}
              </>
            )}
            {topic === 'card' && (
              <label className="ot-row">
                余额预警线
                <input
                  type="number"
                  min="0"
                  max="99999"
                  step="0.01"
                  value={threshold}
                  onChange={(e) => {
                    setThreshold(e.target.value)
                    clear()
                  }}
                />
                元
              </label>
            )}
            {topic === 'classrooms' && (
              <>
                <b>{caption}</b>
                <label className="ot-row">
                  教学周
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={scope.week ?? ''}
                    onChange={(e) => {
                      clear()
                      setScope({ ...scope, week: Number(e.target.value) })
                    }}
                  />
                </label>
                <select
                  aria-label="星期"
                  value={scope.weekday ?? 0}
                  onChange={(e) => {
                    clear()
                    setScope({ ...scope, weekday: Number(e.target.value) || undefined })
                  }}
                >
                  <option value="0">全周</option>
                  {[...'一二三四五六日'].map((n, i) => (
                    <option key={i} value={i + 1}>
                      周{n}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="大节"
                  value={scope.period ?? 0}
                  onChange={(e) => {
                    clear()
                    setScope({ ...scope, period: Number(e.target.value) || undefined })
                  }}
                >
                  <option value="0">全天</option>
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      第 {n} 大节
                    </option>
                  ))}
                </select>
              </>
            )}
            <button className="ot-primary" onClick={() => query(scope, caption)}>
              {result ? '刷新' : '查询' + labels[topic]}
            </button>
            {topic === 'news' && (
              <>
                <button
                  disabled={(scope.page ?? 1) <= 1}
                  onClick={() => query({ topic, page: scope.page! - 1 })}
                >
                  上一页
                </button>
                <button
                  disabled={!result?.entries.length || (scope.page ?? 1) >= 100}
                  onClick={() => query({ topic, page: (scope.page ?? 1) + 1 })}
                >
                  下一页
                </button>
              </>
            )}
          </div>
        )}
      </fieldset>
      {agenda && date && (
        <button
          className="ot-text ot-agenda-calendar"
          onClick={() => query({ topic: 'calendar' })}
          disabled={busy}
        >
          {week.term ? termName(week.term) + ' · ' : ''}
          {weekLabel(week)}　查看周历 ›
        </button>
      )}
      {balance !== undefined && balance < Number(threshold) && (
        <p className="ot-error" role="alert">
          校园卡余额偏低，上次查询为 {balance.toFixed(2)} 元。余额恢复后刷新将自动撤回提醒。
        </p>
      )}
      {busy && (
        <p role="status" className="ot-status">
          {agenda ? '正在汇总课表、个人日程和各门待交作业，请稍候…' : '查询中…'}
        </p>
      )}
      {failure && (
        <p role="alert" className="ot-error">
          {failure.message}
        </p>
      )}
      {topic !== 'calendar' && !busy && !result && (
        <div className="ot-note">
          <b>{academic ? '学习安排' : '校园服务'}</b>
          <p>
            {academic
              ? '查看一周的课表、作业截止和个人安排。点击「网络学堂」按课程看作业、公告、课件。可按需加入雨课堂与 OJ 作业。'
              : '校园卡页首次查询后，在页面可见时每五分钟更新一次余额。也可以按教学楼查空教室。'}
          </p>
          <small>
            {academic
              ? '网络学堂、雨课堂或 OJ 需要验证时会打开校园窗口。请核对各标签页，完成验证后重新查询。'
              : '宿舍电费或校园网需要单独验证时会打开校园窗口。验证后请重新查询。'}
          </small>
        </div>
      )}
      {result && (
        <>
          {agenda && (
            <div className="ot-row ot-count">
              <b>七天内待交或待核对 {result.entries.filter((e) => e.pending).length} 项</b>
              <small>从 {date} 起</small>
            </div>
          )}
          {result.notes.map((n, i) => (
            <p key={i} className="ot-status">
              {n}
            </p>
          ))}
          {!result.entries.length && (
            <p>{result.notes.length ? '当前没有可显示的数据，请核对上方提示。' : '未查到匹配记录。'}</p>
          )}
          {result.entries.map((r, i) => (
            <article className="ot-row ot-flex" key={i}>
              <div className="ot-line">
                <small className={r.pending ? 'ot-due' : ''}>
                  {r.pending ? '待交核对' : r.kind}　{r.time}
                </small>
                <b>{r.title}</b>
                {(!agenda || display !== '极简') && r.detail && <p>{r.detail}</p>}
                {r.newsId && !r.body && !r.attachments?.length && (
                  <button className="ot-text" disabled={busy} onClick={() => query({ topic: 'news', newsId: r.newsId })}>
                    {r.bodyIssue ? '重查正文' : '查看正文'}
                  </button>
                )}
                {(r.body || !!r.attachments?.length) && (
                  <details className="ot-notice" open={r.newsId ? true : undefined}>
                    <summary>{r.newsId ? '资讯正文' : '公告正文'}</summary>
                    {r.bodySource && <small>{r.bodySource}{r.bodyMethod === 'ocr' ? ' · 本机图片识别' : ''}</small>}
                    {r.bodySource && r.bodyIssue && <small>{r.bodyIssue}</small>}
                    {r.body && <p>{r.body}</p>}
                    {r.attachments?.map((file, index) => <p key={index}>附件 · {file}</p>)}
                  </details>
                )}
                {!r.bodySource && r.bodyIssue && <small>{r.bodyIssue}</small>}
                {agenda && display === '完整' && (
                  <small>
                    {r.kind === '作业'
                      ? '以上为截止时间，请在课程平台核对提交状态。'
                      : r.kind === '课程'
                        ? '来源 · 教务课表'
                        : '来源 · 校园个人日程'}
                  </small>
                )}
              </div>
              {r.courseId && (
                <div className="ot-row">
                  {Object.entries(sub).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => query({ topic: key as Topic, courseId: r.courseId }, r.title)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {r.building && (
                <button
                  onClick={() =>
                    query(
                      {
                        topic: 'classrooms',
                        building: r.building,
                        week: r.week,
                        weekday: new Date(beijing()).getUTCDay() || 7,
                      },
                      r.title,
                    )
                  }
                >
                  查空教室
                </button>
              )}
            </article>
          ))}
        </>
      )}
    </section>
  )
}
