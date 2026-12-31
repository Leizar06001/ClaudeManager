import { getVersion } from '@tauri-apps/api/app'
import { relaunch } from '@tauri-apps/plugin-process'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { useEffect, useState } from 'react'

import { api, errorMessage } from '../api'
import { useSettings } from '../settings'

/** How often to look for a new release while the app is open. */
const EVERY = 6 * 60 * 60 * 1000

type State =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'upToDate' }
  | { kind: 'available'; update: Update }
  | { kind: 'installing'; percent: number | null }
  | { kind: 'error'; message: string }

/**
 * Checks the latest GitHub release (`latest.json`, signed in CI) at start
 * and every few hours; installs it on request and restarts.
 */
export function UpdateBanner() {
  const [version, setVersion] = useState('')
  const [state, setState] = useState<State>({ kind: 'idle' })

  async function lookForUpdate(quiet: boolean) {
    if (!quiet) setState({ kind: 'checking' })
    try {
      const update = await check()
      if (update) setState({ kind: 'available', update })
      else setState(quiet ? { kind: 'idle' } : { kind: 'upToDate' })
    } catch (caught) {
      // Offline, or no release yet: say so only when asked.
      setState(quiet ? { kind: 'idle' } : { kind: 'error', message: errorMessage(caught) })
    }
  }

  async function install(update: Update) {
    let total = 0
    let received = 0
    setState({ kind: 'installing', percent: null })
    try {
      await update.download((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0
        if (event.event === 'Progress') {
          received += event.data.chunkLength
          setState({ kind: 'installing', percent: total ? Math.round((received / total) * 100) : null })
        }
      })
      // On Windows the installer ends the app without its exit cleanup: the ssh it runs stop first.
      await api.beforeUpdate()
      await update.install()
      await relaunch()
    } catch (caught) {
      void api.updateFailed().catch(() => {})
      setState({ kind: 'error', message: errorMessage(caught) })
    }
  }

  const { settings, loaded } = useSettings()

  useEffect(() => {
    getVersion().then(setVersion, () => {})
  }, [])

  useEffect(() => {
    if (!loaded || !settings.autoUpdate) return
    void lookForUpdate(true)
    const timer = setInterval(() => void lookForUpdate(true), EVERY)
    return () => clearInterval(timer)
  }, [loaded, settings.autoUpdate])

  return (
    <div className="update">
      {state.kind === 'available' && (
        <div className="update-card">
          <strong>Version {state.update.version} disponible</strong>
          {state.update.body && <p className="small muted update-notes">{state.update.body}</p>}
          <button type="button" className="primary" onClick={() => install(state.update)}>
            Installer et redémarrer
          </button>
        </div>
      )}
      {state.kind === 'installing' && (
        <div className="update-card">
          Téléchargement{state.percent !== null ? ` ${state.percent} %` : '…'}
        </div>
      )}
      {state.kind === 'error' && <p className="small error">Mise à jour : {state.message}</p>}
      <div className="small muted update-line">
        <span>v{version}</span>
        {state.kind === 'upToDate' && <span>· à jour</span>}
        <button
          type="button"
          className="link small"
          disabled={state.kind === 'checking' || state.kind === 'installing'}
          onClick={() => lookForUpdate(false)}
        >
          {state.kind === 'checking' ? 'Vérification…' : 'Vérifier les mises à jour'}
        </button>
      </div>
    </div>
  )
}
