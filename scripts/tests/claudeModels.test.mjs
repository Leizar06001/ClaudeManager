// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { currentEffort, modelChange } from '../../src/claudeModels.ts'

/** The account's settings after a change, as the host writes them. */
function after({ model, effort, effortModels }) {
  return { model, effort, efforts: effort ? Object.fromEntries(effortModels.map((id) => [id, effort])) : {} }
}

test('an effort goes under each family, the pinned model and the known ones', () => {
  const { effortModels, everyModel } = modelChange('claude-opus-5-6-20261201[1m]', 'high', ['claude-fable-5-1'])
  assert.equal(everyModel, true)
  for (const id of ['fable', 'opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-fable-5-1'])
    assert.ok(effortModels.includes(id), id)
})

test('reads back what it wrote', () => {
  for (const model of [null, 'opus', 'opus[1m]', 'claude-opus-5-6', 'claude-fable-5-2[1m]']) {
    assert.equal(currentEffort(after(modelChange(model, 'xhigh'))), 'xhigh')
    assert.equal(currentEffort(after(modelChange(model, null))), '')
  }
})

test('max, which Claude Code ignores there, is saved as xhigh', () => {
  assert.equal(modelChange('opus', 'max').effort, 'xhigh')
})

test("doesn't promise an effort the recent models ignore", () => {
  assert.equal(currentEffort({ model: 'opus', effort: 'xhigh', efforts: {} }), null)
  assert.equal(currentEffort({ model: 'opus', effort: 'xhigh', efforts: { 'claude-opus-5-5': 'xhigh' } }), null)
  assert.equal(currentEffort({ model: 'opus', effort: 'xhigh', efforts: { opus: 'xhigh', 'claude-opus-5-6': 'low' } }), null)
})
