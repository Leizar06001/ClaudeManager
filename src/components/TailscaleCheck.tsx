import { listen } from '@tauri-apps/api/event'
import { useEffect, useState } from 'react'

import { api, errorMessage } from '../api'
import { notify } from '../watcher'

/** What the app is told while ssh waits on Tailscale SSH's check. */
interface CheckEvent {
  hostId: string
  label: string
  /** The page to sign in again on; null when ssh is done waiting. */
  url: string | null
}

/**
 * Tailscale SSH in check mode asks, now and then, to sign in again before
 * letting ssh in: a bar says so, with the page to open, until ssh gets in or
 * gives up.
 */
export function TailscaleCheck() {
  const [asks, setAsks] = useState<CheckEvent[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const stop = listen<CheckEvent>('ssh-check', ({ payload }) => {
      setAsks((current) => {
        const others = current.filter((ask) => ask.hostId !== payload.hostId)
        if (!payload.url) return others
        if (!current.some((ask) => ask.url === payload.url))
          void notify('Tailscale demande de te reconnecter', `Pour entrer en SSH sur ${payload.label}.`)
        return [...others, payload]
      })
    })
    return () => {
      void stop.then((unlisten) => unlisten())
    }
  }, [])

  if (asks.length === 0) return null
  return (
    <div className="check-bar" role="alert">
      {asks.map((ask) => (
        <div key={ask.hostId} className="row">
          <span className="grow">
            Tailscale demande de te reconnecter pour entrer en SSH sur <strong>{ask.label}</strong>. L’app attend.
          </span>
          <button
            type="button"
            className="primary"
            onClick={() => api.openTailscaleCheck(ask.url!).catch((err) => setError(errorMessage(err)))}
          >
            Réauthentifier
          </button>
          <button
            type="button"
            className="ghost"
            aria-label="Masquer"
            onClick={() => setAsks((current) => current.filter((other) => other.hostId !== ask.hostId))}
          >
            ✕
          </button>
        </div>
      ))}
      {error && <div className="error small">{error}</div>}
    </div>
  )
}
