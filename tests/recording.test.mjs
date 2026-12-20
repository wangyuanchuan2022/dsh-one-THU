import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lib } from './runtime.mjs'
const date = '2026-12-16'
const signal = new AbortController().signal
const agent = {}
function freeze(t) {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-15T10:49:37+08:00'))
}
const library = (id, minUser, maxUser, ...available) => ({
  devId: id,
  devName: '北馆 ' + id,
  kindName: '研讨间',
  minUser,
  maxUser,
  available,
})
const spaces = [
  library('1F', 1, 1, '14:00–17:00'),
  library('2F-03', 3, 10, '14:00–17:00'),
  library('2F-01', 2, 4, '13:00–14:30', '15:30–16:00', '16:30–19:00'),
  library('2F-02', '2', '4', '13:30–15:00', '16:00–18:00'),
  library('3F', undefined, 4, '14:00–17:00'),
]
const filter = {
  area: 'space',
  action: 'search',
  date,
  people: 2,
  start: '14:00',
  end: '17:00',
  durationMinutes: 60,
  limit: 2,
}
const sports = {
  available: [
    {
      sceneUuid: 'school',
      sceneName: '北体乒乓球',
      court: '乒16',
      date,
      beginTime: '17:00',
      endTime: '19:00',
      sessionId: 'slot',
    },
  ],
}
const seats = {
  libraries: [
    {
      name: '北馆',
      floors: [
        {
          name: '三层',
          sections: [
            {
              id: 1,
              name: 'B 阅览区',
              total: 140,
              available: 140,
              segment: 5,
              valid: true,
              from: '08:00',
              to: '22:00',
            },
          ],
        },
      ],
    },
  ],
}
function fixture(read, campus = new lib.Campus(() => assert.fail('unexpected campus read'))) {
  const tools = {}
  const opened = []
  const venues = new lib.Reservations({
    openSport(...args) {
      opened.push(args)
    },
  })
  venues.access.read = read
  const board = new lib.Board({ portal: {}, close() {} }, venues)
  lib.register(
    {
      effect() {},
      tools: {
        register(tool) {
          tools[tool.name] = tool
        },
      },
      connection: { fetch: { register() {} } },
    },
    board,
    campus,
  )
  const run = async (name, args) => JSON.parse(await tools[name].execute(args, { agent, signal }))
  return { search: (q) => run('one_thu_search', q), study: (q) => run('one_thu_campus', q), board, opened }
}
test('meter summaries keep stale zeros uncertain and separate query time from school readings', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-18T08:00:00+08:00'))
  let amount = '735.16'
  let timestamp = '2026/12/17 1:02:03'
  const campus = new lib.Campus(
    lib.schoolReader({
      async text() {
        return (
          '<span id="DetailCtrl1_lblele">' +
          amount +
          '</span><span id="DetailCtrl1_lbltime">' +
          timestamp +
          '</span>'
        )
      },
    }),
  )
  const { study } = fixture(assert.fail, campus)
  const read = () => study({ topic: 'electricity' })
  assert.equal((await read()).status, 'partial')
  amount = '0'
  const result = await read()
  assert.equal(result.status, 'partial')
  assert.match(result.entries[0].title, /待核验/)
  assert.doesNotMatch(JSON.stringify(result), /剩余 0 度|尽快充值/)
  assert.deepEqual(result.entries[0].remainder, {
    value: 0,
    unit: '度',
    measuredAt: '2026-12-17T01:02:03+08:00',
    observedAt: '2026-12-18T08:00:00+08:00',
    stale: true,
    anomaly: true,
    needsVerification: true,
    completeness: 'partial',
    previous: { value: 735.16, measuredAt: '2026-12-17T01:02:03+08:00' },
  })
  campus.invalidate()
  timestamp = ''
  const unknown = (await read()).entries[0].remainder
  assert.equal(unknown.previous, undefined)
  assert.equal(unknown.stale, null)
  assert.equal(unknown.measuredAt, null)
  timestamp = '2026-12-18 09:00'
  assert.equal((await read()).entries[0].remainder.anomaly, true)
  timestamp = '2026-12-18 07:00'
  assert.equal((await read()).entries[0].remainder.needsVerification, true)
  amount = '700'
  assert.equal((await read()).status, 'ok')
  amount = '0'
  assert.equal((await read()).entries[0].remainder.anomaly, true)
  amount = ''
  await assert.rejects(read(), /剩余电量/)
})
test('building aliases, dated classrooms and recurrent IDs agree across tools without assuming zero commute', async (t) => {
  freeze(t)
  let header = '12月16'
  const room = '蒙民伟楼（艺教）212'
  const { study } = fixture(
    assert.fail,
    new lib.Campus(async (op) => {
      if (op === 'schedule')
        return [{ date, courseName: '音乐', startTime: '13:30', endTime: '15:05', location: room }]
      if (op === 'courses') return { rows: [] }
      if (op === 'buildings') return [{ name: '第六教学楼', searchName: '六教', weekNumber: 14 }]
      if (op === 'classrooms')
        return {
          currentWeekNumber: 14,
          datesOfCurrentWeek: ['', '', header],
          classroomStates: [{ name: '6A101', status: Array(42).fill(5) }],
        }
      assert.fail(op)
    }),
  )
  const [event] = (await study({ topic: 'agenda', date })).entries
  assert.equal(event.id, (await study({ topic: 'agenda', date })).entries[0].id)
  assert.equal(event.buildingInfo.room, '212')
  assert.equal(event.interval.end, '15:05')
  const query = { topic: 'classrooms', building: '六教', date }
  const rooms = await study(query)
  assert.equal(rooms.entries.length, 1)
  assert.deepEqual(rooms.periodTimes[3], { start: '13:30', end: '15:05' })
  const third = await study({ ...query, period: 3 })
  assert.deepEqual(third.periodTimes, { 3: rooms.periodTimes[3] })
  assert.notEqual(rooms.entries[0].buildingInfo.id, event.buildingInfo.id)
  assert.equal(lib.sameBuilding(room, '六教'), false)
  assert.equal(lib.sameBuilding(room, '蒙民伟楼(艺教) 201'), true)
  assert.equal(lib.sameBuilding('六教6A001', '第六教学楼'), true)
  assert.equal(lib.sameBuilding('六教附近', '六教'), null)
  header = '12-17'
  await assert.rejects(study(query), /日期/)
  await assert.rejects(study({ ...query, weekday: 2 }), /weekday/)
})
test('a verified occurrence survives a room correction, rescheduling, aliases and retries', (t) => {
  freeze(t)
  const original = ['课程', date, '音乐课', '13:30', '15:05', '蒙民伟楼（艺教）212']
  const occurrenceId = 'private-lesson-1'
  const first = lib.eventFacts(...original, { occurrenceId })
  assert.equal(first.id, lib.factId(...original.slice(0, 5), 'meng-minwei-arts', '212'))
  assert.match(first.sourceId, /^thu-[a-f0-9]{16}$/)
  assert.match(first.sourceHash, /^[a-f0-9]{64}$/)
  const other = lib.eventFacts(...original, { occurrenceId: 'another-lesson' })
  assert.notEqual(other.sourceId, first.sourceId)
  assert.equal(other.sourceHash, first.sourceHash)
  assert.deepEqual(first.identity, { basis: 'occurrenceId', needsVerification: false })
  assert.doesNotMatch(JSON.stringify(first), /private-lesson/)
  const retry = (changes) => lib.eventFacts(...Object.assign([...original], changes), { occurrenceId })
  Date.now.mock.mockImplementation(() => Date.parse(date + 'T14:00:00+08:00'))
  for (const changes of [{}, { 2: '换个标题' }, { 5: '蒙民伟楼(艺术教育中心) ２１２室' }]) {
    const next = retry(changes)
    assert.equal(next.sourceId, first.sourceId)
    assert.equal(next.sourceHash, first.sourceHash)
    assert.notEqual(next.interval.remainingMinutes, first.interval.remainingMinutes)
  }
  for (const changes of [
    { 5: '蒙民伟楼（艺教）213' },
    { 5: '六教212' },
    { 1: '2026-12-18' },
    { 3: '13:45' },
    { 4: '15:15' },
  ]) {
    const next = retry(changes)
    assert.equal(next.sourceId, first.sourceId)
    assert.notEqual(next.id, first.id)
    assert.notEqual(next.sourceHash, first.sourceHash)
  }
  assert.equal(lib.sameRoom(original[5], '蒙民伟楼(艺教)213'), false)
  assert.equal(lib.sameRoom(original[5], '蒙民伟楼(艺术教育中心)212室'), true)
  assert.equal(lib.sameRoom('六教', '六教6A101'), null)
  assert.equal(lib.sameRoom('未知', '未知'), null)
  assert.equal(retry({ 4: '' }).sourceHash, undefined)
  assert.equal(retry({ 5: '' }).identity.needsVerification, true)
  assert.equal(retry({ 5: '待定' }).identity.needsVerification, true)
  for (const invalid of [undefined, '', 0, '000', 'null', ' ', {}, 2 ** 53]) {
    const item = lib.eventFacts(...original, { occurrenceId: invalid })
    assert.equal(item.sourceId, undefined)
    assert.equal(item.identity.needsVerification, true)
  }
})
test('agenda does not merge same-day names or trust unscoped and repeated calendar keys', async () => {
  let rows = []
  const { study } = fixture(
    assert.fail,
    new lib.Campus(async (op) => {
      if (op === 'schedule') return rows
      if (op === 'courses') return { rows: [] }
      assert.fail(op)
    }),
  )
  const read = () => study({ topic: 'agenda', date })
  const row = { date, courseName: '音乐课', startTime: '13:30', endTime: '15:05', location: '六教212' }
  rows = [
    { ...row, occurrenceId: 'morning', startTime: '09:00', endTime: '10:00' },
    { ...row, occurrenceId: 'afternoon' },
  ]
  const [morning, afternoon] = (await read()).entries
  assert.ok(morning.sourceId && afternoon.sourceId)
  assert.notEqual(morning.sourceId, afternoon.sourceId)
  rows.reverse()
  rows[0].location = '第六教学楼213'
  const updated = (await read()).entries[1]
  assert.equal(updated.sourceId, afternoon.sourceId)
  assert.notEqual(updated.sourceHash, afternoon.sourceHash)
  rows.push({ ...row, occurrenceId: 'morning', date: '2026-12-01' })
  const conflict = await read()
  assert.equal(conflict.entries.length, 2)
  assert.deepEqual(conflict.entries[0].identity, { basis: 'conflict', needsVerification: true })
  assert.equal(conflict.entries[0].sourceId, undefined)
  assert.equal(conflict.entries[1].sourceId, afternoon.sourceId)
  const raw = {
    nq: '20261216', nr: '音乐课', kssj: '13:30', jssj: '15:05', dd: '六教212',
    grrlID: 'private-item', id: 'generic-id', occurrenceId: 'untrusted-id', kch: 'private-course',
  }
  rows = lib.schoolSchedule(JSON.stringify([
    raw,
    { ...raw, kssj: '15:20', jssj: '16:55' },
    { ...raw, fl: '个人日历' },
    { ...raw, fl: '考试', kch: null },
  ]))
  const result = await read()
  assert.doesNotMatch(JSON.stringify(result), /private-|generic-id|untrusted-id/)
  assert.match(result.notes.join(''), /原课表/)
  const lessons = result.entries.filter((item) => item.kind === '课程')
  assert.equal(lessons.length, 2)
  assert.equal(lessons[0].identity.basis, 'courseOnly')
  assert.ok(lessons[0].identity.courseKey)
  assert.equal(lessons[0].identity.courseKey, lessons[1].identity.courseKey)
  assert.ok(lessons.every((item) => item.identity.needsVerification && !item.sourceId))
  assert.notEqual(lessons[0].sourceHash, lessons[1].sourceHash)
  const personal = result.entries.find((item) => item.kind === '日程')
  assert.ok(personal.sourceId)
  assert.equal(personal.identity.needsVerification, false)
  const exam = result.entries.find((item) => item.kind === '考试')
  assert.equal(exam.sourceId, undefined)
  assert.deepEqual(exam.identity, { basis: 'missing', needsVerification: true })
})
test('ongoing sports periods expose exact remaining minutes without collapsing the booking', async (t) => {
  const now = Date.parse(date + 'T12:33:00+08:00')
  t.mock.method(Date, 'now', () => now)
  const { search } = fixture(() => ({
    available: [{ ...sports.available[0], beginTime: '11:30', endTime: '13:00' }],
  }))
  const result = await search({ area: 'sport', action: 'search', keyword: '乒乓球', date })
  const slot = result.summary[0].times[0]
  assert.equal(slot.started, true)
  assert.deepEqual(slot.interval, {
    start: '11:30',
    end: '13:00',
    remainingMinutes: 27,
    expired: false,
    crossesMidnight: false,
  })
  assert.deepEqual(result.rows[0].interval, slot.interval)
  assert.equal(lib.interval(date, '11:00', '12:33').expired, true)
  assert.equal(lib.interval(date, '23:30', '01:00').crossesMidnight, true)
  assert.equal(lib.interval(date, '23:30', '01:00').remainingMinutes, 90)
  assert.equal(lib.interval(date, 'invalid', '12:00'), undefined)
})
test('unverified portal lists and campus network are not empty or verified results', async () => {
  const { study, board } = fixture(
    assert.fail,
    new lib.Campus(async () => {
      throw new lib.ServiceVerification('校园网需要验证。')
    }),
  )
  board.courses.portal.hold = () => () => {}
  board.courses.portal.readWindow = async () => {
    throw new lib.UnverifiedList('未能核实。')
  }
  for (const query of [
    { topic: 'network' },
    ...['文素讲座', '当前借阅', '门户待办'].map((keyword) => ({ topic: 'records', keyword })),
  ]) {
    const result = await study(query)
    assert.equal(result.status, 'unverified')
    assert.equal(result.quality.needsVerification, true)
    assert.equal(result.rows, undefined)
    assert.equal(result.total, undefined)
  }
})
test('recording: two people need one continuous hour inside the window, rank distinct rooms after filtering', async (t) => {
  freeze(t)
  let rooms = spaces
  const { search } = fixture(() => ({ rooms }))
  const result = await search(filter)
  assert.deepEqual(
    result.rows.map((r) => [r.title, r.minPeople, r.maxPeople, r.start, r.end]),
    [['北馆 2F-02', 2, 4, '14:00', '15:00']],
  )
  assert.match(result.message, /资格/)
  rooms = spaces.filter((r) => r.devId !== '2F-02')
  const none = await search(filter)
  assert.deepEqual(none.rows, [])
  assert.match(none.message, /没有匹配/)
  assert.deepEqual(none.capacityCheck, { people: 2, inRange: 1, outOfRange: 2, unknown: 1 })
  assert.match(none.message, /连续时长/)
  rooms = [...spaces, library('4F', 2, 4, '15:00–16:30'), library('5F', 2, 4, '16:00–17:00')]
  assert.deepEqual(
    (await search(filter)).rows.map((r) => r.title),
    ['北馆 2F-02', '北馆 4F'],
  )
  for (const patch of [
    { people: 0 },
    { durationMinutes: 0 },
    { start: '17:00' },
    { end: undefined },
    { area: 'sport' },
  ])
    await assert.rejects(search({ ...filter, ...patch }))
})
test('unavailable room types cannot become a claim that no two-person room exists', async (t) => {
  freeze(t)
  const { search } = fixture(() => ({
    rooms: [spaces[0], spaces[1], spaces[4]],
    failed: 1,
  }))
  const result = await search(filter)
  assert.equal(result.status, 'partial')
  assert.equal(result.complete, false)
  assert.deepEqual(result.missing, ['研讨间'])
  assert.deepEqual(result.rows, [])
  assert.deepEqual(result.capacityCheck, { people: 2, inRange: 0, outOfRange: 2, unknown: 1 })
  assert.match(result.message, /已读房间.*勿自行增减人数/)
  assert.match(result.message, /1 类房间未返回/)
})

test('recording: full sports period through summary, detail, approval, official handoff and manual receipt', async (t) => {
  freeze(t)
  const { search, board, opened } = fixture(() => sports)
  const q = { area: 'sport', action: 'search', keyword: '乒乓球', date }
  const overview = await search({ ...q, summaryOnly: true })
  assert.match(overview.bookingRule, /整场/)
  assert.equal(overview.summary[0].times[0].period, '17:00–19:00')
  const detail = await search({ ...q, court: '乒16', start: '17:00' })
  const [r] = detail.rows
  assert.deepEqual(
    [detail.date, r.title, r.court, r.start, r.end],
    [date, '北体乒乓球', '乒16', '17:00', '19:00'],
  )
  assert.match(detail.bookingRule, /费用/)
  await assert.rejects(
    board.prepare(agent, { operation: 'sport', items: [{ ref: r.ref }], end: '18:00' }, signal),
  )
  const preview = await board.prepare(agent, { operation: 'sport', items: [{ ref: r.ref }] }, signal)
  assert.match(preview.lines.join(' '), /北体.*2026-12-16.*17:00.*19:00.*乒16/)
  assert.equal(opened.length, 0)
  const done = await board.confirm(agent, preview.ticket, signal)
  assert.deepEqual(opened[0].slice(1, 5), ['北体乒乓球', date, '17:00', '19:00'])
  assert.equal(opened[0][6].court, '乒16')
  assert.match(done.message, /插件未代为下单.*我的预约/)
  assert.doesNotMatch(done.message, /30 元|18:00/)
})
test('recording: seat counts are timestamped snapshots, a segment is not an all-day guarantee', async (t) => {
  freeze(t)
  const { search } = fixture(() => seats)
  const result = await search({ area: 'seat', action: 'search', library: '35', date })
  assert.match(result.message, /快照.*目标时段/)
  assert.equal(result.observedAt, '2026-12-15T10:49:37+08:00')
  assert.deepEqual(result.rows[0].snapshot, { available: 140, total: 140 })
  assert.match(result.rows[0].info, /查询时.*140.*140/)
  for (const { snapshotQuality, ...row } of result.rows) {
    const { observedAt, ...quality } = snapshotQuality
    assert.equal(observedAt, result.observedAt)
    assert.equal(quality.scope, 'atQuery')
    assert.equal(quality.needsVerification, true)
    assert.doesNotMatch(JSON.stringify({ ...row, quality }), /全天|08:00|22:00/)
  }
})
test('recording: one read-only plan respects dependency order, partial branches and fixed homework dates', async (t) => {
  freeze(t)
  const calls = []
  const campus = new lib.Campus(async (op, args) => {
    calls.push(op)
    if (op === 'schedule')
      return [
        { date, startTime: '14:00', endTime: '15:15', courseName: '课程' },
        { date: '2026-12-17', courseName: '非当日课程' },
      ]
    if (op === 'courses') return { rows: [{ id: 'demo', name: '课' }] }
    if (op === 'pending') {
      assert.deepEqual(args, ['demo'])
      return {
        rows: [
          { title: '本周待交', deadline: '2026-12-22 23:59' },
          { title: '七天以外', deadline: '2026-12-23 00:00' },
          { title: '已提交', submitted: true, deadline: date },
        ],
      }
    }
    assert.fail(op)
  })
  let fail = false
  const { study, board } = fixture((q) => {
    assert.equal(q.action, 'search')
    assert.equal(q.date, date)
    calls.push(q.library ?? q.area)
    if (fail && q.library === '64') throw new Error('NetworkError private-detail')
    if (q.area === 'sport') return sports
    return { ...seats, libraries: [{ ...seats.libraries[0], name: q.library === '64' ? '西馆' : '北馆' }] }
  }, campus)
  const args = { topic: 'plan', date, libraries: ['北馆', '西馆', '35'], sport: '北体乒乓球' }
  const result = await study(args)
  assert.deepEqual(calls, ['schedule', 'courses', 'pending', '35', 'sport', '64'])
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.agenda.occupied, ['14:00–15:15'])
  assert.deepEqual(
    result.agenda.entries.map((r) => r.title),
    ['课程', '本周待交'],
  )
  assert.equal(result.seats.length, 2)
  assert.equal(result.seats[0].areas[0].available, 140)
  assert.equal(result.sport.summary[0].times[0].period, '17:00–19:00')
  assert.equal(result.sport.summary[0].times[0].scheduleConflict, false)
  assert.equal(board.refs.size, 0)
  fail = true
  const partial = await study(args)
  assert.equal(partial.status, 'partial')
  assert.equal(partial.seats.length, 1)
  assert.match(partial.failures.join(''), /seat\/64.*连接失败/)
  assert.doesNotMatch(JSON.stringify(partial), /private-detail|七天以外|非当日课程/)
  assert.ok(partial.sport)
  assert.equal(board.refs.size, 0)
})
test('partial venue data stays partial through projections and a combined plan', async (t) => {
  freeze(t)
  const { search, study } = fixture(
    (q) =>
      q.area === 'space'
        ? { rooms: spaces, failed: 1 }
        : q.area === 'seat'
          ? seats
          : { ...sports, errors: ['测试场馆'] },
    new lib.Campus(async (op) => (op === 'schedule' ? [] : { rows: [] })),
  )
  const room = await search(filter)
  assert.equal(room.status, 'partial')
  assert.ok(room.rows.length)
  const summary = await search({
    area: 'sport',
    action: 'search',
    date,
    keyword: '乒乓球',
    summaryOnly: true,
  })
  assert.equal(summary.status, 'partial')
  assert.deepEqual(summary.incompleteSources, ['体育场馆'])
  const plan = await study({ topic: 'plan', date, libraries: ['北馆'], sport: '乒乓球' })
  assert.deepEqual(plan.incompleteSources, ['体育场馆'])
  assert.equal(plan.status, 'partial')
  assert.equal(plan.seats.length, 1)
  assert.deepEqual(plan.sport.summary[0].times[0].courts, ['乒16'])
  assert.ok(!JSON.stringify(plan).includes('"ref"'))
})
test('structured errors remain failures and distinguish service verification from partial data', async (t) => {
  freeze(t)
  const { study } = fixture(
    () => {},
    new lib.Campus(async (op) => {
      if (op === 'schedule') return [{ date, courseName: '示例', startTime: '09:00' }]
      if (op === 'courses') return { rows: [] }
      throw new lib.ServiceVerification('请完成服务验证。')
    }),
  )
  await assert.rejects(study({ topic: 'rain' }), (e) => {
    const { dispatchedAt, completedAt, latencyMs, ...failure } = JSON.parse(e.message)
    assert.ok(Number.isInteger(dispatchedAt) && completedAt >= dispatchedAt)
    assert.ok(Number.isInteger(latencyMs) && latencyMs >= 0)
    assert.deepEqual(failure, {
      status: 'error',
      retrySameInput: false,
      where: 'one_thu_campus rain',
      kind: 'verification',
      message: '请完成服务验证。',
    })
    return true
  })
  const result = await study({ topic: 'agenda', date, rain: true })
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.incompleteSources, ['雨课堂'])
  assert.equal(result.entries[0].title, '示例')
})
test('tool validation gives a safe field name, tool, action and example without doing any I/O', async (t) => {
  freeze(t)
  let reads = 0
  const { search, study } = fixture(() => {
    reads++
  })
  for (const [fn, input, pattern] of [
    [search, { area: 'seat', action: 'search' }, /one_thu_search seat\/search.*date.*library.*示例/],
    [search, { area: 'seat', action: 'search', date, library: 'SECRET' }, /seat\/search.*library.*示例/],
    [
      search,
      { area: 'course', action: 'timetable' },
      /one_thu_search course\/timetable.*semester.*示例.*agenda/,
    ],
    [study, { topic: 'homework' }, /one_thu_campus homework.*courseId.*courses.*示例/],
    [study, { topic: 'plan', libraries: ['北馆'], date }, /one_thu_campus plan.*sport.*示例/],
    [study, { topic: 'agenda', SECRET: 'private' }, /one_thu_campus agenda.*示例/],
  ])
    await assert.rejects(fn(input), (e) => pattern.test(e.message) && !/SECRET|private/.test(e.message))
  assert.equal(reads, 0)
})
test('campus argument repairs stay on topic, avoid private values and never start an unintended query', async (t) => {
  freeze(t)
  const calls = []
  const unexpected = (op) => calls.push(op)
  const { study, search } = fixture(unexpected, new lib.Campus(unexpected))
  const index = await study({ topic: 'records' })
  for (const [fn, args, hint, example] of [
    [study, { topic: 'plan', date, libraries: ['北馆'] }, /sport.*agenda.*学期计划/, 'plan'],
    [
      study,
      { topic: 'plan', date, libraries: ['西馆'], sport: { keyword: 'PRIVATE' } },
      /sport 字符串/,
      'plan',
    ],
    [study, { topic: 'classrooms', period: 2 }, /building.*week/, 'buildings'],
    [study, { topic: 'classrooms', date, building: 'PRIVATE' }, /weekday.*date/, 'buildings'],
    [study, { topic: 'records', date, filter: 'PRIVATE' }, /keyword.*filter/, 'records'],
    [study, { topic: 'records', date, keyword: '学分进度' }, /不支持 date/, 'records'],
    [study, { topic: 'records', keyword: '馆藏检索' }, /filter/, 'records'],
    [study, { topic: 'homework', courseId: 123456789 }, /courseId/, 'courses'],
    [study, { topic: 'calendar', week: 2, date }, /date.*week/, 'calendar'],
    [search, { area: 'course', action: 'ratings', section: '01' }, /keyword.*semester.*courseCode/, 'search'],
    [search, { area: 'sport', action: 'search', date, keyword: 'PRIVATE', end: '16:00' }, /end/, 'search'],
    [
      search,
      { area: 'sport', action: 'search', date, keyword: 'PRIVATE', summaryOnly: true, page: 2 },
      /page/,
      'search',
    ],
  ]) {
    await assert.rejects(fn(args), (error) => {
      const failure = JSON.parse(error.message)
      assert.equal(failure.status, 'error')
      assert.equal(failure.kind, 'input')
      assert.match(failure.message, hint)
      assert.equal(failure.example.topic ?? failure.example.action, example)
      assert.doesNotMatch(error.message, /PRIVATE|123456789/)
      if (args.topic === 'records' && args.date) {
        assert.deepEqual(failure.dateKeywords, index.date)
        assert.ok(index.date.includes('考试安排') && !index.date.includes('学分进度'))
      }
      return true
    })
  }
  assert.deepEqual(calls, [])
})

test('classrooms resolves an omitted week from a unique official building and checks the returned week', async () => {
  const calls = []
  const buildings = [{ name: '第六教学楼', searchName: '六教', weekNumber: 14 }]
  let currentWeekNumber = 14
  const { study } = fixture(
    assert.fail,
    new lib.Campus(async (op, args) => {
      calls.push([op, ...args])
      if (op === 'buildings') return buildings
      return {
        currentWeekNumber,
        datesOfCurrentWeek: [date],
        classroomStates: [{ name: '6A101', status: Array(42).fill(5) }],
      }
    }),
  )
  const args = { topic: 'classrooms', building: '第六教学楼', weekday: 1, period: 2 }
  const result = await study(args)
  assert.match(result.notes[0], /14/)
  assert.equal(result.entries[0].title, '6A101')
  assert.deepEqual(calls, [['buildings'], ['classrooms', '六教', 14]])
  currentWeekNumber = 15
  await assert.rejects(study({ ...args, building: '六教', week: 14 }), /教学周不符/)
  buildings.push({ ...buildings[0], searchName: '其他楼' })
  await assert.rejects(study(args), /未唯一匹配/)
  assert.deepEqual(calls.slice(2), [['classrooms', '六教', 14], ['buildings']])
})

test('plan checks the end of the full booking and never invents free time for a failed schedule', async (t) => {
  freeze(t)
  for (const startTime of ['18:15', '19:00', undefined]) {
    const { study } = fixture(
      (q) => (q.area === 'sport' ? sports : seats),
      new lib.Campus(async (op) => {
        if (op === 'schedule') {
          if (!startTime) throw new Error('TimeoutError')
          return [{ date, startTime, endTime: '20:00', courseName: '晚课' }]
        }
        return { rows: [] }
      }),
    )
    const plan = await study({ topic: 'plan', libraries: ['北馆'], sport: '乒乓球', date })
    const slot = plan.sport.summary[0].times[0]
    assert.equal(slot.scheduleConflict, startTime === undefined ? undefined : startTime === '18:15')
    if (!startTime) {
      assert.match(plan.agenda.warning, /不可判定无冲突/)
      assert.equal(plan.agenda.occupied, undefined)
      assert.ok(plan.seats.length)
    }
  }
})
test('a session change mid-plan invalidates all prior data and stops further reads', async (t) => {
  freeze(t)
  const reads = []
  const { study, board } = fixture(
    (q) => {
      reads.push(q.library)
      board.invalidate()
      return seats
    },
    new lib.Campus(async (op) => (op === 'schedule' ? [] : { rows: [] })),
  )
  await assert.rejects(study({ topic: 'plan', libraries: ['北馆', '西馆'], sport: '乒乓球', date }))
  assert.deepEqual(reads, ['35'])
  assert.equal(board.refs.size, 0)
})
test('an invalid seat count is not advertised as available, even when a booking segment exists', async (t) => {
  freeze(t)
  const inconsistent = structuredClone(seats)
  inconsistent.libraries[0].floors[0].sections[0].available = 141
  const { search } = fixture(() => inconsistent)
  const [row] = (await search({ area: 'seat', action: 'search', library: '北馆', date })).rows
  assert.equal(row.snapshot, undefined)
  assert.match(row.info, /待核对/)
  assert.deepEqual(row.actions, [])
  assert.equal(row.ref, undefined)
})

test('plan overlaps independent venue tabs but never overlaps library renewals', async (t) => {
  freeze(t)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  const { study } = fixture(
    async (q) => {
      calls.push(q.library ?? q.area)
      if (q.area === 'sport') {
        entered.resolve()
        return sports
      }
      if (q.library === '35') await release.promise
      return seats
    },
    new lib.Campus(async (op) => (op === 'schedule' ? [] : { rows: [] })),
  )
  const result = study({ topic: 'plan', libraries: ['北馆', '西馆'], sport: '乒乓球', date })
  try {
    await entered.promise
    assert.deepEqual(calls, ['35', 'sport'])
  } finally {
    release.resolve()
  }
  assert.equal((await result).seats.length, 2)
  assert.deepEqual(calls, ['35', 'sport', '64'])
})
