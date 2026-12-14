import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, errorMessage, type RemoteHost, type TmuxWindow } from '../api'
import { ArchivesPanel } from './ArchivesPanel'
import { LoginDialog } from './LoginDialog'
import { ModelPicker } from './ModelPicker'
import { RcServersPanel } from './RcServersPanel'
import { SessionsPanel } from './SessionsPanel'
import { Badge, ErrorText, timeAgo, useAction } from './ui'
import { WindowDialog } from './WindowDialog'
import { useRefreshInterval } from '../settings'
import { ask, askText } from '../dialogs'
import { ColorChooser } from './ColorChooser'
import { useClaudeWeb } from '../claudeWeb'

export interface OpenWindow {
  window: TmuxWindow
  title: string
}

type Tab = 'sessions' | 'servers' | 'archives'

export function AccountView({
  host,
  account: name,
  open,
  onGone,
}: {
  host: RemoteHost
  account: string
  /** A window to show on arrival (a session just started that asks something). */
  open?: OpenWindow
  onGone: (renamedTo?: string) => void
}) {
  const accountsRefresh = useRefreshInterval(3)
  const accounts = useQuery({
    queryKey: ['accounts', host.id],
    queryFn: () => api.accountsList(host.id),
    refetchInterval: accountsRefresh,
  })
  const account = accounts.data?.find((candidate) => candidate.name === name)
  const [tab, setTab] = useState<Tab>('sessions')
  const [login, setLogin] = useState<null | { switching: boolean }>(null)
  const [openWindow, setOpenWindow] = useState<OpenWindow | null>(open ?? null)
  useEffect(() => {
    if (open) setOpenWindow(open)
  }, [open])
  const action = useAction()
  const ids = { hostId: host.id, account: name }
  const claudeWeb = useClaudeWeb()

  /** claude.ai/code in a tab, signed in as this account: made the first time. */
  function openClaudeWeb() {
    const email = account?.account?.email ?? null
    const known = claudeWeb.forEmail(email)
    if (known) claudeWeb.open(known)
    else void action.run('claudeWeb', () => claudeWeb.add(email ?? name, email, host.profiles[name]?.color ?? null))
  }

  async function logout(switching: boolean) {
    const running = account?.runningSessions ?? 0
    const question = switching
      ? `Changer le compte Claude de « ${name} » ? ${running} session(s) en cours vont s'arrêter puis reprendre sous le nouveau compte.`
      : `Déconnecter « ${name} » ? ${running} session(s) en cours vont s'arrêter.`
    if (!await ask(question)) return
    const done = await action.run('logout', () =>
      api.accountLogout({ ...ids, stopRunning: true, resumeAfterSignIn: switching }),
    )
    if (done && switching) setLogin({ switching: true })
  }

  async function rename() {
    const newName = await askText('Nouveau nom du compte', name)
    if (!newName || newName === name) return
    const stopRunning =
      (account?.runningSessions ?? 0) === 0 ||
      await ask('Des sessions tournent dans ce compte : les arrêter pour le renommer ?')
    if (!stopRunning) return
    const renamed = await action.run('rename', () => api.accountRename({ ...ids, newName, stopRunning: true }))
    if (renamed) onGone(renamed.name)
  }

  async function remove() {
    if (!await ask(`Supprimer le compte « ${name} » de ${host.label} ? Son dossier part dans la corbeille du serveur.`))
      return
    const done = await action.run('delete', () => api.accountDelete(ids))
    if (done) onGone()
  }

  const color = host.profiles[name]?.color ?? '#94a3b8'

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>
            <ColorChooser color={color} big onChange={(value) => action.run('color', () => api.accountSetColor({ ...ids, color: value }))} />{' '}
            {name}{' '}
            <span className="muted light">sur {host.label}</span>
          </h1>
          {accounts.isError && <p className="error">{errorMessage(accounts.error)}</p>}
          {account && (
            <p className="muted">
              {account.signedIn ? (
                <>
                  {account.account?.email ?? 'Connecté'}
                  {account.account?.plan && ` · ${account.account.plan}`}
                  {account.account?.organization && ` · ${account.account.organization}`}
                  {account.signedInUntil && ` · connexion valable jusqu'au ${new Date(account.signedInUntil).toLocaleDateString()}`}
                </>
              ) : (
                <Badge tone="warn">Non connecté</Badge>
              )}
              {account.pendingResume > 0 && (
                <>
                  {' '}
                  <Badge tone="info">{account.pendingResume} session(s) reprendront à la connexion</Badge>
                </>
              )}
            </p>
          )}
          {account && <ModelPicker host={host} account={name} />}
        </div>
        <div className="actions">
          {account && !account.signedIn && (
            <button type="button" className="primary" onClick={() => setLogin({ switching: false })}>
              Connecter
            </button>
          )}
          {account?.signedIn && (
            <>
              <button
                type="button"
                title="claude.ai/code dans un onglet de l'app, connecté à ce compte : toutes ses sessions Remote Control, sur toutes les machines. La première fois, connecte-toi avec le même compte."
                onClick={openClaudeWeb}
              >
                claude.ai
              </button>
              <button type="button" onClick={() => logout(true)}>
                Changer de compte…
              </button>
              <button type="button" onClick={() => logout(false)}>
                Déconnecter
              </button>
            </>
          )}
          {/* « default » est ~/.claude : le serveur ne le renomme ni ne le supprime. */}
          {account && !account.linked && !account.isDefault && (
            <>
              <button type="button" onClick={rename}>
                Renommer
              </button>
              <button type="button" className="danger" onClick={remove}>
                Supprimer
              </button>
            </>
          )}
        </div>
      </header>
      <ErrorText error={action.error} />
      {accounts.dataUpdatedAt > 0 && <p className="small muted">Mis à jour {timeAgo(new Date(accounts.dataUpdatedAt).toISOString())}</p>}

      <div className="tabs">
        {(
          [
            ['sessions', 'Sessions'],
            ['servers', 'Serveurs Remote Control'],
            ['archives', 'Archives'],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button key={id} type="button" className={tab === id ? 'tab active' : 'tab'} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'sessions' && <SessionsPanel host={host} account={name} onOpenWindow={setOpenWindow} />}
      {tab === 'servers' && <RcServersPanel host={host} account={name} onOpenWindow={setOpenWindow} />}
      {tab === 'archives' && <ArchivesPanel host={host} account={name} />}

      {login && (
        <LoginDialog host={host} account={name} switching={login.switching} onClose={() => setLogin(null)} />
      )}
      {openWindow && (
        <WindowDialog
          host={host}
          account={name}
          window={openWindow.window}
          title={openWindow.title}
          onClose={() => setOpenWindow(null)}
        />
      )}
    </div>
  )
}
