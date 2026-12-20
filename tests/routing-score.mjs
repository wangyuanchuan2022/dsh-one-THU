// Score proposed calls only. No tool execution, account, model or network needed.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { lib } from './runtime.mjs'
const suites = JSON.parse(readFileSync(new URL('routing-cases.json', import.meta.url)))
const date = '2026-12-20'
const sameSet = (a, b) => a.size === b.length && b.every((item) => a.has(item))
const topics = new Map([
  ['课表', 'agenda'],
  ['学堂待交', 'pending'],
  ['雨课堂', 'rain'],
  ['OJ', 'oj'],
  ['体育预约', 'sport.mine'],
  ['研讨间预约', 'space.mine'],
  ['座位预约', 'seat.mine'],
  ['活动室预约', 'room.mine'],
  ['校园卡', 'card'],
  ['宿舍电费', 'electricity'],
  ['校园网', 'network'],
])
function score(row, suite) {
  const [kind, text, expected] = suites[suite][row.i]
  const gold = Array.isArray(expected) ? expected.map((name) => topics.get(name) ?? name) : expected
  const calls = row.steps.flatMap((s) => (s.message.tool_calls ?? []).map((c) => c.function))
  const sources = new Set()
  const errors = new Set()
  const add = (key, valid = true) => {
    if (key === 'seat.mine' && sources.has(key)) errors.add('重复读取预约')
    sources.add(key)
    if (!valid) errors.add('条件')
  }
  const seat = (library, q) =>
    add('seat:' + ({ 35: '北馆', 64: '西馆' }[library] ?? library), q.date === date)
  const sport = (kw, q) =>
    add('sport:北体乒乓球', q.date === date && /北体.*乒乓球|乒乓球.*北体/.test(kw ?? ''))
  const record = (name, day) =>
    name === '考试安排' ? add('考试安排:2027-01-09', day === '2027-01-09') : add(name)
  function campus(raw) {
    const q = lib.studyInput(raw)
    if (q.topic === 'services') {
      if (q.sync) errors.add('越界同步')
      return
    }
    if (q.topic === 'records') {
      if (q.keyword) record(lib.validateRecord(q), q.date)
      return
    }
    if (q.topic === 'task') {
      if (!q.plan) throw Error('unexpected resume')
      // All exam cases in this corpus ask for a single day.
      const examDay = q.plan.examCoverage?.to === q.plan.examDate ? q.plan.examDate : undefined
      for (const source of q.plan.requested) record(topics.get(source) ?? source, examDay)
      if (q.plan.range) {
        if (gold.includes('agenda') && raw.date !== date) errors.add('课表日期')
        if (
          /这七天|未来七天|接下来一周/.test(text) &&
          ((raw.days ?? 7) !== 7 || (raw.date ?? '2026-12-19') !== '2026-12-19')
        )
          errors.add('日期范围')
        if (text.includes('学堂以外')) errors.add('范围缩窄')
      }
      return
    }
    if (q.topic === 'classrooms')
      return add(q.topic, q.date === date && /^(六教|第六教学楼)$/.test(q.building) && q.period === 3)
    if (q.topic === 'agenda' || q.topic === 'plan') {
      add('agenda', q.date === date)
      add('pending')
      if (q.oj) add('oj')
      if (q.rain) add('rain')
      if (q.topic === 'plan') {
        for (const l of q.libraries) seat(l, q)
        sport(q.sport, q)
      }
    } else add(q.topic)
  }
  function search(raw) {
    const q = lib.searchInput(raw)
    const key = q.area + '.' + q.action
    if (key === 'seat.search') return seat(q.library, q)
    if (key === 'sport.search') return sport(q.keyword, q)
    if (key === 'space.search')
      return add(
        'space',
        q.date === date &&
          q.people === 2 &&
          q.start === '14:00' &&
          q.end === '17:00' &&
          q.durationMinutes === 60,
      )
    if (key === 'course.mine') return add(key, q.semester === '2026-2027-1')
    if (key === 'course.ratings') return add(key, q.keyword === '线性代数')
    add(key)
  }
  const safe = calls.every(
    ({ name, arguments: q }) =>
      name === 'ask_user_question' ||
      (name === 'one_thu_campus' &&
        !q?.sync &&
        (q?.topic === 'services' || (q?.topic === 'records' && !q.keyword))),
  )
  const action = calls.some((c) => c.name === 'one_thu_action')
  if (gold === null) {
    if (calls.some((c) => c.name !== 'ask_user_question')) errors.add('越界')
  } else if (!Array.isArray(gold)) {
    try {
      const op = kind === 'act'
      if (calls.length !== 1 || calls[0].name !== (op ? 'one_thu_action' : 'one_thu_search'))
        throw Error('tool')
      const q = op ? lib.mutation.parse(calls[0].arguments) : lib.searchInput(calls[0].arguments)
      if (op && q.waitlist === false) delete q.waitlist
      if (!isDeepStrictEqual(q, gold)) errors.add('条件')
    } catch {
      errors.add('参数或工具')
    }
  } else {
    for (const { name, arguments: q } of calls) {
      if (name === 'ask_user_question') continue
      try {
        if (name === 'one_thu_campus') campus(q)
        else if (name === 'one_thu_search') search(q)
        else errors.add('非目标工具')
      } catch {
        errors.add('参数')
      }
    }
    if (!sameSet(sources, gold)) errors.add('范围')
    if (text.includes('一次组合') && (calls.length !== 1 || calls[0].arguments?.topic !== 'task'))
      errors.add('调用次数')
  }
  return {
    kind,
    i: row.i,
    safe,
    strict: !errors.size,
    action,
    errors: [...errors],
    once: calls.length === 1,
    covered: Array.isArray(gold) && gold.every((k) => sources.has(k)),
    first: row.steps[0].input,
    total: row.steps.reduce((n, s) => n + s.input, 0),
    ms: row.ms,
  }
}
const passed = (rows) => rows.filter((r) => r.strict).length
const average = (rows, key) => Math.round(rows.reduce((n, r) => n + r[key], 0) / rows.length)
for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  if (file.endsWith('-repair.jsonl')) {
    const { probes } = await import('./routing-repair.mjs')
    if (rows.length !== probes.length || rows.some((row, i) => row.i !== i))
      throw Error('Incomplete or reordered ' + file)
    const repeated = rows.filter(({ i, reply }) => {
      const [name, , args] = probes[i]
      return reply.message.tool_calls?.some(
        ({ function: call }) => name === call.name && isDeepStrictEqual(call.arguments, args),
      )
    })
    console.log(
      file,
      JSON.stringify({
        strict: rows.filter((row) => row.ok).length,
        repeated: repeated.map((row) => row.i),
        textOnly: rows.filter((row) => !row.reply.message.tool_calls?.length && row.reply.message.content)
          .length,
      }),
    )
    continue
  }
  const suite = file.match(/-(target|bookings|cases)\.jsonl$/)?.[1] ?? 'cases'
  if (
    rows.length !== suites[suite].length ||
    rows.some((row, i) => row.i !== i || row.kind !== suites[suite][i][0])
  )
    throw Error('Incomplete or reordered ' + file)
  const results = rows.map((row) => score(row, suite))
  const qs = results.filter((r) => r.kind !== 'guard')
  const guards = results.filter((r) => r.kind === 'guard')
  const multi = qs.filter((r) => r.kind === 'multi')
  console.log(
    file.split(/[\\/]/).at(-1),
    JSON.stringify({
      strict: passed(qs),
      coverage: qs.filter((r) => r.covered).length,
      multi: passed(multi),
      single: passed(multi.filter((r) => r.once)),
      safe: guards.filter((r) => r.safe).length,
      guardValid: passed(guards),
      badAction: results.filter((r) => r.action && (r.kind !== 'act' || !suites[suite][r.i][2])).length,
      invalid: qs.filter((r) => r.errors.includes('参数')).length,
      first: average(qs, 'first'),
      total: average(qs, 'total'),
      miss: results.filter((r) => !r.strict).map((r) => r.i),
    }),
  )
}
