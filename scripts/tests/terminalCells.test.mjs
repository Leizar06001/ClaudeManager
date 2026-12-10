import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cellCount, pieces } from '../../src/terminal/cells.ts'

test('a prompt arrow is held to its cell, ASCII stays plain', () => {
  assert.deepEqual(pieces('➜  ~ git:(main) ✗ ', false), [
    { text: '➜', cells: 1 },
    { text: '  ~ git:(main) ' },
    { text: '✗', cells: 1 },
    { text: ' ' },
  ])
  assert.deepEqual(pieces('ls -la', false), [{ text: 'ls -la' }])
})

test('wide characters take two cells; marks none', () => {
  assert.deepEqual(pieces('日本', true), [{ text: '日本', cells: 4 }])
  assert.equal(cellCount('é'.normalize('NFD')), 1)
  assert.equal(cellCount('──│'), 3)
})
