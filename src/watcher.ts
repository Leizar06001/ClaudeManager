import { useQueries } from '@tanstack/react-query'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { useEffect, useRef } from 'react'

import { api, type RemoteHost, type RemoteSession } from './api'
import { sessionTitle } from './components/SessionsPanel'
import { useRefreshInterval, useSettings } from './settings'

interface Seen {
  running: boolean
  waiting: boolean
  remoteControl: boolean
}

/** Pure: what changed for a session since last time, worth telling. */
export function change(before: Seen | undefined, now: RemoteSession): string | null {
  if (!before) return now.waiting ? 'attend une réponse' : null
  if (!before.waiting && now.waiting) return 'attend une réponse'
  if (before.running && !now.running) return 's’est arrêtée'
  if (before.remoteControl && !now.remoteControl && now.running) return 'a perdu Remote Control'
  return null
}

let permission: Promise<boolean> | null = null

async function notify(title: string, body: string) {
  try {
    permission ??= isPermissionGranted().then(async (granted) => granted || (await requestPermission()) === 'granted')
    if (await permission) sendNotification({ title, body })
  } catch {
    // No notifications here (dev in a browser): nothing to do.
  }
}

/**
 * Watches every session on every host while the app runs, and sends a system
 * notification when one asks something, stops or loses Remote Control, if
 * the app isn't in front (in front, it shows).
 */
export function useSessionWatcher(hosts: RemoteHost[]) {
  const { settings, loaded } = useSettings()
  const on = loaded && settings.notify
  const sessionsRefresh = useRefreshInterval()
  const accountsRefresh = useRefreshInterval(3)
  const accounts = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['accounts', host.id],
      queryFn: () => api.accountsList(host.id),
      refetchInterval: on ? accountsRefresh : false,
      enabled: on,
    })),
  })
  const pairs = hosts.flatMap((host, index) =>
    (accounts[index]?.data ?? []).map((account) => ({ host, account: account.name })),
  )
  const sessions = useQueries({
    queries: pairs.map(({ host, account }) => ({
      queryKey: ['sessions', host.id, account],
      queryFn: () => api.sessionsList({ hostId: host.id, account }),
      refetchInterval: on ? sessionsRefresh : false,
      refetchIntervalInBackground: true,
      enabled: on,
    })),
  })

  // Per host/account: each session's state at the last look.
  const seen = useRef(new Map<string, Map<string, Seen>>())
  const stamps = sessions.map((query) => query.dataUpdatedAt).join(',')

  useEffect(() => {
    if (!on) {
      seen.current.clear()
      return
    }
    pairs.forEach(({ host, account }, index) => {
      const list = sessions[index]?.data
      if (!list) return
      const key = `${host.id}/${account}`
      const before = seen.current.get(key)
      const after = new Map<string, Seen>()
      for (const session of list) {
        after.set(session.id, { running: session.running, waiting: session.waiting, remoteControl: session.remoteControl })
        // The first look only learns.
        const what = before ? change(before.get(session.id), session) : null
        if (what && !document.hasFocus()) void notify(sessionTitle(session), `${what} · ${host.label} · ${account}`)
      }
      seen.current.set(key, after)
    })
    // `stamps` says when any list changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamps, on])
}
