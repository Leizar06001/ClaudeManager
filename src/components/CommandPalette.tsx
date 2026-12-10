import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'

import { api, errorMessage, type RemoteAccount, type RemoteHost, type RemoteSession, tmuxAttach } from '../api'
import type { Selection } from '../App'
import { useFavorites } from '../favorites'
import { useSettings } from '../settings'
import { clickAction, sessionTitle } from './SessionsPanel'
import { openInApp } from '../terminal/store'

interface Item {
  id: string
  kind: string
  label: string
  detail?: string
  run: () => unknown
}

/** Lowercase, without accents, for matching. */
const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

/** On a Mac, ⌘; elsewhere, Ctrl. */
export const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

/** Ctrl/⌘+K: go anywhere, open a session, start a favorite, by typing. */
export function CommandPalette({
  hosts,
  onSelect,
  onPair,
  onClose,
}: {
  hosts: RemoteHost[]
  onSelect: (selection: Selection) => void
  onPair: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { settings } = useSettings()
  const favorites = useFavorites()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const items = useMemo(() => {
    const go = (selection: Selection) => () => onSelect(selection)
    const all: Item[] = [
      { id: 'p:overview', kind: 'Page', label: 'Tableau de bord', run: go({ kind: 'overview' }) },
      { id: 'p:usage', kind: 'Page', label: 'Usage', run: go({ kind: 'usage' }) },
      { id: 'p:settings', kind: 'Page', label: 'Paramètres', run: go({ kind: 'settings' }) },
      { id: 'p:pair', kind: 'Action', label: 'Appairer une machine', run: onPair },
    ]
    for (const favorite of favorites.favorites) {
      const host = hosts.find((h) => h.id === favorite.hostId)
      if (!host) continue
      all.push({
        id: `f:${favorite.id}`,
        kind: 'Favori',
        label: `Démarrer : ${favorite.name}`,
        detail: `${host.label} · ${favorite.account} · ${favorite.cwd}`,
        run: async () => {
          const result = await favorites.launch(favorite)
          onSelect({
            kind: 'account',
            hostId: host.id,
            account: favorite.account,
            open: result.attention ? { window: result.window, title: favorite.name } : undefined,
          })
        },
      })
    }
    for (const host of hosts) {
      all.push({ id: `h:${host.id}`, kind: 'Machine', label: host.label, detail: host.hostname, run: go({ kind: 'host', hostId: host.id }) })
      const accounts = queryClient.getQueryData<RemoteAccount[]>(['accounts', host.id]) ?? []
      const serverTmux = queryClient.getQueryData<{ tmux: { session: string } | null }>(['info', host.id])?.tmux?.session
      for (const account of accounts) {
        all.push({
          id: `a:${host.id}/${account.name}`,
          kind: 'Compte',
          label: account.name,
          detail: `${host.label}${account.account?.email ? ` · ${account.account.email}` : ''}`,
          run: go({ kind: 'account', hostId: host.id, account: account.name }),
        })
        const sessions = queryClient.getQueryData<RemoteSession[]>(['sessions', host.id, account.name]) ?? []
        for (const session of sessions.filter((s) => s.running)) {
          const title = sessionTitle(session)
          const action = clickAction(session, serverTmux, settings.sessionClick === 'none' ? 'window' : settings.sessionClick, settings.terminalOpen)
          all.push({
            id: `s:${host.id}/${session.id}`,
            kind: 'Session',
            label: title,
            detail: `${host.label} · ${account.name}${action === 'ssh' || action === 'external' ? ' · terminal' : ''}`,
            run: () => {
              if (action === 'window' && session.window)
                onSelect({ kind: 'account', hostId: host.id, account: account.name, open: { window: session.window, title } })
              else if (action === 'ssh' && session.window)
                openInApp(host.id, `${host.label} · ${title}`, tmuxAttach(session.window), { account: account.name, sessionId: session.id }, true)
              else if (action === 'external' && session.window) return api.openTerminal(host.id, tmuxAttach(session.window))
              else onSelect({ kind: 'account', hostId: host.id, account: account.name })
            },
          })
        }
      }
    }
    return all
  }, [hosts, favorites, queryClient, settings.sessionClick, settings.terminalOpen, onSelect, onPair])

  const words = fold(query).split(/\s+/).filter(Boolean)
  const shown = items
    .filter((item) => {
      const text = fold(`${item.kind} ${item.label} ${item.detail ?? ''}`)
      return words.every((word) => text.includes(word))
    })
    .slice(0, 50)
  const current = Math.min(index, Math.max(0, shown.length - 1))

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current])

  async function run(item: Item | undefined) {
    if (!item) return
    try {
      await item.run()
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Aller à" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          value={query}
          placeholder="Aller à une page, une machine, un compte, une session, un favori…"
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setIndex((current + 1) % Math.max(1, shown.length))
            else if (e.key === 'ArrowUp') setIndex((current - 1 + shown.length) % Math.max(1, shown.length))
            else if (e.key === 'Enter') void run(shown[current])
            else if (e.key === 'Escape') onClose()
            else return
            e.preventDefault()
          }}
        />
        {error && <p className="error small pad-x">{error}</p>}
        <ul className="palette-list" ref={listRef} role="listbox">
          {shown.map((item, i) => (
            <li
              key={item.id}
              role="option"
              aria-selected={i === current}
              className={i === current ? 'active' : undefined}
              onMouseMove={() => setIndex(i)}
              onClick={() => void run(item)}
            >
              <span className="palette-kind">{item.kind}</span>
              <span className="grow ellipsis">
                {item.label}
                {item.detail && <span className="muted small"> · {item.detail}</span>}
              </span>
            </li>
          ))}
          {shown.length === 0 && <li className="muted">Rien ne correspond.</li>}
        </ul>
        <div className="palette-foot small muted">↑↓ choisir · Entrée ouvrir · Échap fermer</div>
      </div>
    </div>
  )
}
