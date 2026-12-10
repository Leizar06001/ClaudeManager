import { useSyncExternalStore } from 'react'

/**
 * What Claude is doing in each session, as its hooks tell it (installed by the
 * app in each account): each session has an empty folder named
 * `<session id>.<state>.<unix seconds>` in this folder on its host, which the
 * app reads through the server's folder listing.
 */
export const STATE_DIR = '~/.claude-manager/state'

export type ActivityState = 'working' | 'idle' | 'question'

export interface SessionActivity {
  state: ActivityState
  /** When it got there, in ms. */
  at: number
}

/** Pure: the folder names → each session's state. The newest wins for a session. */
export function parseStates(names: string[]): Map<string, SessionActivity> {
  const out = new Map<string, SessionActivity>()
  for (const name of names) {
    const match = /^([0-9A-Za-z_-]+)\.(working|idle|question)\.(\d{9,12})$/.exec(name)
    if (!match) continue
    const [, id, state, seconds] = match
    const at = Number(seconds) * 1000
    const before = out.get(id)
    if (!before || before.at <= at) out.set(id, { state: state as ActivityState, at })
  }
  return out
}

/**
 * Pure: what Claude Code itself says (`claude agents`: busy or idle,
 * blocked when it waits) for the sessions the hooks say nothing about.
 * A state kept keeps its time; a new one is `now`.
 */
export function withAgents(
  states: Map<string, SessionActivity>,
  agents: { sessionId: string; status: string | null; state: string | null }[],
  before: Map<string, SessionActivity> | undefined,
  now: number,
): Map<string, SessionActivity> {
  const out = new Map(states)
  for (const agent of agents) {
    if (!agent.sessionId || out.has(agent.sessionId)) continue
    const state: ActivityState = agent.state === 'blocked' ? 'question' : agent.status === 'busy' ? 'working' : 'idle'
    const kept = before?.get(agent.sessionId)
    out.set(agent.sessionId, { state, at: kept?.state === state ? kept.at : now })
  }
  return out
}

/** Pure: whether a change from `before` to `now` means Claude is done, or asks something. */
export function transition(before: ActivityState | undefined, now: ActivityState): 'done' | 'asks' | null {
  if (!before || before === now) return null
  if (now === 'question') return 'asks'
  if (now === 'idle') return 'done'
  return null
}

// ---- The store: shared by the watcher (writes) and the views (read). ----

const key = (hostId: string, sessionId: string) => `${hostId}/${sessionId}`

/** Per host: the sessions' states. */
const states = new Map<string, Map<string, SessionActivity>>()
/** When a session last finished (working → idle), for "a fini" until seen. */
const finished = new Map<string, number>()
/** When the user last looked at a session. */
const seen = new Map<string, number>()
/** Per `host/account`: how many sessions wait for the user. */
const attention = new Map<string, number>()
/** Windows shown in the app now (`host/windowId`): no notification for those. */
export const openWindows = new Set<string>()

let version = 0
const listeners = new Set<() => void>()
function changed() {
  version += 1
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const getVersion = () => version

export function setHostStates(hostId: string, next: Map<string, SessionActivity>) {
  states.set(hostId, next)
  changed()
}

export function getHostStates(hostId: string): Map<string, SessionActivity> | undefined {
  return states.get(hostId)
}

export function markFinished(hostId: string, sessionId: string, at: number) {
  finished.set(key(hostId, sessionId), at)
}

export function markSeen(hostId: string, sessionIds: string | string[]) {
  const now = Date.now()
  for (const id of Array.isArray(sessionIds) ? sessionIds : [sessionIds]) seen.set(key(hostId, id), now)
  changed()
}

export function setAttention(counts: Map<string, number>) {
  const same = counts.size === attention.size && [...counts].every(([k, n]) => attention.get(k) === n)
  if (same) return
  attention.clear()
  for (const [k, n] of counts) attention.set(k, n)
  changed()
}

export type Shown = 'working' | 'question' | 'done' | 'idle' | null

/** What to show for a session: `done` while it finished and wasn't looked at since. */
export function shownActivity(hostId: string, sessionId: string): Shown {
  const activity = states.get(hostId)?.get(sessionId)
  if (!activity) return null
  if (activity.state !== 'idle') return activity.state
  const at = finished.get(key(hostId, sessionId))
  return at !== undefined && at > (seen.get(key(hostId, sessionId)) ?? 0) ? 'done' : 'idle'
}

/** Whether the session waits for the user: a question, or done and not seen. */
export function needsUser(hostId: string, sessionId: string): boolean {
  const shown = shownActivity(hostId, sessionId)
  return shown === 'question' || shown === 'done'
}

export function useActivity(hostId: string, sessionId: string): Shown {
  useSyncExternalStore(subscribe, getVersion)
  return shownActivity(hostId, sessionId)
}

export function useAttention(hostId: string, account: string): number {
  useSyncExternalStore(subscribe, getVersion)
  return attention.get(`${hostId}/${account}`) ?? 0
}

/** Re-render on any change (for totals). */
export function useActivityVersion(): number {
  return useSyncExternalStore(subscribe, getVersion)
}
