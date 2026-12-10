import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from './api'
import { AccountView } from './components/AccountView'
import { HostView } from './components/HostView'
import { Overview } from './components/Overview'
import { PairDialog } from './components/PairDialog'
import { Sidebar } from './components/Sidebar'

export type Selection =
  | { kind: 'overview' }
  | { kind: 'host'; hostId: string }
  | { kind: 'account'; hostId: string; account: string }

export function App() {
  const [selection, setSelection] = useState<Selection>({ kind: 'overview' })
  const [pairing, setPairing] = useState(false)
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: api.hostsList })

  const host =
    selection.kind !== 'overview' ? hosts.data?.find((candidate) => candidate.id === selection.hostId) : undefined

  return (
    <div className="app">
      <Sidebar
        hosts={hosts.data ?? []}
        selection={selection}
        onSelect={setSelection}
        onPair={() => setPairing(true)}
      />
      <main className="main">
        {selection.kind === 'overview' && <Overview hosts={hosts.data ?? []} onPair={() => setPairing(true)} />}
        {selection.kind === 'host' && host && (
          <HostView host={host} onRemoved={() => setSelection({ kind: 'overview' })} onSelect={setSelection} />
        )}
        {selection.kind === 'account' && host && (
          <AccountView
            key={`${host.id}/${selection.account}`}
            host={host}
            account={selection.account}
            onGone={(renamedTo) =>
              setSelection(
                renamedTo
                  ? { kind: 'account', hostId: host.id, account: renamedTo }
                  : { kind: 'host', hostId: host.id },
              )
            }
          />
        )}
        {selection.kind !== 'overview' && !host && hosts.isSuccess && (
          <p className="muted pad">Cette machine n'existe plus.</p>
        )}
      </main>
      {pairing && (
        <PairDialog
          onClose={() => setPairing(false)}
          onPaired={(paired) => {
            setPairing(false)
            setSelection({ kind: 'host', hostId: paired.id })
          }}
        />
      )}
    </div>
  )
}
