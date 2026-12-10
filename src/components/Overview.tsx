import { useQueries } from '@tanstack/react-query'

import { api, type RemoteAccount, type RemoteHost, type RemoteSession } from '../api'
import { sessionTitle } from './SessionsPanel'
import { Badge, shortPath, timeAgo } from './ui'

interface Row {
  host: RemoteHost
  account: RemoteAccount
  session: RemoteSession
}

/** Every session with Remote Control connected, on every host, grouped by Claude account. */
export function Overview({ hosts, onPair }: { hosts: RemoteHost[]; onPair: () => void }) {
  const accountQueries = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['accounts', host.id],
      queryFn: () => api.accountsList(host.id),
      refetchInterval: 15_000,
    })),
  })
  const pairs = hosts.flatMap((host, index) =>
    (accountQueries[index]?.data ?? []).map((account) => ({ host, account })),
  )
  const sessionQueries = useQueries({
    queries: pairs.map(({ host, account }) => ({
      queryKey: ['sessions', host.id, account.name],
      queryFn: () => api.sessionsList({ hostId: host.id, account: account.name }),
      refetchInterval: 10_000,
    })),
  })

  const rows: Row[] = pairs.flatMap(({ host, account }, index) =>
    (sessionQueries[index]?.data ?? [])
      .filter((session) => session.remoteControl || session.remoteControlConnecting)
      .map((session) => ({ host, account, session })),
  )
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const key = row.account.account?.email ?? `${row.account.name} (${row.host.label})`
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  const offline = hosts.filter((_, index) => accountQueries[index]?.isError)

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
      {groups.size === 0 && <p className="muted">Aucune session connectée.</p>}
      {[...groups.entries()].map(([email, group]) => (
        <section className="card" key={email}>
          <h3>{email}</h3>
          <table className="table">
            <tbody>
              {group.map(({ host, account, session }) => (
                <tr key={`${host.id}/${session.id}`}>
                  <td className="grow">
                    <div className="title-line">
                      <span className="swatch" style={{ background: host.profiles[account.name]?.color ?? '#94a3b8' }} />
                      <strong>{sessionTitle(session)}</strong>
                      {session.remoteControlConnecting && <Badge>connexion…</Badge>}
                      {session.updatePending && <Badge tone="warn">màj à redémarrer</Badge>}
                    </div>
                    <div className="small muted">
                      {host.label} · {account.name} · {shortPath(session.cwd, undefined)} · {timeAgo(session.updatedAt)}
                    </div>
                  </td>
                  <td className="actions nowrap">
                    {session.bridgeSessionId && (
                      <>
                        <button type="button" onClick={() => api.openInClaude(session.bridgeSessionId!, false)}>
                          claude.ai
                        </button>
                        <button type="button" onClick={() => api.openInClaude(session.bridgeSessionId!, true)}>
                          App
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  )
}
