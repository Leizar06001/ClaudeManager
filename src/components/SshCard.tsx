import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { api, errorMessage, type RemoteHost, type SshAccess, userFromHome } from '../api'
import { useSettings } from '../settings'
import { Badge, ErrorText, useAction } from './ui'
import { ask } from '../dialogs'

/** How long to keep checking after the install console opens. */
const WATCH_FOR = 3 * 60 * 1000

function describe(access: SshAccess): { tone: 'ok' | 'warn' | 'muted'; text: string } {
  switch (access.status) {
    case 'ready':
      return { tone: 'ok', text: 'Connexion sans mot de passe' }
    case 'asksPassword':
      return { tone: 'warn', text: 'Demande un mot de passe : la clé n’est pas installée sur la machine' }
    case 'keyRefused':
      return { tone: 'warn', text: 'La machine refuse cette clé et n’accepte pas de mot de passe' }
    case 'keyLocked':
      return { tone: 'warn', text: 'La clé est verrouillée : déverrouille-la ci-dessus' }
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

  if (host.local)
    return (
      <section className="card">
        <h3>Accès</h3>
        <p className="small">
          <Badge tone="ok">Ce PC</Badge>{' '}
          <span className="muted">par 127.0.0.1 : terminaux, fichiers et commandes tournent ici, sous ton utilisateur. Pas de SSH.</span>
        </p>
      </section>
    )
  if (host.wslDistro)
    return (
      <section className="card">
        <h3>Accès</h3>
        <p className="small">
          <Badge tone="ok">WSL : {host.wslDistro}</Badge>{' '}
          <span className="muted">
            sur ce PC, par 127.0.0.1 et wsl.exe : pas de SSH. La distribution démarre toute seule quand l’app en a besoin.
          </span>
        </p>
      </section>
    )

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

        <dt>Adresse</dt>
        <dd>
          <Address host={host} />
        </dd>

        <dt>Serveur</dt>
        <dd>
          <Tunnel host={host} />
        </dd>

        <dt>Méthode</dt>
        <dd>
          <Method host={host} onChange={() => void probe.refetch()} />
        </dd>

        {host.sshVia !== 'tailscale' && (
          <>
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

            {effectiveKey && (
              <>
                <dt>Phrase de passe</dt>
                <dd>
                  <Passphrase path={effectiveKey} onChange={() => void probe.refetch()} />
                </dd>
              </>
            )}
          </>
        )}

        <dt>État</dt>
        <dd>
          {probe.isLoading && <span className="muted">Vérification…</span>}
          {probe.isError && <span className="error">{errorMessage(probe.error)}</span>}
          {status && <Badge tone={status.tone}>{status.text}</Badge>}
          {probe.data && probe.data.status !== 'ready' && probe.data.status !== 'unreachable' && probe.data.status !== 'keyLocked' &&
            host.sshVia !== 'tailscale' && (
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

const WINDOWS = typeof navigator !== 'undefined' && /Win/.test(navigator.platform)
const START_AGENT = 'Get-Service ssh-agent | Set-Service -StartupType Automatic; Start-Service ssh-agent'
const DURATIONS = [
  { minutes: 60, label: '1 h' },
  { minutes: 240, label: '4 h' },
  { minutes: 480, label: '8 h' },
]

/** The key's passphrase: unlocking it for a while in the system's ssh-agent, or giving it one. */
function Passphrase({ path, onChange }: { path: string; onChange: () => void }) {
  const [watchUntil, setWatchUntil] = useState(0)
  const [minutes, setMinutes] = useState(240)
  const action = useAction()
  const state = useQuery({
    queryKey: ['sshKeyState', path],
    queryFn: () => api.sshKeyState(path),
    // While a console asks the passphrase: until it's done.
    refetchInterval: () => (Date.now() < watchUntil ? 3_000 : 60_000),
  })
  const key = state.data
  const seen = useRef<string | null>(null)
  useEffect(() => {
    if (!key) return
    const now = `${key.encrypted}:${key.unlocked}`
    if (seen.current !== null && seen.current !== now) {
      setWatchUntil(0)
      onChange()
    }
    seen.current = now
  }, [key, onChange])

  async function inConsole(run: () => Promise<void>) {
    const done = await action.run('console', () => run().then(() => true))
    if (done) setWatchUntil(Date.now() + WATCH_FOR)
  }

  async function lock() {
    await action.run('lock', () => api.sshKeyLock(path))
    await state.refetch()
  }

  if (state.isLoading) return <span className="muted">Vérification…</span>
  if (state.isError) return <span className="error">{errorMessage(state.error)}</span>
  if (!key) return null
  const waiting = Date.now() < watchUntil

  if (!key.encrypted)
    return (
      <>
        <span className="muted">Aucune : quiconque copie la clé peut s’en servir.</span>{' '}
        <button type="button" className="link" onClick={() => inConsole(() => api.sshKeySetPassphrase(path))} disabled={action.busy !== null}>
          ajouter une phrase de passe
        </button>
        {waiting && <div className="small muted">Une console demande la nouvelle phrase de passe…</div>}
        <ErrorText error={action.error} />
      </>
    )

  if (key.agent === 'stopped')
    return (
      <div className="small">
        <Badge tone="warn">L’agent SSH de Windows est arrêté</Badge>
        <p className="muted">
          Il garde la clé déverrouillée pour l’app. Pour le démarrer, dans un PowerShell lancé en administrateur :
        </p>
        <span className="inline-form">
          <code className="wrap">{START_AGENT}</code>
          <button type="button" onClick={() => void navigator.clipboard.writeText(START_AGENT).catch(() => {})}>
            Copier
          </button>
          <button type="button" onClick={() => void state.refetch()}>
            Vérifier
          </button>
        </span>
      </div>
    )

  if (key.agent === 'missing')
    return (
      <span className="small muted">
        Aucun agent SSH dans cette session (<code>SSH_AUTH_SOCK</code>) : lance l’app depuis une session qui en a un pour
        qu’elle puisse se servir de cette clé.
      </span>
    )

  if (key.unlocked)
    return (
      <>
        <Badge tone="ok">
          Déverrouillée
          {key.until ? ` jusqu’à ${new Date(key.until * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
        </Badge>{' '}
        <button type="button" onClick={lock} disabled={action.busy !== null}>
          Verrouiller
        </button>
        {WINDOWS && (
          <div className="small muted">
            L’agent de Windows garde les clés même après un redémarrage : l’app retire celle-ci à l’heure dite, ou à son
            prochain démarrage.
          </div>
        )}
        <ErrorText error={action.error} />
      </>
    )

  return (
    <>
      <span className="inline-form">
        <Badge tone="warn">Verrouillée</Badge>
        <select value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} aria-label="Durée">
          {DURATIONS.map((duration) => (
            <option key={duration.minutes} value={duration.minutes}>
              pour {duration.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="primary"
          onClick={() => inConsole(() => api.sshKeyUnlock(path, minutes))}
          disabled={action.busy !== null}
        >
          Déverrouiller
        </button>
      </span>
      <div className="small muted">
        {waiting
          ? 'Une console demande la phrase de passe…'
          : 'Une console demande la phrase de passe ; l’agent SSH du système garde la clé le temps choisi. L’app ne voit jamais la phrase.'}
      </div>
      <ErrorText error={action.error} />
    </>
  )
}

/** With a key, or through Tailscale SSH: turning it on (with its dead-man switch) and off. */
function Method({ host, onChange }: { host: RemoteHost; onChange: () => void }) {
  const [asking, setAsking] = useState(false)
  const action = useAction()

  async function enable() {
    const done = await action.run('enable', () => api.tailscaleSshEnable(host.id))
    if (done) {
      setAsking(false)
      onChange()
    }
  }

  async function disable() {
    const sure = await ask(
      `Couper Tailscale SSH sur ${host.label} et revenir à la clé ? Il faut alors un serveur SSH (OpenSSH) sur la machine, et la clé installée.`,
    )
    if (sure && (await action.run('disable', () => api.tailscaleSshDisable(host.id).then(() => true)))) onChange()
  }

  if (host.sshVia === 'tailscale')
    return (
      <>
        <Badge tone="ok">Tailscale SSH</Badge>{' '}
        <span className="small muted">
          Tailscale décide qui entre ; en mode check, il redemande de te connecter de temps en temps.
        </span>{' '}
        <button type="button" className="link" onClick={disable} disabled={action.busy !== null}>
          {action.busy === 'disable' ? 'Retour à la clé…' : 'revenir à la clé'}
        </button>
        <ErrorText error={action.error} />
      </>
    )

  return (
    <>
      <span>Clé SSH</span>{' '}
      {!asking && (
        <button type="button" className="link" onClick={() => setAsking(true)}>
          passer à Tailscale SSH…
        </button>
      )}
      {asking && (
        <div className="callout small">
          <p>
            <strong>Tailscale SSH</strong> : la machine laisse entrer par Tailscale, qui décide qui entre selon les règles du
            Tailnet. Plus de clé à gérer. En mode check, Tailscale redemande de temps en temps de te connecter : un bandeau
            « Réauthentifier » s’affiche alors en haut de l’app.
          </p>
          <p>
            Il faut la règle SSH du Tailnet (Paramètres → Sécurité → Tailscale, option « Tailscale SSH »). L’app l’active
            avec la clé actuelle, puis entre par Tailscale SSH. Si elle n’y arrive pas, elle reprend la clé et la machine
            coupe Tailscale SSH toute seule au bout de 10 minutes : tu ne peux pas te retrouver dehors.
          </p>
          <div className="row">
            <button type="button" className="primary" onClick={enable} disabled={action.busy !== null}>
              {action.busy === 'enable' ? 'Activation…' : 'Activer Tailscale SSH'}
            </button>
            <button type="button" className="ghost" onClick={() => setAsking(false)} disabled={action.busy !== null}>
              Annuler
            </button>
          </div>
        </div>
      )}
      <ErrorText error={action.error} />
    </>
  )
}

/** The address ssh uses: the host's name, unless told otherwise. */
function Address({ host }: { host: RemoteHost }) {
  const [editing, setEditing] = useState<string | null>(null)
  const action = useAction()

  async function save() {
    if (editing === null) return
    if (await action.run('address', () => api.hostSetSshHost(host.id, editing.trim() || null))) setEditing(null)
  }

  if (host.sshVia === 'tailscale') return <span className="muted">son adresse Tailscale</span>
  if (editing !== null)
    return (
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <input value={editing} onChange={(e) => setEditing(e.target.value)} placeholder={host.hostname} autoFocus />
        <button type="submit" className="primary">
          Enregistrer
        </button>
        <button type="button" className="ghost" onClick={() => setEditing(null)}>
          Annuler
        </button>
        <ErrorText error={action.error} />
      </form>
    )
  return (
    <>
      {host.sshHost ? (
        <code>{host.sshHost}</code>
      ) : (
        <span className="muted">
          par défaut : <code>{host.hostname}</code>
        </span>
      )}{' '}
      <button type="button" className="link" onClick={() => setEditing(host.sshHost ?? '')}>
        modifier
      </button>
    </>
  )
}

/** How the app reaches the host's server: directly, or through an SSH tunnel it opens. */
function Tunnel({ host }: { host: RemoteHost }) {
  const action = useAction()
  const open = useQuery({
    queryKey: ['tunnelPort', host.id],
    queryFn: () => api.hostTunnelPort(host.id),
    enabled: host.tunnelPort !== null,
    refetchInterval: 10_000,
  })

  async function change(port: number | null) {
    const what =
      port === null
        ? `Joindre le serveur de ${host.label} directement (Tailscale ou réseau local), sans tunnel SSH ?`
        : `Passer par un tunnel SSH pour joindre le serveur de ${host.label} (installé en mode « SSH seulement », port ${port}) ?`
    if (await ask(what)) await action.run('tunnel', () => api.hostSetTunnel(host.id, port))
  }

  if (host.tunnelPort === null)
    return (
      <>
        <span>en direct</span>{' '}
        <button type="button" className="link" onClick={() => change(7443)} disabled={action.busy !== null}>
          passer par un tunnel SSH…
        </button>
        <ErrorText error={action.error} />
      </>
    )
  return (
    <>
      <Badge tone="ok">par un tunnel SSH</Badge>{' '}
      <span className="small muted">
        vers le port {host.tunnelPort} de la machine
        {open.data ? ` · ouvert ici sur 127.0.0.1:${open.data}` : ' · s’ouvre au besoin'}
      </span>{' '}
      <button type="button" className="link" onClick={() => change(null)} disabled={action.busy !== null}>
        y aller en direct…
      </button>
      <ErrorText error={action.error} />
    </>
  )
}
