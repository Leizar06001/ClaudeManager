import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Settings, Star } from 'lucide-react'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost } from '../api'
import type { Selection } from '../App'
import { useContextMenu } from './ContextMenu'
import { MOD } from './CommandPalette'
import { UpdateBanner } from './UpdateBanner'
import { useRefreshInterval } from '../settings'
import { useAttention } from '../activity'
import { useFavorites } from '../favorites'
import { ask, askText, tell } from '../dialogs'
import { HostBadges } from './HostBadges'
import { openInApp, useTerminals } from '../terminal/store'
import { ColorChooser } from './ColorChooser'
import { IconChooser, useSaveHost } from './HostIcon'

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
        Tableau de bord
      </button>
      <button
        type="button"
        className={selection.kind === 'usage' ? 'nav-item active' : 'nav-item'}
        onClick={() => onSelect({ kind: 'usage' })}
      >
        Usage
      </button>
      <TerminalsNav active={selection.kind === 'terminals'} onSelect={onSelect} />
      <Favorites hosts={hosts} onSelect={onSelect} />
      <div className="nav-section">Machines</div>
      {hosts.map((host) => (
        <HostEntry key={host.id} host={host} selection={selection} onSelect={onSelect} />
      ))}
      {hosts.length === 0 && <p className="muted small pad-x">Aucune machine appairée.</p>}
      <div className="sidebar-foot">
        <button type="button" className="pair-button" onClick={onPair}>
          + Appairer une machine
        </button>
        <button
          type="button"
          className={selection.kind === 'settings' ? 'nav-item active settings-link' : 'nav-item settings-link'}
          onClick={() => onSelect({ kind: 'settings' })}
        >
          <Settings size={15} aria-hidden /> Paramètres
        </button>
        <div className="small muted pad-x">
          <kbd>{MOD}</kbd> <kbd>K</kbd> pour aller n’importe où
        </div>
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
  const accountsRefresh = useRefreshInterval(3)
  const accounts = useQuery({
    queryKey: ['accounts', host.id],
    queryFn: () => api.accountsList(host.id),
    refetchInterval: accountsRefresh,
  })
  const hostActive = selection.kind === 'host' && selection.hostId === host.id
  const menu = useContextMenu()
  const queryClient = useQueryClient()
  const save = useSaveHost()

  /** Runs a change from the menu, then refreshes; errors show in an alert. */
  async function change(run: () => Promise<unknown>) {
    try {
      await run()
      await queryClient.invalidateQueries()
    } catch (caught) {
      void tell(errorMessage(caught))
    }
  }

  function hostMenu(event: React.MouseEvent) {
    menu.open(event, [
      { label: 'Ouvrir', onClick: () => onSelect({ kind: 'host', hostId: host.id }) },
      { label: host.wslDistro ? 'Terminal' : 'Terminal SSH', onClick: () => openInApp(host.id, host.label) },
      { label: 'Terminal externe', onClick: () => void change(() => api.openShell(host.id)) },
      {
        label: 'Renommer…',
        onClick: async () => {
          const label = await askText('Nouveau nom de la machine', host.label)
          if (label) void change(() => api.hostRename(host.id, label))
        },
      },
      {
        label: 'Utilisateur SSH…',
        onClick: async () => {
          const user = await askText('Utilisateur Linux pour SSH (vide = le propriétaire du dossier personnel de la machine)', host.sshUser ?? '')
          if (user !== null) void change(() => api.hostSetSshUser(host.id, user.trim() || null))
        },
      },
      'separator',
      menu.copy("Copier le nom d'hôte", host.hostname),
      menu.copy("Copier l'adresse", host.lastGoodAddress ?? host.addresses[0]),
      'separator',
      {
        label: 'Retirer…',
        danger: true,
        onClick: async () => {
          if (!await ask(`Retirer ${host.label} ? Il faudra l'appairer de nouveau pour la retrouver.`)) return
          void change(async () => {
            await api.hostRemove(host.id)
            onSelect({ kind: 'overview' })
          })
        },
      },
    ])
  }
  const status = accounts.isError ? 'offline' : accounts.isSuccess ? 'online' : 'unknown'

  return (
    <div className="host-entry">
      <button
        type="button"
        className={hostActive ? 'nav-item active' : 'nav-item'}
        onClick={() => onSelect({ kind: 'host', hostId: host.id })}
        onContextMenu={hostMenu}
        title={accounts.isError ? 'Injoignable' : host.hostname}
      >
        <span className={`dot ${status}`} />
        <IconChooser host={host} />
        <span className="grow">{host.label}</span>
        <HostBadges host={host} onSelect={onSelect} first />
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
            onContextMenu={(event) =>
              menu.open(event, [
                { label: 'Ouvrir', onClick: () => onSelect({ kind: 'account', hostId: host.id, account: account.name }) },
                'separator',
                menu.copy('Copier le nom du compte', account.name),
                menu.copy("Copier l'e-mail", account.account?.email),
                menu.copy('Copier le dossier de config', account.configDir),
              ])
            }
            title={account.account?.email ?? (account.signedIn ? '' : 'Non connecté')}
          >
            <ColorChooser
              color={color}
              onChange={(value) => void save(() => api.accountSetColor({ hostId: host.id, account: account.name, color: value }))}
            />
            <span className="grow">{account.name}</span>
            {!account.signedIn && <span className="warn-text small">!</span>}
            <AttentionCount hostId={host.id} account={account.name} />
            {account.runningSessions > 0 && <span className="count">{account.runningSessions}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** Folders to start a session in with one click. */
function Favorites({ hosts, onSelect }: { hosts: RemoteHost[]; onSelect: (selection: Selection) => void }) {
  const { favorites, launch, remove, rename } = useFavorites()
  const menu = useContextMenu()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (favorites.length === 0) return null

  async function start(id: string) {
    const favorite = favorites.find((f) => f.id === id)
    if (!favorite) return
    setBusy(id)
    setError(null)
    try {
      const result = await launch(favorite)
      onSelect({
        kind: 'account',
        hostId: favorite.hostId,
        account: favorite.account,
        open: result.attention ? { window: result.window, title: favorite.name } : undefined,
      })
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <div className="nav-section">Favoris</div>
      {favorites.map((favorite) => {
        const host = hosts.find((h) => h.id === favorite.hostId)
        return (
          <button
            key={favorite.id}
            type="button"
            className="nav-item sub favorite"
            disabled={busy !== null || !host}
            title={`Démarrer une session dans ${favorite.cwd}\n${host?.label ?? 'machine retirée'} · ${favorite.account}`}
            onClick={() => start(favorite.id)}
            onContextMenu={(event) =>
              menu.open(event, [
                { label: 'Démarrer une session', onClick: () => start(favorite.id), disabled: !host },
                {
                  label: 'Renommer…',
                  onClick: async () => {
                    const name = await askText('Nom du favori', favorite.name)
                    if (name?.trim()) void rename(favorite.id, name.trim())
                  },
                },
                menu.copy('Copier le dossier', favorite.cwd),
                'separator',
                { label: 'Retirer des favoris', onClick: () => void remove(favorite.id) },
              ])
            }
          >
            <Star size={13} aria-hidden className="favorite-star" />
            <span className="grow ellipsis">{busy === favorite.id ? 'Démarrage…' : favorite.name}</span>
          </button>
        )
      })}
      {error && <p className="error small pad-x">{error}</p>}
    </>
  )
}

/** How many sessions of the account wait for the user (done, or asking). */
function AttentionCount({ hostId, account }: { hostId: string; account: string }) {
  const n = useAttention(hostId, account)
  if (n === 0) return null
  return (
    <span className="count attention" title={`${n} session(s) t’attendent : Claude a fini ou pose une question`}>
      {n}
    </span>
  )
}

/** The app's terminals, and how many are open. */
function TerminalsNav({ active, onSelect }: { active: boolean; onSelect: (selection: Selection) => void }) {
  const { panes } = useTerminals()
  const count = Object.keys(panes).length
  return (
    <button type="button" className={active ? 'nav-item active' : 'nav-item'} onClick={() => onSelect({ kind: 'terminals' })}>
      <span className="grow">Terminaux</span>
      {count > 0 && <span className="count">{count}</span>}
    </button>
  )
}
