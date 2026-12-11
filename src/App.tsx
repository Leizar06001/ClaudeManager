import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, type RemoteHost } from './api'
import { AccountView, type OpenWindow } from './components/AccountView'
import { CommandPalette } from './components/CommandPalette'
import { HostView } from './components/HostView'
import { Overview } from './components/Overview'
import { PairDialog } from './components/PairDialog'
import { SettingsView } from './components/SettingsView'
import { Sidebar } from './components/Sidebar'
import { UsageView } from './components/UsageView'
import { useTheme } from './settings'
import { useSessionWatcher } from './watcher'
import { TailscaleCheck } from './components/TailscaleCheck'
import { DialogHost } from './dialogs'
import type { HostFocus } from './serverVersion'
import { TerminalsPage } from './components/TerminalsPage'
import { onShow } from './terminal/store'
import { useGiveIcons } from './components/HostIcon'

export type Selection =
  | { kind: 'overview' }
  | { kind: 'settings' }
  | { kind: 'usage' }
  | { kind: 'terminals' }
  | { kind: 'host'; hostId: string; focus?: HostFocus }
  | { kind: 'account'; hostId: string; account: string; open?: OpenWindow }

/** The page shown, kept between runs (without what's only for the moment: a focus, a window to open). */
const PAGE_KEY = 'page'

function savedPage(): Selection {
  try {
    const saved = JSON.parse(localStorage.getItem(PAGE_KEY) ?? 'null') as Selection | null
    if (!saved) return { kind: 'overview' }
    if (saved.kind === 'host' && typeof saved.hostId === 'string') return { kind: 'host', hostId: saved.hostId }
    if (saved.kind === 'account' && typeof saved.hostId === 'string' && typeof saved.account === 'string')
      return { kind: 'account', hostId: saved.hostId, account: saved.account }
    if (saved.kind === 'usage' || saved.kind === 'terminals' || saved.kind === 'settings') return { kind: saved.kind }
  } catch {
    // Unreadable: the dashboard.
  }
  return { kind: 'overview' }
}

export function App() {
  const [selection, setSelection] = useState<Selection>(savedPage)
  useEffect(() => {
    const { kind } = selection
    const kept =
      selection.kind === 'host'
        ? { kind, hostId: selection.hostId }
        : selection.kind === 'account'
          ? { kind, hostId: selection.hostId, account: selection.account }
          : { kind }
    localStorage.setItem(PAGE_KEY, JSON.stringify(kept))
  }, [selection])
  useEffect(() => onShow(() => setSelection({ kind: 'terminals' })), [])
  const [pairing, setPairing] = useState(false)
  // The sidebar reduced to its icons, kept between runs.
  const [collapsed, setCollapsedState] = useState(() => localStorage.getItem('sidebarCollapsed') === '1')
  const setCollapsed = (next: boolean) => {
    localStorage.setItem('sidebarCollapsed', next ? '1' : '0')
    setCollapsedState(next)
  }
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: api.hostsList })

  const [palette, setPalette] = useState(false)
  const queryClient = useQueryClient()
  // Machines paired before icons get one, once.
  const giveIcons = useGiveIcons()
  useEffect(() => {
    if (hosts.data) giveIcons(hosts.data)
  }, [hosts.data, giveIcons])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      let done = true
      if (mod && key === 'k') setPalette((open) => !open)
      else if (mod && key === ',') setSelection({ kind: 'settings' })
      else if (mod && key === '1') setSelection({ kind: 'overview' })
      else if (mod && key === '2') setSelection({ kind: 'usage' })
      else if (mod && key === 'n') setPairing(true)
      else if (event.key === 'F5' || (mod && key === 'r')) void queryClient.invalidateQueries()
      else done = false
      if (done) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [queryClient])

  useTheme()
  useSessionWatcher(hosts.data ?? [])
  const host =
    selection.kind === 'host' || selection.kind === 'account'
      ? hosts.data?.find((candidate) => candidate.id === selection.hostId)
      : undefined
  // A machine shown last time that's gone since: the dashboard.
  useEffect(() => {
    if ((selection.kind === 'host' || selection.kind === 'account') && hosts.data && !host) setSelection({ kind: 'overview' })
  }, [selection, hosts.data, host])

  return (
    <div className={collapsed ? 'app collapsed' : 'app'}>
      <DialogHost />
      <Sidebar
        hosts={hosts.data ?? []}
        selection={selection}
        onSelect={setSelection}
        onPair={() => setPairing(true)}
        collapsed={collapsed}
        onCollapse={setCollapsed}
      />
      <main className="main">
        <TailscaleCheck />
        {selection.kind === 'overview' && (
          <Overview hosts={hosts.data ?? []} onPair={() => setPairing(true)} onSelect={setSelection} />
        )}
        {selection.kind === 'usage' && <UsageView hosts={hosts.data ?? []} />}
        <TerminalsPage hidden={selection.kind !== 'terminals'} />
        {selection.kind === 'settings' && <SettingsView hosts={hosts.data ?? []} />}
        {selection.kind === 'host' && host && (
          <HostView
            host={host}
            focus={selection.focus ? selection : undefined}
            onRemoved={() => setSelection({ kind: 'overview' })}
            onSelect={setSelection}
          />
        )}
        {selection.kind === 'account' && host && (
          <AccountView
            key={`${host.id}/${selection.account}`}
            host={host}
            account={selection.account}
            open={selection.open}
            onGone={(renamedTo) =>
              setSelection(
                renamedTo
                  ? { kind: 'account', hostId: host.id, account: renamedTo }
                  : { kind: 'host', hostId: host.id },
              )
            }
          />
        )}
        {(selection.kind === 'host' || selection.kind === 'account') && !host && hosts.isSuccess && (
          <p className="muted pad">Cette machine n'existe plus.</p>
        )}
      </main>
      {palette && (
        <CommandPalette
          hosts={hosts.data ?? []}
          onSelect={setSelection}
          onPair={() => setPairing(true)}
          onClose={() => setPalette(false)}
        />
      )}
      {pairing && (
        <PairDialog
          onClose={() => setPairing(false)}
          onPaired={(paired) => {
            setPairing(false)
            setSelection({ kind: 'host', hostId: paired.id })
            // An icon at random, none of the other machines' (pairing again keeps its own).
            const others = (queryClient.getQueryData<RemoteHost[]>(['hosts']) ?? []).filter((host) => host.id !== paired.id)
            giveIcons([...others, paired])
          }}
        />
      )}
    </div>
  )
}
