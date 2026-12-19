import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { fixture } from './read-fixture.mjs'

// Import the file DSH resolves, not a second copy built from src by the test runner.
// Register in an empty host, never start the browser or inspect a DSH profile.
test('the DSH entry registers the same tools, descriptions and schemas as the source', async (t) => {
  const entry = new URL('../dist/index.js', import.meta.url)
  assert.ok(existsSync(entry), '没有本机构建，请运行 npm run build 后重试。')
  const plugin = await import(entry)
  const built = {}
  plugin.register(
    {
      effect() {},
      connection: { fetch: { register() {} } },
      tools: {
        register(tool) {
          built[tool.name] = tool
        },
      },
    },
    { courses: { portal: {} } },
    {},
  )
  const { tools } = fixture()
  const fields = built.one_thu_campus?.parameters.properties
  const topics = fields?.topic.enum ?? []
  t.diagnostic(
    'dist · ' + topics.length + ' 个主题，task 来源 ' + (fields?.sources?.items?.enum?.length ?? 0) + ' 个',
  )
  const hint = '与源码不一致。请确认 DSH 链接的目录，运行 npm run build 后重查。'
  assert.deepEqual(Object.keys(built).sort(), Object.keys(tools).sort(), '工具列表' + hint)
  assert.deepEqual(topics, tools.one_thu_campus.parameters.properties.topic.enum, '校园主题' + hint)
  for (const [name, tool] of Object.entries(tools)) {
    assert.equal(built[name].description, tool.description, name + ' 描述' + hint)
    assert.deepEqual(built[name].parameters, tool.parameters, name + ' 参数' + hint)
  }
})
