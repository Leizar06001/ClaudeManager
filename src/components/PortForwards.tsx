import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Play, Square, Trash2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { api, errorMessage, type PortForward, type PortForwardState, type RemoteHost } from '../api'
import { localUrl, opensSecure, parsePort, remoteHostOk } from '../portForwards'
import { IconButton } from './IconButton'
import { Badge, ErrorText } from './ui'
import './PortForwards.css'

const STATES: Record<PortForwardState['state'], { tone: 'ok' | 'info' | 'muted' | 'warn'; text: string }> = {
  running: { tone: 'ok', text: 'active' },
  starting: { tone: 'info', text: 'démarrage…' },
  stopped: { tone: 'muted', text: 'arrêtée' },
  error: { tone: 'warn', text: 'erreur' },
}

/** Ports of the machine reached from this computer, through ssh: a site that runs there, opened here. */
export function PortForwards({ host }: { host: RemoteHost }) {
  if (host.wslDistro || host.local)
    return (
      <section className="card" id="host-forwards">
        <h3>Redirections de ports</h3>
        <p className="small muted">
          Les ports {host.local ? 'de ce PC' : 'de WSL'} répondent déjà sur localhost : <code>http://localhost:&lt;port&gt;</code>
        </p>
      </section>
    )
  return <Forwards host={host} />
}

function Forwards({ host }: { host: RemoteHost }) {
  const queryClient = useQueryClient()
  const forwards = useQuery({
    queryKey: ['portForwards', host.id],
    queryFn: () => api.portForwardsList(host.id),
    // While one runs: whether it still does, and what it says.
    refetchInterval: (query) =>
      query.state.data?.some((forward) => forward.state === 'running' || forward.state === 'starting') ? 3_000 : 15_000,
  })
  const [busy, setBusy] = useState<{ id: string; what: 'start' | 'other' } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [remotePort, setRemotePort] = useState('')
  const [remoteHost, setRemoteHost] = useState('')
  const [localPort, setLocalPort] = useState('')
  const [autoStartNew, setAutoStartNew] = useState(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['portForwards', host.id] })

  async function run(id: string, what: 'start' | 'other', action: () => Promise<unknown>) {
    setBusy({ id, what })
    setError(null)
    try {
      await action()
    } catch (caught) {
      // A start that fails says why on its own line.
      if (what !== 'start') setError(errorMessage(caught))
    } finally {
      setBusy(null)
      await refresh()
    }
  }

  const start = (id: string) => run(id, 'start', () => api.portForwardStart(host.id, id))

  function setAutoStart(id: string, on: boolean) {
    // Ticked at once; the list read again says what was saved.
    queryClient.setQueryData<PortForwardState[]>(['portForwards', host.id], (list) =>
      list?.map((forward) => (forward.id === id ? { ...forward, autoStart: on } : forward)),
    )
    void run(id, 'other', () => api.portForwardSetAutoStart(host.id, id, on))
  }

  function close() {
    setAdding(false)
    setRemotePort('')
    setRemoteHost('')
    setLocalPort('')
    setAutoStartNew(false)
  }

  async function add(event: FormEvent) {
    event.preventDefault()
    const remote = parsePort(remotePort)
    const local = localPort.trim() ? parsePort(localPort) : null
    const target = remoteHost.trim()
    if (remote === null) return setError('Port de la machine : un nombre de 1 à 65535.')
    if (localPort.trim() && local === null) return setError('Port sur ce PC : un nombre de 1 à 65535, ou vide.')
    if (target && !remoteHostOk(target)) return setError('Hôte : un nom de machine ou une adresse IP, sans espace.')
    setBusy({ id: 'add', what: 'other' })
    setError(null)
    let added: PortForward
    try {
      added = await api.portForwardAdd({ hostId: host.id, remotePort: remote, remoteHost: target || null, localPort: local, autoStart: autoStartNew })
    } catch (caught) {
      setError(errorMessage(caught))
      setBusy(null)
      return
    }
    close()
    await refresh()
    // Added to be used: started right away.
    await start(added.id)
  }

  function open(forward: PortForwardState) {
    api.openLocalPort(forward.localPort, opensSecure(forward.remotePort)).catch((caught) => setError(errorMessage(caught)))
  }

  const list = forwards.data ?? []
  const remoteGuess = parsePort(remotePort)
  return (
    <section className="card" id="host-forwards">
      <div className="card-head">
        <h3>Redirections de ports</h3>
        {!adding && (
          <button type="button" onClick={() => setAdding(true)}>
            + Ajouter
          </button>
        )}
      </div>
      {forwards.isError && <p className="error">{errorMessage(forwards.error)}</p>}
      {forwards.isSuccess && list.length === 0 && !adding && (
        <p className="small muted">
          Aucune. Une redirection amène un port de la machine sur ce PC : un site qui y tourne s’ouvre ici, sur
          localhost.
        </p>
      )}
      {list.length > 0 && (
        <table className="table rows forwards">
          <tbody>
            {list.map((forward) => {
              const state = busy?.id === forward.id && busy.what === 'start' && forward.state !== 'running' ? 'starting' : forward.state
              const look = STATES[state]
              const on = state === 'running' || state === 'starting'
              const url = localUrl(forward.localPort, forward.remotePort)
              return (
                <tr key={forward.id} data-forward={forward.localPort}>
                  <td className="grow">
                    <span className="forward-route">
                      <code>localhost:{forward.localPort}</code>
                      <span className="forward-arrow" aria-hidden>
                        →
                      </span>
                      <code>
                        {forward.remoteHost.includes(':') ? `[${forward.remoteHost}]` : forward.remoteHost}:{forward.remotePort}
                      </code>
                      <span className="small muted"> sur la machine</span>
                    </span>
                    {forward.message && state !== 'starting' && (
                      <div className={`small forward-note ${forward.state === 'error' ? 'error' : 'warn'}`}>{forward.message}</div>
                    )}
                  </td>
                  <td className="nowrap">
                    <Badge tone={look.tone}>{look.text}</Badge>
                  </td>
                  <td className="nowrap">
                    <label className="check forward-auto" title="La démarrer quand l’app démarre">
                      <input
                        type="checkbox"
                        checked={forward.autoStart}
                        disabled={busy !== null}
                        onChange={(event) => setAutoStart(forward.id, event.target.checked)}
                      />
                      au démarrage
                    </label>
                  </td>
                  <td className="actions nowrap">
                    {on ? (
                      <IconButton
                        icon={Square}
                        tone="stop"
                        label="Arrêter"
                        disabled={busy !== null && busy.id !== forward.id}
                        onClick={() => run(forward.id, 'other', () => api.portForwardStop(host.id, forward.id))}
                      />
                    ) : (
                      <IconButton icon={Play} tone="go" label="Démarrer" disabled={busy !== null} onClick={() => start(forward.id)} />
                    )}
                    <IconButton
                      icon={ExternalLink}
                      label={`Ouvrir ${url} dans le navigateur`}
                      disabled={state !== 'running'}
                      onClick={() => open(forward)}
                    />
                    <IconButton
                      icon={Trash2}
                      tone="stop"
                      label="Retirer"
                      disabled={busy !== null && busy.id !== forward.id}
                      onClick={() => run(forward.id, 'other', () => api.portForwardRemove(host.id, forward.id))}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {adding && (
        <form className="inline-form forward-form" onSubmit={add}>
          <span className="small muted">Port</span>
          <input
            className="forward-port"
            inputMode="numeric"
            value={remotePort}
            onChange={(event) => setRemotePort(event.target.value)}
            placeholder="port, ex. 3000"
            aria-label="Port de la machine"
            title="Le port où le site répond, sur la machine"
            autoFocus
          />
          <span className="small muted">sur</span>
          <input
            className="forward-host"
            value={remoteHost}
            onChange={(event) => setRemoteHost(event.target.value)}
            placeholder="localhost"
            aria-label="Hôte vu de la machine"
            title="Vu de la machine : localhost, ou une autre adresse qu’elle joint"
          />
          <span className="small muted">→ port de ce PC</span>
          <input
            className="forward-port"
            inputMode="numeric"
            value={localPort}
            onChange={(event) => setLocalPort(event.target.value)}
            placeholder={remoteGuess ? String(remoteGuess) : 'même port'}
            aria-label="Port sur ce PC"
            title="Vide : le même port, ou le suivant libre"
          />
          <label className="check forward-auto">
            <input type="checkbox" checked={autoStartNew} onChange={(event) => setAutoStartNew(event.target.checked)} />
            au démarrage
          </label>
          <button type="submit" className="primary" disabled={busy !== null || remotePort.trim() === ''}>
            Ajouter
          </button>
          <button type="button" className="ghost" onClick={close}>
            Annuler
          </button>
        </form>
      )}
      <ErrorText error={error} />
    </section>
  )
}
