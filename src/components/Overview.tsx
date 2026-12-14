import { useQueries } from '@tanstack/react-query'
import { AppWindow, Eye, Globe, SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api, isWslStopped, type RemoteAccount, type RemoteHost, type RemoteSession, type TmuxWindow, tmuxAttach } from '../api'
import { markSeen, shownActivity, useActivityVersion } from '../activity'
import { useRefreshInterval, useSettings } from '../settings'
import { useContextMenu } from './ContextMenu'
import { IconButton } from './IconButton'
import { clickAction, clickTitle, isRowClick, SessionManageButtons, sessionTitle } from './SessionsPanel'
import { ActivityBadge } from './ActivityBadge'
import { Badge, ErrorText, shortPath, timeAgo, useAction } from './ui'
import { WindowDialog } from './WindowDialog'
import { HostBadges } from './HostBadges'
import type { Selection } from '../App'
import { hasTab, openInApp, useTerminals } from '../terminal/store'
import { hasTerminal, terminalButtonLabel } from '../terminal/open'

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

/** How the dashboard groups its sessions, kept between runs. */
type GroupBy = 'host' | 'account'
const GROUP_KEY = 'dashboardGroupBy'

/** Every session with Remote Control connected, on every host, grouped by host or by Claude account. */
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
  const [groupBy, setGroupByState] = useState<GroupBy>(() => (localStorage.getItem(GROUP_KEY) === 'account' ? 'account' : 'host'))
  const setGroupBy = (next: GroupBy) => {
    localStorage.setItem(GROUP_KEY, next)
    setGroupByState(next)
  }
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
  // Sessions with a tab open blink here too, until that tab is opened (re-read when tabs change).
  useTerminals()
  const rows: Row[] = pairs.flatMap(({ host, account, serverTmux }, index) =>
    (sessionQueries[index]?.data ?? [])
      .filter((session) => session.remoteControl || session.remoteControlConnecting)
      .map((session) => ({ host, account, session, serverTmux })),
  )
  // By machine (in the sidebar's order), or by Claude account (its e-mail: the same account on several machines is one group).
  const groupKey = (row: Row) =>
    groupBy === 'host' ? row.host.id : (row.account.account?.email ?? `${row.account.name} (${row.host.label})`)
  const groups = new Map<string, Row[]>()
  for (const row of rows) groups.set(groupKey(row), [...(groups.get(groupKey(row)) ?? []), row])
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
          <h1>Tableau de bord</h1>
          <p className="muted">Les sessions connectées à Remote Control en ce moment, sur toutes les machines.</p>
        </div>
        <div className="segmented" role="group" aria-label="Regrouper les sessions">
          {(
            [
              ['host', 'Par machine'],
              ['account', 'Par compte Claude'],
            ] as [GroupBy, string][]
          ).map(([value, label]) => (
            <button key={value} type="button" className={groupBy === value ? 'active' : ''} aria-pressed={groupBy === value} onClick={() => setGroupBy(value)}>
              {label}
            </button>
          ))}
        </div>
      </header>
      {offline.length > 0 && (
        <p className="callout warn">Injoignable : {offline.map((host) => host.label).join(', ')}</p>
      )}
      <ErrorText error={action.error} />
      {groups.size === 0 && <p className="muted">Aucune session connectée.</p>}
      {[...groups.entries()].map(([key, group]) => (
        <section className="card" key={`${groupBy}:${key}`}>
          {groupBy === 'host' ? (
            <h3 className="row">
              <span>{group[0].host.label}</span>
              <HostBadges host={group[0].host} onSelect={onSelect} />
            </h3>
          ) : (
            <h3>{key}</h3>
          )}
          <table className="table rows">
            <tbody>
              {group.map(({ host, account, session, serverTmux }) => {
                const title = sessionTitle(session)
                const own = session.window && serverTmux !== undefined && session.window.session === serverTmux
                const showWindow = () => {
                  markSeen(host.id, session.id)
                  return session.window && setShown({ host, account: account.name, window: session.window, title })
                }
                const from = { account: account.name, sessionId: session.id }
                // `reuse`: to the app's tab already on it, when there's one.
                const ssh = (reuse: boolean) => {
                  markSeen(host.id, session.id)
                  if (session.window) openInApp(host.id, `${host.label} · ${title}`, tmuxAttach(session.window), from, reuse)
                }
                const external = () => {
                  markSeen(host.id, session.id)
                  return session.window && action.run('ssh', () => api.openTerminal(host.id, tmuxAttach(session.window!)))
                }
                const click = clickAction(session, serverTmux, settings.sessionClick, settings.terminalOpen)
                return (
                  <tr
                    key={`${host.id}/${session.id}`}
                    className={
                      [click ? 'clickable' : '', attentionClass(host.id, session.id), blinks(host.id, session.id) ? 'blink' : '']
                        .join(' ')
                        .trim() || undefined
                    }
                    onClick={(event) => {
                      if (!isRowClick(event)) return
                      if (click === 'window') showWindow()
                      else if (click === 'ssh') ssh(true)
                      else if (click === 'external') void external()
                    }}
                    onContextMenu={(event) =>
                      menu.open(event, [
                        menu.copySelection(),
                        'separator',
                        session.bridgeSessionId ? { label: 'Ouvrir sur claude.ai', onClick: () => api.openInClaude(session.bridgeSessionId!, false) } : null,
                        session.bridgeSessionId ? { label: "Ouvrir dans l'app Claude", onClick: () => api.openInClaude(session.bridgeSessionId!, true) } : null,
                        own ? { label: 'Afficher la fenêtre', onClick: showWindow } : null,
                        session.window ? { label: 'Ouvrir un terminal', onClick: () => ssh(true) } : null,
                        hasTerminal(host.id, session.window, from) ? { label: 'Ouvrir un nouveau terminal', onClick: () => ssh(false) } : null,
                        session.window
                          ? { label: 'Ouvrir un terminal externe', onClick: external }
                          : null,
                        'separator',
                        menu.copy('Copier le dossier', session.cwd),
                        menu.copy("Copier l'ID de session", session.id),
                      ])
                    }
                  >
                    <td
                      className="grow"
                      title={clickTitle(click)}
                    >
                      <div className="title-line">
                        <span className="swatch" style={{ background: host.profiles[account.name]?.color ?? '#94a3b8' }} />
                        <strong>{title}</strong>
                        <ActivityBadge hostId={host.id} sessionId={session.id} waiting={session.waiting} />
                        {session.remoteControlConnecting && <Badge>connexion…</Badge>}
                        {session.updatePending && <Badge tone="warn">màj à redémarrer</Badge>}
                      </div>
                      {groupBy === 'host' ? (
                        <div className="small muted meta-line" title={account.account?.email ?? undefined}>
                          {account.name} · {shortPath(session.cwd, undefined)} · {timeAgo(session.updatedAt)}
                        </div>
                      ) : (
                        <div className="small muted meta-line">
                          {host.label} <HostBadges host={host} onSelect={onSelect} />· {account.name} ·{' '}
                          {shortPath(session.cwd, undefined)} · {timeAgo(session.updatedAt)}
                        </div>
                      )}
                    </td>
                    <td className="actions nowrap">
                      {session.bridgeSessionId && (
                        <>
                          <IconButton icon={Globe} tone="claude" label="Ouvrir sur claude.ai" onClick={() => api.openInClaude(session.bridgeSessionId!, false)} />
                          <IconButton icon={AppWindow} tone="claude" label="Ouvrir dans l'app Claude" onClick={() => api.openInClaude(session.bridgeSessionId!, true)} />
                        </>
                      )}
                      {own && <IconButton icon={Eye} tone="window" label="Fenêtre : voir l'écran et taper dedans, ici" onClick={showWindow} />}
                      {session.window && (
                        <IconButton
                          icon={SquareTerminal}
                          tone="window"
                          label={terminalButtonLabel(settings.terminalOpen)}
                          onClick={() => (settings.terminalOpen === 'external' ? void external() : ssh(settings.terminalReuse))}
                        />
                      )}
                      <SessionManageButtons
                        session={session}
                        hostId={host.id}
                        account={account.name}
                        onAttention={(open) => setShown({ host, account: account.name, window: open.window, title: open.title })}
                      />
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

/** Done or asking, with a tab open on it: seen only when that tab is (an external terminal can't say). */
function blinks(hostId: string, sessionId: string): boolean {
  const shown = shownActivity(hostId, sessionId)
  return (shown === 'done' || shown === 'question') && hasTab(hostId, sessionId)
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
      for (const [hostId, sessionId] of current.current) if (!hasTab(hostId, sessionId)) markSeen(hostId, sessionId)
    }
  }, [])
}
