import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AppWindow, ChartColumn, Globe, KeyRound, LayoutDashboard, Monitor, PanelLeftClose, PanelLeftOpen, Settings, SquareTerminal, Star, Waypoints } from 'lucide-react'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost } from '../api'
import type { Selection } from '../App'
import { useContextMenu } from './ContextMenu'
import { MOD } from './CommandPalette'
import { UpdateBanner } from './UpdateBanner'
import { useRefreshInterval } from '../settings'
import { useAttention } from '../activity'
import { useFavorites } from '../favorites'
import { useClaudeWeb } from '../claudeWeb'
import { ask, askText, tell } from '../dialogs'
import { HostBadges } from './HostBadges'
import { openFiles, openInApp, useTerminals } from '../terminal/store'
import { ColorChooser } from './ColorChooser'
import { HostIcon, IconChooser, useSaveHost } from './HostIcon'

/** How the app reaches the machine, for the icon beside its name. */
function connection(host: RemoteHost): { icon: typeof Globe; title: string } {
  if (host.local) return { icon: Monitor, title: 'Ce PC, sans SSH' }
  if (host.wslDistro) return { icon: Monitor, title: `Ce PC : la distribution WSL ${host.wslDistro}` }
  if (host.tunnelPort !== null) return { icon: KeyRound, title: 'Par un tunnel SSH' }
  const address = (host.lastGoodAddress ?? host.addresses[0] ?? '').split(':')[0]
  const [a, b] = address.split('.').map(Number)
  if (address.endsWith('.ts.net') || (a === 100 && b >= 64 && b <= 127)) return { icon: Waypoints, title: `Par Tailscale (${address})` }
  return { icon: Globe, title: `En direct (${address})` }
}

export function Sidebar({
  hosts,
  selection,
  onSelect,
  onPair,
  collapsed,
  onCollapse,
}: {
  hosts: RemoteHost[]
  selection: Selection
  onSelect: (selection: Selection) => void
  onPair: () => void
  /** Icons and color squares only (not editable there). */
  collapsed: boolean
  onCollapse: (collapsed: boolean) => void
}) {
  return (
    <nav className={collapsed ? 'sidebar collapsed' : 'sidebar'}>
      <div className="brand">
        <span className="label">Claude Manager</span>
        <button
          type="button"
          className="ghost icon collapse-button"
          title={collapsed ? 'Déplier la barre' : 'Réduire la barre'}
          aria-label={collapsed ? 'Déplier la barre' : 'Réduire la barre'}
          onClick={() => onCollapse(!collapsed)}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </div>
      <button
        type="button"
        className={selection.kind === 'overview' ? 'nav-item active' : 'nav-item'}
        title={collapsed ? 'Tableau de bord' : undefined}
        onClick={() => onSelect({ kind: 'overview' })}
      >
        <LayoutDashboard size={15} aria-hidden className="nav-icon" />
        <span className="label">Tableau de bord</span>
      </button>
      <button
        type="button"
        className={selection.kind === 'usage' ? 'nav-item active' : 'nav-item'}
        title={collapsed ? 'Usage' : undefined}
        onClick={() => onSelect({ kind: 'usage' })}
      >
        <ChartColumn size={15} aria-hidden className="nav-icon" />
        <span className="label">Usage</span>
      </button>
      <TerminalsNav active={selection.kind === 'terminals'} collapsed={collapsed} onSelect={onSelect} />
      <Favorites hosts={hosts} collapsed={collapsed} onSelect={onSelect} />
      <div className="nav-section">
        <span className="label">Machines</span>
      </div>
      {hosts.map((host) => (
        <HostEntry key={host.id} host={host} selection={selection} collapsed={collapsed} onSelect={onSelect} />
      ))}
      {hosts.length === 0 && !collapsed && <p className="muted small pad-x">Aucune machine appairée.</p>}
      <ClaudeWebNav collapsed={collapsed} />
      <div className="sidebar-foot">
        <button type="button" className="pair-button" title={collapsed ? 'Appairer une machine' : undefined} onClick={onPair}>
          +<span className="label"> Appairer une machine</span>
        </button>
        <button
          type="button"
          className={selection.kind === 'settings' ? 'nav-item active settings-link' : 'nav-item settings-link'}
          title={collapsed ? 'Paramètres' : undefined}
          onClick={() => onSelect({ kind: 'settings' })}
        >
          <Settings size={15} aria-hidden className="nav-icon" />
          <span className="label">Paramètres</span>
        </button>
        {!collapsed && (
          <>
            <div className="small muted pad-x">
              <kbd>{MOD}</kbd> <kbd>K</kbd> pour aller n’importe où
            </div>
            <UpdateBanner />
          </>
        )}
      </div>
    </nav>
  )
}

function HostEntry({
  host,
  selection,
  collapsed,
  onSelect,
}: {
  host: RemoteHost
  selection: Selection
  collapsed: boolean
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
      { label: host.wslDistro || host.local ? 'Terminal' : 'Terminal SSH', onClick: () => openInApp(host.id, host.label) },
      { label: 'Terminal externe', onClick: () => void change(() => api.openShell(host.id)) },
      { label: 'Fichiers', onClick: () => openFiles(host.id, host.label) },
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
        title={collapsed ? `${host.label}${accounts.isError ? ' : injoignable' : ''}` : accounts.isError ? 'Injoignable' : host.hostname}
      >
        <span className={`dot ${status}`} />
        {collapsed ? <HostIcon host={host} /> : <IconChooser host={host} />}
        <span className="grow label">{host.label}</span>
        {!collapsed && <Connection host={host} />}
        {!collapsed && <HostBadges host={host} onSelect={onSelect} first />}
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
            title={
              collapsed
                ? `${account.name} · ${host.label}${account.account?.email ? `\n${account.account.email}` : ''}`
                : (account.account?.email ?? (account.signedIn ? '' : 'Non connecté'))
            }
          >
            {collapsed ? (
              <span className="swatch" style={{ background: color }} />
            ) : (
              <ColorChooser
                color={color}
                onChange={(value) => void save(() => api.accountSetColor({ hostId: host.id, account: account.name, color: value }))}
              />
            )}
            <span className="grow label">{account.name}</span>
            {!account.signedIn && <span className="warn-text small label">!</span>}
            <AttentionCount hostId={host.id} account={account.name} />
            {account.runningSessions > 0 && <span className="count">{account.runningSessions}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** The icon of how the app reaches the machine. */
function Connection({ host }: { host: RemoteHost }) {
  const { icon: Icon, title } = connection(host)
  return (
    <span className="connection" title={title} aria-label={title}>
      <Icon size={12} aria-hidden />
    </span>
  )
}

/** Folders to start a session in with one click. */
function Favorites({
  hosts,
  collapsed,
  onSelect,
}: {
  hosts: RemoteHost[]
  collapsed: boolean
  onSelect: (selection: Selection) => void
}) {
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
      <div className="nav-section">
        <span className="label">Favoris</span>
      </div>
      {favorites.map((favorite) => {
        const host = hosts.find((h) => h.id === favorite.hostId)
        return (
          <button
            key={favorite.id}
            type="button"
            className="nav-item sub favorite"
            disabled={busy !== null || !host}
            title={`${collapsed ? `${favorite.name}\n` : ''}Démarrer une session dans ${favorite.cwd}\n${host?.label ?? 'machine retirée'} · ${favorite.account}`}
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
            <span className="grow ellipsis label">{busy === favorite.id ? 'Démarrage…' : favorite.name}</span>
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
function TerminalsNav({
  active,
  collapsed,
  onSelect,
}: {
  active: boolean
  collapsed: boolean
  onSelect: (selection: Selection) => void
}) {
  const { panes } = useTerminals()
  const count = Object.values(panes).filter((info) => !info.note && !info.files && !info.web).length
  return (
    <button
      type="button"
      className={active ? 'nav-item active' : 'nav-item'}
      title={collapsed ? 'Terminaux' : undefined}
      onClick={() => onSelect({ kind: 'terminals' })}
    >
      <SquareTerminal size={15} aria-hidden className="nav-icon" />
      <span className="grow label">Terminaux</span>
      {count > 0 && <span className="count">{count}</span>}
    </button>
  )
}

/** claude.ai/code in tabs, one per Claude account, each with its own sign-in. */
function ClaudeWebNav({ collapsed }: { collapsed: boolean }) {
  const { windows, open, add, rename, setColor, remove } = useClaudeWeb()
  const menu = useContextMenu()

  async function run(work: () => Promise<unknown>) {
    try {
      await work()
    } catch (caught) {
      void tell(errorMessage(caught))
    }
  }

  async function create() {
    const name = await askText(
      'Nom (par exemple le compte Claude) : claude.ai s’ouvre dans un onglet avec sa propre connexion, et montre les sessions Remote Control de ce compte.',
      '',
    )
    if (name?.trim()) void run(() => add(name.trim()))
  }

  return (
    <>
      <div className="nav-section claude-web-head">
        <span className="label grow">claude.ai</span>
        {!collapsed && (
          <button type="button" className="ghost icon small" title="claude.ai pour un autre compte" aria-label="claude.ai pour un autre compte" onClick={create}>
            +
          </button>
        )}
      </div>
      {windows.map((w) => (
        <button
          key={w.id}
          type="button"
          className="nav-item sub"
          title={`${collapsed ? `${w.name}\n` : ''}Les sessions Remote Control de ce compte, sur claude.ai${w.email ? `\n${w.email}` : ''}`}
          onClick={() => open(w)}
          onContextMenu={(event) =>
            menu.open(event, [
              { label: 'Ouvrir', onClick: () => open(w) },
              {
                label: 'Renommer…',
                onClick: async () => {
                  const name = await askText('Nom de l’onglet claude.ai', w.name)
                  if (name?.trim()) void run(() => rename(w.id, name.trim()))
                },
              },
              menu.copy("Copier l'e-mail", w.email),
              'separator',
              {
                label: 'Supprimer…',
                danger: true,
                onClick: async () => {
                  if (!await ask(`Retirer claude.ai « ${w.name} » ? Sa connexion est effacée de ce PC (le compte et ses sessions ne changent pas).`)) return
                  void run(() => remove(w.id))
                },
              },
            ])
          }
        >
          {collapsed ? (
            <AppWindow size={13} aria-hidden className="nav-icon" style={w.color ? { color: w.color } : undefined} />
          ) : (
            <ColorChooser color={w.color ?? '#94a3b8'} onChange={(value) => void run(() => setColor(w.id, value))} />
          )}
          <span className="grow ellipsis label">{w.name}</span>
        </button>
      ))}
      {windows.length === 0 && !collapsed && (
        <button type="button" className="nav-item sub muted" onClick={create}>
          <span className="label small">+ Ouvrir claude.ai pour un compte</span>
        </button>
      )}
    </>
  )
}
