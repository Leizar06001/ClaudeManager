import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, isMissingRoute, type HostSecurity, type PairingCode, type RemoteHost } from '../api'
import { HOST_TAG } from '../tailscalePolicy'
import { ServerUpdate } from './ServerUpdate'
import { Badge, ErrorText, useAction } from './ui'
import { ask, askText } from '../dialogs'

const TOO_OLD = 'Le serveur de cette machine est trop ancien pour le dire.'

type Tone = 'ok' | 'warn' | 'muted'
type Line = { label: string; tone: Tone; text: string; detail?: string }

const MODES: Record<HostSecurity['mode'], { tone: Tone; text: string }> = {
  tailscale: { tone: 'ok', text: 'Tailscale : accepte seulement le Tailnet (et WireGuard)' },
  lan: { tone: 'ok', text: 'Réseau local : accepte seulement les réseaux privés' },
  ssh: { tone: 'ok', text: 'SSH seulement : n’écoute que la machine elle-même' },
  custom: { tone: 'warn', text: 'Personnalisé : vérifie les réseaux acceptés' },
}

/** Pure: what the security state says, line by line, worst first in tone. */
export function securityLines(state: HostSecurity, here: 'wsl' | 'local' | null = null): Line[] {
  const lines: Line[] = []
  lines.push(
    state.uid === 0
      ? { label: 'Utilisateur', tone: 'warn', text: `${state.user} (root) : Claude a tous les droits sur la machine` }
      : state.sudo
        ? { label: 'Utilisateur', tone: 'muted', text: `${state.user}, avec sudo`, detail: 'Un utilisateur dédié sans sudo limite ce que Claude peut faire : le script d’installation peut le créer.' }
        : { label: 'Utilisateur', tone: 'ok', text: `${state.user}, sans sudo` },
  )
  const mode =
    here && state.mode === 'ssh'
      ? { tone: 'ok' as const, text: here === 'wsl' ? 'Ce PC seulement : n’écoute que la distribution WSL' : 'Ce PC seulement : n’écoute que 127.0.0.1' }
      : MODES[state.mode]
  lines.push({ label: 'Réseau', tone: mode.tone, text: mode.text, detail: `${state.listen} · ${state.allowFrom.join(', ')}` })
  const tailscale = state.tailscale
  if (!tailscale) lines.push({ label: 'Tailscale', tone: 'muted', text: 'pas installé' })
  else if (!tailscale.running) lines.push({ label: 'Tailscale', tone: 'warn', text: 'installé, mais arrêté' })
  else {
    const tagged = tailscale.tags.includes(HOST_TAG)
    lines.push({
      label: 'Tailscale',
      tone: tagged ? 'ok' : 'muted',
      text: `${tailscale.dnsName ?? tailscale.ip ?? 'connecté'}${tailscale.tags.length ? ` · ${tailscale.tags.join(', ')}` : ''}`,
      detail: tagged
        ? undefined
        : `Sans le tag ${HOST_TAG}, la machine peut joindre tes autres appareils : Paramètres → Sécurité → Tailscale.`,
    })
    if (tailscale.ssh !== null)
      lines.push({ label: 'Tailscale SSH', tone: 'muted', text: tailscale.ssh ? 'activé' : 'désactivé' })
  }
  if (state.firewall !== null)
    lines.push({ label: 'Pare-feu', tone: state.firewall.endsWith(' active') ? 'ok' : 'muted', text: state.firewall })
  if (state.sshd !== null)
    lines.push({ label: 'Serveur SSH', tone: 'muted', text: state.sshd ? 'en marche' : 'aucun' })
  if (state.linger !== null)
    lines.push({
      label: 'Après déconnexion',
      tone: state.linger ? 'ok' : 'warn',
      text: state.linger ? 'les sessions continuent' : 'les sessions s’arrêtent quand l’utilisateur se déconnecte',
    })
  return lines
}

/** How the machine is really set up, read from it by its server. */
export function SecurityCard({ host }: { host: RemoteHost }) {
  const state = useQuery({
    queryKey: ['security', host.id],
    queryFn: () => api.hostSecurity(host.id),
    staleTime: 60_000,
    retry: (count, error) => !isMissingRoute(error) && count < 2,
  })
  return (
    <section className="card" id="host-security">
      <div className="card-head">
        <h3>Sécurité</h3>
        <button type="button" onClick={() => state.refetch()} disabled={state.isFetching}>
          {state.isFetching ? 'Lecture…' : 'Actualiser'}
        </button>
      </div>
      {state.isLoading && <p className="muted">Lecture…</p>}
      {state.isError && !isMissingRoute(state.error) && <p className="error">{errorMessage(state.error)}</p>}
      {state.isError && isMissingRoute(state.error) && (
        <div className="row">
          <span className="muted small grow">{TOO_OLD}</span>
          <ServerUpdate host={host} />
        </div>
      )}
      {state.data && (
        <dl className="grid">
          {securityLines(state.data, host.wslDistro ? 'wsl' : host.local ? 'local' : null).map((line) => (
            <Row key={line.label} line={line} />
          ))}
        </dl>
      )}
      <Clients host={host} />
    </section>
  )
}

function Row({ line }: { line: Line }) {
  return (
    <>
      <dt>{line.label}</dt>
      <dd>
        {line.tone === 'muted' ? <span>{line.text}</span> : <Badge tone={line.tone}>{line.text}</Badge>}
        {line.detail && <div className="small muted">{line.detail}</div>}
      </dd>
    </>
  )
}

/** The computers that can drive this machine: revoking one, pairing another. */
function Clients({ host }: { host: RemoteHost }) {
  const clients = useQuery({
    queryKey: ['clients', host.id],
    queryFn: () => api.hostClients(host.id),
    retry: (count, error) => !isMissingRoute(error) && count < 2,
  })
  const action = useAction()
  const [code, setCode] = useState<PairingCode | null>(null)
  const [copied, setCopied] = useState(false)

  if (clients.isError && isMissingRoute(clients.error)) return null

  async function revoke(id: string, name: string) {
    if (!await ask(`Révoquer ${name} ? Ce PC ne pourra plus piloter ${host.label} (il faudra l’appairer de nouveau).`)) return
    await action.run('revoke', () => api.hostClientRevoke(host.id, id))
    await clients.refetch()
  }

  async function pair() {
    const label = await askText('Nom du PC à appairer (facultatif)', '')
    if (label === null) return
    const made = await action.run('pair', () => api.hostPairingCode(host.id, label.trim() || null))
    if (made) {
      setCode(made)
      setCopied(false)
    }
  }

  return (
    <>
      <h4>PC qui pilotent cette machine</h4>
      {clients.isError && <p className="error">{errorMessage(clients.error)}</p>}
      <table className="table">
        <tbody>
          {clients.data?.map((client) => (
            <tr key={client.id}>
              <td>
                <strong>{client.name}</strong> {client.thisOne && <Badge tone="ok">ce PC</Badge>}
              </td>
              <td className="muted small">appairé le {new Date(client.pairedAt).toLocaleString()}</td>
              <td className="actions">
                {!client.thisOne && (
                  <button type="button" className="danger" onClick={() => revoke(client.id, client.name)} disabled={action.busy !== null}>
                    Révoquer
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button type="button" onClick={pair} disabled={action.busy !== null}>
          Appairer un autre PC…
        </button>
        <span className="small muted">Un code à usage unique, à coller dans Claude Manager sur l’autre PC.</span>
      </div>
      {code && (
        <div className="callout small">
          <div className="inline-form">
            <code className="wrap grow">{code.code}</code>
            <button
              type="button"
              onClick={() =>
                navigator.clipboard
                  .writeText(code.code)
                  .then(() => setCopied(true))
                  .catch(() => {})
              }
            >
              {copied ? 'Copié' : 'Copier'}
            </button>
          </div>
          <div className="muted">
            Valable jusqu’à {new Date(code.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, une seule
            fois · adresses : {code.addresses.join(', ')} · empreinte {code.fingerprint.slice(0, 16)}…
          </div>
        </div>
      )}
      <ErrorText error={action.error} />
    </>
  )
}
