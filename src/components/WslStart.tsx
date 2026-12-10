import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost } from '../api'

/** Start a WSL machine's distribution, then everything about it is read again. */
export function useWslStart(host: RemoteHost) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function start() {
    setBusy(true)
    setError(null)
    try {
      await api.wslStart(host.id)
      await queryClient.invalidateQueries({ predicate: (query) => query.queryKey[1] === host.id })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return { start, busy, error }
}

/** On the machine's page: it's stopped, and the button that starts it. */
export function WslStopped({ host }: { host: RemoteHost }) {
  const { start, busy, error } = useWslStart(host)
  return (
    <div className="row">
      <span className="grow">
        {host.wslDistro} (WSL) est arrêtée. L’app ne la démarre pas toute seule : c’est à toi de le faire.
      </span>
      <button type="button" className="primary" onClick={start} disabled={busy}>
        {busy ? 'Démarrage…' : `Démarrer ${host.wslDistro}`}
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
