// node --experimental-strip-types --test scripts/tests
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { localUrl, opensSecure, parsePort, remoteHostOk } from '../../src/portForwards.ts'

test('takes ports from 1 to 65535', () => {
  assert.equal(parsePort('3000'), 3000)
  assert.equal(parsePort(' 1 '), 1)
  assert.equal(parsePort('65535'), 65535)
  for (const bad of ['', '0', '65536', '-1', '3.5', '80a', '1e3', '999999']) assert.equal(parsePort(bad), null, bad)
})

test('takes plain host names and IPs only', () => {
  for (const good of ['localhost', '127.0.0.1', 'db.internal', '::1', '[::1]', 'fd7a:115c:a1e0::1']) assert.ok(remoteHostOk(good), good)
  for (const bad of ['', ' ', '-oProxyCommand=x', '.x', 'a b', 'a;b', '$(id)', '`id`', 'a|b', "a'b"]) assert.ok(!remoteHostOk(bad), bad)
})

test('opens secure sites in https', () => {
  assert.ok(opensSecure(443))
  assert.ok(!opensSecure(3000))
  assert.equal(localUrl(8443, 443), 'https://localhost:8443')
  assert.equal(localUrl(3000, 3000), 'http://localhost:3000')
})
