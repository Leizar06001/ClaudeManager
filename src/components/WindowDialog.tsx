import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { markSeen, openWindows } from '../activity'
import { api, errorMessage, type RemoteHost, type TmuxWindow, type WindowKey } from '../api'
import { useContextMenu } from './ContextMenu'
import { TerminalView } from './TerminalView'
import { ErrorText, Modal, useAction } from './ui'
import { useSettings } from '../settings'
import { openWindowTerminal } from '../terminal/open'

/** Scrollback that comes with each look, and with "more". */
const HISTORY = 200
const MORE_HISTORY = 5000

/** Hosts whose server has no colored screen (upstream's, or older than -cm.2). */
const plainHosts = new Set<string>()

interface Shown {
  text: string
  colored: boolean
  width: number
  height: number
  history: number
  sessionId: string | null
  remoteControl: boolean
}

/** The screen with its colors when the host's server gives them, else plain. */
async function look(hostId: string, account: string, windowId: string, history: number): Promise<Shown> {
  if (!plainHosts.has(hostId)) {
    try {
      return { ...(await api.windowScreenColored({ hostId, account, windowId, history })), colored: true }
    } catch (error) {
      // No such route: a server without Claude Manager's additions (a
      // missing account is `not_found` too, but says so).
      const { code, message } = error as { code?: string; message?: string }
      if (code !== 'not_found' || !/no such route/i.test(message ?? '')) throw error
      plainHosts.add(hostId)
    }
  }
  return { ...(await api.windowScreen({ hostId, account, windowId })), colored: false, history: 0 }
}

const KEYS: [string, string][] = [
  ['Entrée', 'Enter'],
  ['↑', 'Up'],
  ['↓', 'Down'],
  ['Échap', 'Escape'],
  ['Tab', 'Tab'],
  ['Ctrl+C', 'C-c'],
]

/** A tmux window on the host, live: what it shows, and keys to type into it. */
export function WindowDialog({
  host,
  account,
  window,
  title,
  onClose,
}: {
  host: RemoteHost
  account: string
  window: TmuxWindow
  title: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  // Scrolled up in the scrollback: the screen waits, so what's read stays put.
  const [away, setAway] = useState(false)
  const [history, setHistory] = useState(HISTORY)
  const [follow, setFollow] = useState(0)
  const key = ['screen', host.id, account, window.windowId, history]
  const screen = useQuery({
    queryKey: key,
    queryFn: () => look(host.id, account, window.windowId, history),
    refetchInterval: away ? false : 1_500,
    placeholderData: (previous) => previous,
  })
  function backToBottom() {
    setHistory(HISTORY)
    setFollow((n) => n + 1)
  }
  // Shown here: no notification for it, and what it did is seen.
  useEffect(() => {
    const key = `${host.id}/${window.windowId}`
    openWindows.add(key)
    return () => {
      openWindows.delete(key)
    }
  }, [host.id, window.windowId])
  const sessionId = screen.data?.sessionId
  useEffect(() => {
    if (sessionId) markSeen(host.id, sessionId)
  }, [host.id, sessionId, screen.dataUpdatedAt])
  const [text, setText] = useState('')
  const action = useAction()
  const menu = useContextMenu()

  async function send(keys: WindowKey[]) {
    const after = await action.run('keys', () =>
      api.windowKeys({ hostId: host.id, account, windowId: window.windowId, keys }),
    )
    if (!after) return
    // Typing: back to what's live.
    backToBottom()
    if (screen.data?.colored) void queryClient.invalidateQueries({ queryKey: ['screen', host.id, account, window.windowId] })
    else queryClient.setQueryData<Shown>(key, { ...after, colored: false, history: 0 })
  }

  /** Types the text, lines separated by Enter (the last one isn't sent). */
  async function paste(pasted: string) {
    const keys: WindowKey[] = []
    pasted
      .replace(/\r/g, '')
      .split('\n')
      .forEach((line, index) => {
        if (index > 0) keys.push({ key: 'Enter' })
        if (line) keys.push({ text: line })
      })
    while (keys.length && 'key' in keys[keys.length - 1]) keys.pop()
    if (keys.length) await send(keys)
  }

  // Where the terminal button opens it (Settings).
  const { settings } = useSettings()
  async function terminal() {
    const opened = await action.run('ssh', async () => {
      await openWindowTerminal(settings.terminalOpen, host.id, `${host.label} · ${title}`, window, { account, sessionId }, settings.terminalReuse)
      return true
    })
    // Kept open on a failure, so its message shows.
    if (opened) onClose()
  }

  return (
    <Modal title={title} onClose={onClose} size="terminal">
      <div className="row small muted">
        <span>
          {host.label} · fenêtre {window.windowId}
        </span>
        {screen.data?.remoteControl && <span className="ok-text">Remote Control connecté</span>}
        {screen.data && !screen.data.colored && (
          <span title="Le serveur de cette machine ne donne pas les couleurs : relance sa commande d'installation (Paramètres) pour le mettre à jour.">
            couleurs devinées
          </span>
        )}
        {away && (
          <>
            <span className="warn-text">Historique : l’écran est en pause</span>
            {screen.data?.colored && history < MORE_HISTORY && (screen.data.history ?? 0) >= history && (
              <button type="button" className="link" onClick={() => setHistory(MORE_HISTORY)}>
                plus d’historique
              </button>
            )}
            <button type="button" className="link" onClick={backToBottom}>
              revenir en bas
            </button>
          </>
        )}
        <span className="grow" />
        <button type="button" className="link" onClick={() => void terminal()}>
          {settings.terminalOpen === 'external' ? 'Ouvrir un terminal externe' : 'Ouvrir un terminal'}
        </button>
      </div>
      {screen.isError && (
        <p className="error">
          {(screen.error as { code?: string }).code === 'window_gone'
            ? "Cette fenêtre n'existe plus, ou n'a pas été ouverte par le serveur (session lancée à la main dans ton propre tmux). Le serveur n'affiche que ses propres fenêtres : redémarre la session depuis l'app pour la voir ici."
            : errorMessage(screen.error)}
        </p>
      )}
      <TerminalView
        text={screen.data?.text ?? '…'}
        colored={screen.data?.colored}
        columns={screen.data?.width ?? 80}
        rows={screen.data?.height ?? 24}
        history={screen.data?.history}
        follow={follow}
        onAway={setAway}
        onContextMenu={(event) =>
          menu.open(event, [
            menu.copySelection(),
            {
              label: 'Coller dans le terminal',
              onClick: async () => paste(await menu.readClipboard()),
            },
            'separator',
            { label: 'Entrée', onClick: () => send([{ key: 'Enter' }]) },
            { label: 'Ctrl+C', onClick: () => send([{ key: 'C-c' }]) },
            'separator',
            { label: 'Ouvrir en SSH', onClick: terminal },
          ])
        }
      />
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!text) return
          void send([{ text }, { key: 'Enter' }])
          setText('')
        }}
      >
        <input
          className="grow"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Texte à taper (Entrée l'envoie)"
          spellCheck={false}
          autoFocus
        />
        {KEYS.map(([label, name]) => (
          <button key={name} type="button" onClick={() => send([{ key: name }])}>
            {label}
          </button>
        ))}
      </form>
      <ErrorText error={action.error} />
    </Modal>
  )
}
