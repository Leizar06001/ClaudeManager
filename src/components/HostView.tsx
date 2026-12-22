import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, errorMessage, isWslStopped, type RemoteHost } from '../api'
import type { Selection } from '../App'
import { HealthCard } from './HealthCard'
import { describeClaudeSettings, useClaudeSettings } from './ModelPicker'
import { SecurityCard } from './SecurityCard'
import { ServerUninstall, ServerUpdate } from './ServerUpdate'
import { isOlder, type HostFocus } from '../serverVersion'
import { SshCard } from './SshCard'
import { Badge, ErrorText, useAction } from './ui'
import { knownEffortModels, modelChange } from '../claudeModels'
import { useRefreshInterval, useSettings } from '../settings'
import { ask, askText } from '../dialogs'
import { openFiles, openInApp } from '../terminal/store'
import { WslStopped } from './WslStart'
import { IconChooser } from './HostIcon'
import { PortForwards } from './PortForwards'
import { PairDialog } from './PairDialog'

export function HostView({
  host,
  focus,
  onRemoved,
  onSelect,
}: {
  host: RemoteHost
  /** Scroll to this card (a badge led here); a new object each time. */
  focus?: { focus?: HostFocus }
  onRemoved: () => void
  onSelect: (selection: Selection) => void
}) {
  useEffect(() => {
    if (!focus?.focus) return
    const card = document.getElementById(`host-${focus.focus}`)
    if (!card) return
    card.scrollIntoView({ behavior: 'smooth', block: 'start' })
    card.classList.remove('flash')
    void card.offsetWidth
    card.classList.add('flash')
  }, [focus])
  const info = useQuery({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })
  const claudeSettings = useClaudeSettings(host)
  const { settings } = useSettings()
  const queryClient = useQueryClient()
  const accountsRefresh = useRefreshInterval(3)
  const accounts = useQuery({
    queryKey: ['accounts', host.id],
    queryFn: () => api.accountsList(host.id),
    refetchInterval: accountsRefresh,
  })
  const action = useAction()
  const [suffix, setSuffix] = useState<string | null>(null)
  const [repairing, setRepairing] = useState(false)
  async function rename() {
    const label = await askText('Nouveau nom de la machine', host.label)
    if (label) await action.run('rename', () => api.hostRename(host.id, label))
  }

  async function remove() {
    if (!await ask(`Retirer ${host.label} ? Il faudra l'appairer de nouveau pour la retrouver.`)) return
    const done = await action.run('remove', () => api.hostRemove(host.id).then(() => true))
    if (done) onRemoved()
  }

  async function createAccount() {
    const name = await askText('Nom du nouveau compte (lettres, chiffres, - _ .)')
    if (!name) return
    const created = await action.run('create', () => api.accountCreate(host.id, name))
    if (!created) return
    // The default model and effort from the settings, for a new account.
    if (settings.defaultModel || settings.defaultEffort) {
      await action.run('model', () =>
        api.claudeSettingsSet({
          hostId: host.id,
          accounts: [created.name],
          ...modelChange(
            settings.defaultModel,
            settings.defaultEffort,
            knownEffortModels(queryClient.getQueryData(['claudeSettings', host.id])),
          ),
        }),
      )
      void queryClient.invalidateQueries({ queryKey: ['claudeSettings', host.id] })
    }
    onSelect({ kind: 'account', hostId: host.id, account: created.name })
  }

  async function saveSuffix() {
    if (suffix === null) return
    await action.run('settings', () =>
      api.hostSetSettings(host.id, { remoteControlSuffix: suffix.trim() || null }),
    )
    setSuffix(null)
  }

  const data = info.data
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>
            <IconChooser host={host} size={22} />
            {host.label}
          </h1>
          <p className="muted">
            {host.hostname} · {host.lastGoodAddress ?? host.addresses[0]}
          </p>
        </div>
        <div className="actions">
          <button type="button" onClick={() => openInApp(host.id, host.label)}>
            {host.wslDistro || host.local ? 'Terminal' : 'Terminal SSH'}
          </button>
          <button type="button" onClick={() => openFiles(host.id, host.label)}>
            Fichiers
          </button>
          <button type="button" onClick={rename}>
            Renommer
          </button>
          <button type="button" onClick={() => setRepairing(true)} title="Un nouveau code d’appairage : serveur réinstallé, accès perdu…">
            Appairer à nouveau
          </button>
          <button type="button" className="danger" onClick={remove}>
            Retirer
          </button>
        </div>
      </header>
      <ErrorText error={action.error} />
      {repairing && (
        <PairDialog
          repair={host}
          onClose={() => setRepairing(false)}
          onPaired={() => {
            setRepairing(false)
            void queryClient.invalidateQueries()
          }}
        />
      )}

      <section className="card" id="host-machine">
        <h3>Machine</h3>
        {info.isLoading && <p className="muted">Connexion…</p>}
        {info.isError && (isWslStopped(info.error) ? <WslStopped host={host} /> : <p className="error">{errorMessage(info.error)}</p>)}
        {data && (
          <dl className="grid">
            <dt>Serveur</dt>
            <dd>
              remote-control-conductor-server {data.serverVersion} (API v{data.apiVersion})
              {isOlder(data.serverVersion) && (
                <div className="ssh-install">
                  <ServerUpdate host={host} />
                </div>
              )}
            </dd>
            <dt>Claude Code</dt>
            <dd>{data.claude ? (data.claude.version ?? data.claude.path) : <Badge tone="warn">non trouvé</Badge>}</dd>
            <dt>tmux</dt>
            <dd>
              {data.tmux ? (
                `${data.tmux.version} (session « ${data.tmux.session} »)`
              ) : (
                <Badge tone="warn">absent : impossible de lancer des sessions</Badge>
              )}
            </dd>
            <dt>Dossier des comptes</dt>
            <dd>
              <code>{data.accountsBase}</code>
            </dd>
            <dt title="Ajouté entre parenthèses au nom des sessions dans claude.ai et l'app Claude">Suffixe Remote Control</dt>
            <dd>
              {suffix === null ? (
                <>
                  {data.settings?.remoteControlSuffix ?? <span className="muted">aucun</span>}{' '}
                  <button
                    type="button"
                    className="link"
                    onClick={() => setSuffix(data.settings?.remoteControlSuffix ?? '')}
                  >
                    modifier
                  </button>
                </>
              ) : (
                <span className="inline-form">
                  <input value={suffix} onChange={(e) => setSuffix(e.target.value)} placeholder="ex. atlas" />
                  <button type="button" className="primary" onClick={saveSuffix}>
                    Enregistrer
                  </button>
                  <button type="button" className="ghost" onClick={() => setSuffix(null)}>
                    Annuler
                  </button>
                </span>
              )}
            </dd>
          </dl>
        )}
        <ServerUninstall host={host} onRemove={remove} />
      </section>

      <HealthCard host={host} />

      <SshCard host={host} home={data?.home} />

      <PortForwards host={host} />

      <SecurityCard host={host} />

      <section className="card">
        <div className="card-head">
          <h3>Comptes</h3>
          <button type="button" onClick={createAccount}>
            + Nouveau compte
          </button>
        </div>
        {accounts.isError && <p className="error">{errorMessage(accounts.error)}</p>}
        <table className="table">
          <tbody>
            {accounts.data?.map((account) => (
              <tr
                key={account.name}
                className="clickable"
                onClick={() => onSelect({ kind: 'account', hostId: host.id, account: account.name })}
              >
                <td>
                  <span className="swatch" style={{ background: host.profiles[account.name]?.color ?? '#94a3b8' }} />{' '}
                  <strong>{account.name}</strong>
                </td>
                <td>
                  {account.signedIn ? (
                    (account.account?.email ?? 'connecté')
                  ) : (
                    <Badge tone="warn">non connecté</Badge>
                  )}
                </td>
                <td className="muted">{account.account?.plan ?? ''}</td>
                <td className="muted small">{claudeSettings.data ? describeClaudeSettings(claudeSettings.data[account.name]) : ''}</td>
                <td className="muted">
                  {account.runningSessions} en cours / {account.sessions}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  )
}
