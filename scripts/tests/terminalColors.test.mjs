// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { paint } from '../../src/terminalColors.ts'

const kinds = (lines) => paint(lines).map((line) => line.kind)
const joined = (line) => line.parts.map((part) => part.text).join('')

const screen = [
  '╭─── Claude Code v2.1.341 ──────────────╮',
  '│  Welcome back!                        │',
  '╰───────────────────────────────────────╯',
  '',
  '> corrige le test du parser',
  '  et lance la suite',
  '',
  '⏺ Je regarde le test.',
  '',
  '⏺ Update(src/parser.rs)',
  '  ⎿  Updated src/parser.rs with 1 addition and 1 removal',
  '       10      fn parse() {',
  '       11 -        old()',
  '       11 +        new()',
  '',
  '⏺ Bash(cargo test)',
  '  ⎿  Error: 1 test failed',
  '',
  '✻ Cogitated for 1m 45s · done 18:03',
  '',
  '────────────────────────────────────────',
  '> lance aussi clippy█',
  '────────────────────────────────────────',
  '  ⏵⏵ accept edits on (shift+tab to cycle)',
]

test('paints a whole Claude Code screen', () => {
  assert.deepEqual(kinds(screen), [
    'frame', 'plain', 'frame', 'plain',
    'user', 'user', 'plain',
    'claude', 'plain',
    'tool', 'result', 'result', 'del', 'add', 'plain',
    'tool', 'error', 'plain',
    'status', 'plain',
    'frame', 'prompt', 'frame', 'hint',
  ])
})

test('keeps every character, in place', () => {
  paint(screen).forEach((line, index) => assert.equal(joined(line), screen[index]))
})

test('colors the marks apart', () => {
  const painted = paint(screen)
  assert.deepEqual(painted[4].parts.find((part) => part.tone === 'mark'), { text: '>', tone: 'mark' })
  assert.deepEqual(painted[9].parts.find((part) => part.tone === 'toolName'), { text: 'Update', tone: 'toolName' })
  assert.deepEqual(painted[18].parts.find((part) => part.tone === 'glyph'), { text: '✻', tone: 'glyph' })
  assert.equal(painted[1].parts[0].tone, 'frame')
})

test('a question at the bottom, with its options', () => {
  const lines = [
    '⏺ Bash(rm -rf build)',
    '',
    '────────────────────────────────────────',
    ' Bash command',
    '   rm -rf build',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and don’t ask again',
    '   3. No, and tell Claude what to do differently (esc)',
  ]
  assert.deepEqual(kinds(lines), ['tool', 'plain', 'frame', 'plain', 'plain', 'ask', 'selected', 'option', 'option'])
  paint(lines).forEach((line, index) => assert.equal(joined(line), lines[index]))
})

test('the old prompt box, with edges', () => {
  const lines = ['╭──────────────────╮', '│ > bonjour        │', '╰──────────────────╯', '  ? for shortcuts']
  const painted = paint(lines)
  assert.deepEqual(painted.map((line) => line.kind), ['frame', 'prompt', 'frame', 'hint'])
  assert.deepEqual(painted[1].parts.map((part) => part.tone ?? null), ['frame', null, 'mark', null, 'frame'])
  painted.forEach((line, index) => assert.equal(joined(line), lines[index]))
})

test('plain text stays plain', () => {
  assert.deepEqual(kinds(['hello', '  world', '1. a list', '* not a status']), ['plain', 'plain', 'plain', 'plain'])
})
