import { useQuery } from '@tanstack/react-query'
import { CircleStop, Eye, Globe, SquareTerminal } from 'lucide-react'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost, tmuxAttach } from '../api'
import type { OpenWindow } from './AccountView'
import { useContextMenu } from './ContextMenu'
import { IconButton } from './IconButton'
import { FolderDialog } from './FolderDialog'
import { Badge, ErrorText, shortPath, useAction } from './ui'
import { useRefreshInterval, useSettings } from '../settings'
import { ask } from '../dialogs'
import { openInApp } from '../terminal/store'
import { hasTerminal, openWindowTerminal, terminalButtonLabel } from '../terminal/open'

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
  const { settings } = useSettings()
  const ids = { hostId: host.id, account }
  const refresh = useRefreshInterval()
  const servers = useQuery({
    queryKey: ['rc', host.id, account],
    queryFn: () => api.rcServersList(ids),
    refetchInterval: refresh,
  })
  const info = useQuery({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })
  const [starting, setStarting] = useState(false)
  const action = useAction()
  const menu = useContextMenu()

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
      <table className="table rows">
        <tbody>
          {servers.data?.map((server) => {
            const title = server.name ?? shortPath(server.folder, info.data?.home)
            const stop = async () =>
              await ask(`Arrêter le serveur de ${title} ? Ses sessions passent hors ligne.`) &&
              action.run('stop', () => api.rcServerStop({ ...ids, pid: server.pid }))
            return (
              <tr
                key={server.pid}
                onContextMenu={(event) =>
                  menu.open(event, [
                    menu.copySelection(),
                    'separator',
                    server.environmentUrl ? { label: 'Ouvrir sur claude.ai', onClick: () => api.openClaudeUrl(server.environmentUrl!) } : null,
                    server.window ? { label: 'Afficher la fenêtre', onClick: () => onOpenWindow({ window: server.window!, title }) } : null,
                    server.window
                      ? { label: 'Ouvrir un terminal', onClick: () => openInApp(host.id, `${host.label} · ${title}`, tmuxAttach(server.window!), { account: ids.account }, true) }
                      : null,
                    hasTerminal(host.id, server.window)
                      ? { label: 'Ouvrir un nouveau terminal', onClick: () => openInApp(host.id, `${host.label} · ${title}`, tmuxAttach(server.window!), { account: ids.account }) }
                      : null,
                    server.window
                      ? { label: 'Ouvrir un terminal externe', onClick: () => action.run('ssh', () => api.openTerminal(host.id, tmuxAttach(server.window!))) }
                      : null,
                    { label: 'Arrêter…', onClick: stop, danger: true, disabled: action.busy !== null },
                    'separator',
                    menu.copy('Copier le dossier', server.folder),
                    menu.copy('Copier le lien claude.ai', server.environmentUrl),
                  ])
                }
              >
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
                    <IconButton icon={Globe} tone="claude" label="Ouvrir sur claude.ai" onClick={() => api.openClaudeUrl(server.environmentUrl!)} />
                  )}
                  {server.window && (
                    <IconButton icon={Eye} tone="window" label="Fenêtre : voir l'écran et taper dedans" onClick={() => onOpenWindow({ window: server.window!, title })} />
                  )}
                  {server.window && (
                    <IconButton
                      icon={SquareTerminal}
                      tone="window"
                      label={terminalButtonLabel(settings.terminalOpen)}
                      onClick={() =>
                        void action.run('ssh', async () =>
                          openWindowTerminal(settings.terminalOpen, host.id, `${host.label} · ${title}`, server.window!, { account: ids.account }, settings.terminalReuse),
                        )
                      }
                    />
                  )}
                  <IconButton icon={CircleStop} tone="stop" label="Arrêter le serveur" disabled={action.busy !== null} onClick={stop} />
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
