import React, { useState } from 'react'
import { semester, type CampusResult } from './shared.ts'
import {
  recordGroups,
  publicViews,
  dateColumns,
  usesServicePage,
  requiresCourse,
  type RecordName,
  type RecordRequest,
  type RecordPage,
} from './record-types.ts'
import { useFilter } from './panel-state.ts'
import { infoTargets, isInfoName } from './info-catalog.ts'

type Props = {
  read: (params: RecordRequest) => Promise<RecordPage>
  courses: () => Promise<CampusResult>
  term?: string
  terms: string[]
  find?: (code: string) => void
  drafts?: string[]
}
type Group = keyof typeof recordGroups
const instructions: Partial<Record<RecordName, string>> = {
  学分进度: '查看教务认定的学分和门数。点击课组名称查看课程。',
  未完成课组: '仅列校方未完成或待核对的课组。不同课组的学分可能重叠。',
  方案课程: '按课组、课号或课程名筛选，查看修读状态。',
  个人培养方案: '按校方方案顺序查看课程要求。详情缺失时会标出来源和未核实范围。',
  学期计划: '按课号与当前学期的已选课程对照。选中和修完是两种状态。',
  教学计划完成情况: '按学年、学期和所属课组核对课程与学分。成绩请单独查询。',
  文素学分: '按申请相关讲座、状态和申请日期核对。申请中的学分不计作已获得。',
  境外短期研修信息: '仅查询教务当前显示的研修信息。申请进度可另查「海外项目」。',
  公派境外修读课程认定: '核对当前页面的认定课程表，不能根据申请表中的空白清单判断历史记录。',
  小班辅导: '校内列表分为可选时间与已约班级。联系方式和自由填写的说明留在校方页面。',
  离校办理: '查询当前离校环节及办理状态。系统未开放时会单独提示。',
  申请辅修学位: '查询当前申请状态，申请入口是否开放以教务提示为准。',
  毕业及学位申请: '查询主修专业的申请状态。申请进度不能代替毕业资格认定。',
  考试安排: '按学期或单日查询教务日历中明确标注的考试。',
  全部成绩: '只在本次查询中读取本人成绩和绩点，不计算排名。',
  作业详情: '选择课程，填入能唯一定位作业的标题可查看说明和附件名。',
  馆藏检索: '直接检索水木搜索的书名、作者、馆藏地点与索书号，无需登录。',
  当前借阅: '查看当前可见的借阅和应还日期。不会替你续借。',
  文素讲座: '读取教务系统已听讲座列表。近期签到记录可能尚未同步。',
  门户待办: '查看门户按来源汇总的待办数量。办理详情请到对应系统核对。',
  SRT: '查看当前项目页默认显示的项目和审核进度。不会报名或提交申请。',
  招聘信息: '查询职业发展指导中心公开招聘首页，无需登录。关键词仅筛选当前清单。',
  学费发票: '仅核对近期电子票据中的学费和住宿费。不下载票据，未列出不代表欠费。',
}
export function RecordPanel({ read, courses, term, terms, find, drafts }: Props) {
  const scope = find ? 'course' : 'directory'
  const [group, setGroup] = useFilter<Group>(scope + '.recordGroup', '培养方案')
  const [name, setName] = useFilter<RecordName>(scope + '.recordName', '学分进度')
  const [activeTerm, setActiveTerm] = useState(semester())
  const [date, setDate] = useState('')
  const [campusOnly, setCampusOnly] = useState(false)
  const publicInfo = usesServicePage(name) ? publicViews[name] : undefined
  const [filter, setFilter] = useState('')
  const [choices, setChoices] = useState<CampusResult['entries']>()
  const [courseId, setCourseId] = useState('')
  const [result, setResult] = useState<RecordPage>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const course = requiresCourse(name)
  const exam = name === '考试安排'
  const dateLabel = exam ? '考试日期' : usesServicePage(name) ? dateColumns[name]?.[0] : undefined
  const byTerm = name === '学期计划' || exam
  const groups = (Object.keys(recordGroups) as Group[]).filter(
    (g) => !find || g === '培养方案' || g === '考试与成绩',
  )
  function reset() {
    setError('')
    setResult(undefined)
  }
  function choose(item: RecordName, value = '') {
    reset()
    setName(item)
    setFilter(value)
    setDate('')
    setCampusOnly(false)
  }
  async function run(work: () => Promise<void>) {
    if (pending) return
    reset()
    setPending(true)
    try {
      await work()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  function search(page = 1, item = name, word = filter, refresh = false) {
    void run(async () => {
      setResult(
        await read({
          topic: 'records',
          keyword: item,
          ...(refresh ? { refresh } : {}),
          ...(item === name && publicInfo && campusOnly ? { sync: true } : {}),
          ...(page > 1 ? { page } : {}),
          ...(word.trim() ? { filter: word.trim() } : {}),
          ...(requiresCourse(item) ? { courseId } : {}),
          ...(dateLabel && date && item === name ? { date } : byTerm ? { semester: term ?? activeTerm } : {}),
        }),
      )
    })
  }
  const codeIndex = result?.columns.indexOf('课号') ?? -1
  const drill = name === '学分进度' || name === '未完成课组'
  const blocked = (course && !courseId) || (name === '馆藏检索' && !filter.trim())
  return (
    <div className="ot-records">
      <fieldset disabled={pending}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!blocked) search()
          }}
        >
          <div className="ot-row ot-flex">
            <select
              aria-label="查询类别"
              value={group}
              onChange={(e) => {
                const g = e.target.value as Group
                setGroup(g)
                choose(recordGroups[g][0])
              }}
            >
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <select aria-label="查询事项" value={name} onChange={(e) => choose(e.target.value as RecordName)}>
              {recordGroups[group].map((item) => (
                <option value={item} key={item}>
                  {item}
                </option>
              ))}
            </select>
            {publicInfo && (
              <select
                aria-label="查询来源"
                value={campusOnly ? 'campus' : 'public'}
                onChange={(e) => {
                  reset()
                  setCampusOnly(e.target.value === 'campus')
                }}
              >
                <option value="public">公开信息 · 免登录</option>
                <option value="campus">校内列表 · 需授权</option>
              </select>
            )}
            {byTerm && !term && (
              <select
                disabled={!!date}
                aria-label="查询学期"
                value={activeTerm}
                onChange={(e) => {
                  reset()
                  setActiveTerm(e.target.value)
                }}
              >
                {terms.map((t) => (
                  <option value={t} key={t}>
                    {t.slice(0, 9)} {['', '秋', '春', '夏'][Number(t.at(-1))]}
                  </option>
                ))}
              </select>
            )}
            {dateLabel && (
              <label>
                {exam ? '仅查当天' : '筛选' + dateLabel.replace(/^开始$/, '开始日期')}{' '}
                <input
                  type="date"
                  aria-label={dateLabel === '开始' ? '开始日期' : dateLabel}
                  value={date}
                  onChange={(e) => {
                    reset()
                    setDate(e.target.value)
                  }}
                />
              </label>
            )}
            {course &&
              (choices?.length ? (
                <select
                  aria-label="网络学堂课程"
                  value={courseId}
                  onChange={(e) => {
                    reset()
                    setCourseId(e.target.value)
                  }}
                >
                  <option value="">请选择课程</option>
                  {choices.map((r) => (
                    <option value={r.courseId} key={r.courseId}>
                      {r.title} · {r.detail}
                    </option>
                  ))}
                </select>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    void run(async () => {
                      const items = (await courses()).entries.filter((c) => c.courseId)
                      if (!items.length) throw Error('当前学期未找到可核对的网络学堂课程。')
                      setChoices(items)
                    })
                  }
                >
                  读取我的课程
                </button>
              ))}
          </div>
          <div className="ot-row ot-search">
            <input
              type="search"
              maxLength={80}
              aria-label="查询筛选词"
              placeholder={
                name === '馆藏检索'
                  ? '输入书名、作者或关键词'
                  : name === '课程库信息'
                    ? '按课名查询教务课程库（可选）'
                    : name === '作业详情'
                      ? '作业标题（可选）'
                      : '筛选关键词（可选）'
              }
              value={filter}
              onChange={(e) => {
                reset()
                setFilter(e.target.value)
              }}
            />
            <button className="ot-primary" disabled={blocked}>
              {name === '馆藏检索'
                ? '检索馆藏'
                : isInfoName(name) && name.length > 10
                  ? '查询所选事项'
                  : '查询' + name}
            </button>
            {(name === '招聘信息' || (publicInfo && !campusOnly)) && (
              <button type="button" onClick={() => search(1, name, filter, true)}>
                刷新官网
              </button>
            )}
          </div>
        </form>
        {group === '培养方案' && (
          <div className="ot-row ot-flex">
            {recordGroups.培养方案.slice(0, 5).map((item) => (
              <button
                className="ot-text"
                aria-pressed={item === name}
                key={item}
                onClick={() => choose(item)}
              >
                {item}
              </button>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="ot-error">
            {error}
          </p>
        )}
        {pending ? (
          <p role="status">正在读取校方数据…</p>
        ) : (
          !result &&
          !error && (
            <p className="ot-note">
              {isInfoName(name) && name.length > 10 && <strong>「{name}」</strong>}
              {publicInfo && !campusOnly
                ? publicInfo
                : (instructions[name] ??
                  (isInfoName(name)
                    ? infoTargets[name][1] === 'guide'
                      ? '仅查服务说明，不读取个人敏感内容或附件。'
                      : '读取当前身份可见的业务字段或办理说明。未能核实不代表没有记录，不提交申请。'
                    : usesServicePage(name)
                      ? '根据校方当前可见的「' + name + '」字段核对，仅限当前页面。校内来源尚待实号核验。'
                      : '点击查询后读取所选项目。'))}
            </p>
          )
        )}
        {result && (
          <>
            <div className="ot-row ot-count ot-flex">
              <b>{result.source}</b>
              <small>
                匹配 {result.matches} 条 ·{' '}
                {new Date(result.observedAt).toLocaleTimeString('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  hour12: false,
                })}{' '}
                查询
              </small>
            </div>
            {result.summary && (
              <div className="ot-metrics">
                {Object.entries(result.summary).map(([label, value]) => (
                  <div key={label}>
                    <small>{label}</small>
                    <b>
                      {value}
                      {label.includes('课组') ? ' 组' : ' 学分'}
                    </b>
                  </div>
                ))}
              </div>
            )}
            <p>{result.note}</p>
            {result.rows.length ? (
              <div className="ot-sheet" tabIndex={0}>
                <table>
                  <thead>
                    <tr>
                      {result.columns.map((col, i) => (
                        <th key={i}>{col}</th>
                      ))}
                      {find && codeIndex >= 0 && <th>选课</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((value, j) => (
                          <td key={j} data-field={result.columns[j]}>
                            {drill && j === 1 && value ? (
                              <button
                                className="ot-text"
                                title="查看该课组课程"
                                onClick={() => {
                                  choose('方案课程', value)
                                  search(1, '方案课程', value)
                                }}
                              >
                                {value}
                              </button>
                            ) : (
                              value || '—'
                            )}
                          </td>
                        ))}
                        {find && codeIndex >= 0 && (
                          <td data-field="选课">
                            {drafts?.includes(row[codeIndex]) && <small>已在清单</small>}
                            <button type="button" className="ot-text" onClick={() => find(row[codeIndex])}>
                              按课号查班
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p role="status">本次读取范围内没有匹配项。</p>
            )}
            {(result.page > 1 || result.next) && (
              <div className="ot-row ot-count">
                <button disabled={result.page === 1} onClick={() => search(result.page - 1)}>
                  上一页
                </button>
                <small>第 {result.page} 页</small>
                <button disabled={!result.next} onClick={() => search(result.next)}>
                  下一页
                </button>
              </div>
            )}
          </>
        )}
      </fieldset>
    </div>
  )
}
