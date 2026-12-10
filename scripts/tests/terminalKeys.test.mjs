import assert from 'node:assert/strict'
import test from 'node:test'

import { keyBytes, pasteBytes, wheelBytes } from '../../src/terminal/keys.ts'

const key = (k, more = {}) => ({ key: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...more })
const plain = { appCursor: false }

test('letters, Enter, Backspace, Tab', () => {
  assert.equal(keyBytes(key('a'), plain), 'a')
  assert.equal(keyBytes(key('é'), plain), 'é')
  assert.equal(keyBytes(key('Enter'), plain), '\r')
  assert.equal(keyBytes(key('Backspace'), plain), '\x7f')
  assert.equal(keyBytes(key('Tab', { shiftKey: true }), plain), '\x1b[Z')
  assert.equal(keyBytes(key('Dead'), plain), null)
  assert.equal(keyBytes(key('Shift', { shiftKey: true }), plain), null)
})

test('Ctrl and Alt', () => {
  assert.equal(keyBytes(key('c', { ctrlKey: true, code: 'KeyC' }), plain), '\x03')
  // AZERTY: the key where QWERTY has Q types "a": Ctrl+A is ^A, by the letter.
  assert.equal(keyBytes(key('a', { ctrlKey: true, code: 'KeyQ' }), plain), '\x01')
  // Another alphabet: by the key's place.
  assert.equal(keyBytes(key('с', { ctrlKey: true, code: 'KeyC' }), plain), '\x03')
  assert.equal(keyBytes(key('b', { altKey: true }), plain), '\x1bb')
  assert.equal(keyBytes(key(' ', { ctrlKey: true }), plain), '\x00')
})

test('AltGr gives the character', () => {
  assert.equal(keyBytes(key('@', { ctrlKey: true, altKey: true }), plain), '@')
  assert.equal(keyBytes(key('{', { altGraph: true }), plain), '{')
})

test('arrows follow the cursor mode', () => {
  assert.equal(keyBytes(key('ArrowUp'), plain), '\x1b[A')
  assert.equal(keyBytes(key('ArrowUp'), { appCursor: true }), '\x1bOA')
  assert.equal(keyBytes(key('ArrowLeft', { ctrlKey: true }), plain), '\x1b[1;5D')
  assert.equal(keyBytes(key('Delete'), plain), '\x1b[3~')
  assert.equal(keyBytes(key('F1'), plain), '\x1bOP')
  assert.equal(keyBytes(key('F12'), plain), '\x1b[24~')
})

test('paste and wheel', () => {
  assert.equal(pasteBytes('a\nb', false), 'a\rb')
  assert.equal(pasteBytes('x\x1b[201~y', true), '\x1b[200~xy\x1b[201~')
  assert.equal(wheelBytes(true, 3, 4), '\x1b[<64;3;4M')
})
