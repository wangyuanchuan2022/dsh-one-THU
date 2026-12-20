import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lib } from './runtime.mjs'
import { fixture } from './read-fixture.mjs'

const date = '2026-12-20'
test('credit summary distinguishes earned credits from courses and similarly named groups', () => {
  const row = (title, required, done, status) =>
    '<tr>' +
    ['限选', title, '00000001', '示例课', '2', '选课', '', required, done, '', '', status]
      .map((v) => '<td>' + v + '</td>')
      .join('') +
    '</tr>'
  const html =
    '方案内实际完成总学分：2 其中必修完成总学分：2<table class="table-striped">' +
    row('甲限选课组', '4', '0', '否') +
    row('甲排课课组', '', '0', '是') +
    '</table>'
  const sheet = lib.progress(html, '学分进度')
  const page = lib.pageSheet(sheet, '学分进度')
  assert.equal(page.summary.必修, 2)
  assert.equal(page.summaryUnits.必修, '学分')
  assert.equal(page.summaryUnits.已完成课组, '组')
  assert.equal(page.summary.已完成课组, 1)
  assert.deepEqual(page.completedGroupNames, ['甲排课课组'])
  assert.deepEqual(lib.pageSheet(sheet, '学分进度', 1, '限选课组').completedGroupNames, [])
  const unfinished = lib.progress(html, '未完成课组')
  assert.deepEqual(unfinished.rows, [page.rows[0]])
  assert.equal(unfinished.rows[0][5], '4')
  const incomplete = { ...sheet, incompleteSources: ['示例'] }
  assert.equal(lib.pageSheet(incomplete, '学分进度').completedGroupNames, undefined)
  const duplicate = { ...sheet, rows: [...sheet.rows, ['限选', '甲排课课组', '未完成']] }
  assert.deepEqual(lib.pageSheet(duplicate, '学分进度').completedGroupNames, [])
})
test('teaching plan preserves exact row counts and order across five pages', () => {
  const sheet = {
    source: '模拟',
    columns: ['课组'],
    rows: Array.from({ length: 50 }, (_, i) => ['组' + i]),
    note: '',
  }
  const pages = Array.from({ length: 5 }, (_, i) => lib.pageSheet(sheet, '教学计划完成情况', i + 1))
  assert.ok(pages.every((p) => p.matches === 50))
  assert.deepEqual(
    pages.map((p) => p.rowCount),
    [12, 12, 12, 12, 2],
  )
  assert.deepEqual(
    pages.flatMap((p) => p.rows),
    sheet.rows,
  )
  assert.equal(pages.at(-1).next, undefined)
})
test('task reads an explicit seven-day exam window once, separately from the weekly range', async () => {
  const windows = []
  const { ask } = fixture({
    portal: {
      hold: () => () => {},
      text: async (site, path) => {
        const params = new URL(path, 'https://example.invalid').searchParams
        windows.push([params.get('p_start_date'), params.get('p_end_date')])
        const events = ['20261219', '20261220', '20261226', '20261227'].map((nq) => ({
          nq,
          fl: '考试',
          kssj: '09:00',
          jssj: '11:00',
          nr: '示例',
        }))
        return 'm(' + JSON.stringify(events) + ');'
      },
    },
    read: async (op) => {
      assert.equal(op, 'schedule')
      return []
    },
  })
  const req = { topic: 'task', sources: ['课表', '考试安排'], date, days: 7 }
  const first = await ask({ ...req, examDays: 7 })
  assert.equal(first.status, 'ok', JSON.stringify(first.progress))
  assert.deepEqual(first.scope.examCoverage, first.scope.range)
  assert.equal(first.progress.考试安排.count, 2)
  assert.deepEqual(
    first.results.考试安排.map((r) => r.values[0]),
    [date, '2026-12-26'],
  )
  assert.deepEqual(windows, [['20261220', '20261226']])
  const legacy = await ask(req)
  assert.deepEqual(legacy.scope.examCoverage, { from: date, to: date })
  assert.equal(legacy.progress.考试安排.count, 1)
  assert.match(legacy.progress.考试安排.notes.join(), /examDays/)
  assert.deepEqual(windows[1], ['20261220', '20261220'])
})
test('input errors do not broaden date or source scope', async () => {
  const { ask } = fixture()
  const req = { topic: 'task', sources: ['考试安排'], date, examDays: 7 }
  for (const patch of [
    { examDays: 0 },
    { examDays: 8 },
    { examDays: 1.5 },
    { date: undefined },
    { date: '9999-12-30' },
    { semester: '2026-2027-1' },
    { days: 7 },
    { sources: ['课表'] },
    { sources: ['课表', '考试安排'], exclude: ['考试安排'] },
  ])
    await assert.rejects(ask({ ...req, ...patch }), (e) => JSON.parse(e.message).kind === 'input')
  await assert.rejects(
    ask({ topic: 'records', keyword: '考试安排', date, examDays: 7 }),
    /examDays|字段|参数/,
  )
  const bookings = { topic: 'task', sources: ['体育预约', '研讨间预约', '座位预约', '活动室预约'] }
  await assert.rejects(ask({ ...bookings, date }), (e) => {
    assert.deepEqual(JSON.parse(e.message).example, bookings)
    return true
  })
})
test('news snapshot serves all 100 headlines from five portal reads and rejects expired IDs', async () => {
  let reads = 0
  const { ask, campus } = fixture({
    read: async (op, [page]) => {
      reads++
      return Array.from({ length: 20 }, (_, i) => ({ id: 'n' + page + '-' + i, name: '示例' + i }))
    },
  })
  const first = await ask({ topic: 'news', newsPages: 5 })
  assert.equal(first.pagesRead, 5)
  assert.equal(first.total, 100)
  assert.equal(first.pages, 2)
  assert.match(first.pageScope, /门户.*本地.*resume/)
  assert.equal(first.resume.topic, 'task')
  const second = await ask(first.resume)
  assert.equal(second.cached, true)
  assert.deepEqual([first.rowCount, second.rowCount], [60, 40])
  assert.equal(new Set([...first.entries, ...second.entries].map((x) => x.newsId)).size, 100)
  assert.equal(second.resume, undefined)
  campus.invalidate()
  const newsId = second.entries.at(-1).newsId
  await assert.rejects(ask({ topic: 'news', newsId }), (e) => {
    assert.equal(JSON.parse(e.message).reason, 'stale_news_id')
    assert.ok(!e.message.includes(newsId))
    return true
  })
  assert.equal(reads, 5)
})
test('switching sessions and unverified rooms stop blind retries', async () => {
  const changing = fixture({
    read: async () => {
      throw new lib.SessionChanging('会话切换')
    },
  })
  await assert.rejects(
    changing.ask({ topic: 'news' }),
    (e) => JSON.parse(e.message).reason === 'session_changing',
  )
  const rooms = fixture({
    query: async () => {
      throw new lib.UnverifiedList('无法核对时段')
    },
  })
  await assert.rejects(
    rooms.ask({ area: 'space', action: 'search', date: lib.beijing(1) }),
    (e) => JSON.parse(e.message).reason === 'room_types_unverified',
  )
})
test('room windows, capacity exclusions and partial visibility survive projection into chat', async () => {
  let calls = 0
  const room = {
    devId: 'one',
    devName: '示例',
    kindName: '团体',
    minUser: 3,
    maxUser: 10,
    available: ['13:00–18:00'],
  }
  const { ask } = fixture({
    query: async (q) => {
      calls++
      return lib.project(q, { rooms: [room], failed: 1 })
    },
  })
  const query = {
    area: 'space',
    action: 'search',
    date: lib.beijing(1),
    people: 2,
    start: '16:05',
    end: '17:00',
    durationMinutes: 55,
  }
  await assert.rejects(ask({ ...query, durationMinutes: 60 }), /55 分钟.*60 分钟/)
  assert.equal(calls, 0)
  const mismatch = await ask(query)
  assert.equal(mismatch.status, 'partial')
  assert.equal(mismatch.spaceScope.failedTypes, 1)
  assert.equal(mismatch.spaceScope.noMatchReason, 'capacity')
  assert.deepEqual(mismatch.spaceScope.capacityRanges, [{ min: 3, max: 10, count: 1 }])
  assert.deepEqual(mismatch.rows, [])
  room.minUser = 2
  const match = await ask(query)
  assert.equal(match.spaceScope.availability, 'requestIntersection')
  assert.deepEqual(match.rows[0].rawAvailable, { start: '13:00', end: '18:00' })
  assert.deepEqual([match.rows[0].start, match.rows[0].end], ['16:05', '17:00'])
  room.available = ['16:05–16:35', '16:40–17:10']
  assert.equal((await ask(query)).spaceScope.noMatchReason, 'time')
})
