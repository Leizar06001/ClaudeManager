import assert from 'node:assert/strict'
import test from 'node:test'

import { edgeAt, insert, move, pane, panes, remove, setRatio } from '../../src/terminal/layout.ts'

test('split, move, swap and close panes', () => {
  let tree = pane('a')
  tree = insert(tree, 'a', 'b', 'right')
  tree = insert(tree, 'b', 'c', 'bottom')
  assert.deepEqual(panes(tree), ['a', 'b', 'c'])
  assert.equal(tree.kind === 'split' && tree.dir, 'row')

  // c to the left of a: a row of c | a, then b over nothing.
  const moved = move(tree, 'c', 'a', 'left')
  assert.deepEqual(panes(moved), ['c', 'a', 'b'])
  assert.deepEqual(panes(move(tree, 'a', 'c', 'center')), ['c', 'b', 'a'])
  assert.equal(move(tree, 'a', 'a', 'left'), tree)

  assert.deepEqual(panes(remove(tree, 'b')), ['a', 'c'])
  assert.equal(remove(pane('a'), 'a'), null)
})

test('ratios stay sane, edges from the pointer', () => {
  const tree = insert(pane('a'), 'a', 'b', 'top')
  assert.equal(setRatio(tree, tree.id, 2).ratio, 0.9)
  assert.equal(edgeAt(5, 50, 100, 100), 'left')
  assert.equal(edgeAt(50, 95, 100, 100), 'bottom')
  assert.equal(edgeAt(50, 50, 100, 100), 'center')
})
