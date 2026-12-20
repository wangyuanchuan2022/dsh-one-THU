import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lib } from './runtime.mjs'

const q = {
  area: 'course',
  action: 'ratings',
  semester: '2026-2027-1',
  courseCode: '01234567',
  keyword: '微积分Ａ（1）',
}
const s = AbortSignal.timeout(30000)
const record = {
  kch: q.courseCode,
  kcm: '微积分Ａ(1)',
  jsm: '甲老师',
  fs1: 0,
  fs2: 0,
  fs3: 0,
  fs4: 0,
  fs5: 1,
  fs6: 1,
  fs7: 2,
}

test('official recommendation requires exact course, seven valid buckets, nonzero sample and preserves teachers', () => {
  assert.deepEqual(
    lib.teacherRatings(
      [record, { ...record, jsm: '乙老师', fs7: '0' }, { ...record, kch: '99999999' }],
      q.courseCode,
      q.keyword,
    ),
    [
      { teacher: '甲老师', mean: 6.25, count: 4, highPercent: 75, counts: [0, 0, 0, 0, 1, 1, 2] },
      { teacher: '乙老师', mean: 5.5, count: 2, highPercent: 50, counts: [0, 0, 0, 0, 1, 1, 0] },
    ],
  )
  for (const wrong of [
    { fs7: -1 },
    { fs4: null },
    { fs2: 1.3 },
    { jsm: '' },
    { kch: '1234567' },
    { kcm: '微积分Ａ(2)' },
    { fs5: 0, fs6: 0, fs7: 0 },
  ])
    assert.throws(() => lib.teacherRatings([{ ...record, ...wrong }], q.courseCode, q.keyword))
})

test('official and community results fail independently and remain read-only in chat and panel', async (t) => {
  let publicCalls = 0,
    schoolCalls = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    publicCalls++
    assert.equal(url, 'https://thubook.help/data/with_comment_index.json')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers, undefined)
    if (publicCalls === 1) return new Response('offline', { status: 503 })
    const entry = { kcm: record.kcm, jsm: '甲老师', sqid: 1, kkdw: '示例系', avg: 5, count: 1 }
    return Response.json({
      courses: {
        a: entry,
        b: { ...entry, jsm: '乙老师', sqid: 2, avg: 3, count: 3 },
        c: { ...entry, sqid: 3, kkdw: '另一学院' },
        d: { ...entry, sqid: 4, kcm: '微积分Ａ(2)' },
      },
    })
  })
  let mode = 'json'
  let lookups = 0
  const courses = {
    portal: {
      async text(site, url, signal, options) {
        schoolCalls++
        assert.equal(site, 'course')
        assert.match(url, /^\/xkBks\.xgpg_xspjyxkt\.do\?cm=xgpg_qbkcmycdzb/)
        if (mode === 'http') throw new lib.Notice('学校未确认请求（HTTP 500）')
        if (mode === 'unavailable') throw new lib.Notice('学校未开放')
        if (mode === 'html')
          return (
            '<table><tr>' +
            Object.entries(record)
              .map(([k, v]) => '<td field="' + k + '">' + v + '</td>')
              .join('') +
            '</tr></table>'
          )
        if (!options.form) return '<form></form>'
        assert.equal(options.form.query_kch, q.courseCode)
        assert.equal(options.form.p_xnxq, q.semester)
        return JSON.stringify({ rows: [record], total: mode === 'partial' ? 2 : 1 })
      },
    },
    async query() {
      lookups++
      return {
        rows: ['甲老师', '乙老师', '丙老师'].map((teacher, i) => ({
          title: q.keyword,
          detail: '',
          info: '',
          actions: [],
          course: { code: q.courseCode, teacher, seq: '0' + (i + 1) },
        })),
      }
    },
  }
  const board = new lib.Board(courses, {})
  const run = (input = q) => board.read({}, input, s)
  const first = (await run()).ratings
  assert.equal(first.official[0].mean, 6.25)
  assert.equal(first.community.length, 0)
  assert.match(first.notes.join(), /社区评分暂时/)
  const second = (await run({ ...q, courseCode: undefined })).ratings
  assert.equal(second.community.length, 3)
  const snapshot = await lib.communityRatings(q.keyword, s)
  snapshot[0].teacher = '不应写入缓存'
  assert.deepEqual(await lib.communityRatings(q.keyword, s), second.community)
  assert.deepEqual(await lib.communityRatings('无此课程', s), [])
  await assert.rejects(lib.communityRatings(q.keyword, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(
    second.community.map((r) => [r.communityId, r.mean, r.count]),
    [
      ['1', 5, 1],
      ['2', 3, 3],
      ['3', 5, 1],
    ],
  )
  const owner = {}
  await board.read(owner, { area: 'course', action: 'search', semester: q.semester, keyword: q.keyword }, s)
  const beforeLookups = lookups
  const exact = (section) => board.read(owner, { ...q, section }, s).then((r) => r.ratings)
  const one = await exact('01')
  assert.equal(one.official[0].teacher, '甲老师')
  assert.equal(one.community.length, 0)
  assert.match(one.notes.join(), /多个同名/)
  const two = await exact('02')
  assert.equal(two.official.length, 0)
  assert.equal(two.section, '02')
  assert.equal(two.teacher, '乙老师')
  assert.deepEqual(two.community, [second.community[1]])
  assert.equal((await exact('03')).community.length, 0)
  assert.equal(lookups, beforeLookups)
  await assert.rejects(exact('04'), /无法唯一/)
  await assert.rejects(exact('2'), /无法唯一/)
  await assert.rejects(run({ ...q, section: '02', courseCode: undefined }))
  await assert.rejects(run({ ...q, section: '02', semester: undefined }))
  await run({ ...q, section: '02' })
  assert.equal(lookups, beforeLookups + 3)
  assert.equal(schoolCalls, 2)
  board.invalidate()
  mode = 'html'
  assert.deepEqual((await run()).ratings.official, first.official)
  assert.equal(schoolCalls, 3)
  mode = 'partial'
  board.invalidate()
  assert.match((await run()).ratings.notes.join(), /不完整/)
  mode = 'unavailable'
  const tools = {}
  lib.register(
    {
      effect() {},
      connection: { fetch: { register() {} } },
      tools: {
        register(t) {
          tools[t.name] = t
        },
      },
    },
    board,
  )
  const data = JSON.parse(await tools.one_thu_search.execute(q, { agent: {}, signal: s }))
  assert.deepEqual(data.scale, { official: 7, community: 5 })
  assert.equal(data.status, 'partial')
  assert.deepEqual(data.incompleteSources, ['官方教评'])
  assert.match(data.source, /THU选课社区/)
  assert.equal(data.official.length, 0)
  assert.match(data.notes.join(), /学校未开放/)
  assert.deepEqual(
    data.community.map((r) => r.teacher),
    ['甲老师', '乙老师', '甲老师'],
  )
  assert.equal(publicCalls, 2)
  assert.equal(board.refs.size, 0)
  assert.equal(board.waiting.size, 0)
  await assert.rejects(run({ ...q, area: 'seat' }))
  await assert.rejects(run({ ...q, courseCode: '1&kch=2' }))
  await assert.rejects(run({ ...q, action: 'mine' }))
  assert.equal(data.officialIssue, 'unverified')
  mode = 'http'
  const http = JSON.parse(await tools.one_thu_search.execute(q, { agent: {}, signal: s }))
  assert.equal(http.officialIssue, 'service_unavailable')
  assert.equal(http.community.length, 3)
  const before = schoolCalls
  courses.query = async () => ({ rows: [] })
  assert.equal((await run({ ...q, courseCode: undefined })).ratings.officialIssue, 'course_code_required')
  assert.equal((await run({ ...q, semester: undefined })).ratings.officialIssue, 'semester_required')
  assert.equal((await run({ ...q, semester: undefined })).ratings.community.length, 3)
  assert.equal(schoolCalls, before)
})
