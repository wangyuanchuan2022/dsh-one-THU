import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { fixture, unused } from './read-fixture.mjs'
import { lib } from './runtime.mjs'

const date = '2026-12-20'
test('all canonical queries can be discovered offline without fetching data or issuing a ref', async () => {
  const { ask } = fixture({ portal: { hold: unused } })
  for (const keyword of lib.recordNames) {
    const local = await ask({ topic: 'services', scope: 'directory', keyword })
    assert.equal(local.candidates[0].route, 'records/' + keyword)
    assert.equal(local.ref, undefined)
    const menu = await ask({ topic: 'services', keyword })
    assert.ok(
      menu.records?.some((k) => lib.resolveRecord(k) === keyword),
      keyword,
    )
  }
  const lookup = { topic: 'services', scope: 'directory', keyword: '汇款认领' }
  const claims = await ask(lookup)
  assert.equal(claims.total, 3)
  assert.ok(claims.candidates.every((c) => c.approval))
  await assert.rejects(ask({ ...lookup, sync: true }))
  await assert.rejects(ask({ ...lookup, topic: 'records' }))
  const first = async (keyword) => (await ask({ ...lookup, keyword })).candidates[0]
  assert.equal((await first('我借着的书什么时候还')).route, 'records/当前借阅')
  assert.equal((await first('北馆余座')).route, 'search/seat/search')
  assert.equal((await first('馆藏检索')).required, 'filter')
  assert.equal((await first('考试安排')).date, true)
  assert.equal((await first('作业详情')).required, 'courseId')
})

test('repair examples preserve directory scope, point to the correct tool and never echo private text', async () => {
  const { ask } = fixture({ portal: { hold: unused } })
  for (const [q, expected] of [
    [{ topic: 'seat', library: 'PRIVATE' }, 'one_thu_search'],
    [{ topic: 'services', scope: 'directory' }, 'directory'],
    [{ topic: 'records', keyword: '水管维修PRIVATE' }, '网上报修'],
  ]) {
    await assert.rejects(ask(q), (error) => {
      assert.equal(JSON.parse(error.message).kind, 'input')
      assert.ok(error.message.includes(expected))
      assert.doesNotMatch(error.message, /PRIVATE/)
      return true
    })
  }
})
test('same-name sensitive records require a fresh single approval and keep session boundaries', async () => {
  const q = { topic: 'records', keyword: '财务·汇款认领' }
  let calls = 0,
    holds = 0
  const { ask, board } = fixture({
    portal: {
      hold() {
        holds++
        throw new lib.ServicePermission('校方限制')
      },
    },
    request: ({ reason }) => {
      assert.match(reason, /财务·汇款认领/)
      calls++
      if (calls === 3) board.invalidate()
      return calls === 1 ? 'denied' : 'allowed-once'
    },
  })
  await assert.rejects(ask({ ...q, keyword: '汇款认领' }))
  assert.equal(calls, 0)
  const denied = await ask(q)
  assert.equal(denied.status, 'denied')
  assert.equal(denied.complete, false)
  assert.equal(holds, 0)
  const result = await ask(q)
  assert.equal(result.status, 'unverified')
  assert.deepEqual(result.missing, [q.keyword])
  await assert.rejects(ask(q))
  assert.equal(holds, 1)
})

test('long chat lists have reachable pages, one projected snapshot per owner and no cross-login reuse', async () => {
  let reads = 0
  const { ask, campus } = fixture({
    read: async (op) => {
      assert.equal(op, 'courses')
      reads++
      return { rows: Array.from({ length: 73 }, (_, i) => ({ name: '样例课' + (i + 1), id: 'c' + i })) }
    },
  })
  const first = await ask({ topic: 'courses' })
  const q = { topic: 'courses', page: first.nextPage }
  const last = await ask(q)
  assert.equal(first.nextPage, 2)
  assert.equal(first.complete, false)
  assert.equal(last.complete, false)
  assert.match(first.recordScope, /网络学堂.*course\/mine.*semester/)
  assert.match(last.continuation, /末页.*单次返回.*所有页/)
  assert.equal(last.nextPage, undefined)
  assert.deepEqual(last.completed, ['网络学堂'])
  assert.equal(last.entries.length, 13)
  assert.equal(new Set([...first.entries, ...last.entries].map((x) => x.title)).size, 73)
  await assert.rejects(ask({ ...q, page: 3 }), /页码/)
  assert.equal(reads, 1)
  assert.match((await ask(q, {})).more, /重新读取/)
  campus.invalidate()
  await ask(q)
  assert.equal(reads, 3)
})

test('agenda counts distinct checked courses, skipped rows and upstream limits with bounded concurrency', async () => {
  let active = 0,
    peak = 0
  const calls = new Set()
  const { ask } = fixture({
    read: async (op, [id]) => {
      if (op === 'schedule') return []
      if (op === 'courses')
        return {
          rows: [
            ...Array.from({ length: 101 }, (_, i) => ({ id: 'c' + i })),
            { id: 'c0' },
            { id: 'skip', summary: { pendingHomework: 0 } },
          ],
        }
      assert.equal(op, 'pending')
      peak = Math.max(peak, ++active)
      calls.add(id)
      await pause(1)
      active--
      return { rows: [] }
    },
  })
  const result = await ask({ topic: 'agenda', date })
  assert.equal(peak, 2)
  assert.equal(calls.size, 100)
  assert.deepEqual(result.courseScan, { candidates: 101, checked: 100, skipped: 1 })
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.completed, ['课程'])
  assert.deepEqual(result.missing, ['网络学堂'])
})

test('cancelled, failed and invalidated campus reads do not block the next session', async () => {
  let calls = 0
  const gate = Promise.withResolvers()
  const { ask, campus } = fixture({
    read: async () => {
      calls++
      if (calls === 1) {
        await gate.promise
        throw new lib.Notice('来源失败')
      }
      return { rows: [] }
    },
  })
  const q = { topic: 'courses' }
  const controller = new AbortController()
  const one = assert.rejects(ask(q), /来源失败/)
  const two = assert.rejects(ask(q, {}, controller.signal))
  const three = ask(q)
  controller.abort()
  await two
  assert.equal(calls, 1)
  gate.resolve()
  await one
  assert.equal((await three).complete, true)
  assert.equal(calls, 2)
  const before = [assert.rejects(ask(q)), assert.rejects(ask(q))]
  campus.invalidate()
  await Promise.all(before)
  assert.equal((await ask(q)).status, 'ok')
  assert.equal(calls, 4)
})

const options = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    row: { title: String(i), detail: '', info: '', actions: [] },
  }))
test('seat orders use the personal list once and never silently ignore a branch or date', async () => {
  const calls = []
  const reservations = new lib.Reservations({
    async text(site, path) {
      calls.push([site, path])
      return '<table><tr id="list_123"><td>1</td><td>西馆 101</td><td>10:00</td><td>11:00</td><td>已预约</td></tr></table>'
    },
  })
  const { ask, board } = fixture({ query: (...args) => reservations.query(...args) })
  const q = { area: 'seat', action: 'mine' }
  const branches = ['北馆', '西馆', '文科', '法律', '美术', '金融', '35']
  for (const filter of [...branches.map((library) => ({ library })), { date }, { keyword: 'PRIVATE' }]) {
    await assert.rejects(ask({ ...q, ...filter }), (error) => {
      const data = JSON.parse(error.message)
      assert.equal(data.kind, 'input')
      assert.match(data.message, /不按馆.*library.*勿逐馆重查/)
      assert.doesNotMatch(error.message, /PRIVATE/)
      assert.deepEqual(data.example, q)
      assert.equal(data.retrySameInput, false)
      return true
    })
  }
  assert.equal(calls.length, 0)
  assert.equal(board.refs.size, 0)
  const result = await ask(q)
  assert.deepEqual(calls, [['seat', '/user/index/book']])
  assert.equal(result.rows[0].title, '西馆 101')
  assert.match(result.recordScope, /本人|个人/)
  assert.match(result.recordScope, /不分馆/)
  assert.deepEqual(result.rows[0].actions, ['cancel'])
  assert.equal(board.refs.size, 1)
  await assert.rejects(ask({ area: 'seat', action: 'search', date }), /缺少 library/)
  assert.equal(calls.length, 1)
})

test('a seat heading, login page or hidden placeholder is not a verified empty list', async () => {
  let html = ''
  const reservations = new lib.Reservations({ text: async () => html })
  const { ask, board } = fixture({ query: (...args) => reservations.query(...args) })
  const q = { area: 'seat', action: 'mine' }
  for (html of [
    '<h2>我的预约</h2><div>正在加载</div>',
    '<h2>预约记录</h2><form>请登录</form>',
    '<h2>我的预约</h2><div hidden>暂无预约</div><script>const empty="暂无预约"</script>',
    '<h2>我的预约</h2><span>暂无记录</span><div>加载失败</div>',
    '<p>暂无数据</p>',
    '<p>您没有预约权限</p>',
    '<h2>我的预约</h2><div style="display: none">暂无记录</div>',
  ]) {
    await assert.rejects(ask(q), (error) => {
      const data = JSON.parse(error.message)
      assert.equal(data.kind, 'unverified')
      assert.equal(data.retrySameInput, false)
      assert.equal(data.total, undefined)
      assert.match(data.message, /不能判定没有预约/)
      return true
    })
  }
  const task = await ask({ topic: 'task', sources: ['座位预约'] })
  assert.equal(task.status, 'partial')
  assert.deepEqual(task.missing, ['座位预约'])
  assert.equal(task.progress.座位预约.kind, 'unverified')
  for (html of ['<p>暂无预约</p>', '<h2>我的预约</h2><p>暂无记录</p>']) {
    const empty = await ask(q)
    assert.equal(empty.status, 'ok')
    assert.equal(empty.total, 0)
  }
  assert.equal(board.refs.size, 0)
})

test('one combined query reads each type of booking once without issuing action refs', async () => {
  const calls = []
  const { ask, board } = fixture({
    query: async (q) => {
      calls.push(q)
      return { options: options(1) }
    },
  })
  const sources = ['体育预约', '研讨间预约', '座位预约']
  const result = await ask({ topic: 'task', sources })
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.completed, sources)
  assert.deepEqual(calls.map((q) => q.area).sort(), ['seat', 'space', 'sport'])
  for (const q of calls) assert.deepEqual(q, { area: q.area, action: 'mine' })
  assert.equal(board.refs.size, 0)
  assert.doesNotMatch(JSON.stringify(result.results), /"ref"|"actions"/)
})

test('parallel reads of the same venue serialize, chat pages include the tail', async () => {
  let active = 0,
    peak = 0
  const { ask } = fixture({
    query: async () => {
      peak = Math.max(peak, ++active)
      await pause(5)
      active--
      return { options: options(31) }
    },
  })
  const q = { area: 'seat', action: 'mine' }
  const [a, b] = await Promise.all([ask(q), ask({ ...q, page: 2 })])
  assert.equal(peak, 1)
  assert.equal(a.nextPage, 2)
  assert.equal(a.rows.length, 25)
  assert.equal(b.rows.length, 6)
  assert.equal(b.rows[0].title, '25')
  assert.equal(b.nextPage, undefined)
  await assert.rejects(ask({ ...q, page: 3 }), /页码/)
})

test('plan distinguishes failed libraries and truncated snapshots and gives a follow-up query', async () => {
  const { ask } = fixture({
    read: async (op) => (op === 'schedule' ? [] : { rows: [] }),
    query: async ({ area, library }) => {
      if (area === 'sport') return { options: [] }
      if (library === '64') throw new lib.Notice('该馆服务不可用')
      const rows = options(6)
      for (const o of rows) o.row.snapshot = { available: 1, total: 2 }
      return { options: rows }
    },
  })
  const plan = await ask({ topic: 'plan', date, libraries: ['北馆', '西馆', '北馆'], sport: '北体乒乓球' })
  assert.equal(plan.status, 'partial')
  assert.deepEqual(plan.missing.sort(), [lib.libraries[35], lib.libraries[64]].sort())
  assert.equal(plan.seats[0].total, 6)
  assert.equal(plan.seats[0].areas.length, 5)
  assert.equal((await ask(plan.seats[0].expand)).rows.length, 6)
})
