import assert from 'node:assert/strict'
import test from 'node:test'

import { PRESET_COLORS, clamp, hexToHsv, hsvToHex, parseHex } from '../../src/colorPick.ts'

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} ≠ ${expected}`)

test('reads #rrggbb as typed, and nothing else', () => {
  assert.equal(parseHex('#A1B2C3'), '#a1b2c3')
  assert.equal(parseHex('  a1b2c3 '), '#a1b2c3')
  assert.equal(parseHex('#abc'), '#aabbcc')
  for (const bad of ['', '#', '#12345', '#1234567', 'red', '#ggg000', 'rgb(1,2,3)']) assert.equal(parseHex(bad), null, bad)
  assert.equal(hexToHsv('nope'), null)
})

test('primaries, grays and black', () => {
  assert.deepEqual(hexToHsv('#ff0000'), { h: 0, s: 1, v: 1 })
  assert.deepEqual(hexToHsv('#00ff00'), { h: 120, s: 1, v: 1 })
  assert.deepEqual(hexToHsv('#0000ff'), { h: 240, s: 1, v: 1 })
  assert.deepEqual(hexToHsv('#000000'), { h: 0, s: 0, v: 0 })
  const gray = hexToHsv('#808080')
  assert.equal(gray.s, 0)
  near(gray.v, 128 / 255)
  assert.equal(hsvToHex({ h: 0, s: 1, v: 1 }), '#ff0000')
  assert.equal(hsvToHex({ h: 300, s: 1, v: 1 }), '#ff00ff')
  assert.equal(hsvToHex({ h: 123, s: 0, v: 1 }), '#ffffff')
  assert.equal(hsvToHex({ h: 200, s: 0.7, v: 0 }), '#000000')
})

test('out-of-range values are brought back in', () => {
  assert.equal(hsvToHex({ h: 360, s: 1, v: 1 }), '#ff0000')
  assert.equal(hsvToHex({ h: -120, s: 1, v: 1 }), '#0000ff')
  assert.equal(hsvToHex({ h: 0, s: 2, v: -1 }), '#000000')
  assert.equal(clamp(1.5), 1)
  assert.equal(clamp(-3, 0, 360), 0)
})

test('hex → hsv → hex gives the color back, for every byte', () => {
  for (let i = 0; i < 4096; i++) {
    const hex = `#${(i * 4099 + 7).toString(16).padStart(6, '0').slice(-6)}`
    assert.equal(hsvToHex(hexToHsv(hex)), hex)
  }
  for (const [hex] of PRESET_COLORS) assert.equal(hsvToHex(hexToHsv(hex)), hex)
})

test('about 16 distinct presets, each named', () => {
  assert.ok(PRESET_COLORS.length >= 12 && PRESET_COLORS.length <= 20)
  assert.equal(new Set(PRESET_COLORS.map(([hex]) => hex)).size, PRESET_COLORS.length)
  for (const [hex, name] of PRESET_COLORS) {
    assert.equal(parseHex(hex), hex)
    assert.ok(name.length > 0)
  }
})
