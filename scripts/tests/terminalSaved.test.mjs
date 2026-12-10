import assert from 'node:assert/strict'
import { test } from 'node:test'

import { restoredState } from '../../src/terminal/saved.ts'

const pane = (id) => ({ kind: 'pane', id })
const where = { hostId: 'h1', label: 'Atelier', attach: null, account: null, sessionId: null }

test('saved tabs come back as panes not yet connected', () => {
  const saved = {
    tabs: [
      { id: 't1', root: { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: pane('p1'), b: pane('p2') }, focused: 'p2' },
      { id: 't2', root: pane('p3'), focused: 'p3' },
    ],
    active: 't2',
    panes: { p1: where, p2: { ...where, attach: 'tmux attach -t ai:@1', sessionId: 's1', account: 'default' }, p3: where },
  }
  const state = restoredState(JSON.stringify(saved))
  assert.equal(state.tabs.length, 2)
  assert.equal(state.active, 't2')
  assert.deepEqual(state.panes.p2, { ...saved.panes.p2, id: 'p2', termId: null, title: '', exited: undefined, error: null, restored: true })
})

test('a tab whose panes are missing is dropped; nonsense gives nothing', () => {
  const saved = { tabs: [{ id: 't1', root: pane('p1'), focused: 'p1' }, { id: 't2', root: pane('gone'), focused: 'gone' }], active: 't2', panes: { p1: where } }
  const state = restoredState(JSON.stringify(saved))
  assert.deepEqual(state.tabs.map((tab) => tab.id), ['t1'])
  assert.equal(state.active, 't1')
  assert.deepEqual(restoredState('{oops'), { tabs: [], active: null, panes: {} })
  assert.deepEqual(restoredState(null), { tabs: [], active: null, panes: {} })
})
