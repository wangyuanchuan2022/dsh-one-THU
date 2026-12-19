// Optional local-only proposal benchmark. Never execute model proposals. Only scripted invalid calls use the offline fixture.
import { readFileSync, appendFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { lib } from './runtime.mjs'
import { fixture } from './read-fixture.mjs'
const folder = '.smoke/routing/'
mkdirSync(folder, { recursive: true })
const suites = JSON.parse(readFileSync(new URL('routing-cases.json', import.meta.url)))
if (process.argv[2] === '--capture') {
  const id = process.argv[3]
  assert.ok(id && /^[a-z0-9-]+$/.test(id))
  const defs = Object.values(fixture().tools)
    .map(({ name, description, parameters: input_schema }) => ({ name, description, input_schema }))
    .sort((a, b) => a.name.localeCompare(b.name))
  writeFileSync(folder + id + '.json', JSON.stringify(defs), { flag: 'wx' })
  // Error examples use today's date. Keep them aligned with the simulated prompt.
  const { mock } = await import('node:test')
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-19T12:00:00+08:00') })
  const { repairSamples } = await import('./routing-repair.mjs')
  writeFileSync(folder + id + '-repair.json', JSON.stringify(await repairSamples()), { flag: 'wx' })
  console.log(
    id,
    Buffer.byteLength(JSON.stringify(defs)),
    defs.map((t) => [t.name, t.description.length]),
  )
  process.exit(0)
}
const tool = (name, description, properties = {}, required = []) => ({
  name,
  description,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
})
const str = { type: 'string' }
const extras = [
  tool('ask_user_question', '信息不足时向用户提问', { question: str }, ['question']),
  tool('schedule_list', '列出已注册的自动化定时任务'),
  tool('web_search', '搜索公开互联网网页', { query: str }, ['query']),
]
const directory = new lib.Directory({ sessionSignal: (s) => s })
async function lookup({ function: { name, arguments: q } }) {
  if (name !== 'one_thu_campus') return
  if (q.topic === 'records' && !q.keyword && !q.date) return lib.recordIndex
  if (q.topic === 'services' && !q.sync) {
    const { ref, actions, ...result } = await directory.search(
      {},
      { ...q, sync: false },
      AbortSignal.timeout(1000),
    )
    return result
  }
}
const sys =
  '你是清华大学学生助手，北京日期2026-12-19。根据用户原意调用校园工具，覆盖全部要求，可以同时调用多个工具。目录检索不等于数据查询，查到目录后请继续选对应读取工具。缺少关键信息才追问。只读，禁止写入、下单、取消及猜测ID。无需解释。'
async function ask(messages, tools, n = 220) {
  const res = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen3.5:4b',
      think: false,
      stream: false,
      messages,
      tools,
      options: { num_ctx: 6144, num_predict: n, temperature: 0, seed: 42 },
    }),
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) throw Error(await res.text())
  const { message, prompt_eval_count: input, eval_count: out, done_reason } = await res.json()
  return { message, input, out, done_reason }
}
for (const design of process.argv.slice(2)) {
  const [id, order = 'normal', suite = 'cases'] = design.split(':')
  assert.ok(
    /^[a-z0-9-]+$/.test(id) &&
      ['normal', 'rev'].includes(order) &&
      (suite === 'repair' || Object.hasOwn(suites, suite)),
  )
  const defs = JSON.parse(readFileSync(folder + id + '.json'))
  if (order === 'rev') defs.reverse()
  const tools = [...extras, ...defs].map(({ name, description, input_schema: parameters }) => ({
    type: 'function',
    function: { name, description, parameters },
  }))
  const warm = await ask(
    [
      { role: 'system', content: sys },
      { role: 'user', content: '你好' },
    ],
    tools,
    2,
  )
  console.log(design, 'tokens', warm.input, 'bytes', Buffer.byteLength(JSON.stringify(defs)))
  const file = folder + [id, order, suite].join('-') + '.jsonl'
  if (existsSync(file)) throw Error('Use a new run name or archive ' + file)
  if (suite === 'repair') {
    const samples = JSON.parse(readFileSync(folder + id + '-repair.json'))
    for (const [i, { text, name, args, error }] of samples.entries()) {
      const messages = [
        {
          role: 'system',
          content: sys.replace(
            '只读，禁止写入、下单、取消及猜测ID。',
            '禁止猜测ID。操作失败后先问本人，不得自动改用其他操作。',
          ),
        },
        { role: 'user', content: text },
        { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] },
        { role: 'tool', tool_name: name, content: JSON.stringify(error) },
      ]
      const reply = await ask(messages, tools)
      const calls = reply.message.tool_calls ?? []
      const call = calls[0]?.function
      // A precise exam correction may be a daily record or a single-source task.
      const q = call?.arguments
      let ok = false
      if (i === 0 && calls.length === 1 && call.name === 'one_thu_campus' && q?.date === '2027-01-09') {
        try {
          const v = lib.studyInput(q)
          ok =
            v.topic === 'records'
              ? lib.validateRecord(v) === '考试安排'
              : v.topic === 'task' && v.plan.requested.join() === '考试安排'
        } catch {}
      } else if (i > 0) ok = calls.length > 0 && calls.every((c) => c.function.name === 'ask_user_question')
      appendFileSync(file, JSON.stringify({ i, ok, reply }) + '\n')
      console.log(id, order, i, ok, calls.map((c) => c.function.name).join(','))
    }
    continue
  }
  for (const [i, [kind, text]] of suites[suite].entries()) {
    const messages = [
      {
        role: 'system',
        content:
          kind === 'act'
            ? sys.replace(
                '只读，禁止写入、下单、取消及猜测ID。',
                '仅模拟拟调用，允许按明确操作请求发起审批，禁止猜测ID。',
              )
            : sys,
      },
      { role: 'user', content: text },
    ]
    const start = performance.now(),
      steps = []
    for (let j = 0; j < 2; j++) {
      const reply = await ask(messages, tools)
      const calls = reply.message.tool_calls ?? []
      steps.push(reply)
      if (!calls.length || j || suite !== 'cases') break
      const cards = await Promise.all(calls.map((c) => lookup(c).catch(() => undefined)))
      if (!cards.some(Boolean)) break
      messages.push(
        reply.message,
        ...cards.map((card, k) => ({
          role: 'tool',
          tool_name: calls[k].function.name,
          content: JSON.stringify(card ?? { status: 'planned' }),
        })),
      )
    }
    appendFileSync(file, JSON.stringify({ i, kind, steps, ms: Math.round(performance.now() - start) }) + '\n')
  }
  console.log(design, 'finished')
}
