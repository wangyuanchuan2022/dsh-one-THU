import assert from 'node:assert/strict'
import { lib } from './runtime.mjs'

export const unused = () => assert.fail('unexpected access')
export function fixture({ read = unused, request = unused, portal = {}, query = unused } = {}) {
  const tools = {}
  const board = new lib.Board({ portal }, { query })
  const campus = new lib.Campus(read)
  lib.register(
    {
      effect() {},
      connection: { fetch: { register() {} } },
      tools: {
        register(t) {
          tools[t.name] = t
        },
      },
      approval: { request },
    },
    board,
    campus,
  )
  const owner = {}
  const ask = async (q, agent = owner, signal = AbortSignal.timeout(5000)) => {
    const tool = tools[q.area ? 'one_thu_search' : 'one_thu_campus']
    return JSON.parse(await tool.execute(q, { agent, signal, callId: 'test' }))
  }
  return { ask, board, campus, tools }
}
