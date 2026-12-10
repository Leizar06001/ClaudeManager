import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost } from '../api'
import type { OpenWindow } from './AccountView'
import { FolderDialog } from './FolderDialog'
import { Badge, ErrorText, shortPath, useAction } from './ui'

/** `claude remote-control` servers: they let the Claude apps start new sessions in a folder. */
export function RcServersPanel({
  host,
  account,
  onOpenWindow,
}: {
  host: RemoteHost
  account: string
  onOpenWindow: (window: OpenWindow) => void
}) {
  const ids = { hostId: host.id, account }
  const servers = useQuery({
    queryKey: ['rc', host.id, account],
    queryFn: () => api.rcServersList(ids),
    refetchInterval: 5_000,
  })
  const info = useQuery({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })
  const [starting, setStarting] = useState(false)
  const action = useAction()

  return (
    <section className="card">
      <div className="card-head">
        <h3>Serveurs Remote Control</h3>
        <button type="button" className="primary" onClick={() => setStarting(true)}>
          + Démarrer un serveur
        </button>
      </div>
      <p className="small muted">
        Un serveur permet de créer de nouvelles sessions dans son dossier depuis claude.ai ou l'app Claude sur téléphone.
      </p>
      {servers.isError && <p className="error">{errorMessage(servers.error)}</p>}
      <ErrorText error={action.error} />
      <table className="table">
        <tbody>
          {servers.data?.map((server) => {
            const title = server.name ?? shortPath(server.folder, info.data?.home)
            return (
              <tr key={server.pid}>
                <td className="grow">
                  <div className="title-line">
                    <strong>{title}</strong>
                    <Badge>{server.spawn}</Badge>
                    <Badge tone="info">{server.sessions} session(s)</Badge>
                    {server.attention && <Badge tone="warn">attend une réponse</Badge>}
                    {server.updatePending && <Badge tone="warn">màj {server.installedVersion ?? ''} à redémarrer</Badge>}
                  </div>
                  <div className="small muted">
                    {shortPath(server.folder, info.data?.home)} · pid {server.pid}
                    {server.claudeVersion && ` · Claude Code ${server.claudeVersion}`}
                  </div>
                </td>
                <td className="actions nowrap">
                  {server.environmentUrl && (
                    <button type="button" onClick={() => api.openClaudeUrl(server.environmentUrl!)}>
                      claude.ai
                    </button>
                  )}
                  {server.window && (
                    <button type="button" onClick={() => onOpenWindow({ window: server.window!, title })}>
                      Fenêtre
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={action.busy !== null}
                    onClick={() =>
                      window.confirm(`Arrêter le serveur de ${title} ? Ses sessions passent hors ligne.`) &&
                      action.run('stop', () => api.rcServerStop({ ...ids, pid: server.pid }))
                    }
                  >
                    Arrêter
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {servers.data?.length === 0 && <p className="muted">Aucun serveur.</p>}

      {starting && (
        <FolderDialog
          host={host}
          title="Démarrer un serveur Remote Control"
          submitLabel="Démarrer"
          forServer
          busy={action.busy !== null}
          error={action.error}
          onClose={() => setStarting(false)}
          onSubmit={async (choice) => {
            const result = await action.run('start', () =>
              api.rcServerStart({
                ...ids,
                request: {
                  folder: choice.folder,
                  name: choice.name,
                  spawn: choice.worktree ? 'worktree' : null,
                  trustFolder: choice.trustFolder,
                },
              }),
            )
            if (result) {
              setStarting(false)
              if (result.server.attention && result.server.window)
                onOpenWindow({ window: result.server.window, title: choice.name ?? 'Serveur Remote Control' })
            }
          }}
        />
      )}
    </section>
  )
}
