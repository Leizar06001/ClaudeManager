import { useQuery } from '@tanstack/react-query'

import { api, type RemoteHost } from '../api'
import type { Selection } from '../App'
import { UpdateBanner } from './UpdateBanner'

export function Sidebar({
  hosts,
  selection,
  onSelect,
  onPair,
}: {
  hosts: RemoteHost[]
  selection: Selection
  onSelect: (selection: Selection) => void
  onPair: () => void
}) {
  return (
    <nav className="sidebar">
      <div className="brand">Claude Manager</div>
      <button
        type="button"
        className={selection.kind === 'overview' ? 'nav-item active' : 'nav-item'}
        onClick={() => onSelect({ kind: 'overview' })}
      >
        Remote Control
      </button>
      <div className="nav-section">Machines</div>
      {hosts.map((host) => (
        <HostEntry key={host.id} host={host} selection={selection} onSelect={onSelect} />
      ))}
      {hosts.length === 0 && <p className="muted small pad-x">Aucune machine appairée.</p>}
      <div className="sidebar-foot">
        <button type="button" onClick={onPair}>
          + Appairer une machine
        </button>
        <UpdateBanner />
      </div>
    </nav>
  )
}

function HostEntry({
  host,
  selection,
  onSelect,
}: {
  host: RemoteHost
  selection: Selection
  onSelect: (selection: Selection) => void
}) {
  const accounts = useQuery({
    queryKey: ['accounts', host.id],
    queryFn: () => api.accountsList(host.id),
    refetchInterval: 15_000,
  })
  const hostActive = selection.kind === 'host' && selection.hostId === host.id
  const status = accounts.isError ? 'offline' : accounts.isSuccess ? 'online' : 'unknown'

  return (
    <div className="host-entry">
      <button
        type="button"
        className={hostActive ? 'nav-item active' : 'nav-item'}
        onClick={() => onSelect({ kind: 'host', hostId: host.id })}
        title={accounts.isError ? 'Injoignable' : host.hostname}
      >
        <span className={`dot ${status}`} />
        {host.label}
      </button>
      {accounts.data?.map((account) => {
        const active =
          selection.kind === 'account' && selection.hostId === host.id && selection.account === account.name
        const color = host.profiles[account.name]?.color ?? '#94a3b8'
        return (
          <button
            key={account.name}
            type="button"
            className={active ? 'nav-item sub active' : 'nav-item sub'}
            onClick={() => onSelect({ kind: 'account', hostId: host.id, account: account.name })}
            title={account.account?.email ?? (account.signedIn ? '' : 'Non connecté')}
          >
            <span className="swatch" style={{ background: color }} />
            <span className="grow">{account.name}</span>
            {!account.signedIn && <span className="warn-text small">!</span>}
            {account.runningSessions > 0 && <span className="count">{account.runningSessions}</span>}
          </button>
        )
      })}
    </div>
  )
}
