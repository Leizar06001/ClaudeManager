import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AppWindow, Archive, ArrowRightLeft, CircleStop, Eye, Globe, Pencil, Play, RotateCw, SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api, errorMessage, type LaunchResult, type RemoteHost, type RemoteSession, type Settings, type TransferRequest, tmuxAttach } from '../api'
import type { OpenWindow } from './AccountView'
import { markSeen } from '../activity'
import { ActivityBadge, useRowAttention } from './ActivityBadge'
import { useContextMenu } from './ContextMenu'
import { IconButton } from './IconButton'
import { FolderDialog } from './FolderDialog'
import { Badge, ErrorText, formatBytes, shortPath, timeAgo, useAction } from './ui'
import { useFavorites } from '../favorites'
import { useRefreshInterval, useSettings } from '../settings'
import { ask, askText } from '../dialogs'
import { hasTab, openInApp } from '../terminal/store'
import { hasTerminal, terminalButtonLabel, type TerminalWhere } from '../terminal/open'

export function sessionTitle(session: RemoteSession): string {
  return session.title ?? session.lastPrompt ?? session.id.slice(0, 8)
}

/**
 * What a click on a session does, from the settings: its window in the app,
 * or ssh. A window the server didn't open (started by hand) can only be
 * reached by ssh, so that's what it gets.
 */
/**
 * The window is in the server's tmux session: named by it, or by one of the app's views of it (`<session>-cmv…`,
 * which the server may name since they hold its windows too).
 */
export function ownTmux(window: { session: string } | null, serverTmux: string | undefined): boolean {
  return Boolean(window && serverTmux !== undefined && (window.session === serverTmux || window.session.startsWith(`${serverTmux}-cmv`)))
}

export function clickAction(
  session: RemoteSession,
  serverTmux: string | undefined,
  setting: Settings['sessionClick'],
  terminal: TerminalWhere = 'app',
): 'window' | 'ssh' | 'external' | null {
  if (setting === 'none' || !session.window) return null
  if (setting === 'external') return 'external'
  if (setting === 'ssh') return 'ssh'
  const own = ownTmux(session.window, serverTmux)
  // A window the app can't show: a terminal, where the terminal button opens it.
  return own ? 'window' : terminal === 'external' ? 'external' : 'ssh'
}

/** A row's help, from what its click does. */
export function clickTitle(click: ReturnType<typeof clickAction>): string | undefined {
  if (click === 'window') return 'Clic : afficher la fenêtre'
  if (click === 'ssh') return 'Clic : ouvrir un terminal'
  if (click === 'external') return 'Clic : ouvrir un terminal externe'
  return undefined
}

/** A click that should open the session: not on a button, not ending a text selection. */
export function isRowClick(event: React.MouseEvent): boolean {
  const target = event.target as Element
  return !target.closest('button, a, input, select, textarea') && !window.getSelection()?.toString()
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
  const refresh = useRefreshInterval()
  const sessions = useQuery({
    queryKey: ['sessions', host.id, account],
    queryFn: () => api.sessionsList(ids),
    refetchInterval: refresh,
  })
  const info = useQuery({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })
  const [creating, setCreating] = useState(false)
  const favorites = useFavorites()
  const [showStopped, setShowStopped] = useState(false)
  const action = useAction()
  const home = info.data?.home
  const serverTmux = info.data?.tmux?.session

  /** A launch that stopped at a question opens its window, so someone can answer it. */
  function afterLaunch(result: LaunchResult | undefined, title: string) {
    if (result?.attention) onOpenWindow({ window: result.window, title })
  }

  const list = sessions.data ?? []
  const running = list.filter((session) => session.running)
  useSeenOnLeave(host.id, running.map((session) => session.id))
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
            <button type="button" className="tone-restart" onClick={restartAll} disabled={action.busy !== null}>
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
      <table className="table rows">
        <tbody>
          {running.map((session) => (
            <SessionRow key={session.id} session={session} home={home} serverTmux={serverTmux} ids={ids} action={action} onOpenWindow={onOpenWindow} afterLaunch={afterLaunch} />
          ))}
          {showStopped &&
            stopped.map((session) => (
              <SessionRow key={session.id} session={session} home={home} serverTmux={serverTmux} ids={ids} action={action} onOpenWindow={onOpenWindow} afterLaunch={afterLaunch} />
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
              if (choice.favorite)
                void favorites.add({
                  name: choice.name ?? choice.folder.split('/').filter(Boolean).pop() ?? choice.folder,
                  hostId: host.id,
                  account,
                  cwd: choice.folder,
                  trustFolder: choice.trustFolder,
                })
              setCreating(false)
              afterLaunch(result, choice.name ?? 'Nouvelle session')
            }
          }}
        />
      )}
    </section>
  )
}

/** Restart, stop, resume and transfer a session: the same wherever it's listed. */
function useSessionManage(
  session: RemoteSession,
  ids: { hostId: string; account: string },
  action: ReturnType<typeof useAction>,
  afterLaunch: (result: LaunchResult | undefined, title: string) => void,
) {
  const title = sessionTitle(session)
  const s = { ...ids, sessionId: session.id }
  const restart = async () =>
    afterLaunch(await action.run('restart', () => api.sessionRestart({ ...s, trustFolder: false })), title)
  const resume = async () =>
    afterLaunch(await action.run('resume', () => api.sessionResume({ ...s, trustFolder: false })), title)
  const stop = () => action.run('stop', () => api.sessionStop(s))

  // To another account of the same machine (the server moves all its files, and keeps a backup of what it replaces).
  const queryClient = useQueryClient()
  const accounts = useQuery({ queryKey: ['accounts', ids.hostId], queryFn: () => api.accountsList(ids.hostId) })
  const others = (accounts.data ?? []).map((each) => each.name).filter((name) => name !== ids.account)
  async function transfer(to: string) {
    const plan = await action.run('transfer', () => api.sessionTransferPlan({ ...s, to }))
    if (!plan) return
    const request: TransferRequest = { to, stopFirst: false, replaceNewer: false, confirmRunning: false, memory: {} }
    if (plan.running.length > 0) {
      if (!(await ask(`« ${title} » tourne : l’arrêter, puis la transférer vers « ${to} » ?`, { ok: 'Arrêter et transférer' }))) return
      request.stopFirst = true
    } else if (!(await ask(`Transférer « ${title} » vers le compte « ${to} » ?`, { ok: 'Transférer' }))) return
    if (plan.destinationNewer) {
      if (!(await ask(`« ${to} » a une copie plus récente de cette session. La remplacer ? (Elle est gardée en sauvegarde.)`, { ok: 'Remplacer' })))
        return
      request.replaceNewer = true
    }
    const conflicts = plan.memory.filter((file) => file.action === 'conflict')
    if (conflicts.length > 0) {
      const ours = await ask(
        `${conflicts.length} fichier(s) de mémoire du projet diffèrent des deux côtés. Garder la version de « ${ids.account} » ? (Annuler : celle de « ${to} ».)`,
        { ok: `Celle de ${ids.account}` },
      )
      for (const file of conflicts) request.memory[file.path] = { take: ours ? 'source' : 'destination' }
    }
    const moved = await action.run('transfer', async () => {
      await api.sessionTransfer({ ...s, request })
      return true
    })
    if (moved) {
      await queryClient.invalidateQueries({ queryKey: ['sessions', ids.hostId] })
    }
  }
  return { restart, resume, stop, others, transfer }
}

/**
 * Restart, stop, rename and transfer, as icons: for a list other than the
 * account's (the dashboard). `onAttention`: the session asks something at
 * its start (a folder to trust): its window.
 */
export function SessionManageButtons({
  session,
  hostId,
  account,
  onAttention,
}: {
  session: RemoteSession
  hostId: string
  account: string
  onAttention: (window: OpenWindow) => void
}) {
  const ids = { hostId, account }
  const action = useAction()
  const menu = useContextMenu()
  const busy = action.busy !== null
  const { restart, stop, others, transfer } = useSessionManage(session, ids, action, (result, name) => {
    if (result?.attention) onAttention({ window: result.window, title: name })
  })
  async function rename() {
    const name = await askText('Nom de la session', session.title ?? '')
    if (name) await action.run('rename', () => api.sessionRename({ ...ids, sessionId: session.id, name }))
  }
  return (
    <>
      {session.running && !session.served && (
        <IconButton icon={RotateCw} tone="restart" label="Redémarrer (même conversation, dernière version de Claude Code)" disabled={busy} onClick={restart} />
      )}
      {session.running && <IconButton icon={CircleStop} tone="stop" label="Arrêter" disabled={busy} onClick={stop} />}
      <IconButton icon={Pencil} label="Renommer" disabled={busy} onClick={rename} />
      {others.length > 0 && (
        <span
          className="contents"
          onClick={(event) => menu.open(event, others.map((name) => ({ label: `Vers « ${name} »`, onClick: () => void transfer(name) })))}
        >
          <IconButton icon={ArrowRightLeft} label="Transférer vers un autre compte de la machine" disabled={busy} onClick={() => {}} />
        </span>
      )}
      {action.error && (
        <span className="error small" title={action.error}>
          {' '}
          ⚠
        </span>
      )}
    </>
  )
}

function SessionRow({
  session,
  home,
  serverTmux,
  ids,
  action,
  onOpenWindow,
  afterLaunch,
}: {
  session: RemoteSession
  home: string | undefined
  /** The tmux session the server opens its windows in: only those show in the app. */
  serverTmux: string | undefined
  ids: { hostId: string; account: string }
  action: ReturnType<typeof useAction>
  onOpenWindow: (window: OpenWindow) => void
  afterLaunch: (result: LaunchResult | undefined, title: string) => void
}) {
  const title = sessionTitle(session)
  const s = { ...ids, sessionId: session.id }
  const busy = action.busy !== null
  // Running in a tmux the server didn't open (started by hand): the server
  // won't show or type into it, only ssh can reach it.
  const ownWindow = ownTmux(session.window, serverTmux)
  const foreignWindow = session.window && serverTmux !== undefined && !ownWindow

  const menu = useContextMenu()
  const bridge = session.bridgeSessionId
  const favorites = useFavorites()
  const { settings } = useSettings()
  const onClick = clickAction(session, serverTmux, settings.sessionClick, settings.terminalOpen)

  const attention = useRowAttention(ids.hostId, session.id)
  // Opening a session is looking at it: its "a fini" goes.
  const seen = () => markSeen(ids.hostId, session.id)
  const openWeb = () => {
    seen()
    return bridge && api.openInClaude(bridge, false)
  }
  const openApp = () => {
    seen()
    return bridge && api.openInClaude(bridge, true)
  }
  const showWindow = () => {
    seen()
    return session.window && onOpenWindow({ window: session.window, title })
  }
  const from = { account: ids.account, sessionId: session.id }
  // `reuse`: to the app's tab already on it, when there's one.
  const ssh = (reuse: boolean) => {
    seen()
    if (session.window) openInApp(ids.hostId, title, tmuxAttach(session.window), from, reuse)
  }
  const external = () => {
    seen()
    return session.window && action.run('ssh', () => api.openTerminal(ids.hostId, tmuxAttach(session.window!)))
  }
  const { restart, resume, stop, others, transfer } = useSessionManage(session, ids, action, afterLaunch)
  function transferMenu(event: React.MouseEvent) {
    menu.open(
      event,
      others.map((name) => ({ label: `Vers « ${name} »`, onClick: () => void transfer(name) })),
    )
  }

  async function rename() {
    const name = await askText('Nom de la session', session.title ?? '')
    if (name) await action.run('rename', () => api.sessionRename({ ...s, name }))
  }

  async function archive() {
    if (await ask(`Archiver « ${title} » ? Elle pourra être restaurée depuis l'onglet Archives.`))
      await action.run('archive', () => api.sessionArchive(s))
  }

  function onContextMenu(event: React.MouseEvent) {
    menu.open(event, [
      menu.copySelection(),
      'separator',
      bridge ? { label: 'Ouvrir sur claude.ai', onClick: openWeb } : null,
      bridge ? { label: "Ouvrir dans l'app Claude", onClick: openApp } : null,
      ownWindow ? { label: 'Afficher la fenêtre', onClick: showWindow } : null,
      session.window ? { label: 'Ouvrir un terminal', onClick: () => ssh(true) } : null,
      hasTerminal(ids.hostId, session.window, from) ? { label: 'Ouvrir un nouveau terminal', onClick: () => ssh(false) } : null,
      session.window
        ? { label: 'Ouvrir un terminal externe', onClick: external }
        : null,
      'separator',
      session.running && !session.served ? { label: 'Redémarrer', onClick: restart, disabled: busy } : null,
      session.running ? { label: 'Arrêter', onClick: stop, disabled: busy } : null,
      !session.running ? { label: 'Reprendre', onClick: resume, disabled: busy } : null,
      { label: 'Renommer…', onClick: rename, disabled: busy },
      !session.running ? { label: 'Archiver…', onClick: archive, disabled: busy } : null,
      ...others.map((name) => ({ label: `Transférer vers « ${name} »…`, onClick: () => void transfer(name), disabled: busy })),
      'separator',
      session.cwd && !favorites.isFavorite(ids.hostId, ids.account, session.cwd)
        ? {
            label: 'Ajouter aux favoris',
            onClick: () =>
              void favorites.add({ name: title, hostId: ids.hostId, account: ids.account, cwd: session.cwd!, trustFolder: true }),
          }
        : null,
      'separator',
      menu.copy('Copier le dossier', session.cwd),
      menu.copy("Copier l'ID de session", session.id),
      bridge ? menu.copy('Copier le lien claude.ai', `https://claude.ai/code/${bridge}`) : null,
    ])
  }

  return (
    <tr
      onContextMenu={onContextMenu}
      className={[onClick ? 'clickable' : '', attention ?? ''].join(' ').trim() || undefined}
      onClick={(event) => {
        if (!isRowClick(event)) return
        if (onClick === 'window') showWindow()
        else if (onClick === 'ssh') ssh(true)
        else if (onClick === 'external') void external()
      }}
    >
      <td className="grow" title={clickTitle(onClick)}>
        <div className="title-line">
          <strong>{title}</strong>
          {session.running && <Badge tone="ok">en cours</Badge>}
          {session.running && <ActivityBadge hostId={ids.hostId} sessionId={session.id} waiting={session.waiting} />}
          {session.remoteControl && <Badge tone="info">Remote Control</Badge>}
          {session.remoteControlConnecting && <Badge>connexion…</Badge>}
          {session.waiting && <Badge tone="warn">attend une réponse</Badge>}
          {session.updatePending && (
            <Badge tone="warn">màj {session.installedVersion ?? ''} à redémarrer</Badge>
          )}
          {session.served && <Badge>servie par un serveur RC</Badge>}
          {session.running && !session.window && <Badge>lancée hors de tmux</Badge>}
          {foreignWindow && <Badge>lancée à la main (tmux « {session.window!.session} »)</Badge>}
        </div>
        <div className="small muted">
          {shortPath(session.cwd, home)} · {timeAgo(session.updatedAt)} · {formatBytes(session.sizeBytes)}
          {session.claudeVersion && ` · Claude Code ${session.claudeVersion}`}
        </div>
      </td>
      <td className="actions nowrap">
        {bridge && (
          <>
            <IconButton icon={Globe} tone="claude" label="Ouvrir sur claude.ai" onClick={openWeb} />
            <IconButton icon={AppWindow} tone="claude" label="Ouvrir dans l'app Claude" onClick={openApp} />
          </>
        )}
        {ownWindow && <IconButton icon={Eye} tone="window" label="Fenêtre : voir l'écran et taper dedans, ici" onClick={showWindow} />}
        {session.window && (
          <IconButton
            icon={SquareTerminal}
            tone="window"
            label={
              foreignWindow
                ? "SSH : lancée à la main, le serveur n'affiche pas sa fenêtre. Redémarre-la depuis l'app pour la voir ici."
                : terminalButtonLabel(settings.terminalOpen)
            }
            onClick={() => (settings.terminalOpen === 'external' ? void external() : ssh(settings.terminalReuse))}
          />
        )}
        {session.running ? (
          <>
            {!session.served && (
              <IconButton icon={RotateCw} tone="restart" label="Redémarrer (même conversation, dernière version de Claude Code)" disabled={busy} onClick={restart} />
            )}
            <IconButton icon={CircleStop} tone="stop" label="Arrêter" disabled={busy} onClick={stop} />
          </>
        ) : (
          <>
            <IconButton icon={Play} tone="go" label="Reprendre" disabled={busy} onClick={resume} />
            <IconButton icon={Archive} label="Archiver" disabled={busy} onClick={archive} />
          </>
        )}
        <IconButton icon={Pencil} label="Renommer" disabled={busy} onClick={rename} />
        {others.length > 0 && (
          // The menu opens where the click was: the button itself takes no event.
          <span className="contents" onClick={transferMenu}>
            <IconButton icon={ArrowRightLeft} label="Transférer vers un autre compte de la machine" disabled={busy} onClick={() => {}} />
          </span>
        )}
      </td>
    </tr>
  )
}

/**
 * Sessions shown for a while (2 s, the app in front) count as looked at when
 * the list goes away: their "a fini" is read.
 */
export function useSeenOnLeave(hostId: string, sessionIds: string[]) {
  const ids = useRef(sessionIds)
  ids.current = sessionIds
  useEffect(() => {
    const since = Date.now()
    return () => {
      // A session with a tab open is seen when that tab is.
      if (Date.now() - since >= 2_000 && document.hasFocus()) markSeen(hostId, ids.current.filter((id) => !hasTab(hostId, id)))
    }
  }, [hostId])
}
