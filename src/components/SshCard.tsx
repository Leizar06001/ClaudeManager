import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, errorMessage, type RemoteHost, type SshAccess, userFromHome } from '../api'
import { useSettings } from '../settings'
import { Badge, ErrorText, useAction } from './ui'

/** How long to keep checking after the install console opens. */
const WATCH_FOR = 3 * 60 * 1000

function describe(access: SshAccess): { tone: 'ok' | 'warn' | 'muted'; text: string } {
  switch (access.status) {
    case 'ready':
      return { tone: 'ok', text: 'Connexion par clé : pas de mot de passe' }
    case 'asksPassword':
      return { tone: 'warn', text: 'Demande un mot de passe : la clé n’est pas installée sur la machine' }
    case 'keyRefused':
      return { tone: 'warn', text: 'La machine refuse cette clé et n’accepte pas de mot de passe' }
    case 'hostKeyChanged':
      return { tone: 'warn', text: 'La clé de la machine a changé depuis la dernière connexion (réinstallée ?)' }
    case 'unreachable':
      return { tone: 'muted', text: `Injoignable en SSH : ${access.detail}` }
  }
}

/** Who to log in as, which key, and putting that key on the machine. */
export function SshCard({ host, home }: { host: RemoteHost; home: string | undefined }) {
  const queryClient = useQueryClient()
  const { settings } = useSettings()
  const keys = useQuery({ queryKey: ['sshKeys'], queryFn: api.sshKeysList })
  const [watchUntil, setWatchUntil] = useState(0)
  const probe = useQuery({
    queryKey: ['sshProbe', host.id, host.sshUser, host.sshKey, settings.defaultSshKey],
    queryFn: () => api.sshProbe(host.id),
    staleTime: 60_000,
    // After the install console opens, check again until the key works.
    refetchInterval: (query) =>
      Date.now() < watchUntil && query.state.data?.status !== 'ready' ? 4_000 : false,
  })
  const [user, setUser] = useState<string | null>(null)
  const action = useAction()
  const defaultUser = userFromHome(home)

  useEffect(() => {
    if (probe.data?.status === 'ready') setWatchUntil(0)
  }, [probe.data])

  async function saveUser() {
    if (user === null) return
    const saved = await action.run('user', () => api.hostSetSshUser(host.id, user.trim() || null))
    if (saved) setUser(null)
  }

  async function createKey() {
    const key = await action.run('generate', api.sshKeyGenerate)
    if (key) {
      await queryClient.invalidateQueries({ queryKey: ['sshKeys'] })
      await action.run('key', () => api.hostSetSshKey(host.id, key.path))
    }
  }

  async function install() {
    const done = await action.run('install', () => api.sshInstallKey(host.id).then(() => true))
    if (done) setWatchUntil(Date.now() + WATCH_FOR)
  }

  const status = probe.data ? describe(probe.data) : null
  const keyList = keys.data ?? []
  const effectiveKey = host.sshKey ?? settings.defaultSshKey

  return (
    <section className="card">
      <div className="card-head">
        <h3>Accès SSH</h3>
        <button type="button" onClick={() => probe.refetch()} disabled={probe.isFetching}>
          {probe.isFetching ? 'Vérification…' : 'Vérifier'}
        </button>
      </div>
      <dl className="grid">
        <dt>Utilisateur</dt>
        <dd>
          {user === null ? (
            <>
              {host.sshUser ? (
                <code>{host.sshUser}</code>
              ) : (
                <span className="muted">
                  par défaut : <code>{defaultUser ?? '?'}</code> (propriétaire de <code>{home ?? '…'}</code>)
                </span>
              )}{' '}
              <button type="button" className="link" onClick={() => setUser(host.sshUser ?? '')}>
                modifier
              </button>
            </>
          ) : (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault()
                void saveUser()
              }}
            >
              <input value={user} onChange={(e) => setUser(e.target.value)} placeholder={defaultUser ?? 'utilisateur'} autoFocus />
              <button type="submit" className="primary">
                Enregistrer
              </button>
              <button type="button" className="ghost" onClick={() => setUser(null)}>
                Annuler
              </button>
            </form>
          )}
        </dd>

        <dt>Clé</dt>
        <dd>
          <span className="inline-form">
            <select
              value={host.sshKey ?? ''}
              onChange={(e) => action.run('key', () => api.hostSetSshKey(host.id, e.target.value || null))}
            >
              <option value="">
                {settings.defaultSshKey ? `Celle des paramètres (${settings.defaultSshKey})` : 'Celle de ssh par défaut'}
              </option>
              {keyList.map((key) => (
                <option key={key.path} value={key.path}>
                  {key.path} ({key.kind.replace('ssh-', '')}
                  {key.comment ? `, ${key.comment}` : ''})
                </option>
              ))}
            </select>
            <button type="button" onClick={createKey} disabled={action.busy !== null}>
              Créer une clé
            </button>
          </span>
          {keys.isSuccess && keyList.length === 0 && (
            <div className="small muted">Aucune clé dans ~/.ssh : « Créer une clé » en fait une (ed25519, sans phrase de passe).</div>
          )}
        </dd>

        <dt>État</dt>
        <dd>
          {probe.isLoading && <span className="muted">Vérification…</span>}
          {probe.isError && <span className="error">{errorMessage(probe.error)}</span>}
          {status && <Badge tone={status.tone}>{status.text}</Badge>}
          {probe.data && probe.data.status !== 'ready' && probe.data.status !== 'unreachable' && (
            <div className="ssh-install">
              <button type="button" className="primary" onClick={install} disabled={action.busy !== null || keyList.length === 0}>
                Installer la clé sur la machine
              </button>
              <span className="small muted">
                Une console s’ouvre et demande le mot de passe de{' '}
                <code>{host.sshUser ?? defaultUser ?? '?'}</code> une seule fois
                {effectiveKey ? '' : ' (clé : la première de ~/.ssh)'}. L’état se met à jour tout seul ensuite.
              </span>
            </div>
          )}
          {Date.now() < watchUntil && probe.data?.status !== 'ready' && (
            <div className="small muted">En attente de l’installation…</div>
          )}
        </dd>
      </dl>
      <ErrorText error={action.error} />
    </section>
  )
}
