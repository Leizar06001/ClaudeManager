import { useQueries } from '@tanstack/react-query'
import { AppWindow, Eye, Globe, SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api, isWslStopped, type RemoteAccount, type RemoteHost, type RemoteSession, type TmuxWindow, tmuxAttach } from '../api'
import { markSeen, shownActivity, useActivityVersion } from '../activity'
import { useRefreshInterval, useSettings } from '../settings'
import { useContextMenu } from './ContextMenu'
import { IconButton } from './IconButton'
import { clickAction, isRowClick, sessionTitle } from './SessionsPanel'
import { ActivityBadge } from './ActivityBadge'
import { Badge, ErrorText, shortPath, timeAgo, useAction } from './ui'
import { WindowDialog } from './WindowDialog'
import { HostBadges } from './HostBadges'
import type { Selection } from '../App'
import { openInApp } from '../terminal/store'

interface Row {
  host: RemoteHost
  account: RemoteAccount
  session: RemoteSession
  serverTmux: string | undefined
}

interface Shown {
  host: RemoteHost
  account: string
  window: TmuxWindow
  title: string
}

/** Every session with Remote Control connected, on every host, grouped by Claude account. */
export function Overview({
  hosts,
  onPair,
  onSelect,
}: {
  hosts: RemoteHost[]
  onPair: () => void
  onSelect: (selection: Selection) => void
}) {
  const menu = useContextMenu()
  const { settings } = useSettings()
  const action = useAction()
  const [shown, setShown] = useState<Shown | null>(null)
  const accountsRefresh = useRefreshInterval(3)
  const sessionsRefresh = useRefreshInterval(2)
  const accountQueries = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['accounts', host.id],
      queryFn: () => api.accountsList(host.id),
      refetchInterval: accountsRefresh,
    })),
  })
  const infoQueries = useQueries({
    queries: hosts.map((host) => ({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })),
  })
  const pairs = hosts.flatMap((host, index) =>
    (accountQueries[index]?.data ?? []).map((account) => ({
      host,
      account,
      serverTmux: infoQueries[index]?.data?.tmux?.session,
    })),
  )
  const sessionQueries = useQueries({
    queries: pairs.map(({ host, account }) => ({
      queryKey: ['sessions', host.id, account.name],
      queryFn: () => api.sessionsList({ hostId: host.id, account: account.name }),
      refetchInterval: sessionsRefresh,
    })),
  })

  useActivityVersion()
  const rows: Row[] = pairs.flatMap(({ host, account, serverTmux }, index) =>
    (sessionQueries[index]?.data ?? [])
      .filter((session) => session.remoteControl || session.remoteControlConnecting)
      .map((session) => ({ host, account, session, serverTmux })),
  )
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const key = row.account.account?.email ?? `${row.account.name} (${row.host.label})`
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  // A stopped WSL machine isn't unreachable: its badge starts it.
  const offline = hosts.filter((_, index) => accountQueries[index]?.isError && !isWslStopped(accountQueries[index]?.error))
  useSeenOnLeaveAll(rows.map(({ host, session }) => [host.id, session.id] as const))

  if (hosts.length === 0) {
    return (
      <div className="page empty">
        <h1>Bienvenue</h1>
        <p className="muted">Appaire une première machine Linux pour voir ses comptes et sessions Claude Code.</p>
        <button type="button" className="primary" onClick={onPair}>
          + Appairer une machine
        </button>
      </div>
    )
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Remote Control</h1>
          <p className="muted">Les sessions connectées en ce moment, sur toutes les machines, par compte Claude.</p>
        </div>
      </header>
      {offline.length > 0 && (
        <p className="callout warn">Injoignable : {offline.map((host) => host.label).join(', ')}</p>
      )}
      <ErrorText error={action.error} />
      {groups.size === 0 && <p className="muted">Aucune session connectée.</p>}
      {[...groups.entries()].map(([email, group]) => (
        <section className="card" key={email}>
          <h3>{email}</h3>
          <table className="table">
            <tbody>
              {group.map(({ host, account, session, serverTmux }) => {
                const title = sessionTitle(session)
                const own = session.window && serverTmux !== undefined && session.window.session === serverTmux
                const showWindow = () => {
                  markSeen(host.id, session.id)
                  return session.window && setShown({ host, account: account.name, window: session.window, title })
                }
                const ssh = () => {
                  markSeen(host.id, session.id)
                  if (session.window) openInApp(host.id, `${host.label} · ${title}`, tmuxAttach(session.window), { account: account.name, sessionId: session.id })
                }
                const click = clickAction(session, serverTmux, settings.sessionClick)
                return (
                  <tr
                    key={`${host.id}/${session.id}`}
                    className={[click ? 'clickable' : '', attentionClass(host.id, session.id)].join(' ').trim() || undefined}
                    onClick={(event) => {
                      if (!isRowClick(event)) return
                      if (click === 'window') showWindow()
                      else if (click === 'ssh') void ssh()
                    }}
                    onContextMenu={(event) =>
                      menu.open(event, [
                        menu.copySelection(),
                        'separator',
                        session.bridgeSessionId ? { label: 'Ouvrir sur claude.ai', onClick: () => api.openInClaude(session.bridgeSessionId!, false) } : null,
                        session.bridgeSessionId ? { label: "Ouvrir dans l'app Claude", onClick: () => api.openInClaude(session.bridgeSessionId!, true) } : null,
                        own ? { label: 'Afficher la fenêtre', onClick: showWindow } : null,
                        session.window ? { label: 'Ouvrir dans un terminal', onClick: ssh } : null,
                        session.window
                          ? { label: 'Ouvrir dans un terminal externe', onClick: () => action.run('ssh', () => api.openTerminal(host.id, tmuxAttach(session.window!))) }
                          : null,
                        'separator',
                        menu.copy('Copier le dossier', session.cwd),
                        menu.copy("Copier l'ID de session", session.id),
                      ])
                    }
                  >
                    <td
                      className="grow"
                      title={click === 'window' ? 'Clic : afficher la fenêtre' : click === 'ssh' ? 'Clic : ouvrir dans un terminal' : undefined}
                    >
                      <div className="title-line">
                        <span className="swatch" style={{ background: host.profiles[account.name]?.color ?? '#94a3b8' }} />
                        <strong>{title}</strong>
                        <ActivityBadge hostId={host.id} sessionId={session.id} waiting={session.waiting} />
                        {session.remoteControlConnecting && <Badge>connexion…</Badge>}
                        {session.updatePending && <Badge tone="warn">màj à redémarrer</Badge>}
                      </div>
                      <div className="small muted meta-line">
                        {host.label} <HostBadges host={host} onSelect={onSelect} />· {account.name} ·{' '}
                        {shortPath(session.cwd, undefined)} · {timeAgo(session.updatedAt)}
                      </div>
                    </td>
                    <td className="actions nowrap">
                      {session.bridgeSessionId && (
                        <>
                          <IconButton icon={Globe} tone="claude" label="Ouvrir sur claude.ai" onClick={() => api.openInClaude(session.bridgeSessionId!, false)} />
                          <IconButton icon={AppWindow} tone="claude" label="Ouvrir dans l'app Claude" onClick={() => api.openInClaude(session.bridgeSessionId!, true)} />
                        </>
                      )}
                      {own && <IconButton icon={Eye} tone="window" label="Fenêtre : voir l'écran et taper dedans, ici" onClick={showWindow} />}
                      {session.window && <IconButton icon={SquareTerminal} tone="window" label="Terminal : la fenêtre dans un terminal de l’app" onClick={ssh} />}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      ))}
      {shown && (
        <WindowDialog
          host={shown.host}
          account={shown.account}
          window={shown.window}
          title={shown.title}
          onClose={() => setShown(null)}
        />
      )}
    </div>
  )
}

function attentionClass(hostId: string, sessionId: string): string {
  const shown = shownActivity(hostId, sessionId)
  return shown === 'question' ? 'attention-ask' : shown === 'done' ? 'attention-done' : ''
}

/** As useSeenOnLeave, for sessions of several hosts. */
function useSeenOnLeaveAll(sessions: (readonly [string, string])[]) {
  const current = useRef(sessions)
  current.current = sessions
  useEffect(() => {
    const since = Date.now()
    return () => {
      if (Date.now() - since < 2_000 || !document.hasFocus()) return
      for (const [hostId, sessionId] of current.current) markSeen(hostId, sessionId)
    }
  }, [])
}
