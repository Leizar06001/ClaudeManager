import { listen } from '@tauri-apps/api/event'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useSyncExternalStore } from 'react'

import { api, type TermFrame } from '../api'
import { insert, move, pane, panes, remove, setRatio, type Edge, type LayoutNode } from './layout'
import { restoredState, type SavedTabs } from './saved'

/** One terminal: where it runs, and its engine once started. */
export interface PaneInfo {
  id: string
  hostId: string
  /** What the pane is called: the machine, and the session for a tmux window. */
  label: string
  /** A tmux attach command: a session's window instead of a shell. */
  attach: string | null
  /** The Claude account (its color) and session (its name, kept up to date), for a session's window. */
  account: string | null
  sessionId: string | null
  termId: number | null
  /** What the program says it is (OSC title). */
  title: string
  /** It ended, with this code (null: unknown). */
  exited: number | null | undefined
  error: string | null
  /** Its connection was lost: how many times in a row it has tried again on its own. */
  reconnecting?: number
  /** Put back at start: it doesn't start a stopped WSL distribution on its own. */
  restored?: boolean
  /** Its WSL distribution is stopped: a button starts it. */
  wslStopped?: boolean
  /** A note instead of a terminal (no machine): its file's id. */
  note?: string
  /** The machine's files instead of a terminal: the folder shown (null: the home folder). */
  files?: { path: string | null }
  /** claude.ai instead of a terminal (no machine): the account's id (settings' `claudeWeb`). */
  web?: string
}

export interface Tab {
  id: string
  root: LayoutNode
  focused: string
  /** The name the user gave it (else its panes'). */
  title?: string
}

interface State {
  tabs: Tab[]
  active: string | null
  panes: Record<string, PaneInfo>
}

// ---- The tabs, kept between runs: put back (and reconnected) at start. ----

const SAVE_KEY = 'terminalTabs'

function save(next: State) {
  const panes = Object.fromEntries(
    Object.entries(next.panes).map(([id, { hostId, label, attach, account, sessionId, note, files, web }]) => [
      id,
      { hostId, label, attach, account, sessionId, ...(note ? { note } : {}), ...(files ? { files } : {}), ...(web ? { web } : {}) },
    ]),
  )
  try {
    globalThis.localStorage?.setItem(SAVE_KEY, JSON.stringify({ tabs: next.tabs, active: next.active, panes } satisfies SavedTabs))
  } catch {
    // Storage full or refused: the tabs just won't come back.
  }
}

let state: State = startState()

/** The tabs of last time; only the notes when the user starts without terminals. */
function startState(): State {
  const saved: State = restoredState(globalThis.localStorage?.getItem(SAVE_KEY) ?? null)
  if (globalThis.localStorage?.getItem('restoreTabs') !== '0') return saved
  const tabs = saved.tabs.flatMap((tab) => {
    let root: LayoutNode | null = tab.root
    for (const id of panes(tab.root)) if (!saved.panes[id]?.note && root) root = remove(root, id)
    return root ? [{ ...tab, root, focused: panes(root).includes(tab.focused) ? tab.focused : panes(root)[0] }] : []
  })
  const kept = Object.fromEntries(Object.entries(saved.panes).filter(([, info]) => info.note))
  return { tabs, active: tabs.some((tab) => tab.id === saved.active) ? saved.active : (tabs[0]?.id ?? null), panes: kept }
}
const listeners = new Set<() => void>()
let counter = 0
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`

function set(next: State) {
  state = next
  save(next)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useTerminals(): State {
  return useSyncExternalStore(subscribe, () => state)
}

export function terminalCount(): number {
  return Object.values(state.panes).filter((info) => !info.note && !info.files && !info.web).length
}

// ---- The terminals' font size, the same for all, kept between runs. ----

const FONT_KEY = 'terminalFontSize'
export const DEFAULT_FONT_SIZE = 13
let fontSize = Number(globalThis.localStorage?.getItem(FONT_KEY)) || DEFAULT_FONT_SIZE
const fontListeners = new Set<() => void>()

export function useFontSize(): number {
  return useSyncExternalStore(
    (listener) => {
      fontListeners.add(listener)
      return () => fontListeners.delete(listener)
    },
    () => fontSize,
  )
}

/** A new size (8 to 28); `null` back to the usual one. */
export function setFontSize(size: number | null): void {
  fontSize = size === null ? DEFAULT_FONT_SIZE : Math.min(28, Math.max(8, Math.round(size)))
  globalThis.localStorage?.setItem(FONT_KEY, String(fontSize))
  for (const listener of fontListeners) listener()
}

export function zoom(step: number): void {
  setFontSize(fontSize + step)
}

// ---- Frames, per engine: only that pane redraws. ----

const frames = new Map<number, TermFrame>()
const frameListeners = new Map<number, Set<() => void>>()
let listening = false

/** The engines' events (screens, titles, ends), listened to once: before a terminal connects. */
export function listenOnce() {
  if (listening) return
  listening = true
  void listen<TermFrame>('terminal-frame', ({ payload }) => {
    frames.set(payload.id, payload)
    for (const listener of frameListeners.get(payload.id) ?? []) listener()
  })
  // A program copies (OSC 52: Claude's « c pour copier », tmux, vim): into the clipboard.
  void listen<{ id: number; text?: string }>('terminal-copy', ({ payload }) => {
    if (payload.text) void writeText(payload.text).catch(() => navigator.clipboard?.writeText(payload.text!))
  })
  void listen<{ id: number; title?: string }>('terminal-title', ({ payload }) => {
    updateByTerm(payload.id, { title: payload.title ?? '' })
  })
  void listen<{ id: number; code?: number }>('terminal-exit', ({ payload }) => {
    updateByTerm(payload.id, { exited: payload.code ?? null })
  })
}

export function useFrame(termId: number | null): TermFrame | undefined {
  return useSyncExternalStore(
    (listener) => {
      if (termId === null) return () => {}
      const set = frameListeners.get(termId) ?? new Set()
      set.add(listener)
      frameListeners.set(termId, set)
      return () => set.delete(listener)
    },
    () => (termId === null ? undefined : frames.get(termId)),
  )
}

function updateByTerm(termId: number, change: Partial<PaneInfo>) {
  const found = Object.values(state.panes).find((each) => each.termId === termId)
  if (found) updatePane(found.id, change)
}

export function updatePane(id: string, change: Partial<PaneInfo>) {
  const before = state.panes[id]
  if (!before) return
  set({ ...state, panes: { ...state.panes, [id]: { ...before, ...change } } })
}

// ---- Tabs and panes ----

/** Where a session's window comes from. */
export interface From {
  account?: string | null
  sessionId?: string | null
}

function newPane(hostId: string, label: string, attach: string | null, from: From = {}): PaneInfo {
  listenOnce()
  return {
    id: newId('p'),
    hostId,
    label,
    attach,
    account: from.account ?? null,
    sessionId: from.sessionId ?? null,
    termId: null,
    title: '',
    exited: undefined,
    error: null,
  }
}

/** What shows the terminals page (the app sets it). */
let show: (() => void) | null = null
export function onShow(callback: () => void) {
  show = callback
}

/** A terminal in a new tab, and the terminals page shown. */
export function openInApp(hostId: string, label: string, attach: string | null = null, from: From = {}, reuse = false): void {
  if (!(reuse && reveal(hostId, attach, from))) openTab(hostId, label, attach, from)
  show?.()
}

/** A tab of the app shows this session: it's seen when that tab is looked at, not elsewhere. */
export function hasTab(hostId: string, sessionId: string): boolean {
  return Object.values(state.panes).some((info) => info.hostId === hostId && info.sessionId === sessionId)
}

/** The live pane already showing this session (or this window), if any. */
export function paneFor(hostId: string, attach: string | null, from: From = {}): string | null {
  if (!attach && !from.sessionId) return null
  const found = Object.values(state.panes).find(
    (info) =>
      info.hostId === hostId &&
      info.exited === undefined &&
      ((from.sessionId != null && info.sessionId === from.sessionId) || (attach !== null && info.attach === attach)),
  )
  return found?.id ?? null
}

/** Its tab to the front, its pane focused. False when there's none. */
function reveal(hostId: string, attach: string | null, from: From): boolean {
  const id = paneFor(hostId, attach, from)
  const tab = id && state.tabs.find((each) => panes(each.root).includes(id))
  if (!id || !tab) return false
  set({ ...state, active: tab.id, tabs: state.tabs.map((each) => (each.id === tab.id ? { ...each, focused: id } : each)) })
  return true
}

/** A terminal in a new tab. */
export function openTab(hostId: string, label: string, attach: string | null = null, from: From = {}): string {
  const info = newPane(hostId, label, attach, from)
  const tab: Tab = { id: newId('t'), root: pane(info.id), focused: info.id }
  set({ tabs: [...state.tabs, tab], active: tab.id, panes: { ...state.panes, [info.id]: info } })
  return tab.id
}

function newNote(): PaneInfo {
  const id = newId('p')
  return { id, hostId: '', label: 'Note', attach: null, account: null, sessionId: null, termId: null, title: '', exited: undefined, error: null, note: newId('n') }
}

/** A note in a new tab. */
export function openNote(): void {
  const info = newNote()
  const tab: Tab = { id: newId('t'), root: pane(info.id), focused: info.id, title: 'Note' }
  set({ tabs: [...state.tabs, tab], active: tab.id, panes: { ...state.panes, [info.id]: info } })
  show?.()
}

/** A note next to `target`, in its tab. */
export function splitNote(target: string, edge: Exclude<Edge, 'center'>): void {
  const tab = state.tabs.find((each) => panes(each.root).includes(target))
  if (!tab) return
  const info = newNote()
  set({
    ...state,
    tabs: state.tabs.map((each) => (each === tab ? { ...each, root: insert(each.root, target, info.id, edge), focused: info.id } : each)),
    panes: { ...state.panes, [info.id]: info },
  })
}

function newFiles(hostId: string, label: string, path: string | null): PaneInfo {
  return { ...newPane(hostId, label, null), files: { path } }
}

/** A machine's files in a new tab (from a folder, else its home). */
export function openFiles(hostId: string, label: string, path: string | null = null): void {
  const info = newFiles(hostId, label, path)
  const tab: Tab = { id: newId('t'), root: pane(info.id), focused: info.id }
  set({ tabs: [...state.tabs, tab], active: tab.id, panes: { ...state.panes, [info.id]: info } })
  show?.()
}

/** The files of `target`'s machine next to it: from its session's folder when it shows one. */
export function splitFiles(target: string, edge: Exclude<Edge, 'center'>, path: string | null = null): void {
  const base = state.panes[target]
  const tab = state.tabs.find((each) => panes(each.root).includes(target))
  if (!base || !tab || !base.hostId) return
  const info = newFiles(base.hostId, base.label.split(' · ')[0], path)
  set({
    ...state,
    tabs: state.tabs.map((each) => (each === tab ? { ...each, root: insert(each.root, target, info.id, edge), focused: info.id } : each)),
    panes: { ...state.panes, [info.id]: info },
  })
}

/**
 * An account's claude.ai in a tab, and the terminals page shown. Its page is one webview: the tab
 * already showing it comes to the front instead of a second one.
 */
export function openWeb(web: string, name: string): void {
  const id = Object.values(state.panes).find((info) => info.web === web)?.id
  const tab = id && state.tabs.find((each) => panes(each.root).includes(id))
  if (id && tab) {
    set({ ...state, active: tab.id, tabs: state.tabs.map((each) => (each.id === tab.id ? { ...each, focused: id } : each)) })
  } else {
    const info: PaneInfo = { ...newPane('', name, null), web }
    const added: Tab = { id: newId('t'), root: pane(info.id), focused: info.id }
    set({ tabs: [...state.tabs, added], active: added.id, panes: { ...state.panes, [info.id]: info } })
  }
  show?.()
}

/** The account is gone: its tabs close. */
export function closeWeb(web: string): void {
  for (const info of Object.values(state.panes)) if (info.web === web) closePane(info.id)
}

/** The tab's name; empty: its panes' again. */
export function renameTab(tabId: string, title: string): void {
  set({ ...state, tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, title: title.trim() || undefined } : tab)) })
}

/** A terminal next to `target`, in its tab (the same machine when not said). */
export function split(target: string, edge: Exclude<Edge, 'center'>, hostId?: string, label?: string): void {
  const base = state.panes[target]
  const tab = state.tabs.find((each) => panes(each.root).includes(target))
  if (!base || !tab) return
  const info = newPane(hostId ?? base.hostId, label ?? base.label.split(' · ')[0], null)
  set({
    ...state,
    tabs: state.tabs.map((each) => (each === tab ? { ...each, root: insert(each.root, target, info.id, edge), focused: info.id } : each)),
    panes: { ...state.panes, [info.id]: info },
  })
}

export function closePane(id: string): void {
  const info = state.panes[id]
  if (info?.termId != null) void api.terminalClose(info.termId)
  if (info?.note) void api.noteDelete(info.note).catch(() => {})
  if (info?.web) void api.claudeWebClose(info.web).catch(() => {})
  const rest = { ...state.panes }
  delete rest[id]
  const tabs = state.tabs.flatMap((tab) => {
    if (!panes(tab.root).includes(id)) return [tab]
    const root = remove(tab.root, id)
    if (!root) return []
    return [{ ...tab, root, focused: tab.focused === id ? panes(root)[0] : tab.focused }]
  })
  const active = tabs.some((tab) => tab.id === state.active) ? state.active : (tabs.at(-1)?.id ?? null)
  set({ tabs, active, panes: rest })
}

export function closeTab(tabId: string): void {
  const tab = state.tabs.find((each) => each.id === tabId)
  for (const id of tab ? panes(tab.root) : []) closePane(id)
}

/** A tab dragged before or after another. */
export function moveTab(moved: string, target: string, after: boolean): void {
  if (moved === target) return
  const tab = state.tabs.find((each) => each.id === moved)
  if (!tab) return
  const rest = state.tabs.filter((each) => each.id !== moved)
  const at = rest.findIndex((each) => each.id === target)
  if (at < 0) return
  rest.splice(after ? at + 1 : at, 0, tab)
  set({ ...state, tabs: rest })
}

export function activate(tabId: string): void {
  set({ ...state, active: tabId })
}

export function focus(paneId: string): void {
  set({ ...state, tabs: state.tabs.map((tab) => (panes(tab.root).includes(paneId) ? { ...tab, focused: paneId } : tab)) })
}

/** A pane dropped on another, maybe in another tab. */
export function movePane(moved: string, target: string, edge: Edge): void {
  if (moved === target) return
  const from = state.tabs.find((tab) => panes(tab.root).includes(moved))
  const to = state.tabs.find((tab) => panes(tab.root).includes(target))
  if (!from || !to) return
  if (from === to) {
    set({ ...state, tabs: state.tabs.map((tab) => (tab === from ? { ...tab, root: move(tab.root, moved, target, edge), focused: moved } : tab)) })
    return
  }
  const left = remove(from.root, moved)
  const placed = insert(to.root, target, moved, edge === 'center' ? 'right' : edge)
  const tabs = state.tabs.flatMap((tab) => {
    if (tab === from) return left ? [{ ...tab, root: left, focused: panes(left)[0] }] : []
    if (tab === to) return [{ ...tab, root: placed, focused: moved }]
    return [tab]
  })
  set({ ...state, tabs, active: to.id })
}

/** A pane dropped on a tab's title: at the right of that tab's focused pane. */
export function moveToTab(moved: string, tabId: string): void {
  const to = state.tabs.find((tab) => tab.id === tabId)
  if (to && !panes(to.root).includes(moved)) movePane(moved, to.focused, 'right')
}

/**
 * A whole tab into another, its layout kept: beside one of its panes, or
 * (dropped on its title) at the right of its focused pane.
 */
export function mergeTab(moved: string, into: { tabId: string } | { paneId: string; edge: Edge }): void {
  const from = state.tabs.find((tab) => tab.id === moved)
  const to = 'tabId' in into ? state.tabs.find((tab) => tab.id === into.tabId) : state.tabs.find((tab) => panes(tab.root).includes(into.paneId))
  if (!from || !to || from === to) return
  const target = 'tabId' in into ? to.focused : into.paneId
  const edge = 'tabId' in into || into.edge === 'center' ? 'right' : into.edge
  const root = insert(to.root, target, from.root, edge)
  const tabs = state.tabs.flatMap((tab) => (tab === from ? [] : tab === to ? [{ ...tab, root, focused: from.focused }] : [tab]))
  set({ ...state, tabs, active: to.id })
}

/** A pane in a tab of its own. */
export function detach(moved: string): void {
  const from = state.tabs.find((tab) => panes(tab.root).includes(moved))
  if (!from || from.root.kind === 'pane') return
  const left = remove(from.root, moved)!
  const tab: Tab = { id: newId('t'), root: pane(moved), focused: moved }
  set({ ...state, tabs: [...state.tabs.map((each) => (each === from ? { ...each, root: left, focused: panes(left)[0] } : each)), tab], active: tab.id })
}

export function resizeSplit(tabId: string, splitId: string, ratio: number): void {
  set({ ...state, tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, root: setRatio(tab.root, splitId, ratio) } : tab)) })
}
