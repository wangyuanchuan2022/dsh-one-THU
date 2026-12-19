// Offline replay. Each wait is a controlled dependency, not a measured school RTT.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { lib } from './runtime.mjs'
import { fixture } from './read-fixture.mjs'

const date = '2026-12-20'
const sample = (count, fn) => Array.from({ length: count }, (_, i) => fn(i))
const courses = sample(12, (i) => ({ id: 'c' + i, name: '课程' + i }))
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const samples = 5
async function bench(name, run) {
  const rows = []
  for (let i = 0; i <= samples; i++) {
    let calls = 0,
      active = 0,
      peak = 0,
      start
    const reset = () => {
      assert.equal(active, 0)
      calls = peak = 0
      start = performance.now()
    }
    async function wait(ms = 20) {
      calls++
      peak = Math.max(peak, ++active)
      await delay(ms)
      active--
    }
    reset()
    const timed = await run(wait, AbortSignal.timeout(5000), reset)
    assert.equal(active, 0)
    assert.ok(peak <= 2)
    if (i) rows.push({ ms: timed ?? performance.now() - start, calls, peak })
  }
  console.log(
    JSON.stringify({
      name,
      ms: +median(rows.map((r) => r.ms)).toFixed(2),
      calls: median(rows.map((r) => r.calls)),
      peak: Math.max(...rows.map((r) => r.peak)),
    }),
  )
}
global.gc?.()
const before = process.memoryUsage()
for (const area of ['space', 'room']) {
  await bench(area, async (wait, signal) => {
    const data = await new lib.VenueAccess({
      async json(site, path) {
        await wait()
        if (site === 'room')
          return path.endsWith('/rooms') ? sample(12, (id) => ({ id, name: '室' + id })) : []
        if (path.endsWith('/roomMenu'))
          return { code: 0, data: sample(12, (kindId) => ({ kindId, kindName: '类' + kindId })) }
        return {
          code: 0,
          data: [
            {
              devName: '室' + new URLSearchParams(path.split('?')[1]).get('kindIds'),
              openStart: '08:00',
              openEnd: '18:00',
            },
          ],
        }
      },
    }).read({ area, action: 'search', date: lib.beijing(4) }, signal)
    assert.deepEqual(
      data.rooms.map((r) => r.name ?? r.devName),
      sample(12, (i) => '室' + i),
    )
  })
}
for (const topic of ['oj', 'rain']) {
  await bench(topic, async (wait, signal) => {
    const read = lib.schoolReader({
      async json(site, path) {
        await wait()
        if (site === 'oj') {
          if (path.endsWith('/list')) return { courses: [{ _id: 'c', title: '课' }] }
          if (path.endsWith('/rank'))
            return { courseRank: { contests: sample(12, (i) => ({ _id: 'k' + i, title: '题' + i })) } }
          return { context: { schedule: { endAt: '2026-12-22 12:00' }, status: { submitted: true } } }
        }
        if (path.includes('/courses/')) return { data: { list: [{ classroom_id: 1, name: '课' }] } }
        if (path.includes('/logs/'))
          return {
            data: {
              activities: sample(12, (i) => ({
                type: 19,
                content: { leaf_type_id: i + 1, title: '题' + i },
              })),
            },
          }
        return { data: { problem_count: 1, answer_count: 1 } }
      },
    })
    const result = await read(topic, [], signal)
    assert.equal(result.rows.length, 12)
    assert.ok(result.rows.every((r) => r.submitted))
  })
}
await bench('programs', async (wait, signal) => {
  const result = await lib.personalProgram(
    {
      async text(_, path) {
        await wait()
        if (path.includes('grPyfabks'))
          return sample(4, (i) => '<a href="?m=pyfakzFrame&fajhh=' + (i + 1) + '"></a>').join('')
        return '<div id="content_1"><table><tr class="trr2"><td>专业</td><td>必修</td><td>00000001</td><td>示例</td><td>1</td></tr></table></div>'
      },
    },
    signal,
  )
  assert.deepEqual(
    result.rows.map((r) => r[0]),
    ['1', '2', '3', '4'],
  )
})
await bench('termExams', async (wait, signal) => {
  const result = await lib.exams(
    {
      async text(_, path) {
        await wait()
        const nq = new URLSearchParams(path.split('?')[1]).get('p_start_date')
        return JSON.stringify([{ fl: '考试', nq, nr: '课程', kssj: '09:00', jssj: '10:00' }])
      },
    },
    signal,
    undefined,
    '2026-2027-1',
  )
  assert.ok(result.rows.length >= 3)
})
for (const name of ['agenda', 'task', 'noticesTask', 'filesTask', 'calendarQueued']) {
  await bench(name, async (wait, signal) => {
    const { ask, campus } = fixture({
      read: async (op, [id]) => {
        if (op === 'schedule') {
          await wait()
          return []
        }
        if (op === 'courses') {
          await wait(name === 'calendarQueued' ? 150 : 20)
          return { rows: courses }
        }
        await wait(name === 'agenda' && parseInt(id.slice(1)) % 2 === 0 ? 70 : 20)
        return { rows: [{ title: id, noticeId: 'abcdef0123456789', deadline: date, submitted: false }] }
      },
    })
    if (name === 'calendarQueued') {
      const busy = campus.query({ topic: 'courses' }, signal)
      const then = performance.now()
      assert.ok((await campus.query({ topic: 'calendar', date }, signal)).calendar)
      const elapsed = performance.now() - then
      await busy
      return elapsed
    }
    const source = { task: '学堂待交', noticesTask: '学堂公告', filesTask: '课件' }[name]
    const result = await ask(
      source
        ? { topic: 'task', sources: [source], ...(name === 'task' ? { date } : { filter: '全部课程' }) }
        : { topic: name, date },
    )
    assert.equal(result.status, 'ok')
    const entries = source ? result.results[source] : result.entries
    assert.deepEqual(
      entries.map((r) => r.title),
      courses.map((c) => c.id),
    )
  })
}
for (const topic of ['news', 'notices']) {
  await bench(topic + 'Page2', async (wait, signal, reset) => {
    const noticeId = 'abcdef0123456789'
    const body = '正文'.repeat(3000)
    const { ask } = fixture({
      read: async (op) => {
        await wait(60)
        if (op === 'news') return [{ id: 'one', name: '测量' }]
        return op === 'newsDetail' ? { body } : { rows: [{ title: '公告', noticeId, body }] }
      },
    })
    const q =
      topic === 'news'
        ? { topic, newsId: (await ask({ topic })).entries[0].newsId }
        : { topic, courseId: 'c1', noticeId }
    const head = await ask(q)
    assert.equal(head.nextPage, 2)
    reset()
    const tail = await ask({ ...q, page: 2 })
    assert.equal(head.entries[0].body + tail.entries[0].body, body)
  })
}
global.gc?.()
const after = process.memoryUsage()
console.log(
  JSON.stringify({
    samples,
    heapDeltaKiB: Math.round((after.heapUsed - before.heapUsed) / 1024),
    rssDeltaKiB: Math.round((after.rss - before.rss) / 1024),
    maxRssKiB: process.resourceUsage().maxRSS,
  }),
)
