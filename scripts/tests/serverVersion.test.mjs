// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { isOlder, SERVER_VERSION } from '../../src/serverVersion.ts'

test('one server version: the app, its Rust side and the install script', () => {
  const script = readFileSync(new URL('../install-linux.sh', import.meta.url), 'utf8')
  assert.ok(script.includes(`server_version:-v${SERVER_VERSION}}`))
  const rust = readFileSync(new URL('../../src-tauri/src/remote/mod.rs', import.meta.url), 'utf8')
  assert.ok(rust.includes(`SERVER_VERSION: &str = "v${SERVER_VERSION}"`))
})

test('tells an older server', () => {
  assert.equal(isOlder('0.11.0', '0.11.0-cm.3'), true, "upstream's")
  assert.equal(isOlder('0.11.0-cm.2', '0.11.0-cm.3'), true)
  assert.equal(isOlder('0.11.0-cm.3', '0.11.0-cm.3'), false)
  assert.equal(isOlder('0.11.0-cm.10', '0.11.0-cm.3'), false)
  assert.equal(isOlder('0.12.0', '0.11.0-cm.3'), false)
  assert.equal(isOlder('0.10.4-cm.9', '0.11.0-cm.3'), true)
  assert.equal(isOlder('who knows', '0.11.0-cm.3'), false)
})
