import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost, type TmuxWindow, type WindowKey, tmuxAttach } from '../api'
import { useContextMenu } from './ContextMenu'
import { TerminalView } from './TerminalView'
import { ErrorText, Modal, useAction } from './ui'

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
  const key = ['screen', host.id, account, window.windowId]
  const screen = useQuery({
    queryKey: key,
    queryFn: () => api.windowScreen({ hostId: host.id, account, windowId: window.windowId }),
    refetchInterval: 1_500,
  })
  const [text, setText] = useState('')
  const action = useAction()
  const menu = useContextMenu()

  async function send(keys: WindowKey[]) {
    const after = await action.run('keys', () =>
      api.windowKeys({ hostId: host.id, account, windowId: window.windowId, keys }),
    )
    if (after) queryClient.setQueryData(key, after)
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

  async function terminal() {
    await action.run('terminal', () => api.openTerminal(host.id, tmuxAttach(window)))
  }

  return (
    <Modal title={title} onClose={onClose} size="terminal">
      <div className="row small muted">
        <span>
          {host.label} · fenêtre {window.windowId}
        </span>
        {screen.data?.remoteControl && <span className="ok-text">Remote Control connecté</span>}
        <span className="grow" />
        <button type="button" className="link" onClick={terminal}>
          Ouvrir en SSH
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
        columns={screen.data?.width ?? 80}
        rows={screen.data?.height ?? 24}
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
