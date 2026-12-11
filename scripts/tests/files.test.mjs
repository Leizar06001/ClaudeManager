// node --experimental-strip-types --test scripts/tests
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { countLabel, formatModified, joinPath, localName, modeText, nameOk, parentPath, shownEntries, typedPath } from '../../src/files.ts'

const entry = (name, kind = 'file', size = 0, modified = 0) => ({ name, kind, link: false, size, modified, mode: 0o644 })

test('takes names, not paths', () => {
  for (const good of ['notes.md', '.bashrc', 'a b', "l'été", 'x'.repeat(255)]) assert.ok(nameOk(good), good)
  for (const bad of ['', '.', '..', 'a/b', '/', 'a\0b', 'x'.repeat(256), 'é'.repeat(128)]) assert.ok(!nameOk(bad), bad)
})

test('walks the host’s paths', () => {
  assert.equal(joinPath('/home/alex', 'notes.md'), '/home/alex/notes.md')
  assert.equal(joinPath('/', 'etc'), '/etc')
  assert.equal(parentPath('/home/alex/projets'), '/home/alex')
  assert.equal(parentPath('/home/alex/projets/'), '/home/alex')
  assert.equal(parentPath('/etc'), '/')
  assert.equal(parentPath('/'), '/')
})

test('goes where the path bar says, a bare name in the folder shown', () => {
  assert.equal(typedPath(' /etc ', '/home/alex'), '/etc')
  assert.equal(typedPath('~', '/home/alex/projets'), '~')
  assert.equal(typedPath('~/projets', '/etc'), '~/projets')
  assert.equal(typedPath('projets/site', '/home/alex'), '/home/alex/projets/site')
  assert.equal(typedPath('..', '/home/alex'), '/home/alex/..')
  assert.equal(typedPath('', '/home/alex'), '~')
  assert.equal(typedPath('projets', null), 'projets')
})

test('names this computer’s files, Windows or not', () => {
  assert.equal(localName('C:\\Users\\alex\\Documents\\rapport.pdf'), 'rapport.pdf')
  assert.equal(localName('/home/alex/photo.jpg'), 'photo.jpg')
  assert.equal(localName('D:\\Projets\\site\\'), 'site')
  assert.equal(countLabel(['notes.md']), 'notes.md')
  assert.equal(countLabel(['a', 'b', 'c']), '3 éléments')
})

test('shows folders first, hidden files only when asked', () => {
  const entries = [entry('zeta.txt', 'file', 5, 30), entry('.bashrc', 'file', 900, 10), entry('projets', 'dir', 4096, 20), entry('Alpha.md', 'file', 50, 40), entry('fichier10', 'file', 1, 1), entry('fichier2', 'file', 2, 2), entry('.ssh', 'dir')]
  const names = (sort, hidden) => shownEntries(entries, sort, hidden).map((one) => one.name)
  assert.deepEqual(names({ key: 'name', desc: false }, false), ['projets', 'Alpha.md', 'fichier2', 'fichier10', 'zeta.txt'])
  assert.deepEqual(names({ key: 'name', desc: false }, true), ['.ssh', 'projets', '.bashrc', 'Alpha.md', 'fichier2', 'fichier10', 'zeta.txt'])
  assert.deepEqual(names({ key: 'name', desc: true }, false), ['projets', 'zeta.txt', 'fichier10', 'fichier2', 'Alpha.md'])
  assert.deepEqual(names({ key: 'size', desc: true }, false), ['projets', 'Alpha.md', 'zeta.txt', 'fichier2', 'fichier10'])
  assert.deepEqual(names({ key: 'modified', desc: false }, false), ['projets', 'fichier10', 'fichier2', 'zeta.txt', 'Alpha.md'])
  // The list given is left as it was.
  assert.equal(entries[0].name, 'zeta.txt')
})

test('says when, and the permissions as ls does', () => {
  const now = new Date(2026, 11, 11, 15, 30)
  const today = formatModified(new Date(2026, 11, 11, 9, 5).getTime() / 1000, now)
  assert.match(today, /^09:05$/)
  assert.match(formatModified(new Date(2026, 10, 2, 18, 0).getTime() / 1000, now), /^02\/11\/2026 18:00$/)
  assert.equal(formatModified(null, now), '')
  assert.equal(modeText(0o755), 'rwxr-xr-x')
  assert.equal(modeText(0o640), 'rw-r-----')
  assert.equal(modeText(null), '')
})
