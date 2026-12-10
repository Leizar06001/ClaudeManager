// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { diffLines, findDevice, mergePolicy } from '../../src/tailscalePolicy.ts'

// Tailscale's default policy.
const DEFAULT = {
  acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
  ssh: [{ action: 'check', src: ['autogroup:member'], dst: ['autogroup:self'], users: ['autogroup:nonroot', 'root'] }],
}

test('the default policy: open to all but the Claude machines, which your devices reach', () => {
  const { policy, changes, warnings } = mergePolicy(DEFAULT, { ssh: false })
  assert.deepEqual(policy.tagOwners, { 'tag:claude-host': ['autogroup:admin'], 'tag:claude-admin': ['autogroup:admin'] })
  assert.deepEqual(policy.acls, [
    { action: 'accept', src: ['autogroup:member', 'tag:claude-admin'], dst: ['*:*'] },
    { action: 'accept', src: ['autogroup:member', 'tag:claude-admin'], dst: ['tag:claude-host:7443,22'] },
  ])
  assert.deepEqual(policy.ssh, DEFAULT.ssh, 'their SSH rules stay')
  assert.equal(changes.length, 4)
  assert.deepEqual(warnings, [])
  assert.deepEqual(DEFAULT.acls[0].src, ['*'], 'the original is untouched')
})

test('merging twice changes nothing more', () => {
  const once = mergePolicy(DEFAULT, { ssh: true }).policy
  const twice = mergePolicy(once, { ssh: true })
  assert.deepEqual(twice.policy, once)
  assert.deepEqual(twice.changes, [])
})

test('other tags keep what they had; autogroup:tagged too, minus the Claude machines', () => {
  const { policy } = mergePolicy(
    {
      tagOwners: { 'tag:server': ['alex@example.com'] },
      acls: [
        { action: 'accept', src: ['*'], dst: ['autogroup:internet:*'] },
        { action: 'accept', src: ['autogroup:tagged', 'group:dev'], dst: ['tag:server:443'] },
        { action: 'accept', src: ['alex@example.com'], dst: ['tag:server:*'] },
      ],
    },
    { ssh: false },
  )
  assert.deepEqual(policy.acls[0].src, ['autogroup:member', 'tag:server', 'tag:claude-admin'])
  assert.deepEqual(policy.acls[1].src, ['tag:server', 'tag:claude-admin', 'group:dev'])
  assert.deepEqual(policy.acls[2].src, ['alex@example.com'])
})

test('grants are narrowed the same way, and get a grant', () => {
  const { policy } = mergePolicy({ grants: [{ src: ['*'], dst: ['*'], ip: ['*'] }] }, { ssh: false })
  assert.deepEqual(policy.grants, [
    { src: ['autogroup:member', 'tag:claude-admin'], dst: ['*'], ip: ['*'] },
    { src: ['autogroup:member', 'tag:claude-admin'], dst: ['tag:claude-host'], ip: ['tcp:7443', 'tcp:22'] },
  ])
  assert.equal(policy.acls, undefined)
})

test('Tailscale SSH in check mode, from your own devices only', () => {
  const { policy } = mergePolicy({}, { ssh: true })
  assert.deepEqual(policy.ssh, [{ action: 'check', src: ['autogroup:member'], dst: ['tag:claude-host'], users: ['autogroup:nonroot'] }])
})

test('warns about rules that may still let the Claude machines out', () => {
  const { warnings } = mergePolicy(
    {
      acls: [
        { action: 'accept', src: ['tag:claude-host'], dst: ['*:*'] },
        { action: 'accept', src: ['100.64.0.0/10'], dst: ['*:22'] },
      ],
    },
    { ssh: false },
  )
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /se connecter/)
  assert.match(warnings[1], /100\.64\.0\.0\/10/)
})

test('finds a paired machine among the devices', () => {
  const devices = [
    { id: 'n1', name: 'atelier.tail1234.ts.net', hostname: 'atelier', addresses: ['100.101.102.103', 'fd7a:115c:a1e0::1'], tags: [], user: '', os: 'linux' },
    { id: 'n2', name: 'vps.tail1234.ts.net', hostname: 'vps-ovh', addresses: ['100.80.1.2'], tags: [], user: '', os: 'linux' },
    { id: 'n3', name: 'pc.tail1234.ts.net', hostname: 'PC', addresses: ['100.90.9.9'], tags: [], user: '', os: 'windows' },
  ]
  assert.equal(findDevice({ hostname: 'x', addresses: ['100.101.102.103:7443'] }, devices)?.id, 'n1')
  assert.equal(findDevice({ hostname: 'x', addresses: ['[fd7a:115c:a1e0::1]:7443'] }, devices)?.id, 'n1')
  assert.equal(findDevice({ hostname: 'x', addresses: ['vps.tail1234.ts.net:7443'] }, devices)?.id, 'n2')
  assert.equal(findDevice({ hostname: 'PC', addresses: ['192.168.1.5:7443'] }, devices)?.id, 'n3')
  assert.equal(findDevice({ hostname: 'other', addresses: ['192.168.1.9:7443'] }, devices), undefined)
})

test('a line diff', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nx\nc\nd'), [
    { kind: 'same', text: 'a' },
    { kind: 'del', text: 'b' },
    { kind: 'add', text: 'x' },
    { kind: 'same', text: 'c' },
    { kind: 'add', text: 'd' },
  ])
})
