import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lib } from './runtime.mjs'
import { probes, repairSamples } from './routing-repair.mjs'
import { fixture } from './read-fixture.mjs'

test('DSH schemas use supported keywords and preserve retrieval and action cues', () => {
  const { tools } = fixture()
  const walk = (schema) => {
    for (const key of Object.keys(schema))
      assert.ok(
        [
          'type',
          'properties',
          'items',
          'required',
          'additionalProperties',
          'description',
          'enum',
          'const',
          'oneOf',
          'title',
          'default',
          'examples',
        ].includes(key),
        'unsupported tool keyword: ' + key,
      )
    if (schema.items) walk(schema.items)
    for (const child of Object.values(schema.properties ?? {})) walk(child)
    for (const child of schema.oneOf ?? []) walk(child)
    if (['number', 'integer'].includes(schema.type)) assert.ok(!Object.hasOwn(schema, 'exclusiveMinimum'))
  }
  for (const tool of Object.values(tools)) walk(tool.parameters)
  const actions = tools.one_thu_action.parameters.properties
  const search = tools.one_thu_search.parameters.properties
  assert.equal(actions.participants.type, 'integer')
  assert.match(actions.items.items.properties.rank.description, /1–3/)
  assert.match(actions.items.items.properties.ref.description, /refExpiresAt/)
  assert.equal(search.people.type, 'integer')
  assert.equal(search.durationMinutes.type, 'integer')
  for (const name of lib.frequentRecords.split('、'))
    assert.ok(tools.one_thu_campus.description.includes(name), name)
})
test('displayed numeric boundaries agree with local validation before any approval or lookup', async () => {
  const ref = '56a13b27-d887-44d2-92db-36f728df90b3'
  const search = { area: 'space', action: 'search', date: '2026-12-20' }
  for (const [key, max] of [
    ['people', 1000],
    ['durationMinutes', 1440],
  ]) {
    for (const n of [1, max]) assert.equal(lib.searchInput({ ...search, [key]: n })[key], n)
    for (const n of [0, max + 1, 1.5])
      assert.throws(
        () => lib.searchInput({ ...search, [key]: n }),
        new RegExp(key + ' 用 1–' + max + ' 的整数'),
      )
  }
  const approvals = []
  const { tools } = fixture({ request: async () => approvals.push(true) })
  for (const rank of [1, 2, 3])
    assert.ok(lib.mutation.safeParse({ operation: 'rank', items: [{ ref, rank }] }).success)
  for (const n of [0, 1, 1000, 1001, 1.5])
    assert.equal(
      lib.mutation.safeParse({ operation: 'reserve', items: [{ ref }], participants: n }).success,
      [1, 1000].includes(n),
    )
  for (const rank of [0, 4, 1.5]) {
    await assert.rejects(
      tools.one_thu_action.execute(
        { operation: 'rank', items: [{ ref, rank }] },
        { agent: {}, signal: AbortSignal.timeout(1000), callId: 'invalid-rank' },
      ),
      /rank 用 1–3/,
    )
  }
  await assert.rejects(
    tools.one_thu_action.execute(
      { operation: 'reserve', items: [{ ref }], participants: 1001 },
      { agent: {}, signal: AbortSignal.timeout(1000), callId: 'invalid-people' },
    ),
    /participants 用 1–1000/,
  )
  assert.deepEqual(approvals, [])
})

test('invalid calls get a scoped correction without raw refs or a business retry', async () => {
  const rows = await repairSamples()
  assert.equal(rows.length, probes.length)
  for (const [i, row] of rows.entries()) assert.match(JSON.stringify(row.error), probes[i][3])
  assert.match(rows[1].error.message, /房间容量未知，尚未查询.*people 用 1–1000/)
  assert.match(rows[4].error.message, /尚未查询房间容量/)
  assert.match(rows[2].error.message, /实际可预约时长待核实/)
  assert.equal(rows[0].error.example.topic, 'records')
  assert.equal(rows[0].error.example.keyword, '考试安排')
})
