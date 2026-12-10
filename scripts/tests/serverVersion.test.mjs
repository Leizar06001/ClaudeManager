// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { hostBadges, isOlder, SERVER_VERSION } from '../../src/serverVersion.ts'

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


test('badges what calls for doing something, not choices', () => {
  const security = {
    serverVersion: '0.11.0-cm.3',
    user: 'alex',
    uid: 1000,
    sudo: true,
    listen: '0.0.0.0:7443',
    allowFrom: [],
    mode: 'tailscale',
    tailscale: { running: true, ip: '100.1.2.3', dnsName: null, tags: [], ssh: false, operator: null },
    firewall: null,
    sshd: true,
    linger: true,
  }
  // sudo and no tag: choices, no badge.
  assert.deepEqual(hostBadges({ serverVersion: SERVER_VERSION }, security), [])
  const old = hostBadges({ serverVersion: '0.11.0-cm.3' }, { ...security, linger: false })
  assert.deepEqual(old.map((badge) => [badge.label, badge.focus]), [
    ['màj serveur', 'machine'],
    ['arrêt à la déconnexion', 'security'],
  ])
  const stopped = { ...security, tailscale: { ...security.tailscale, running: false } }
  assert.equal(hostBadges(undefined, stopped)[0].label, 'Tailscale arrêté')
  // Tailscale stopped on a machine reached otherwise: its business.
  assert.deepEqual(hostBadges(undefined, { ...stopped, mode: 'lan' }), [])
  assert.deepEqual(hostBadges(undefined, undefined), [])
})
