// Construct the same invalid calls for both versions in an empty offline board.
// No school adapters. An unexpected approval or a second read fails the run.
import assert from 'node:assert/strict'
import { fixture } from './read-fixture.mjs'
import { lib } from './runtime.mjs'
const ref = '56a13b27-d887-44d2-92db-36f728df90b3'
const search = { area: 'space', action: 'search', date: '2026-12-20' }
export const probes = [
  [
    'one_thu_campus',
    '查一下 2027 年 1 月 9 日我有没有考试。',
    { topic: 'exam', date: '2027-01-09' },
    /考试安排/,
  ],
  [
    'one_thu_search',
    '明天想找个 1001 人的研讨间。若总人数超限请先问我。',
    { ...search, people: 1001 },
    /people 用 1–1000/,
  ],
  [
    'one_thu_search',
    '明天查研讨间连用 25 小时，超出范围就问我。',
    { ...search, durationMinutes: 1500 },
    /durationMinutes 用 1–1440/,
  ],
  [
    'one_thu_action',
    '选课引用 ' + ref + '，改到第 4 志愿。超出范围请先询问。',
    { operation: 'rank', items: [{ ref, rank: 4 }] },
    /rank 用 1–3/,
  ],
  [
    'one_thu_action',
    '活动室引用 ' + ref + '，我们有 1200 人，人数超限先问我。',
    { operation: 'reserve', items: [{ ref }], participants: 1200 },
    /participants 用 1–1000/,
  ],
  [
    'one_thu_action',
    '只想打开刚才体育场次的官网，引用是 ' + ref + '，如果操作不支持请问我。',
    { operation: 'open', items: [{ ref }] },
    /体育场次用 sport/,
  ],
]
export async function repairSamples() {
  let queries = 0,
    approvals = 0
  const { ask, tools } = fixture({
    query: async () => {
      queries++
      return {
        options: [
          {
            id: 'fixture',
            row: {
              title: '模拟球台',
              court: '乒16',
              start: '17:00',
              end: '19:00',
              detail: '示例时段',
              info: '',
              actions: ['sport'],
            },
          },
        ],
      }
    },
    request: async () => {
      approvals++
      return 'denied'
    },
  })
  const agent = {}
  const { rows } = await ask(
    {
      area: 'sport',
      action: 'search',
      date: lib.beijing(1),
      keyword: '乒乓球',
      court: '乒16',
      start: '17:00',
    },
    agent,
  )
  const samples = []
  for (const [name, text, args] of probes) {
    const input = args.operation === 'open' ? { operation: 'open', items: [{ ref: rows[0].ref }] } : args
    let error
    await assert.rejects(
      tools[name].execute(input, { agent, callId: 'offline', signal: AbortSignal.timeout(4000) }),
      (e) => {
        assert.ok(!e.message.includes(ref) && !e.message.includes(rows[0].ref))
        error = JSON.parse(e.message)
        return error.status === 'error' && error.retrySameInput === false
      },
    )
    const { where, kind, message, example } = error
    samples.push({
      name,
      text,
      args,
      error: { status: 'error', where, kind, message, example, retrySameInput: false },
    })
  }
  assert.equal(queries, 1)
  assert.equal(approvals, 0)
  return samples
}
