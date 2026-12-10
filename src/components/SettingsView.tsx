import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getVersion } from '@tauri-apps/api/app'
import { useEffect, useState } from 'react'

import { api, errorMessage, type RemoteHost, type Settings } from '../api'
import { useSettings } from '../settings'
import { EFFORTS, effortLabel, effortModels, MODELS, modelLabel } from '../claudeModels'
import { notify } from '../watcher'
import { MOD } from './CommandPalette'
import { INSTALL_COMMAND } from './PairDialog'
import { TailscaleDialog } from './TailscaleDialog'
import { ErrorText, useAction } from './ui'
import { ask, askText } from '../dialogs'

function Row({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="setting">
      <div>
        <div className="setting-label">{label}</div>
        {help && <div className="small muted">{help}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

export function SettingsView({ hosts }: { hosts: RemoteHost[] }) {
  const { settings, update, error } = useSettings()
  const queryClient = useQueryClient()
  const keys = useQuery({ queryKey: ['sshKeys'], queryFn: api.sshKeysList })
  const action = useAction()
  const [version, setVersion] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    getVersion().then(setVersion, () => {})
  }, [])

  const set = (change: Partial<Settings>) => void update(change)
  const [applying, setApplying] = useState(false)
  const [applied, setApplied] = useState<{ text: string; errors: string[] } | null>(null)

  const [tailscaleOpen, setTailscaleOpen] = useState(false)
  const [hooksBusy, setHooksBusy] = useState(false)
  const [hooksResult, setHooksResult] = useState<{ text: string; errors: boolean } | null>(null)
  const [tested, setTested] = useState<string | null>(null)

  async function testNotification() {
    const sent = await notify('Claude Manager', 'Les notifications fonctionnent.')
    setTested(
      sent
        ? 'Notification envoyée. Rien ne s’affiche ? Regarde les réglages de notifications du système (mode Ne pas déranger, Claude Manager autorisé).'
        : 'Le système refuse les notifications de Claude Manager : autorise-les dans ses réglages de notifications.',
    )
  }

  async function hooksAll(enabled: boolean) {
    if (!enabled && !await ask('Retirer le suivi de tous les comptes ? L’app ne saura plus quand Claude a fini ou pose une question.'))
      return
    setHooksBusy(true)
    setHooksResult(null)
    const results = await Promise.allSettled(hosts.map((host) => api.claudeHooksSet({ hostId: host.id, accounts: null, enabled })))
    let done = 0
    const errors: string[] = []
    results.forEach((result, index) => {
      const label = hosts[index].label
      if (result.status === 'rejected') return errors.push(`${label} : ${errorMessage(result.reason)}`)
      for (const [account, value] of Object.entries(result.value)) {
        if ('error' in value) errors.push(`${label} · ${account} : ${value.error}`)
        else done += 1
      }
    })
    await queryClient.invalidateQueries({ queryKey: ['claudeSettings'] })
    setHooksResult({
      text: [
        enabled
          ? `Suivi installé sur ${done} compte(s). Pour les sessions déjà ouvertes : redémarre-les (« Tout redémarrer » ou ⟳).`
          : `Suivi retiré de ${done} compte(s).`,
        ...errors,
      ].join(' '),
      errors: errors.length > 0,
    })
    setHooksBusy(false)
  }

  async function applyAll() {
    const what = `${modelLabel(settings.defaultModel)}, effort ${effortLabel(settings.defaultEffort)}`
    if (!await ask(`Mettre ${what} sur tous les comptes de ${hosts.length} machine(s) ? Remplace ce que chaque compte avait choisi.`))
      return
    setApplying(true)
    setApplied(null)
    const results = await Promise.allSettled(
      hosts.map((host) =>
        api.claudeSettingsSet({
          hostId: host.id,
          accounts: null,
          model: settings.defaultModel,
          effort: settings.defaultEffort,
          effortModels: effortModels(settings.defaultModel ?? ''),
        }),
      ),
    )
    let done = 0
    const errors: string[] = []
    results.forEach((result, index) => {
      const label = hosts[index].label
      if (result.status === 'rejected') return errors.push(`${label} : ${errorMessage(result.reason)}`)
      for (const [account, value] of Object.entries(result.value)) {
        if ('error' in value) errors.push(`${label} · ${account} : ${value.error}`)
        else done += 1
      }
    })
    await queryClient.invalidateQueries({ queryKey: ['claudeSettings'] })
    setApplied({ text: [`${what} : appliqué à ${done} compte(s).`, ...errors].join(' '), errors })
    setApplying(false)
  }

  async function createKey() {
    const key = await action.run('generate', api.sshKeyGenerate)
    if (key) {
      await queryClient.invalidateQueries({ queryKey: ['sshKeys'] })
      set({ defaultSshKey: key.path })
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1>Paramètres</h1>
      </header>
      <ErrorText error={error ? errorMessage(error) : action.error} />

      <section className="card">
        <h3>Affichage</h3>
        <Row label="Thème">
          <div className="segmented">
            {(
              [
                ['system', 'Système'],
                ['light', 'Clair'],
                ['dark', 'Sombre'],
              ] as const
            ).map(([value, label]) => (
              <button key={value} type="button" className={settings.theme === value ? 'active' : ''} onClick={() => set({ theme: value })}>
                {label}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Clic sur une session" help="Ce que fait un clic sur une ligne de session, aussi dans Remote Control. Une session lancée à la main s’ouvre toujours dans un terminal.">
          <select value={settings.sessionClick} onChange={(e) => set({ sessionClick: e.target.value as Settings['sessionClick'] })}>
            <option value="window">Afficher la fenêtre</option>
            <option value="ssh">Ouvrir dans un terminal</option>
            <option value="none">Rien</option>
          </select>
        </Row>
        <Row label="Actualisation des sessions" help="À quelle fréquence l’app redemande l’état des sessions aux machines.">
          <select value={settings.refreshSeconds} onChange={(e) => set({ refreshSeconds: Number(e.target.value) })}>
            {[3, 5, 10, 30, 60].map((seconds) => (
              <option key={seconds} value={seconds}>
                toutes les {seconds} s
              </option>
            ))}
          </select>
        </Row>
      </section>

      <section className="card">
        <h3>Claude Code : modèle et effort des nouveaux comptes</h3>
        <p className="small muted">
          Chaque compte a son propre modèle et son propre effort : sur la page du compte, « Nouvelles sessions : … modifier ».
          Ce qui suit sert aux comptes créés depuis l’app, ou à tout aligner d’un coup.
        </p>
        <Row label="Modèle">
          <select value={settings.defaultModel ?? ''} onChange={(e) => set({ defaultModel: e.target.value || null })}>
            {MODELS.map((model) => (
              <option key={model.value} value={model.value}>
                {model.label}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Effort">
          <select value={settings.defaultEffort ?? ''} onChange={(e) => set({ defaultEffort: e.target.value || null })}>
            {EFFORTS.map((effort) => (
              <option key={effort.value} value={effort.value}>
                {effort.label}
              </option>
            ))}
          </select>
        </Row>
        <Row
          label="Comptes existants"
          help="Remplace le réglage de chaque compte de chaque machine par celui-ci. Les sessions en cours le prennent à leur prochain redémarrage."
        >
          <button type="button" onClick={applyAll} disabled={applying || hosts.length === 0}>
            {applying ? 'Application…' : 'Appliquer à tous les comptes'}
          </button>
        </Row>
        {applied && <p className={applied.errors.length ? 'callout warn' : 'small muted'}>{applied.text}</p>}
      </section>

      <section className="card">
        <h3>Sécurité</h3>
        <Row
          label="Tailscale : les règles du Tailnet"
          help="Les machines qui font tourner Claude ne peuvent plus rien joindre d’autre sur ton Tailnet ; tes appareils les joignent toujours. Avec un jeton d’API Tailscale d’un jour, que l’app ne garde pas. Tu vois chaque changement avant qu’il soit appliqué."
        >
          <button type="button" onClick={() => setTailscaleOpen(true)}>
            Configurer…
          </button>
        </Row>
      </section>
      {tailscaleOpen && <TailscaleDialog hosts={hosts} onClose={() => setTailscaleOpen(false)} />}

      <section className="card">
        <h3>Suivi de Claude et notifications</h3>
        <Row
          label="Suivre aussi les sessions lancées à la main"
          help="Les sessions lancées depuis l’app sont suivies d’office (serveur 0.11.0-cm.4 ou plus récent) : l’app sait quand Claude a fini ou pose une question. Pour celles que tu lances toi-même dans un terminal de la machine, ou avec un serveur plus ancien, un petit hook dans chaque compte le dit. Tes autres hooks sont conservés ; les sessions déjà ouvertes en profitent à leur prochain redémarrage."
        >
          <span className="inline-form">
            <button type="button" onClick={() => hooksAll(true)} disabled={hooksBusy || hosts.length === 0}>
              {hooksBusy ? 'Installation…' : 'Installer sur tous les comptes'}
            </button>
            <button type="button" onClick={() => hooksAll(false)} disabled={hooksBusy || hosts.length === 0}>
              Retirer
            </button>
          </span>
        </Row>
        {hooksResult && <p className={hooksResult.errors ? 'callout warn' : 'small muted'}>{hooksResult.text}</p>}
        <Row label="Sur les nouveaux comptes et machines" help="L’installer dans les comptes créés depuis l’app, et dans tous les comptes d’une machine qu’on vient d’appairer.">
          <input
            type="checkbox"
            className="toggle"
            checked={settings.activityHooks}
            onChange={(e) => set({ activityHooks: e.target.checked })}
          />
        </Row>
        <Row
          label="Notifications système"
          help="Quand Claude a fini ou attend ta réponse, quand une session s’arrête ou perd Remote Control, sur toutes les machines. Pas pour la fenêtre que tu as sous les yeux."
        >
          <span className="inline-form">
            <button type="button" onClick={testNotification}>
              Tester
            </button>
            <input type="checkbox" className="toggle" checked={settings.notify} onChange={(e) => set({ notify: e.target.checked })} />
          </span>
        </Row>
        {tested && <p className="small muted">{tested}</p>}
      </section>

      <section className="card">
        <h3>Favoris</h3>
        {settings.favorites.length === 0 && (
          <p className="small muted">
            Aucun. Clic droit sur une session → « Ajouter aux favoris », ou la case dans « Nouvelle session ».
          </p>
        )}
        {settings.favorites.map((favorite) => (
          <Row
            key={favorite.id}
            label={favorite.name}
            help={`${hosts.find((h) => h.id === favorite.hostId)?.label ?? 'machine retirée'} · ${favorite.account} · ${favorite.cwd}`}
          >
            <span className="inline-form">
              <button
                type="button"
                onClick={async () => {
                  const name = await askText('Nom du favori', favorite.name)
                  if (name?.trim()) set({ favorites: settings.favorites.map((f) => (f.id === favorite.id ? { ...f, name: name.trim() } : f)) })
                }}
              >
                Renommer
              </button>
              <button type="button" className="tone-stop" onClick={() => set({ favorites: settings.favorites.filter((f) => f.id !== favorite.id) })}>
                Retirer
              </button>
            </span>
          </Row>
        ))}
      </section>

      <section className="card">
        <h3>Raccourcis clavier</h3>
        {(
          [
            [`${MOD} K`, 'Aller à une page, une machine, un compte, une session ou un favori'],
            [`${MOD} 1`, 'Remote Control'],
            [`${MOD} 2`, 'Usage'],
            [`${MOD} ,`, 'Paramètres'],
            [`${MOD} N`, 'Appairer une machine'],
            [`F5 ou ${MOD} R`, 'Actualiser tout'],
            ['Échap', 'Fermer une fenêtre ou la palette'],
          ] as const
        ).map(([keys, what]) => (
          <Row key={keys} label={what}>
            {keys.split(' ou ').map((combo, i) => (
              <span key={combo}>
                {i > 0 && <span className="muted small"> ou </span>}
                {combo.split(' ').map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </span>
            ))}
          </Row>
        ))}
      </section>

      <section className="card">
        <h3>SSH</h3>
        <Row label="Clé par défaut" help="Utilisée pour les machines qui n’en choisissent pas une (page de la machine).">
          <span className="inline-form">
            <select value={settings.defaultSshKey ?? ''} onChange={(e) => set({ defaultSshKey: e.target.value || null })}>
              <option value="">Celle de ssh par défaut</option>
              {keys.data?.map((key) => (
                <option key={key.path} value={key.path}>
                  {key.path} ({key.kind.replace('ssh-', '')})
                </option>
              ))}
            </select>
            <button type="button" onClick={createKey} disabled={action.busy !== null}>
              Créer une clé
            </button>
          </span>
        </Row>
        <Row
          label="Accepter les nouvelles machines"
          help="Fait confiance à la clé d’une machine à la première connexion, sans poser la question. Une clé qui change est toujours refusée."
        >
          <input
            type="checkbox"
            className="toggle"
            checked={settings.sshAcceptNewHostKeys}
            onChange={(e) => set({ sshAcceptNewHostKeys: e.target.checked })}
          />
        </Row>
      </section>

      <section className="card">
        <h3>Mises à jour</h3>
        <Row label="Vérifier automatiquement" help="Au démarrage puis toutes les 6 h, sur les releases GitHub.">
          <input type="checkbox" className="toggle" checked={settings.autoUpdate} onChange={(e) => set({ autoUpdate: e.target.checked })} />
        </Row>
        <Row label="Version installée">
          <code>v{version}</code>
        </Row>
      </section>

      <section className="card">
        <h3>Ajouter une machine Linux</h3>
        <p className="small muted">
          À lancer sur la machine : installe tmux, Claude Code, Tailscale et le serveur, puis affiche un code d’appairage.
        </p>
        <div className="row command">
          <code className="grow wrap">{INSTALL_COMMAND}</code>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(INSTALL_COMMAND).catch(() => {})
              setCopied(true)
              setTimeout(() => setCopied(false), 2_000)
            }}
          >
            {copied ? 'Copié' : 'Copier'}
          </button>
        </div>
      </section>

      <section className="card">
        <h3>Données</h3>
        <Row
          label="Dossier de l’app"
          help={`${hosts.length} machine(s) appairée(s), les réglages. Les jetons des machines sont dans le trousseau du système (Gestionnaire d’identifiants sous Windows, Trousseau sous macOS, Secret Service sous Linux).`}
        >
          <button type="button" onClick={() => action.run('folder', api.openDataFolder)}>
            Ouvrir le dossier
          </button>
        </Row>
      </section>

      <section className="card">
        <h3>À propos</h3>
        <p className="small">
          Claude Manager v{version}. Client de <code>remote-control-conductor-server</code> (MIT), dont une partie du code
          est reprise de remote-control-conductor.
        </p>
        <button type="button" onClick={() => action.run('github', api.openProjectPage)}>
          Page GitHub
        </button>
      </section>
    </div>
  )
}
