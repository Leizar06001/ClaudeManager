import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LOST, MAX_TRIES, reconnectDelay, shouldReconnect } from '../../src/terminal/reconnect.ts'

const window = 'tmux attach -t cm \\; select-window -t @3'
const never = () => false

test('tries quickly at first, then every 30 s, then gives up', () => {
  assert.equal(reconnectDelay(0), 1_000)
  assert.equal(reconnectDelay(4), 20_000)
  assert.equal(reconnectDelay(5), 30_000)
  assert.equal(reconnectDelay(MAX_TRIES - 1), 30_000)
  assert.equal(reconnectDelay(MAX_TRIES), null)
})

test("a session's window whose ssh lost its connection tries again", () => {
  assert.equal(shouldReconnect({ attach: window, exited: LOST, error: null }, never), true)
  // Detached, or tmux ended: the user's doing.
  assert.equal(shouldReconnect({ attach: window, exited: 0, error: null }, never), false)
  // A shell: the one on the machine ended with the connection.
  assert.equal(shouldReconnect({ attach: null, exited: LOST, error: null }, never), false)
})

test('a failure while trying again tries again, unless it is final', () => {
  const failed = { attach: window, exited: undefined, error: 'Impossible de retrouver la fenêtre', reconnecting: 2 }
  assert.equal(shouldReconnect(failed, never), true)
  assert.equal(shouldReconnect(failed, () => true), false)
  assert.equal(shouldReconnect({ ...failed, wslStopped: true }, never), false)
  // Not trying again: the error waits for the user's button.
  assert.equal(shouldReconnect({ ...failed, reconnecting: undefined }, never), false)
})
