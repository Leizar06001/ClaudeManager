import assert from 'node:assert/strict'
import test from 'node:test'

import { groupLimits } from '../../src/limitsGroup.ts'

const entry = (hostId, name, email, limits) => ({ hostId, hostLabel: hostId.toUpperCase(), name, email, limits })

test('one card per Claude account, the readable copy shown', () => {
  const groups = groupLimits([
    entry('h1', 'default', 'Perso@example.com', { error: 'expired' }),
    entry('h2', 'work', 'perso@example.com', { limits: { five_hour: 1 } }),
    entry('h1', 'pro', 'pro@example.com', { limits: {} }),
    entry('h2', 'x', null, { error: 'signedOut' }),
    entry('h3', 'y', null, { error: 'signedOut' }),
  ])
  assert.equal(groups.length, 4)
  const perso = groups.find((group) => group.email?.toLowerCase() === 'perso@example.com')
  assert.equal(perso.shown.hostId, 'h2')
  assert.deepEqual(perso.places.map((place) => `${place.hostId}/${place.name}`), ['h1/default', 'h2/work'])
  // Unknown e-mails aren't merged; readable cards first.
  assert.deepEqual(groups.map((group) => Boolean(group.shown.limits.error)), [false, false, true, true])
})
