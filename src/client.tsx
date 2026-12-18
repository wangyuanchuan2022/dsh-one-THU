import React, { useState, useRef, useEffect } from 'react'
import css from './panel.css'
import gate from './gate.svg'
import { SportDirectory, CourtBoard, type CourtView } from './sport-panel.tsx'
import { clearFilters, prepareInfoQuery, useFilter } from './panel-state.ts'
import { Services } from './services.tsx'
import { CampusCall, DirectoryPanel } from './directory-panel.tsx'
import { RecordPanel } from './record-panel.tsx'
import type { CampusResult, ReadTiming } from './shared.ts'
import {
  beijing,
  courseCategories,
  windowsTarget,
  operations,
  titles,
  semester,
  activities,
  libraries,
  rankName,
  route,
  overlaps,
  type Area,
  type Row,
  type Op,
  type CourseCategory,
  type Result,
  type Ratings,
} from './shared.ts'
import type { Query, Change } from './input.ts'
import zh from '../locale/zh.json'
import en from '../locale/en.json'

const paths = {
  campus:
    'M6 21V4h4V3h4v1h4v17M4.8 8h14.4M9 21v-7a3 3 0 0 1 6 0v7M6 10q0 4-5 4v7m17-11q0 4 5 4v7M1 18a2.5 2.5 0 0 1 5 0m12 0a2.5 2.5 0 0 1 5 0',
  course: 'M2 5q5-2 10 1 5-3 10-1v14q-5-2-10 1-5-3-10-1V5zm10 1v14',
  sport: 'M20 5a10 10 0 1 1-16 0 10 10 0 0 1 16 0zM5 5l14 14M5 19 19 5M2 11q11 0 11 11M11 2q0 11 11 11',
  space: 'M4 3h12v18H4zM2 21h20M16 7h4v14M12 12v1',
  seat: 'M5 12V6q0-3 3-3h8q3 0 3 3v6M4 18v3m16-3v3M4 10a2 2 0 0 1 2 2v2h12v-2a2 2 0 0 1 4 0v4q0 2-2 2H4q-2 0-2-2v-4a2 2 0 0 1 2-2z',
  room: 'M15 21v-2q0-5-6-5t-6 5v2M9 3a4 4 0 1 0 .01 8A4 4 0 0 0 9 3M16 4q5 3 0 6m1 4q5 1 4 7',
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0zm-2 6 6 6',
  list: 'M4 6l1 1 2-3m4 2h9M4 12l1 1 2-3m4 2h9M4 18l1 1 2-3m4 2h9',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  close: 'M6 6l12 12M18 6 6 18',
  refresh: 'M20 11a8 8 0 1 0-2 7M20 5v6h-6',
  date: 'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18',
  login: 'M10 4h10v16H10M3 12h12m-5-5 5 5-5 5',
}
function Icon({ name = 'campus', size = 17 }: { name?: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

type ModalState = { operation: Op; row?: Row; plan?: Result }
type Draft = { row: Row; flag?: CourseCategory; rank: number }
type Mode = 'catalog' | 'search' | 'mine' | 'drafts' | 'lotteries' | 'timetable'
const tips = {
  course: '先完成校园登录。已保留登录时可直接查询。选课前可核对课序号、志愿和时间冲突。',
  sport:
    '在「场馆目录」选择分馆，或直接搜索。乒乓球等项目可按场地和时间查看。健身团课、体能训练和辅导课从目录前往校方办理。',
  seat: '查看今天或明天的空座，选择阅览区后在学校座位图上本人选座。',
  space: '按房间类型查找空闲时段，留空可查全部。提交时请填写除本人以外的成员学号。',
  room: '学校开放网页授权时可查询、申请。C 楼及南区活动室未开放网页授权时，请按校方指引在「学生清华」小程序内办理。',
}
const examples = {
  course: ['微积分', '线性代数', '程序设计', '大学英语'],
  sport: ['乒乓球', '羽毛球', '网球', '游泳', '篮球', '台球', '壁球', '匹克球', '冰雪中心', '操房', '荣誉室'],
  space: ['研讨间', '单人间', '双人舱'],
  room: ['C200'],
  seat: [],
}
const terms = Array.from({ length: 9 }, (_, i) => {
  const y = Number(semester().slice(0, 4)) + 1 - Math.floor(i / 3)
  return y + '-' + (y + 1) + '-' + (3 - (i % 3))
})
const Ranks = () => (
  <>
    {[1, 2, 3].map((n) => (
      <option key={n} value={n}>
        {rankName(n)}
      </option>
    ))}
  </>
)
async function call<T = Result>(method: string, params: unknown): Promise<T> {
  const res = await fetch(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-one-thu': 'panel' },
    body: JSON.stringify({ method, params }),
  })
  const result = await res.json().catch(() => null)
  if (
    method === 'campus' ||
    method === 'records' ||
    method === 'directory' ||
    method === 'visit' ||
    (method === 'query' && !['status', 'login'].includes((params as Query).action))
  )
    window.dispatchEvent(new Event('one-thu-read'))
  if (
    method === 'confirm' ||
    (method === 'records' && result?.kind === 'verification') ||
    method === 'visit' ||
    (method === 'query' && (result?.kind === 'verification' || (params as Query).action === 'verify')) ||
    (method === 'campus' &&
      [
        'rain',
        'oj',
        'network',
        'electricity',
        'calendar',
        'agenda',
        'courses',
        'homework',
        'notices',
        'files',
      ].includes((params as { topic: string }).topic))
  )
    window.dispatchEvent(new Event('one-thu-handoff'))
  if (!res.ok || !result || result.error)
    throw Object.assign(Error(result?.error || '无法连接清华校园插件，请检查 DSH 连接。'), {
      loginRequired: result?.loginRequired === true,
      kind: result?.kind,
    })
  return result
}
const directoryProps: React.ComponentProps<typeof DirectoryPanel> = {
  load: () => call('directory', {}),
  visit: (entry) => call('visit', entry),
}
const recordProps: React.ComponentProps<typeof RecordPanel> = {
  read: (params) => call('records', params),
  courses: () => call('campus', { topic: 'courses' }),
  terms,
}
function ServiceDesk() {
  const [direct, setDirect] = useFilter('directory.direct', false)
  return (
    <>
      <div className="ot-row ot-seg ot-desk">
        <button aria-pressed={!direct} onClick={() => setDirect(false)}>
          校方入口
        </button>
        <button aria-pressed={direct} onClick={() => setDirect(true)}>
          直接查询
        </button>
      </div>
      {direct ? (
        <RecordPanel {...recordProps} />
      ) : (
        <DirectoryPanel {...directoryProps} select={(key) => {
          prepareInfoQuery(key)
          setDirect(true)
        }} />
      )}
    </>
  )
}
function Dialog({ children, close }: { children: React.ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="ot-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      {children}
    </dialog>
  )
}
function CourseRatings({ data, teacher, close }: { data: Ratings; teacher: string; close: () => void }) {
  const selected = (t: string) => teacher && t.replace(/\s/g, '') === teacher.replace(/\s/g, '')
  return (
    <Dialog close={close}>
      <div className="ot-scores">
        <div className="ot-row">
          <h2 id="ot-title">{data.name} · 评分</h2>
          <button onClick={close} aria-label="关闭评分">
            <Icon name="close" />
          </button>
        </div>
        <small>
          {[data.code, data.section && '课序号 ' + data.section, data.semester, teacher]
            .filter(Boolean)
            .join(' · ')}
        </small>
        <h3>校方教评 · 历史推荐度</h3>
        {data.official.map((r, i) => (
          <details key={i} open={!!selected(r.teacher)}>
            <summary>
              <strong>{r.teacher}</strong>　{r.mean.toFixed(2)} / 7 · {r.count} 人
            </summary>
            <p>6–7 分占 {r.highPercent}%</p>
            {r.counts.map((count, n) => (
              <div className="ot-histogram" key={n}>
                <span>{n + 1} 分</span>
                <meter aria-label={n + 1 + ' 分人数'} min={0} max={r.count} value={count} />
                <span>{count} 人</span>
              </div>
            ))}
          </details>
        ))}
        {!data.official.length && <p>暂无可核对的教师分布</p>}
        <h3>本班教师 · 课程社区评分</h3>
        {data.community.map((g) => (
          <div key={g.communityId} className="ot-department">
            <b>
              {g.teacher} · {g.department || '院系未标注'}
            </b>
            <p>
              <strong>{g.mean.toFixed(2)} / 5</strong> · {g.count} 条点评
            </p>
            <small>社区条目 #{g.communityId}</small>
          </div>
        ))}
        {data.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        <small>
          社区按完整课名和教师匹配，可能包含其他学期同一教师的点评。来源为
          <a href="https://thubook.help/thucourse/" target="_blank" rel="noreferrer">
            THU选课社区
          </a>
          贡献者 ·{' '}
          <a href="https://creativecommons.org/licenses/by-nc/4.0/deed.zh" target="_blank" rel="noreferrer">
            CC BY-NC 4.0
          </a>
        </small>
      </div>
    </Dialog>
  )
}
function Workspace({ area, active }: { area: Area; active: boolean }) {
  const course = area === 'course'
  const [program, setProgram] = useFilter(area + '.program', false)
  const [mode, setMode] = useFilter<Mode>(area + '.tab', 'search')
  const [selectedSemester, setSelectedSemester] = useFilter(area + '.term', semester())
  const [date, setDate] = useFilter(area + '.date', beijing())
  const [lib, setLib] = useFilter(area + '.library', '35')
  const [by, setBy] = useFilter<Query['by']>(area + '.by', 'name')
  const [key, setKey] = useFilter(area + '.keyword', '')
  const [available, setAvailable] = useFilter(area + '.available', false)
  const [room, setRoom] = useFilter(area + '.filters', {
    people: '',
    durationMinutes: '',
    start: '',
    end: '',
  })
  const [serviceState, setServiceState] = useState<Result['serviceState']>()
  const [retry, setRetry] = useState<{ action: Mode; p: number; keyword: string }>()
  const [views, setViews] = useState<Record<number, CourtView>>({})
  const [results, setResults] = useState<Result>()
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState('')
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft[]>([])
  const [scores, setScores] = useState<{ data: Ratings; teacher: string }>()
  const [waitlist, setWaitlist] = useState(false)
  const [modal, setModal] = useState<ModalState>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const [receipt, setReceipt] = useState<Result>()
  const lock = useRef(false)
  // Keep fast tab switching, but do not let an old availability table stand in for a fresh check.
  useEffect(() => {
    if (course || mode !== 'search' || !results) return
    const timer = setTimeout(() => {
      setResults(undefined)
      setFeedback('空闲信息已过期，保留了筛选条件，请重新查询。')
    }, 300000)
    return () => clearTimeout(timer)
  }, [course, mode, results])
  // Keep the hook state when switching sections, not a hidden DOM for every result.
  if (!active) return null
  const search = mode === 'search'
  const dates = Array.from({ length: area === 'seat' ? 2 : 7 }, (_, i) => beijing(i))
  const danger = modal && ['cancel', 'remove', 'revoke', 'drop'].includes(modal.operation)
  const tabs: Mode[] = course
    ? ['search', 'mine', 'timetable']
    : area === 'room'
      ? ['search', 'mine', 'drafts']
      : area === 'sport'
        ? ['search', 'catalog', 'mine', 'lotteries']
        : ['search', 'mine']
  const empty = () => {
    setRetry(undefined)
    setServiceState(undefined)
    setViews({})
    setResults(undefined)
    setFeedback('')
    setError('')
    setReceipt(undefined)
    setPage(1)
  }
  const field = (k: string) => ({
    value: fields[k] ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setFields({ ...fields, [k]: e.target.value }),
  })
  async function act(label: string, fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setLoading(label)
    setFeedback('')
    setError('')
    setReceipt(undefined)
    try {
      await fn()
    } catch (e) {
      const msg = (e as Error).message
      setError(msg)
    } finally {
      setLoading('')
      lock.current = false
    }
  }
  function read(action: Mode, p = 1, keyword = key, searchBy = by, onlyAvailable = available) {
    setProgram(false)
    empty()
    setMode(action)
    void act('正在查询…', async () => {
      const params: Query = {
        action,
        area,
        ...(course ? { semester: selectedSemester } : { date }),
        ...(action === 'search'
          ? {
              ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
              ...(course ? { by: searchBy, page: p, available: onlyAvailable } : {}),
              ...(area === 'seat' ? { library: lib } : {}),
              ...(area === 'space'
                ? {
                    people: room.people ? Number(room.people) : undefined,
                    durationMinutes: room.durationMinutes ? Number(room.durationMinutes) : undefined,
                    start: room.start || undefined,
                    end: room.end || undefined,
                  }
                : {}),
            }
          : {}),
      }
      const data = await call('query', params).catch((error) => {
        if (error.kind === 'closed') setServiceState('未开放')
        if (error.kind === 'verification' && (course || area === 'space')) {
          setServiceState('待本人验证')
          setRetry({ action, p, keyword })
        }
        throw error
      })
      setServiceState(data.serviceState)
      if (data.serviceState === '待本人验证') setRetry({ action, p, keyword })
      setResults(data)
      setPage(p)
      setFeedback(data.message ?? '')
    })
  }
  function compare(row: Row) {
    void act('正在核对教师教评和课程社区评分…', async () => {
      const result = await call('query', {
        area: 'course',
        action: 'ratings',
        semester: selectedSemester,
        keyword: row.title,
        courseCode: row.course!.code,
        section: row.course!.seq,
      })
      if (!result.ratings) throw Error('未取得评分，请稍后再查。')
      setScores({ data: result.ratings, teacher: row.course!.teacher })
    })
  }
  function add(row: Row) {
    const flag = row.course!.flag
    const rank =
      !flag || !draft.some((d) => d.flag === flag && d.rank === 1)
        ? 1
        : draft.filter((d) => d.flag === flag && d.rank === 2).length < (flag === 'sports' ? 1 : 2)
          ? 2
          : 3
    setDraft([...draft, { row, flag, rank }])
  }
  function edit(index: number, patch: Partial<Draft>) {
    setDraft(draft.map((d, i) => (i === index ? { ...d, ...patch } : d)))
  }
  function open(operation: Op, row?: Row) {
    setError('')
    const initial: Record<string, string> = {
      rank: row?.course?.rank === 1 ? '2' : '1',
      type: activities[0],
      participants: '2',
    }
    if (row?.start && row.end) {
      initial.start = row.start
      const hour = Number(row.start.slice(0, 2)) + 1
      initial.end = [String(hour).padStart(2, '0') + row.start.slice(2), row.end].sort()[0]
    }
    setFields(initial)
    setModal({ operation, row })
  }
  function close() {
    if (lock.current) return
    if (modal?.plan) void call('discard', { ticket: modal.plan.ticket }).catch(() => {})
    setError('')
    setModal(undefined)
    setFields({})
  }
  function preview() {
    const { operation, row } = modal!
    const change: Change = {
      operation,
      items: row
        ? [{ ref: row.ref, ...(operation === 'rank' ? { rank: Number(fields.rank) } : {}) }]
        : draft.map(({ row, flag, rank }) => ({ ref: row.ref, flag, rank })),
    }
    if (operation === 'enroll') change.waitlist = waitlist
    if (operation === 'reserve') {
      Object.assign(change, { start: fields.start, end: fields.end })
      if (area === 'space') change.members = (fields.members || '').split(/[,，\s]+/).filter(Boolean)
      else
        Object.assign(change, {
          type: fields.type,
          participants: Number(fields.participants),
          organizer: fields.organizer,
          usage: fields.usage,
          subject: fields.subject,
        })
    }
    void act('核对中…', async () => {
      const plan = await call('preview', change)
      setModal({ operation, row, plan })
    })
  }
  function confirm() {
    const { operation, plan } = modal!
    setModal(undefined)
    setFields({})
    void act(
      operation === 'sport' || operation === 'open' || operation === 'guide'
        ? '请在校园窗口核对信息，完成后可回到面板。'
        : '正在执行，请勿重复提交…',
      async () => {
        setResults(undefined)
        try {
          const response = await call('confirm', { ticket: plan!.ticket })
          setReceipt(response)
          if (operation === 'lottery') setMode('lotteries')
          if (response.uncertain) setError(response.message!)
        } catch (e) {
          throw Error((e as Error).message + ' 请先核对学校记录。')
        } finally {
          setDraft([])
          setWaitlist(false)
        }
      },
    )
  }
  const notice = (
    <>
      {loading && (
        <p role="status" className="ot-status">
          {loading}
        </p>
      )}
      {error && (
        <p role="alert" className="ot-error">
          {error}
        </p>
      )}
    </>
  )
  return (
    <section>
      {scores && <CourseRatings {...scores} close={() => setScores(undefined)} />}
      <div className="ot-row ot-head">
        <h2>{titles[area]}</h2>
        {(course || area === 'space') && <small>本次业务 · {serviceState ?? '尚未核验'}</small>}
      </div>
      <fieldset disabled={!!loading}>
        <div className="ot-row ot-modes">
          <div className={area === 'sport' ? 'ot-row ot-seg ot-sport-modes' : 'ot-row ot-seg ot-flex'}>
            {tabs.map((t) => (
              <button
                key={t}
                aria-pressed={!program && t === mode}
                onClick={() => {
                  setProgram(false)
                  if (t === 'search') {
                    empty()
                    setMode(t)
                  } else read(t)
                }}
              >
                {t === 'search'
                  ? course
                    ? '查找课程'
                    : '查空闲'
                  : t === 'catalog'
                    ? '场馆目录'
                    : t === 'mine'
                      ? course
                        ? '已选课程'
                        : '我的预约'
                      : t === 'timetable'
                        ? '周课表'
                        : t === 'lotteries'
                          ? '抽签记录'
                          : '草稿箱'}
              </button>
            ))}
            {course && (
              <button
                aria-pressed={program}
                onClick={() => {
                  empty()
                  setProgram(true)
                }}
              >
                培养方案
              </button>
            )}
          </div>
          {mode === 'catalog' && (
            <label className="ot-row">
              查询日期
              <input
                type="date"
                min={beijing()}
                value={date}
                onChange={(e) => setDate(e.target.value || beijing())}
              />
            </label>
          )}
          {course && (
            <select
              aria-label="学期"
              value={selectedSemester}
              onChange={(e) => {
                empty()
                setDraft([])
                setSelectedSemester(e.target.value)
                setMode('search')
              }}
            >
              {terms.map((t) => (
                <option key={t} value={t}>
                  {t.slice(0, 9)} {['', '秋季', '春季', '夏季'][Number(t.at(-1))]}
                </option>
              ))}
            </select>
          )}
        </div>
        {course && program && (
          <RecordPanel
            {...recordProps}
            key={selectedSemester}
            term={selectedSemester}
            drafts={draft.map((d) => d.row.course!.code)}
            find={(code) => {
              setBy('code')
              setKey(code)
              setAvailable(false)
              read('search', 1, code, 'code', false)
            }}
          />
        )}
        <div hidden={program} className={course ? 'ot-grid' : ''}>
          <div className="ot-main">
            {search && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  read('search')
                }}
              >
                {!course && (
                  <div className="ot-row ot-days">
                    {dates.map((d, i) => (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={d === date}
                        onClick={() => {
                          empty()
                          setDate(d)
                        }}
                      >
                        <small>
                          {i === 0
                            ? '今天'
                            : i === 1
                              ? '明天'
                              : '周' + '日一二三四五六'[new Date(d).getUTCDay()]}
                        </small>
                        {d.slice(5).replace('-', '/')}
                      </button>
                    ))}
                    <input
                      aria-label="预约日期"
                      type="date"
                      min={beijing()}
                      max={area === 'seat' ? beijing(1) : undefined}
                      value={date}
                      onChange={(e) => {
                        empty()
                        setDate(e.target.value)
                      }}
                      required
                    />
                  </div>
                )}
                {area === 'space' && (
                  <div className="ot-row ot-flex ot-room-filter">
                    {(
                      [
                        ['people', '总人数'],
                        ['durationMinutes', '连续分钟'],
                        ['start', '最早开始'],
                        ['end', '最晚结束'],
                      ] as const
                    ).map(([name, label]) => {
                      const clock = name === 'start' || name === 'end'
                      return (
                        <label key={name}>
                          {label}
                          <input
                            type={clock ? 'time' : 'number'}
                            min={clock ? undefined : 1}
                            max={clock ? undefined : name === 'people' ? 1000 : 1440}
                            value={room[name]}
                            placeholder={clock ? undefined : '不限'}
                            onChange={(e) => {
                              empty()
                              setRoom({ ...room, [name]: e.target.value })
                            }}
                          />
                        </label>
                      )
                    })}
                  </div>
                )}
                <div className="ot-row ot-search">
                  {course && (
                    <select
                      aria-label="检索类型"
                      value={by}
                      onChange={(e) => {
                        empty()
                        setBy(e.target.value as Query['by'])
                      }}
                    >
                      <option value="name">课名</option>
                      <option value="teacher">教师</option>
                      <option value="code">课号</option>
                    </select>
                  )}
                  {area === 'seat' ? (
                    <select
                      aria-label="馆舍"
                      value={lib}
                      onChange={(e) => {
                        empty()
                        setLib(e.target.value)
                      }}
                    >
                      {Object.entries(libraries).map(([id, title]) => (
                        <option key={id} value={id}>
                          {title}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      aria-label="关键词"
                      value={key}
                      onChange={(e) => {
                        empty()
                        setKey(e.target.value)
                      }}
                      maxLength={100}
                      required={course || area === 'sport'}
                      placeholder={
                        course
                          ? by === 'teacher'
                            ? '输入教师姓名'
                            : by === 'code'
                              ? '输入课程号'
                              : '输入课程名称'
                          : area === 'sport'
                            ? '输入运动项目或场馆名称'
                            : area === 'space'
                              ? '房间类型，留空查全部'
                              : '房间名称或位置，留空查全部'
                      }
                    />
                  )}
                  <button className="ot-primary">
                    <Icon name="search" />
                    {course ? '查课' : '查询空闲'}
                  </button>
                </div>
                <div className={'ot-row ot-quick' + (area === 'sport' ? ' ot-sport-quick' : '')}>
                  {course && (
                    <label className="ot-row">
                      <input
                        type="checkbox"
                        checked={available}
                        onChange={(e) => {
                          empty()
                          setAvailable(e.target.checked)
                        }}
                      />
                      仅看有余量
                    </label>
                  )}
                  {(!course || by === 'name') &&
                    examples[area].map((k) => (
                      <button
                        className="ot-text"
                        type="button"
                        key={k}
                        aria-pressed={area === 'sport' ? key === k : undefined}
                        onClick={() => {
                          empty()
                          setKey(k)
                        }}
                      >
                        {k}
                      </button>
                    ))}
                </div>
              </form>
            )}
            {!modal && notice}
            {feedback && (
              <p className="ot-status" role="status">
                {feedback}
              </p>
            )}
            {retry && (
              <div className="ot-row ot-flex ot-retry">
                <button
                  type="button"
                  onClick={() =>
                    void act('正在打开验证页…', async () => {
                      const data = await call('query', { area, action: 'verify' })
                      setFeedback(data.message ?? '请在校园窗口完成验证。')
                    })
                  }
                >
                  前往{titles[area]}验证
                </button>
                <button
                  className="ot-primary"
                  type="button"
                  onClick={() => read(retry.action, retry.p, retry.keyword)}
                >
                  验证后重查
                </button>
              </div>
            )}
            {receipt && (
              <div className="ot-note">
                <b>{receipt.uncertain ? '请核对处理结果' : '操作回执'}</b>
                {receipt.lines?.map((l, i) => (
                  <p key={i}>{l}</p>
                ))}
                <button
                  onClick={() =>
                    read(mode === 'drafts' || mode === 'lotteries' || mode === 'catalog' ? mode : 'mine')
                  }
                >
                  {mode === 'catalog' ? '返回场馆目录' : '查看最新记录'}
                  <Icon name="arrow" />
                </button>
              </div>
            )}
            {!results && !loading && !receipt && (
              <div className="ot-note">
                <b>{course ? '选课前准备' : '预约提示'}</b>
                <p>{tips[area]}</p>
                <small>
                  也可以在对话中说「
                  {
                    {
                      course: '帮我查下学期的微积分，列出有余量的班',
                      sport: '帮我查明天的羽毛球场',
                      seat: '看看北馆今天还有多少空座',
                      space: '查明天可以两个人用的研讨间',
                      room: '列出我的活动室申请和草稿',
                    }[area]
                  }
                  」
                </small>
              </div>
            )}
            {results?.schedule && (
              <>
                <div className="ot-row ot-count">
                  <b>常规周课表</b>
                  <button className="ot-text" onClick={() => read('timetable')}>
                    <Icon name="refresh" />
                    刷新
                  </button>
                </div>
                {results.schedule.map((lesson, i) => (
                  <article className="ot-row" key={i}>
                    <div className="ot-slot">
                      <b>{lesson.day}</b>
                      <small>{lesson.hours}</small>
                    </div>
                    <div className="ot-line">
                      <b>{lesson.title}</b>
                      <p>{lesson.detail}</p>
                    </div>
                  </article>
                ))}
              </>
            )}
            {results?.rows && (
              <>
                <div className="ot-row ot-count">
                  <span>
                    {mode === 'catalog'
                      ? (results.catalog?.length ?? 0) +
                        ' 个项目 · ' +
                        (results.catalog?.reduce((n, g) => n + g.venues.length, 0) ?? 0) +
                        ' 个分馆入口'
                      : results.grids
                        ? results.rows.length + ' 个可选场次'
                        : results.rows.length
                          ? '共 ' + results.rows.length + ' 条'
                          : '未查到匹配记录'}
                  </span>
                  <button className="ot-text" onClick={() => read(mode, page)}>
                    <Icon name="refresh" size={14} />
                    刷新
                  </button>
                </div>
                {results.catalog && (
                  <SportDirectory
                    catalog={results.catalog}
                    select={(name) => {
                      setKey(name)
                      read('search', 1, name)
                    }}
                  />
                )}
                {results.grids?.map((g, i) => (
                  <CourtBoard
                    key={JSON.stringify([g.title, g.mode])}
                    grid={g}
                    view={views[i]}
                    update={(value) => setViews({ ...views, [i]: value })}
                    rows={results.rows!}
                    date={date}
                    select={(row) => open('sport', row)}
                  />
                ))}
                {results.rows
                  .filter((row) => !row.court)
                  .map((row) => (
                    <article key={row.ref} className="ot-row">
                      <div>
                        <b>{row.title}</b>
                        <p>{row.detail}</p>
                        <small>{row.info}</small>
                      </div>
                      <div className="ot-row">
                        {row.course && <button onClick={() => compare(row)}>查看评分</button>}
                        {row.actions.map((operation) => {
                          const added =
                            operation === 'enroll' &&
                            draft.some((d) => d.row.course!.code === row.course!.code)
                          return (
                            <button
                              key={operation}
                              disabled={!!added || (operation === 'enroll' && draft.length >= 12)}
                              onClick={() => (operation === 'enroll' ? add(row) : open(operation, row))}
                            >
                              {added
                                ? '已加入'
                                : operation === 'enroll'
                                  ? '加入清单'
                                  : operation === 'reserve'
                                    ? '预约'
                                    : operations[operation]}
                            </button>
                          )
                        })}
                      </div>
                    </article>
                  ))}
                {course && search && (results.pages ?? 0) > 1 && (
                  <div className="ot-row ot-pages">
                    <button disabled={page === 1} onClick={() => read('search', page - 1)}>
                      上一页
                    </button>
                    {page} / {results.pages}
                    <button disabled={page === results.pages} onClick={() => read('search', page + 1)}>
                      下一页
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
          {course && (
            <aside>
              <div className="ot-row ot-count">
                <b className="ot-row">
                  <Icon name="list" />
                  选课清单
                </b>
                <small>
                  {draft.length} 门 · {draft.reduce((a, d) => a + d.row.course!.credits, 0)} 学分
                </small>
              </div>
              {!draft.length && (
                <div className="ot-empty">
                  <Icon size={32} name="course" />
                  <b>还没有待选课程</b>
                  <p>从查询结果加入课程后，在这里设置类别和志愿。</p>
                </div>
              )}
              {draft.map(({ row, flag, rank }, i) => (
                <div key={row.ref} className="ot-item">
                  <div className="ot-row">
                    <b>{row.title}</b>
                    <button
                      className="ot-text"
                      aria-label={'移除' + row.title}
                      onClick={() => setDraft(draft.filter((d) => d.row !== row))}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                  <p>{row.detail}</p>
                  <div className="ot-row">
                    <select
                      aria-label="课程类别"
                      value={flag ?? ''}
                      onChange={(e) => edit(i, { flag: e.target.value as CourseCategory })}
                    >
                      {!flag && (
                        <option value="" disabled>
                          请选择类别
                        </option>
                      )}
                      {Object.entries(courseCategories).map(([f, v]) => (
                        <option key={f} value={f}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="志愿"
                      value={rank}
                      onChange={(e) => edit(i, { rank: Number(e.target.value) })}
                    >
                      <Ranks />
                    </select>
                  </div>
                  {draft.slice(0, i).some((d) => overlaps(d.row.course!, row.course!)) && (
                    <small className="ot-error">与清单内课程时间重叠</small>
                  )}
                </div>
              ))}
              <label className="ot-row">
                <input type="checkbox" checked={waitlist} onChange={(e) => setWaitlist(e.target.checked)} />
                满员时允许自动候补
              </label>
              <button
                className="ot-primary"
                disabled={!draft.length || draft.some((item) => !item.flag)}
                onClick={() => open('enroll')}
              >
                核对并选课
                <Icon name="arrow" />
              </button>
            </aside>
          )}
        </div>
      </fieldset>
      {modal && (
        <Dialog close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!loading) modal.plan ? confirm() : preview()
            }}
          >
            <h2 id="ot-title">{modal.plan ? '确认操作' : operations[modal.operation]}</h2>
            {modal.plan ? (
              <>
                <b>{modal.plan.preview}</b>
                {modal.plan.lines?.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
                <small>本次确认单两分钟内有效，仅能使用一次。</small>
              </>
            ) : (
              <fieldset disabled={!!loading} className="ot-fields">
                {modal.row ? (
                  <>
                    <b>{modal.row.title}</b>
                    <p>
                      {modal.row.detail} · {modal.row.info}
                    </p>
                  </>
                ) : (
                  <p>将核对 {draft.length} 门课程及已选课的时间冲突。核对后仍需确认提交。</p>
                )}
                {modal.operation === 'rank' && (
                  <label>
                    目标志愿
                    <select {...field('rank')}>
                      <Ranks />
                    </select>
                  </label>
                )}
                {modal.operation === 'reserve' && (
                  <>
                    <div className="ot-row">
                      {['start', 'end'].map((k, i) => (
                        <label key={k}>
                          {i ? '结束时间' : '开始时间'}
                          <input
                            type="time"
                            required
                            min={modal.row?.start}
                            max={modal.row?.end}
                            {...field(k)}
                          />
                        </label>
                      ))}
                    </div>
                    {area === 'space' ? (
                      <label>
                        其他成员学号
                        <input placeholder="不含本人，多个学号用逗号隔开" {...field('members')} />
                      </label>
                    ) : (
                      <>
                        <label>
                          活动类型
                          <select {...field('type')}>
                            {activities.map((a) => (
                              <option key={a}>{a}</option>
                            ))}
                          </select>
                        </label>
                        {Object.entries({
                          organizer: '主办方',
                          participants: '参与人数',
                          subject: '活动主题',
                          usage: '活动内容',
                        }).map(([k, title]) => (
                          <label key={k}>
                            {title}
                            <input
                              required
                              maxLength={100}
                              type={k === 'participants' ? 'number' : 'text'}
                              min={1}
                              {...field(k)}
                            />
                          </label>
                        ))}
                      </>
                    )}
                  </>
                )}
              </fieldset>
            )}
            {notice}
            <div className="ot-row ot-buttons">
              <button type="button" disabled={!!loading} onClick={close}>
                返回
              </button>
              <button
                key={modal.plan?.ticket || 'preview'}
                disabled={!!loading}
                className={danger ? 'ot-danger' : 'ot-primary'}
              >
                {modal.plan ? '确认' + operations[modal.operation] : '核对详情'}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  )
}

function Diagnostics() {
  const [rows, setRows] = useState<ReadTiming[]>([])
  const [error, setError] = useState('')
  async function refresh() {
    try {
      setError('')
      const result = await call<{ history: ReadTiming[] }>('diagnostics', {})
      setRows(result.history)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <details
      className="ot-history"
      onToggle={(e) => {
        if (e.currentTarget.open) void refresh()
      }}
    >
      <summary>最近查询与耗时</summary>
      <p>北京时间 · 仅保留最近 24 条。场馆分步耗时已计入查询总耗时，部分步骤并行。这里不含模型等待或记忆检索。</p>
      <button type="button" className="ot-text" onClick={refresh}>
        刷新记录
      </button>
      {error && (
        <p role="alert" className="ot-error">
          {error}
        </p>
      )}
      {rows.map((row, i) => (
        <div className="ot-row ot-flex" key={i}>
          <small>{row.time}</small>
          <code>{row.method}</code>
          <span>{row.outcome}</span>
          <small>{row.ms} 毫秒</small>
        </div>
      ))}
    </details>
  )
}
function Panel({ t }: { t: (key: string) => string }) {
  const [area, setArea] = useFilter<Area | 'study' | 'life' | 'directory'>('panel.area', 'course')
  const [auth, setAuth] = useState<Result>()
  const [settingsError, setSettingsError] = useState('')
  const [pending, setPending] = useState(false)
  const [reset, setReset] = useState(0)
  const [exit, setExit] = useState(false)
  const [hide, setHide] = useState(false)
  const [remember, setRemember] = useState(false)
  const [defaultLogin, setDefaultLogin] = useState(true)
  const [warming, setWarming] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const warmed = useRef(false)
  const automatic = auth?.remembered ? !!auth.autoLogin : defaultLogin
  const [confirmLogin, setConfirmLogin] = useState(false)
  const [confirmWindows, setConfirmWindows] = useState(false)
  const version = useRef(0)
  const resetPanel = () => {
    clearFilters()
    setArea('course')
    setReset((i) => i + 1)
  }
  // Sync a login started in chat without opening a browser or disturbing a pending confirmation.
  useEffect(() => {
    let enabled = true
    const sync = async () => {
      if (!enabled || pending || document.hidden) return
      const request = ++version.current
      try {
        const status = await call('query', { area: 'course', action: 'status' })
        if (!enabled || request !== version.current) return
        // Once the user has seen a live window, closing it must not reopen it on focus.
        if (status.opened || !status.remembered || !status.autoLogin || status.loginPaused)
          warmed.current = true
        if (auth?.opened && !status.opened) resetPanel()
        if (status.opened || auth?.opened || status.remembered || auth?.remembered) setAuth(status)
        else setAuth((current) => current ?? {})
        setSettingsError('')
      } catch (error) {
        if (enabled && request === version.current) setSettingsError((error as Error).message)
      }
    }
    if (!auth && !pending) void sync()
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    if (auth?.remembered && !auth.opened) window.addEventListener('one-thu-read', sync)
    if (auth?.background) window.addEventListener('one-thu-handoff', sync)
    return () => {
      enabled = false
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('one-thu-read', sync)
      window.removeEventListener('one-thu-handoff', sync)
    }
  }, [pending, auth?.opened, auth?.remembered, auth?.background])
  useEffect(() => {
    if (
      pending ||
      warmed.current ||
      !auth?.remembered ||
      auth.opened ||
      !auth.autoLogin ||
      auth.loginPaused ||
      document.hidden
    )
      return
    warmed.current = true
    const request = ++version.current
    setWarming(true)
    void call('warmup', {})
      .then((status) => {
        if (version.current === request) setAuth(status)
      })
      .catch((error) => {
        if (version.current === request) setAuth({ ...auth, message: error.message })
      })
      .finally(() => setWarming(false))
  }, [auth, pending])
  async function connect(
    action:
      | 'login'
      | 'status'
      | 'close'
      | 'background'
      | 'enableLogin'
      | 'resumeLogin'
      | 'disableLogin'
      | 'chooseAccount'
      | 'enableWindows'
      | 'disableWindows',
  ) {
    warmed.current = true
    setChoosing(action === 'chooseAccount')
    // A different campus identity may be picked. Keep filters, discard personal results.
    if (action === 'chooseAccount') setReset((i) => i + 1)
    version.current++
    setPending(true)
    try {
      const windows = action === 'enableWindows' || action === 'disableWindows'
      const resume = action === 'resumeLogin'
      if (windows || resume || action === 'enableLogin' || action === 'disableLogin') {
        const preference = await call(resume ? 'resumeLogin' : windows ? 'windowsLogin' : 'autoLogin', {
          confirmed: true,
          enabled: resume || action === 'enableLogin' || action === 'enableWindows',
        })
        setAuth({ ...auth, ...preference })
        return
      }
      const connection =
        action === 'close' || action === 'background' || action === 'chooseAccount'
          ? await call(action, { confirmed: true })
          : action === 'login' && !auth?.opened && !auth?.remembered && remember
            ? await call('remember', { confirmed: true, ...(defaultLogin ? {} : { autoLogin: false }) })
            : await call('query', { area: 'course', action })
      setAuth(connection)
      if (action === 'close') {
        setRemember(false)
        setDefaultLogin(true)
      }
      if (action === 'close' || (auth?.opened && !connection.opened)) resetPanel()
    } catch (e) {
      if (!auth) setSettingsError((e as Error).message)
      else setAuth({ ...auth, message: (e as Error).message })
    } finally {
      setPending(false)
      setChoosing(false)
      setExit(false)
      setHide(false)
      setConfirmLogin(false)
      setConfirmWindows(false)
    }
  }
  const sections = { ...titles, study: '学习日程', life: '校园生活', directory: '办事导航' }
  return (
    <div className="ot-panel">
      <style>{css}</style>
      <div className="ot-wrap">
        <header>
          <div>
            <h1>{t('title')}</h1>
            <span className="ot-row">
              <Icon name="date" size={15} />
              {beijing().replace(/-/g, ' / ')}　周{'日一二三四五六'[new Date(beijing()).getUTCDay()]} ·
              北京时间
            </span>
          </div>
          <img className="ot-gate" src={gate} alt="" width={520} height={186} />
          <div className="ot-row ot-account">
            <button
              className="ot-text"
              title="检查连接"
              aria-label="检查连接"
              disabled={pending || warming || (!auth && !settingsError)}
              onClick={() => connect('status')}
            >
              <Icon name="refresh" size={14} />
              {auth?.connected && auth.background && <small>门户</small>}
              <span>{auth?.connected ? (auth.background ? '后台已连接' : '门户已连接') : '检查连接'}</span>
            </button>
            {auth && (
              <button className="ot-primary" disabled={pending || warming} onClick={() => connect('login')}>
                <Icon name="login" />
                {auth.opened ? '校园窗口' : auth.remembered ? '恢复登录' : '校园登录'}
              </button>
            )}
            {auth?.remembered && auth.connected && !auth.background && (
              <button disabled={pending || warming} onClick={() => setHide(true)}>
                转入后台
              </button>
            )}
            {(auth?.opened || auth?.remembered) && (
              <button disabled={pending || warming} onClick={() => setExit(true)}>
                退出
              </button>
            )}
            {auth && !auth.opened && !auth.remembered && (
              <label className="ot-row ot-remember" title="仅在本人的设备上启用，学校可能要求重新验证">
                <input
                  type="checkbox"
                  disabled={pending || warming}
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                在本机保留登录
              </label>
            )}
            {auth?.remembered && (
              <small className="ot-remember">{auth.background ? '正在后台运行' : '已启用本机保留登录'}</small>
            )}
          </div>
        </header>
        {!auth ? (
          <p className="ot-status" role="status">
            {settingsError && !pending ? settingsError + ' 请点「检查连接」重试。' : '正在读取登录设置…'}
          </p>
        ) : (
          <label className="ot-auto-login">
            <span>
              <b>自动登录</b>
              <small aria-live="polite">
                {warming
                  ? '正在后台连接校园门户…'
                  : !auth?.remembered && !remember
                    ? '仅在本机保留登录后生效'
                    : auth?.loginPaused
                      ? '上次登录未确认，已暂停重试。设置已保留。'
                      : automatic
                        ? auth?.windowsLogin
                          ? '后台优先恢复校园会话，登录最多提交一次'
                          : '打开面板时后台连接，仅在校园浏览器自动填充后尝试登录一次'
                        : '已关闭，仍可使用有效的校园会话'}
              </small>
            </span>
            <input
              type="checkbox"
              aria-label="自动登录"
              checked={automatic}
              disabled={pending || warming || (!auth?.remembered && !!auth?.opened)}
              onChange={(event) => {
                if (!auth?.remembered) setDefaultLogin(event.target.checked)
                else if (event.target.checked) setConfirmLogin(true)
                else void connect('disableLogin')
              }}
            />
          </label>
        )}
        {auth?.remembered && automatic && typeof auth.windowsLogin === 'boolean' && (
          <label className="ot-auto-login">
            <span>
              <b>Windows 凭据</b>
              <small>
                {auth.windowsLogin
                  ? '密码为空时使用本机凭据，替换页面记住的账号'
                  : '可选，开启前请先配置本机凭据'}
              </small>
            </span>
            <input
              type="checkbox"
              aria-label="Windows 凭据"
              checked={auth.windowsLogin}
              disabled={pending || warming || (auth.loginPaused && !auth.windowsLogin)}
              onChange={(e) => (e.target.checked ? setConfirmWindows(true) : void connect('disableWindows'))}
            />
          </label>
        )}
        {auth?.loginPaused && (
          <div className="ot-row ot-flex">
            <button disabled={pending || warming} onClick={() => setConfirmLogin(true)}>
              恢复自动登录
            </button>
            <small>请先核对账号或在校园窗口完成验证。</small>
          </div>
        )}
        {auth?.remembered && auth.opened && !auth.connected && automatic && !auth.loginPaused && !warming && (
          <div className="ot-row ot-flex">
            <button disabled={pending} onClick={() => connect('chooseAccount')}>
              选用已保存账号登录
            </button>
            <small>请在校园窗口选择账号，浏览器填好两项后自动登录一次。</small>
          </div>
        )}
        {remember && !auth?.opened && !auth?.remembered && (
          <p className="ot-status">
            仅限个人设备。将保留独立浏览器资料，查询时可在后台连接。确认退出后清除。
          </p>
        )}
        {confirmWindows && (
          <Dialog close={() => setConfirmWindows(false)}>
            <h2 id="ot-title">允许使用 Windows 凭据</h2>
            <p>在运行 DSH 的个人电脑上，打开「凭据管理器」→「Windows 凭据」→「添加普通凭据」。</p>
            <p>将 Internet 地址或网络地址填为</p>
            <p>
              <code style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{windowsTarget}</code>
            </p>
            <p>用户名和密码填写当前清华 ID 的登录信息。请只在 Windows 中填写，不要发到对话里。</p>
            <p>
              后台清华统一认证页的密码框为空时，插件会用这条凭据替换页面记住的账号，填写密码并尝试登录一次。请确认使用的是你的清华账号。同一
              Windows 用户运行的程序也可能读取此凭据。
            </p>
            <p>遇到二次验证请本人处理。关闭开关或退出插件不会删除 Windows 中的凭据。</p>
            <div className="ot-row ot-buttons">
              <button disabled={pending} onClick={() => setConfirmWindows(false)}>
                返回
              </button>
              <button className="ot-primary" disabled={pending} onClick={() => connect('enableWindows')}>
                已配置，允许使用
              </button>
            </div>
          </Dialog>
        )}
        {confirmLogin && (
          <Dialog close={() => setConfirmLogin(false)}>
            <h2 id="ot-title">{auth?.loginPaused ? '恢复自动登录' : '开启自动登录'}</h2>
            <p>
              仅限个人设备。下次后台连接时，浏览器填好账号和密码后，插件会在清华统一认证页点击一次「登录」。使用浏览器填充时，插件不读取密码。
            </p>
            <p>
              {auth?.loginPaused && auth.windowsLogin
                ? '已启用 Windows 凭据。密码框为空时，将用该凭据替换页面记住的账号并填写密码。'
                : 'Windows 凭据需另行开启。'}
              扫码和验证码由本人处理。提交后未确认成功会暂停重试，保留设置。
            </p>
            <div className="ot-row ot-buttons">
              <button disabled={pending} onClick={() => setConfirmLogin(false)}>
                返回
              </button>
              <button
                className="ot-primary"
                disabled={pending}
                onClick={() => connect(auth?.loginPaused ? 'resumeLogin' : 'enableLogin')}
              >
                {auth?.loginPaused ? '确认恢复' : '确认开启'}
              </button>
            </div>
          </Dialog>
        )}
        {hide && (
          <Dialog close={() => setHide(false)}>
            <h2 id="ot-title">转入后台</h2>
            <p>
              将关闭当前校园窗口，请先完成验证并保存填写的内容。之后可以直接查询，需要本人操作时点「校园窗口」。
            </p>
            <div className="ot-row ot-buttons">
              <button disabled={pending} onClick={() => setHide(false)}>
                返回
              </button>
              <button className="ot-primary" disabled={pending} onClick={() => connect('background')}>
                确认转入后台
              </button>
            </div>
          </Dialog>
        )}
        {exit && (
          <Dialog close={() => setExit(false)}>
            <h2 id="ot-title">退出校园登录</h2>
            <p>
              将关闭插件打开的校园窗口，清空当前面板结果、选课清单和未执行的确认单。已提交的申请和订单不会改变。
              {auth?.remembered && '同时删除本机保存的校园浏览器资料。'}
              {auth?.windowsLogin && '独立配置的 Windows 凭据请在凭据管理器中删除。'}
            </p>
            <div className="ot-row ot-buttons">
              <button onClick={() => setExit(false)}>返回</button>
              <button className="ot-danger" disabled={pending} onClick={() => connect('close')}>
                确认退出
              </button>
            </div>
          </Dialog>
        )}
        {auth && !warming && (pending || auth.message) && (
          <p className="ot-status" role="status">
            {choosing
              ? '请在浏览器中选择已保存的清华账号，最多等待 20 秒。'
              : pending
                ? '正在连接校园服务…'
                : auth?.message}
          </p>
        )}
        <nav aria-label="校园服务">
          {(Object.keys(sections) as (keyof typeof sections)[]).map((k) => (
            <button key={k} aria-pressed={area === k} onClick={() => setArea(k)}>
              <Icon
                name={k === 'study' ? 'date' : k === 'life' ? 'campus' : k === 'directory' ? 'list' : k}
                size={18}
              />
              {sections[k]}
            </button>
          ))}
        </nav>
        {area === 'directory' && <ServiceDesk key={'directory-' + reset} />}
        {(['study', 'life'] as const).map((k) => (
          <Services
            key={k + reset}
            mode={k}
            active={area === k}
            connected={!!auth?.connected}
            load={(params) => call<CampusResult>('campus', params)}
          />
        ))}
        {(Object.keys(titles) as Area[]).map((k) => (
          <Workspace area={k} key={k + reset} active={area === k} />
        ))}
        <Diagnostics key={reset} />
      </div>
    </div>
  )
}

export const inject = ['slots', 'locale']
export function apply(ctx: any) {
  const id = 'one-thu',
    locale = 'thuCampus'
  ctx.effect(() =>
    ctx.locale.register(locale, { zh: { title: zh.meta.title }, en: { title: en.meta.title } }),
  )
  const t = ctx.locale.bind(locale)
  for (const key of ['one_thu_search', 'one_thu_campus', 'one_thu_action']) {
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        { name: 'tool.call.toolview', key, locale },
        (props: React.ComponentProps<typeof CampusCall>) => (
          <CampusCall {...props} {...directoryProps} tool={key} />
        ),
      ),
    )
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id, locale }, Panel))
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id, order: 15, locale, label: () => t('title') },
      ({ size }: { size: number }) => <Icon size={size} />,
    ),
  )
}
