// node --experimental-strip-types --test scripts/tests
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseStates, transition, withAgents } from '../../src/activity.ts'

test('reads the state folders, the newest per session', () => {
  const states = parseStates([
    'abc-123.working.1796924400',
    'abc-123.idle.1796924428',
    'def-456.question.1796924000',
    'not a state',
    'ghi.sleeping.1796924000',
    'jkl.idle.12',
  ])
  assert.deepEqual([...states.keys()].sort(), ['abc-123', 'def-456'])
  assert.deepEqual(states.get('abc-123'), { state: 'idle', at: 1796924428000 })
  assert.equal(states.get('def-456').state, 'question')
})

test('says when Claude is done or asks, and only on a change', () => {
  assert.equal(transition('working', 'idle'), 'done')
  assert.equal(transition('question', 'idle'), 'done')
  assert.equal(transition('working', 'question'), 'asks')
  assert.equal(transition('idle', 'question'), 'asks')
  assert.equal(transition(undefined, 'idle'), null)
  assert.equal(transition('idle', 'idle'), null)
  assert.equal(transition('idle', 'working'), null)
})

test("Claude Code's own view fills in the sessions without hooks", () => {
  const hooks = new Map([['a', { state: 'question', at: 5 }]])
  const agents = [
    { sessionId: 'a', status: 'busy', state: null },
    { sessionId: 'b', status: 'busy', state: null },
    { sessionId: 'c', status: 'idle', state: 'blocked' },
    { sessionId: 'd', status: 'idle', state: null },
  ]
  const before = new Map([['b', { state: 'working', at: 1 }], ['d', { state: 'working', at: 2 }]])
  const now = withAgents(hooks, agents, before, 100)
  // The hooks win; a state kept keeps its time.
  assert.deepEqual(now.get('a'), { state: 'question', at: 5 })
  assert.deepEqual(now.get('b'), { state: 'working', at: 1 })
  assert.deepEqual(now.get('c'), { state: 'question', at: 100 })
  assert.deepEqual(now.get('d'), { state: 'idle', at: 100 })
})
