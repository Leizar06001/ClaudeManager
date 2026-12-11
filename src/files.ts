// L'explorateur de fichiers d'une machine : les commandes Tauri de
// src-tauri/src/files.rs (SFTP par le ssh du système, ou wsl.exe pour WSL),
// et ce que le panneau calcule lui-même (chemins, tri), testé dans
// scripts/tests/files.test.mjs.

import { invoke } from '@tauri-apps/api/core'

/** One entry of a folder. For a link, `kind` is what it leads to. */
export interface FileEntry {
  name: string
  kind: 'dir' | 'file' | 'other'
  link: boolean
  /** Bytes. */
  size: number
  /** Last change, unix seconds. */
  modified: number | null
  /** Permission bits (0o644). */
  mode: number | null
}

export interface FileListing {
  /** The folder's full path, as the host resolves it. */
  path: string
  /** The user's home folder. */
  home: string
  entries: FileEntry[]
}

/** What a transfer moved. */
export interface Transferred {
  files: number
  bytes: number
}

/** A transfer under way, as `files-progress` events tell it. */
export interface FileProgress {
  id: string
  done: number
  total: number
  /** The file on its way. */
  file: string | null
}

export const FILES_PROGRESS = 'files-progress'

export const filesApi = {
  /** `path` null: the home folder (`~` works too). */
  list: (hostId: string, path: string | null) => invoke<FileListing>('files_list', { hostId, path }),
  /** The new folder's path. */
  mkdir: (hostId: string, dir: string, name: string) => invoke<string>('files_mkdir', { hostId, dir, name }),
  /** Renamed in its folder; nothing is replaced. The new path. */
  rename: (hostId: string, path: string, name: string) => invoke<string>('files_rename', { hostId, path, name }),
  /** Folders with all they hold. */
  remove: (hostId: string, paths: string[]) => invoke<void>('files_delete', { hostId, paths }),
  /** As the file `local` (one file), or into the folder `local` (`folder`), names numbered when taken. */
  download: (hostId: string, id: string, paths: string[], local: string, folder: boolean) =>
    invoke<Transferred>('files_download', { hostId, id, paths, local, folder }),
  /** Into `dir`. Unless `replace`, fails with code `exists` before sending anything when one is there. */
  upload: (hostId: string, id: string, locals: string[], dir: string, replace: boolean) =>
    invoke<Transferred>('files_upload', { hostId, id, locals, dir, replace }),
  /** The transfer ends with code `cancelled`, leaving nothing half written. */
  cancel: (id: string) => invoke<void>('files_cancel', { id }),
}

/** A name in a folder: not empty, no `/`, not `.` or `..`. */
export function nameOk(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\0') &&
    new TextEncoder().encode(name).length <= 255
  )
}

/** `name` in the folder `dir`. */
export function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`
}

/** What the path bar goes to: `/x`, `~` and `~/x` as typed; a bare name or `x/y` in the folder `dir`. */
export function typedPath(typed: string, dir: string | null): string {
  const text = typed.trim()
  if (!text) return '~'
  if (text.startsWith('/') || text === '~' || text.startsWith('~/') || !dir) return text
  return joinPath(dir, text)
}

/** The folder a path is in (`/` for `/`). */
export function parentPath(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const cut = trimmed.lastIndexOf('/')
  return cut <= 0 ? '/' : trimmed.slice(0, cut)
}

/** The last name of a path of this computer (`\` or `/`). */
export function localName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

export type SortKey = 'name' | 'size' | 'modified'

export interface FileSort {
  key: SortKey
  desc: boolean
}

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })

/** Folders first, then the rest, by `sort`; hidden ones (`.x`) only when asked. */
export function shownEntries(entries: FileEntry[], sort: FileSort, hidden: boolean): FileEntry[] {
  const shown = hidden ? entries : entries.filter((entry) => !entry.name.startsWith('.'))
  const compare = (a: FileEntry, b: FileEntry) => {
    // A folder's size says nothing: folders go by name then.
    const by =
      sort.key === 'size' && a.kind !== 'dir'
        ? a.size - b.size
        : sort.key === 'modified'
          ? (a.modified ?? 0) - (b.modified ?? 0)
          : 0
    return by || collator.compare(a.name, b.name)
  }
  return [...shown].sort((a, b) => {
    const folders = Number(b.kind === 'dir') - Number(a.kind === 'dir')
    if (folders) return folders
    return sort.desc ? -compare(a, b) : compare(a, b)
  })
}

/** When it last changed: the time when it's today, else the date and time. */
export function formatModified(seconds: number | null, now = new Date()): string {
  if (seconds === null) return ''
  const date = new Date(seconds * 1000)
  const time = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === now.toDateString()) return time
  return `${date.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })} ${time}`
}

/** `rwxr-xr-x`, as `ls -l` shows the permission bits. */
export function modeText(mode: number | null): string {
  if (mode === null) return ''
  const letters = 'rwxrwxrwx'
  return [...letters].map((letter, index) => (mode & (1 << (8 - index)) ? letter : '-')).join('')
}

/** "notes.md", or "3 éléments". */
export function countLabel(names: string[]): string {
  return names.length === 1 ? names[0] : `${names.length} éléments`
}
