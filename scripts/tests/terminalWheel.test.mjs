// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newWheel, wheelSteps } from '../../src/terminal/wheel.ts'

const run = (events, unit = 40) => {
  const state = newWheel()
  return events.map(([pixels, at]) => wheelSteps(state, pixels, unit, at)).reduce((a, b) => a + b, 0)
}

test('a trackpad gesture goes as far as its pixels', () => {
  assert.equal(run(Array.from({ length: 100 }, (_, i) => [4, i * 8])), 10)
  assert.equal(run(Array.from({ length: 100 }, (_, i) => [-4, i * 8])), -10)
})

test('a mouse notch: several steps when large, one when small', () => {
  assert.equal(run([[120, 0]]), 3)
  assert.equal(run([[4, 0], [4, 500], [4, 1000]]), 3)
})

test('a sideways gesture does nothing, a turn answers at once', () => {
  assert.equal(run([[0, 0], [0, 8]]), 0)
  const state = newWheel()
  assert.equal(wheelSteps(state, 4, 40, 0), 1)
  assert.equal(wheelSteps(state, 4, 40, 8), 0)
  assert.equal(wheelSteps(state, -4, 40, 16), -1)
})
