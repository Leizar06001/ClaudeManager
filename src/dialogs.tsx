import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { Modal } from './components/ui'

/**
 * The app's own confirm, prompt and alert, in its look, instead of the
 * webview's ("tauri.localhost says…"). Each returns a promise; one
 * <DialogHost /> shows them, one at a time.
 */

type Ask = { id: number; message: string } & (
  | { kind: 'confirm'; ok: string; danger: boolean; resolve: (yes: boolean) => void }
  | { kind: 'prompt'; value: string; placeholder: string; resolve: (text: string | null) => void }
  | { kind: 'alert'; resolve: () => void }
)
type Asked = Ask extends infer A ? (A extends Ask ? Omit<A, 'id'> : never) : never

let next = 0

let queue: Ask[] = []
const listeners = new Set<() => void>()

function changed() {
  for (const listener of listeners) listener()
}

function push(ask: Asked) {
  queue = [...queue, { ...ask, id: next++ } as Ask]
  changed()
}

function done() {
  queue = queue.slice(1)
  changed()
}

/** Words that mean the action can't be undone: its button says so in red. */
const DANGER = /^(Supprimer|Retirer|Révoquer|Arrêter|Couper|Déconnecter|Désinstaller)/

/** Yes or no. `ok`: the button that says yes. */
export function ask(message: string, options: { ok?: string; danger?: boolean } = {}): Promise<boolean> {
  // "Supprimer … ?" → a « Supprimer » button.
  const verb = DANGER.exec(message)?.[1]
  return new Promise((resolve) =>
    push({ kind: 'confirm', message, ok: options.ok ?? verb ?? 'Confirmer', danger: options.danger ?? Boolean(verb), resolve }),
  )
}

/** A line of text, or null when cancelled. */
export function askText(message: string, value = '', placeholder = ''): Promise<string | null> {
  return new Promise((resolve) => push({ kind: 'prompt', message, value, placeholder, resolve }))
}

/** Something to read, then OK. */
export function tell(message: string): Promise<void> {
  return new Promise((resolve) => push({ kind: 'alert', message, resolve }))
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function DialogHost() {
  const current = useSyncExternalStore(subscribe, () => queue[0])
  if (!current) return null
  return <Dialog key={current.id} ask={current} />
}

function Dialog({ ask }: { ask: Ask }) {
  const [text, setText] = useState(ask.kind === 'prompt' ? ask.value : '')
  const okRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (ask.kind === 'prompt') inputRef.current?.select()
    else okRef.current?.focus()
  }, [ask])

  function answer(yes: boolean) {
    if (ask.kind === 'confirm') ask.resolve(yes)
    else if (ask.kind === 'prompt') ask.resolve(yes ? text : null)
    else ask.resolve()
    done()
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        answer(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const title = ask.kind === 'prompt' ? ask.message : ask.kind === 'alert' ? 'Claude Manager' : 'Confirmer'
  return (
    <Modal title={title} onClose={() => answer(false)}>
      <form
        className="dialog-body"
        onSubmit={(event) => {
          event.preventDefault()
          answer(true)
        }}
      >
        {ask.kind === 'prompt' ? (
          <input
            ref={inputRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={ask.placeholder}
            aria-label={ask.message}
            spellCheck={false}
          />
        ) : (
          <p className="dialog-message">{ask.message}</p>
        )}
        <div className="actions">
          {ask.kind !== 'alert' && (
            <button type="button" className="ghost" onClick={() => answer(false)}>
              Annuler
            </button>
          )}
          <button ref={okRef} type="submit" className={ask.kind === 'confirm' && ask.danger ? 'danger' : 'primary'}>
            {ask.kind === 'confirm' ? ask.ok : 'OK'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
