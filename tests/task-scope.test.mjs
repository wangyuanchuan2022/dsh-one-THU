import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture } from './read-fixture.mjs'

const date = '2026-12-19'
function timed(result) {
  assert.ok(Number.isSafeInteger(result.dispatchedAt))
  assert.ok(Number.isSafeInteger(result.completedAt) && result.completedAt >= result.dispatchedAt)
  assert.ok(Number.isInteger(result.latencyMs) && result.latencyMs >= 0)
}
async function invalid(ask, request, hints) {
  await assert.rejects(ask(request), (error) => {
    const result = JSON.parse(error.message)
    timed(result)
    assert.equal(result.kind, 'input')
    assert.equal(result.retrySameInput, false)
    for (const hint of hints) assert.match(result.message, hint)
    assert.doesNotMatch(error.message, /PRIVATE|不支持“全部”/)
    return true
  })
}
test('audit task failures explain size, switches, allowed windows and missing course selection before any read', async () => {
  let calls = 0
  const access = () => {
    calls++
    throw Error('unexpected')
  }
  const { ask, tools } = fixture({ read: access, request: access, query: access, portal: { hold: access } })
  const all = tools.one_thu_campus.parameters.properties.sources.items.enum
  const request = { topic: 'task', sources: all, rain: true, oj: true, days: 7, date }
  await invalid(ask, request, [/31.*12/, /rain\/oj/, /filter/])
  await invalid(ask, { ...request, sources: all.slice(0, 9) }, [/rain\/oj/, /filter/])
  const other = all.filter(
    (s) => !['课表', '学堂待交', '雨课堂', 'OJ', '学堂公告', '课件', '考试安排'].includes(s),
  )
  await invalid(ask, { topic: 'task', sources: other.slice(0, 22), date, days: 1 }, [
    /22.*12/,
    /date/,
    /days/,
  ])
  await invalid(ask, { topic: 'task', sources: ['考试安排', ...other.slice(0, 11)], date, days: 1 }, [/days/])
  await invalid(ask, { topic: 'task', sources: other.slice(0, 7), date, days: 1 }, [/date/, /days/])
  await invalid(ask, { topic: 'task', sources: ['学分进度', '课表'], exclude: ['课表'], date }, [/date/])
  await invalid(ask, { topic: 'task', sources: ['PRIVATE'], PRIVATE: 1 }, [/枚举/])
  await invalid(ask, { topic: 'records', keyword: '文素讲座', sync: true }, [/sync/, /没有备用来源/])
  assert.equal(calls, 0)
})
test('12 sources are allowed, window is explicit and does not apply to other records', async () => {
  const { ask, tools } = fixture({
    read: async () => [],
    portal: {
      hold: () => {
        throw Error('offline')
      },
    },
  })
  const sources = tools.one_thu_campus.parameters.properties.sources.items.enum.slice(0, 12)
  const result = await ask({ topic: 'task', sources, filter: '指定课程', date, days: 1 })
  timed(result)
  assert.deepEqual(result.requested, sources)
  assert.deepEqual(result.scope.windowSources, ['课表', '雨课堂', 'OJ', '学堂待交'])
  assert.deepEqual(result.scope.range, { from: date, to: date })
})
const articles = (page) =>
  Array.from({ length: 20 }, (_, i) => ({ id: i ? 'n' + page + '-' + i : 'pin', name: '标题' + i }))
test('single news page discloses headline scope without fetching more pages', async () => {
  const calls = []
  const { ask } = fixture({
    read: async (op, [page]) => {
      calls.push([op, page])
      return articles(page)
    },
  })
  const result = await ask({ topic: 'news' })
  assert.equal(result.nextPage, 2)
  assert.match(result.hint, /newsId.*实际浏览的标题页范围/)
  assert.deepEqual(calls, [['news', 1]])
})
test('newsPages reads bounded lists, deduplicates pins and resumes a snapshot without more network requests', async () => {
  const calls = []
  const { ask } = fixture({
    read: async (op, [page]) => {
      calls.push([op, page])
      return articles(page)
    },
  })
  const first = await ask({ topic: 'news', newsPages: 5 })
  timed(first)
  assert.equal(first.status, 'ok')
  assert.equal(first.contentScope, 'headlines')
  assert.equal(first.pagesRead, 5)
  assert.equal(first.total, 96)
  assert.equal(first.nextPage, 2)
  assert.ok(Object.keys(first).indexOf('nextPage') < Object.keys(first).indexOf('entries'))
  assert.match(first.continuation, /resume/)
  assert.match(first.notes.join(''), /未读取正文/)
  const items = [...first.entries]
  let part = first
  while (part.resume) {
    part = await ask(part.resume)
    assert.equal(part.cached, true)
    assert.ok(Number.isFinite(Date.parse(part.observedAt)))
    assert.match(part.freshness, /快照/)
    assert.equal(part.contentScope, 'headlines')
    items.push(...part.entries)
  }
  assert.equal(part.complete, false)
  assert.match(part.continuation, /末页/)
  assert.equal(items.length, 96)
  assert.equal(new Set(items.map((e) => e.newsId)).size, 96)
  assert.deepEqual(
    calls,
    [1, 2, 3, 4, 5].map((p) => ['news', p]),
  )
})
test('news batch distinguishes a short final page, no matches and an unavailable later page', async () => {
  let mode = 'short'
  const { ask } = fixture({
    read: async (op, [page]) => {
      if (mode === 'empty') return []
      if (page === 1) return articles(1)
      if (mode === 'short' && page === 2) return [{ id: 'last', name: '最后一项' }]
      throw Error('PRIVATE')
    },
  })
  const q = { topic: 'news', newsPages: 3 }
  const short = await ask(q)
  assert.equal(short.total, 21)
  assert.equal(short.pagesRead, 2)
  assert.equal(short.status, 'ok')
  mode = 'empty'
  const empty = await ask(q)
  assert.equal(empty.total, 0)
  assert.match(empty.emptyHint, /本次范围内未查到/)
  mode = 'failed'
  const partial = await ask(q)
  assert.equal(partial.status, 'partial')
  assert.deepEqual(partial.missing, ['清华新闻'])
  assert.equal(partial.entries.length, 20)
  assert.doesNotMatch(JSON.stringify(partial), /PRIVATE/)
  for (const extras of [{ page: 1 }, { newsId: '0123456789abcdef' }, { newsPages: 6 }]) {
    await invalid(ask, { ...q, ...extras }, [/newsPages/])
  }
})
test('ordinary news page and article have separate scope and continuation instructions', async () => {
  const { ask } = fixture({ read: async (op) => (op === 'news' ? articles(1) : { body: '正文' }) })
  const page = await ask({ topic: 'news' })
  assert.equal(page.contentScope, 'headlines')
  assert.match(page.continuation, /page.*nextPage/)
  const detail = await ask({ topic: 'news', newsId: page.entries[0].newsId })
  assert.equal(detail.contentScope, 'body')
  assert.equal(detail.entries[0].body, '正文')
  assert.equal(detail.continuation, undefined)
})
