import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type LaunchResult, type RemoteHost, type RemoteSession } from '../api'
import type { OpenWindow } from './AccountView'
import { FolderDialog } from './FolderDialog'
import { Badge, ErrorText, formatBytes, shortPath, timeAgo, useAction } from './ui'

export function sessionTitle(session: RemoteSession): string {
  return session.title ?? session.lastPrompt ?? session.id.slice(0, 8)
}

export function SessionsPanel({
  host,
  account,
  onOpenWindow,
}: {
  host: RemoteHost
  account: string
  onOpenWindow: (window: OpenWindow) => void
}) {
  const ids = { hostId: host.id, account }
  const sessions = useQuery({
    queryKey: ['sessions', host.id, account],
    queryFn: () => api.sessionsList(ids),
    refetchInterval: 5_000,
  })
  const info = useQuery({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })
  const [creating, setCreating] = useState(false)
  const [showStopped, setShowStopped] = useState(false)
  const action = useAction()
  const home = info.data?.home

  /** A launch that stopped at a question opens its window, so someone can answer it. */
  function afterLaunch(result: LaunchResult | undefined, title: string) {
    if (result?.attention) onOpenWindow({ window: result.window, title })
  }

  const list = sessions.data ?? []
  const running = list.filter((session) => session.running)
  const stopped = list.filter((session) => !session.running)
  const toUpdate = running.filter((session) => session.updatePending && !session.served)

  async function restartAll() {
    await action.run('restart-all', async () => {
      for (const session of toUpdate) {
        await api.sessionRestart({ ...ids, sessionId: session.id, trustFolder: false })
      }
    })
  }

  return (
    <section className="card">
      <div className="card-head">
        <h3>
          {running.length} en cours · {stopped.length} arrêtée(s)
        </h3>
        <div className="actions">
          {toUpdate.length > 0 && (
            <button type="button" className="warn" onClick={restartAll} disabled={action.busy !== null}>
              Tout redémarrer · {toUpdate.length} à mettre à jour
            </button>
          )}
          <button type="button" className="primary" onClick={() => setCreating(true)}>
            + Nouvelle session
          </button>
        </div>
      </div>
      {sessions.isError && <p className="error">{errorMessage(sessions.error)}</p>}
      <ErrorText error={action.error} />
      <table className="table">
        <tbody>
          {running.map((session) => (
            <SessionRow key={session.id} session={session} home={home} ids={ids} action={action} onOpenWindow={onOpenWindow} afterLaunch={afterLaunch} />
          ))}
          {showStopped &&
            stopped.map((session) => (
              <SessionRow key={session.id} session={session} home={home} ids={ids} action={action} onOpenWindow={onOpenWindow} afterLaunch={afterLaunch} />
            ))}
        </tbody>
      </table>
      {running.length === 0 && sessions.isSuccess && <p className="muted">Aucune session en cours.</p>}
      {stopped.length > 0 && (
        <button type="button" className="link" onClick={() => setShowStopped(!showStopped)}>
          {showStopped ? 'Masquer' : 'Afficher'} les {stopped.length} sessions arrêtées
        </button>
      )}

      {creating && (
        <FolderDialog
          host={host}
          title="Nouvelle session"
          submitLabel="Démarrer"
          busy={action.busy !== null}
          error={action.error}
          onClose={() => setCreating(false)}
          onSubmit={async (choice) => {
            const result = await action.run('new', () =>
              api.sessionNew({ ...ids, request: { cwd: choice.folder, name: choice.name, trustFolder: choice.trustFolder } }),
            )
            if (result) {
              setCreating(false)
              afterLaunch(result, choice.name ?? 'Nouvelle session')
            }
          }}
        />
      )}
    </section>
  )
}

function SessionRow({
  session,
  home,
  ids,
  action,
  onOpenWindow,
  afterLaunch,
}: {
  session: RemoteSession
  home: string | undefined
  ids: { hostId: string; account: string }
  action: ReturnType<typeof useAction>
  onOpenWindow: (window: OpenWindow) => void
  afterLaunch: (result: LaunchResult | undefined, title: string) => void
}) {
  const title = sessionTitle(session)
  const s = { ...ids, sessionId: session.id }
  const busy = action.busy !== null

  async function rename() {
    const name = window.prompt('Nom de la session', session.title ?? '')
    if (name) await action.run('rename', () => api.sessionRename({ ...s, name }))
  }

  async function archive() {
    if (window.confirm(`Archiver « ${title} » ? Elle pourra être restaurée depuis l'onglet Archives.`))
      await action.run('archive', () => api.sessionArchive(s))
  }

  return (
    <tr>
      <td className="grow">
        <div className="title-line">
          <strong>{title}</strong>
          {session.running && <Badge tone="ok">en cours</Badge>}
          {session.remoteControl && <Badge tone="info">Remote Control</Badge>}
          {session.remoteControlConnecting && <Badge>connexion…</Badge>}
          {session.waiting && <Badge tone="warn">attend une réponse</Badge>}
          {session.updatePending && (
            <Badge tone="warn">màj {session.installedVersion ?? ''} à redémarrer</Badge>
          )}
          {session.served && <Badge>servie par un serveur RC</Badge>}
        </div>
        <div className="small muted">
          {shortPath(session.cwd, home)} · {timeAgo(session.updatedAt)} · {formatBytes(session.sizeBytes)}
          {session.claudeVersion && ` · Claude Code ${session.claudeVersion}`}
        </div>
      </td>
      <td className="actions nowrap">
        {session.bridgeSessionId && (
          <>
            <button type="button" onClick={() => api.openInClaude(session.bridgeSessionId!, false)} title="Ouvrir sur claude.ai">
              claude.ai
            </button>
            <button type="button" onClick={() => api.openInClaude(session.bridgeSessionId!, true)} title="Ouvrir dans l'app Claude">
              App
            </button>
          </>
        )}
        {session.window && (
          <button type="button" onClick={() => onOpenWindow({ window: session.window!, title })}>
            Fenêtre
          </button>
        )}
        {session.running ? (
          <>
            {!session.served && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => afterLaunch(await action.run('restart', () => api.sessionRestart({ ...s, trustFolder: false })), title)}
              >
                Redémarrer
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => action.run('stop', () => api.sessionStop(s))}>
              Arrêter
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={async () => afterLaunch(await action.run('resume', () => api.sessionResume({ ...s, trustFolder: false })), title)}
            >
              Reprendre
            </button>
            <button type="button" disabled={busy} onClick={archive}>
              Archiver
            </button>
          </>
        )}
        <button type="button" className="ghost" disabled={busy} onClick={rename} title="Renommer">
          ✎
        </button>
      </td>
    </tr>
  )
}
