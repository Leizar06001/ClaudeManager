import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'

import { errorMessage } from '../api'

export function Modal({
  title,
  onClose,
  children,
  wide,
  size,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  /** `terminal`: nearly the whole window, for a tmux screen. */
  size?: 'terminal'
}) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={size === 'terminal' ? 'modal terminal-modal' : wide ? 'modal wide' : 'modal'} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="Fermer">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function ErrorText({ error }: { error: string | null | undefined }) {
  return error ? <p className="error">{error}</p> : null
}

/**
 * Runs one action at a time, keeps its error, and refreshes every query
 * once it's done.
 */
export function useAction() {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function run<T>(label: string, action: () => Promise<T>): Promise<T | undefined> {
    setBusy(label)
    setError(null)
    try {
      const result = await action()
      await queryClient.invalidateQueries()
      return result
    } catch (caught) {
      setError(errorMessage(caught))
      return undefined
    } finally {
      setBusy(null)
    }
  }

  return { busy, error, setError, run }
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return ''
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000
  if (Number.isNaN(seconds)) return ''
  if (seconds < 60) return "à l'instant"
  if (seconds < 3600) return `il y a ${Math.floor(seconds / 60)} min`
  if (seconds < 86_400) return `il y a ${Math.floor(seconds / 3600)} h`
  return `il y a ${Math.floor(seconds / 86_400)} j`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} Ko`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} Mo`
  return `${(bytes / 1024 ** 3).toFixed(1)} Go`
}

/** `/home/me/projets/x` → `~/projets/x`. */
export function shortPath(path: string | null | undefined, home: string | undefined): string {
  if (!path) return ''
  if (home && (path === home || path.startsWith(`${home}/`))) return `~${path.slice(home.length)}`
  return path
}

export function Badge({ tone, children }: { tone?: 'ok' | 'warn' | 'muted' | 'info' | 'done'; children: ReactNode }) {
  return <span className={`badge ${tone ?? 'muted'}`}>{children}</span>
}
