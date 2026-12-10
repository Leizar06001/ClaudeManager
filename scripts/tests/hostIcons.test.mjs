import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_HOST_ICON, HOST_ICONS, hostIconLabel, iconsForMissing, isHostIcon, pickHostIcon } from '../../src/hostIcons.ts'

const names = HOST_ICONS.map(([name]) => name)
/** Always the first, or always the last, of what it's given. */
const first = () => 0
const last = () => 0.999999

test('about 32 icons, each named once, in the shape the server checks', () => {
  assert.ok(names.length >= 30 && names.length <= 36, `${names.length} icons`)
  assert.equal(new Set(names).size, names.length)
  for (const name of names) assert.match(name, /^[a-z0-9-]{1,32}$/)
  assert.ok(isHostIcon(DEFAULT_HOST_ICON))
  assert.ok(!isHostIcon('nope') && !isHostIcon(null))
  assert.equal(hostIconLabel('hard-drive'), 'Disque dur')
  assert.equal(hostIconLabel(null), 'Serveur')
})

test('picks among the icons no other machine wears', () => {
  const used = names.slice(0, -2)
  assert.equal(pickHostIcon(used, first), names.at(-2))
  assert.equal(pickHostIcon(used, last), names.at(-1))
  assert.equal(pickHostIcon([], first), names[0])
  assert.equal(pickHostIcon([null, undefined, 'unknown'], last), names.at(-1))
})

test('any icon once every one is worn', () => {
  assert.equal(pickHostIcon(names, first), names[0])
  assert.equal(pickHostIcon([...names, ...names], last), names.at(-1))
})

test('Math.random by default, always a known icon', () => {
  for (let i = 0; i < 50; i++) assert.ok(isHostIcon(pickHostIcon(['server'])))
  assert.notEqual(pickHostIcon(['server'], first), 'server')
})

test('hosts without an icon get different ones, unused by the others', () => {
  const hosts = [
    { id: 'a', icon: names[0] },
    { id: 'b', icon: null },
    { id: 'c' },
    { id: 'd', icon: names[2] },
  ]
  const picked = iconsForMissing(hosts, first)
  assert.deepEqual(picked, [
    { id: 'b', icon: names[1] },
    { id: 'c', icon: names[3] },
  ])
  assert.deepEqual(iconsForMissing([{ id: 'a', icon: 'server' }]), [])
  // More hosts than icons: all get one, the first ones all different.
  const many = Array.from({ length: names.length + 3 }, (_, i) => ({ id: `h${i}`, icon: null }))
  const all = iconsForMissing(many)
  assert.equal(all.length, many.length)
  assert.equal(new Set(all.slice(0, names.length).map((each) => each.icon)).size, names.length)
})
