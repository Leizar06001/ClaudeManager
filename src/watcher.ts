import { useQueries } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef } from 'react'

import {
  getHostStates,
  markFinished,
  needsUser,
  openWindows,
  parseStates,
  type SessionActivity,
  withAgents,
  setAttention,
  setHostStates,
  type ActivityState,
  STATE_DIR,
  transition,
  useActivityVersion,
} from './activity'
import { api, isMissingRoute, type HostActivity, type RemoteHost, type RemoteSession } from './api'
import { sessionTitle } from './components/SessionsPanel'
import { useRefreshInterval, useSettings } from './settings'

interface Seen {
  running: boolean
  waiting: boolean
  remoteControl: boolean
}

/** Pure: what the server's own fields say changed for a session, worth telling. */
export function change(before: Seen | undefined, now: RemoteSession): string | null {
  if (!before) return null
  if (!before.waiting && now.waiting) return 'attend une réponse (« Trust this folder? »)'
  if (before.running && !now.running) return 's’est arrêtée'
  if (before.remoteControl && !now.remoteControl && now.running) return 'a perdu Remote Control'
  return null
}

let permission: Promise<boolean> | null = null

/** Sends a system notification; false when the system refuses them. */
export async function notify(title: string, body: string): Promise<boolean> {
  try {
    // The plugin's commands, not its JS API: that one goes through a `window.Notification` the plugin would put
    // in every page, claude.ai's tabs included (see page_scripts.rs).
    permission ??= invoke<boolean | null>('plugin:notification|is_permission_granted').then(
      async (granted) => granted === true || (await invoke<string>('plugin:notification|request_permission')) === 'granted',
    )
    if (!(await permission)) return false
    await invoke('plugin:notification|notify', { options: { title, body } })
    return true
  } catch {
    // No notifications here (dev in a browser).
    return false
  }
}

/** Not while the user is looking at that very window. */
function watched(hostId: string, session: RemoteSession): boolean {
  return Boolean(session.window && document.hasFocus() && openWindows.has(`${hostId}/${session.window.windowId}`))
}

/** A missing state folder: the hooks haven't run on that host yet. */
function noStates(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code: string }).code === 'not_found'
}

/**
 * Watches every session on every host while the app runs: what Claude is
 * doing (from the hooks), what needs the user (for the badges and the
 * window title), and system notifications when Claude is done, asks
 * something, or a session stops.
 */
export function useSessionWatcher(hosts: RemoteHost[]) {
  const { settings, loaded } = useSettings()
  const sessionsRefresh = useRefreshInterval()
  const accountsRefresh = useRefreshInterval(3)
  const accounts = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['accounts', host.id],
      queryFn: () => api.accountsList(host.id),
      refetchInterval: accountsRefresh,
    })),
  })
  const pairs = hosts.flatMap((host, index) =>
    (accounts[index]?.data ?? []).map((account) => ({ host, account: account.name })),
  )
  const sessions = useQueries({
    queries: pairs.map(({ host, account }) => ({
      queryKey: ['sessions', host.id, account],
      queryFn: () => api.sessionsList({ hostId: host.id, account }),
      refetchInterval: sessionsRefresh,
      refetchIntervalInBackground: true,
    })),
  })
  const activity = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['activity', host.id],
      queryFn: async (): Promise<{ names: string[]; states?: Map<string, SessionActivity>; agents: HostActivity['accounts'][string]['agents'] }> => {
        // The server says it (0.11.0-cm.4), with Claude Code's own view of sessions without hooks.
        try {
          const seen = await api.hostActivity(host.id)
          const states = new Map(seen.sessions.map((each) => [each.sessionId, { state: each.state as ActivityState, at: each.at }]))
          return { names: [], states, agents: Object.values(seen.accounts).flatMap((account) => account.agents) }
        } catch (error) {
          if (!isMissingRoute(error)) throw error
        }
        try {
          return { names: (await api.dirsList(host.id, STATE_DIR)).entries.map((entry) => entry.name), agents: [] }
        } catch (error) {
          if (noStates(error)) return { names: [], agents: [] }
          throw error
        }
      },
      refetchInterval: sessionsRefresh,
      refetchIntervalInBackground: true,
      retry: false,
    })),
  })

  const on = loaded && settings.notify
  const seenSessions = useRef(new Map<string, Map<string, Seen>>())
  const stamps = [...sessions, ...activity].map((query) => query.dataUpdatedAt).join(',')

  useEffect(() => {
    // Claude's activity, host by host: what changed since the last look.
    const titles = new Map<string, { session: RemoteSession; host: RemoteHost; account: string }>()
    pairs.forEach(({ host, account }, index) => {
      for (const session of sessions[index]?.data ?? []) titles.set(`${host.id}/${session.id}`, { session, host, account })
    })
    hosts.forEach((host, index) => {
      const seen = activity[index]?.data
      if (!seen) return
      const before = getHostStates(host.id)
      const now = withAgents(seen.states ?? parseStates(seen.names), seen.agents, before, Date.now())
      for (const [id, state] of now) {
        const what = before ? transition(before.get(id)?.state, state.state) : null
        // The PC's clock: the host's may be off, and "seen" is the PC's.
        if (what === 'done') markFinished(host.id, id, Date.now())
        const known = titles.get(`${host.id}/${id}`)
        if (what && on && known && !watched(host.id, known.session)) {
          void notify(
            sessionTitle(known.session),
            `${what === 'done' ? 'Claude a fini' : 'Claude attend ta réponse'} · ${host.label} · ${known.account}`,
          )
        }
      }
      setHostStates(host.id, now as Map<string, SessionActivity>)
    })

    // The server's own fields: a question before start, a stop, Remote Control lost.
    pairs.forEach(({ host, account }, index) => {
      const list = sessions[index]?.data
      if (!list) return
      const key = `${host.id}/${account}`
      const before = seenSessions.current.get(key)
      const after = new Map<string, Seen>()
      for (const session of list) {
        after.set(session.id, { running: session.running, waiting: session.waiting, remoteControl: session.remoteControl })
        const what = before ? change(before.get(session.id), session) : null
        if (what && on && !watched(host.id, session)) void notify(sessionTitle(session), `${what} · ${host.label} · ${account}`)
      }
      seenSessions.current.set(key, after)
    })
    // `stamps` says when any list changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamps, on])

  // What waits for the user, per account and in all: again when the user
  // looks at a session, too.
  const version = useActivityVersion()
  useEffect(() => {
    const counts = new Map<string, number>()
    let total = 0
    pairs.forEach(({ host, account }, index) => {
      const n = (sessions[index]?.data ?? []).filter((session) => session.running && needsUser(host.id, session.id)).length
      counts.set(`${host.id}/${account}`, n)
      total += n
    })
    setAttention(counts)
    document.title = total > 0 ? `(${total}) Claude Manager` : 'Claude Manager'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamps, version])
}
