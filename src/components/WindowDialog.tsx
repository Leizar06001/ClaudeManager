import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost, type TmuxWindow, type WindowKey, tmuxAttach } from '../api'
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

  async function send(keys: WindowKey[]) {
    const after = await action.run('keys', () =>
      api.windowKeys({ hostId: host.id, account, windowId: window.windowId, keys }),
    )
    if (after) queryClient.setQueryData(key, after)
  }

  async function terminal() {
    await action.run('terminal', () => api.openTerminal(host.id, tmuxAttach(window)))
  }

  return (
    <Modal title={title} onClose={onClose} wide>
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
      {screen.isError && <p className="error">{errorMessage(screen.error)}</p>}
      <pre className="terminal">{screen.data?.text ?? '…'}</pre>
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
