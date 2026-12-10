// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applySgr, color256, css, parseAnsi } from '../../src/ansi.ts'

const E = '\x1b['
const plain = (lines) => lines.map((line) => line.map((span) => span.text).join(''))

test('keeps the text, line by line, without the escapes', () => {
  const lines = parseAnsi(`${E}1mBold${E}0m normal\n${E}38;2;215;119;87m> hi${E}39m\n\n`)
  assert.deepEqual(plain(lines), ['Bold normal', '> hi', ''])
})

test('colors hold across lines until changed', () => {
  const lines = parseAnsi(`${E}31mred\nstill red${E}0m\nplain`)
  assert.equal(lines[1][0].style.fg, '#cd3131')
  assert.deepEqual(lines[2][0].style, {})
})

test('reads 16, 256 and true colors, with semicolons or colons', () => {
  assert.equal(applySgr({}, '91').fg, '#f14c4c')
  assert.equal(applySgr({}, '44').bg, '#2472c8')
  assert.equal(applySgr({}, '38;5;196').fg, '#ff0000')
  assert.equal(applySgr({}, '48;5;236').bg, '#303030')
  assert.equal(applySgr({}, '38;2;10;20;30').fg, '#0a141e')
  assert.equal(applySgr({}, '38:2::10:20:30').fg, '#0a141e')
  assert.equal(applySgr({}, '38:5:21').fg, '#0000ff')
  // What follows an extended color is read too.
  assert.deepEqual(applySgr({}, '38;5;196;1;4'), { fg: '#ff0000', bold: true, underline: true })
  assert.equal(color256(16), '#000000')
  assert.equal(color256(231), '#ffffff')
  assert.equal(color256(256), undefined)
})

test('attributes on and off', () => {
  let style = applySgr({}, '1;2;3;4;7;9')
  assert.deepEqual(style, { bold: true, dim: true, italic: true, underline: true, inverse: true, strike: true })
  style = applySgr(style, '22;23;24;27;29')
  assert.deepEqual(style, {})
  assert.deepEqual(applySgr({ fg: '#fff', bold: true }, ''), {})
  assert.deepEqual(applySgr({ fg: '#fff' }, '39'), {})
})

test('drops other escapes: cursor, hyperlinks, titles', () => {
  const text = `a${E}?25lb${E}2Kc\x1b]8;;https://x.y\x1b\\link\x1b]8;;\x1b\\d\x1b]0;title\x07e\x1b(Bf`
  assert.deepEqual(plain(parseAnsi(text)), ['abclinkdef'])
})

test('inverse swaps the colors, the defaults too', () => {
  assert.deepEqual(css({ inverse: true }), {
    color: 'var(--term-bg)',
    background: 'var(--term-text)',
    fontWeight: undefined,
    fontStyle: undefined,
    opacity: undefined,
    textDecoration: undefined,
  })
  assert.equal(css({}), undefined)
})
