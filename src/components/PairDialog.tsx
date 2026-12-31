import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type PairingPreview, type RemoteHost, type TailnetPeer, type WslDistro } from '../api'
import { Badge, ErrorText, Modal, useAction } from './ui'

/** Prepares a Linux machine in one go: see scripts/install-linux.sh. */
export const INSTALL_COMMAND =
  'curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | bash'

/**
 * Pairing a machine; or, with `repair`, a paired one again (its server reinstalled, its token lost): it keeps
 * its name, icon and settings, whatever its new certificate.
 */
export function PairDialog({
  onClose,
  onPaired,
  repair = null,
}: {
  onClose: () => void
  onPaired: (host: RemoteHost) => void
  repair?: RemoteHost | null
}) {
  const [code, setCode] = useState('')
  const [label, setLabel] = useState('')
  const [preview, setPreview] = useState<PairingPreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const action = useAction()
  const [copied, setCopied] = useState(false)
  const [overSsh, setOverSsh] = useState(false)
  const [sshTarget, setSshTarget] = useState('')
  const target = parseTarget(sshTarget)
  const here = useQuery({ queryKey: ['localMachine'], queryFn: api.localMachine, enabled: repair !== null })
  // This PC, paired as such or reached by SSH: paired again, it needs no SSH.
  const repairHere = repair !== null && (repair.local === true || (here.data?.server === true && onThisPc(repair)))

  async function copyInstall() {
    try {
      await navigator.clipboard.writeText(INSTALL_COMMAND)
      setCopied(true)
      setTimeout(() => setCopied(false), 2_000)
    } catch {
      // Selecting the text by hand still works.
    }
  }

  async function check(text: string) {
    setCode(text)
    setPreview(null)
    setPreviewError(null)
    if (!text.trim()) return
    try {
      setPreview(await api.pairingPreview(text.trim()))
    } catch (caught) {
      setPreviewError(errorMessage(caught))
    }
  }

  async function pair() {
    const host = await action.run('pair', () =>
      api.hostPair(code.trim(), label.trim() || null, overSsh && target ? target : null, repair?.id ?? null),
    )
    if (host) onPaired(host)
  }

  /** This PC or a WSL distribution: its code is made right here, nothing to paste. */
  async function pairHere() {
    if (!repair) return
    const host = await action.run('here', () =>
      repairHere ? api.localPair(null, repair.id) : api.wslPair(repair.wslDistro!, repair.sshUser, null, repair.id),
    )
    if (host) onPaired(host)
  }

  /** A machine ssh gets into: its server makes the code there, nothing to copy. */
  const repairSsh = repair && !repairHere && !repair.wslDistro ? (repair.sshHost ?? repair.hostname) : null
  async function codeOverSsh() {
    if (!repair || !repairSsh) return
    const fetched = await action.run('ssh', () => api.pairingCodeOverSsh(repair.sshUser, repairSsh))
    if (fetched) await check(fetched)
  }

  if (repair)
    return (
      <Modal title={`Appairer à nouveau : ${repair.label}`} onClose={onClose}>
        <p className="small muted">
          Le serveur a été réinstallé, ou l’app a perdu son accès : un nouveau code la rattache à cette machine, qui garde son
          nom, son icône et ses réglages.
        </p>
        {repairHere || repair.wslDistro ? (
          <p>
            <button type="button" className="primary" onClick={pairHere} disabled={action.busy !== null}>
              {action.busy === 'here' ? 'Appairage…' : repairHere ? 'Appairer ce PC à nouveau' : `Appairer ${repair.wslDistro} à nouveau`}
            </button>{' '}
            <span className="small muted">
              le code est demandé au serveur directement, sans rien recopier.
              {repairHere && !repair.local && ' Ses terminaux, fichiers et commandes tourneront ensuite ici, sans SSH.'}
            </span>
          </p>
        ) : (
          <>
            <p>
              <button type="button" className="primary" onClick={codeOverSsh} disabled={action.busy !== null}>
                {action.busy === 'ssh' ? 'Connexion…' : 'Obtenir le code par SSH'}
              </button>{' '}
              <span className="small muted">
                {repair.sshUser ? `${repair.sshUser}@` : ''}
                {repairSsh} : le serveur fait le code, il s’affiche ci-dessous.
              </span>
            </p>
            <p className="small">
              Sinon, sur la machine, relance la commande d’installation (elle ne refait que ce qui manque) ou{' '}
              <code>remote-control-conductor-server pair</code>, et colle le code qu’elle affiche :
            </p>
          </>
        )}
        <label className="field">
          {repairHere || repair.wslDistro ? 'Ou colle un code d’appairage' : 'Code d’appairage'}
          <textarea rows={3} value={code} onChange={(e) => check(e.target.value)} spellCheck={false} autoFocus />
        </label>
        <ErrorText error={previewError} />
        {preview && (
          <div className="callout">
            <div>
              Adresses : <code>{preview.addresses.join(', ')}</code>
            </div>
            <div>
              Empreinte du certificat : <code className="wrap">{preview.fingerprint}</code>
            </div>
            {preview.fingerprint !== repair.fingerprint && (
              <p className="small warn-text">Ce n’est plus le même certificat : normal après une réinstallation, sinon vérifie-le.</p>
            )}
          </div>
        )}
        <ErrorText error={action.error} />
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="button" className="primary" disabled={!preview || action.busy !== null} onClick={pair}>
            {action.busy === 'pair' ? 'Appairage…' : 'Appairer avec ce code'}
          </button>
        </div>
      </Modal>
    )

  return (
    <Modal title="Appairer une machine" onClose={onClose}>
      <LocalMachine onPaired={onPaired} />
      <ol className="steps">
        <li>
          Sur la machine Linux, lance cette commande. Elle te demande comment l'app joindra la machine (Tailscale,
          réseau local ou SSH seulement) et si Claude doit tourner sous un utilisateur dédié, sans sudo. Elle installe
          ensuite tmux, Claude Code et le serveur, puis affiche un code d'appairage. Sur un compte sans sudo, elle
          installe tout dans ce compte :
          <div className="row command">
            <code className="grow wrap">{INSTALL_COMMAND}</code>
            <button type="button" onClick={copyInstall}>
              {copied ? 'Copié' : 'Copier'}
            </button>
          </div>
        </li>
        <li>
          Colle ici le code qu'elle affiche (valable 10 minutes, une seule fois). Expiré ? Relance la même commande.
        </li>
      </ol>
      <WslMachines onPaired={onPaired} />
      <TailnetMachines onCode={check} />
      <label className="field">
        Code d'appairage
        <textarea rows={3} value={code} onChange={(e) => check(e.target.value)} spellCheck={false} autoFocus />
      </label>
      <ErrorText error={previewError} />
      {preview && (
        <div className="callout">
          <div>
            Adresses : <code>{preview.addresses.join(', ')}</code>
          </div>
          <div>
            Empreinte du certificat : <code className="wrap">{preview.fingerprint}</code>
          </div>
          <p className="small muted">Vérifie qu'elle correspond à celle affichée par le serveur.</p>
        </div>
      )}
      <label className="row small">
        <input type="checkbox" checked={overSsh} onChange={(e) => setOverSsh(e.target.checked)} />
        <span>
          <strong>Par un tunnel SSH</strong> : la machine a été installée en mode « SSH seulement », son serveur n'écoute
          qu'elle-même. L'app ouvre un tunnel SSH (par clé) à chaque fois qu'elle en a besoin.
        </span>
      </label>
      {overSsh && (
        <label className="field">
          Connexion SSH
          <input
            value={sshTarget}
            onChange={(e) => setSshTarget(e.target.value)}
            placeholder="utilisateur@machine (l'adresse que tu donnes à ssh)"
            spellCheck={false}
          />
          {sshTarget.trim() && !target && <span className="error small">Forme attendue : utilisateur@machine, ou machine.</span>}
        </label>
      )}
      <label className="field">
        Nom (facultatif)
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="nom de la machine par défaut" />
      </label>
      <ErrorText error={action.error} />
      <div className="actions">
        <button type="button" className="ghost" onClick={onClose}>
          Annuler
        </button>
        <button
          type="button"
          className="primary"
          disabled={!preview || action.busy !== null || (overSsh && !target)}
          onClick={pair}
        >
          {action.busy ? 'Appairage…' : 'Appairer'}
        </button>
      </div>
    </Modal>
  )
}

/** `user@host` or `host`, as ssh takes them; null when it isn't one. */
export function parseTarget(text: string): { user: string | null; host: string } | null {
  const match = /^(?:([a-z_][a-z0-9_.-]{0,31})@)?([A-Za-z0-9][A-Za-z0-9.-]{0,252}|[0-9a-fA-F:]+)$/.exec(text.trim())
  return match ? { user: match[1] ?? null, host: match[2] } : null
}

/** The host part of `host:port` or `[v6]:port`, lowercased. */
function hostPart(address: string): string {
  const bracketed = /^\[([^\]]+)\]/.exec(address)
  if (bracketed) return bracketed[1].toLowerCase()
  return (address.split(':').length === 2 ? address.slice(0, address.lastIndexOf(':')) : address).toLowerCase()
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])

/**
 * Pure: a host whose server runs on this PC, paired before as a machine reached by SSH: on this PC's own
 * address, with no tunnel and no WSL.
 */
export function onThisPc(host: RemoteHost): boolean {
  return (
    !host.local &&
    !host.wslDistro &&
    host.tunnelPort == null &&
    host.addresses.length > 0 &&
    host.addresses.every((address) => LOOPBACK.has(hostPart(address)))
  )
}

/** Pure: the paired host a tailnet device is, by address or name. */
export function pairedAs(peer: TailnetPeer, hosts: RemoteHost[]): RemoteHost | undefined {
  const names = new Set([...peer.addresses, peer.dnsName, peer.name].map((name) => name.toLowerCase()))
  return hosts.find(
    (host) => host.addresses.some((address) => names.has(hostPart(address))) || names.has(host.hostname.toLowerCase()),
  )
}

/**
 * The Linux and macOS machines of the tailnet, as this PC's Tailscale sees
 * them: which are paired, which run a server (whose code can be fetched
 * over ssh), which need the install command.
 */
function TailnetMachines({ onCode }: { onCode: (code: string) => void }) {
  const [open, setOpen] = useState(false)
  const [user, setUser] = useState('')
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: api.hostsList })
  const peers = useQuery({ queryKey: ['tailnetPeers'], queryFn: api.tailnetPeers, enabled: open })
  const action = useAction()

  async function fetchCode(peer: TailnetPeer) {
    const code = await action.run(peer.name, () => api.pairingCodeOverSsh(user.trim() || null, peer.dnsName || peer.addresses[0]))
    if (code) onCode(code)
  }

  if (!open)
    return (
      <p className="small">
        <button type="button" className="link" onClick={() => setOpen(true)}>
          Chercher dans mon Tailnet…
        </button>{' '}
        <span className="muted">les machines qui ont déjà un serveur donnent leur code par SSH, sans le recopier.</span>
      </p>
    )
  const machines = (peers.data ?? []).filter((peer) => peer.os === 'linux' || peer.os === 'macOS')
  return (
    <div className="callout small">
      <div className="row">
        <strong className="grow">Machines de ton Tailnet</strong>
        <input
          value={user}
          onChange={(e) => setUser(e.target.value)}
          placeholder="utilisateur SSH (par défaut : le tien)"
          aria-label="Utilisateur SSH"
          spellCheck={false}
        />
        <button type="button" onClick={() => peers.refetch()} disabled={peers.isFetching}>
          {peers.isFetching ? 'Recherche…' : 'Actualiser'}
        </button>
      </div>
      {peers.isLoading && <p className="muted">Recherche…</p>}
      {peers.isError && <p className="error">{errorMessage(peers.error)}</p>}
      {peers.isSuccess && machines.length === 0 && <p className="muted">Aucune machine Linux ou macOS dans le Tailnet.</p>}
      <table className="table">
        <tbody>
          {machines.map((peer) => {
            const paired = pairedAs(peer, hosts.data ?? [])
            return (
              <tr key={peer.dnsName || peer.name}>
                <td>
                  <strong>{peer.name}</strong> <span className="muted">{peer.addresses[0]}</span>
                </td>
                <td>
                  {paired ? (
                    <Badge tone="ok">appairée : {paired.label}</Badge>
                  ) : !peer.online ? (
                    <span className="muted">hors ligne</span>
                  ) : peer.server ? (
                    <Badge tone="ok">serveur détecté</Badge>
                  ) : (
                    <span className="muted">pas de serveur : lance la commande d’installation dessus</span>
                  )}
                </td>
                <td className="actions">
                  {!paired && peer.online && peer.server && (
                    <button type="button" onClick={() => fetchCode(peer)} disabled={action.busy !== null}>
                      {action.busy === peer.name ? 'Connexion…' : 'Obtenir le code par SSH'}
                    </button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <ErrorText error={action.error} />
    </div>
  )
}

/**
 * The computer the app runs on (Linux, macOS): the server installed here (Linux), for this user, on 127.0.0.1
 * only, then paired in one click. Its terminals and files then need no ssh. A host paired before that is this
 * PC, reached by SSH, is paired again as it: it keeps its name, icon and settings.
 */
function LocalMachine({ onPaired }: { onPaired: (host: RemoteHost) => void }) {
  const [watchUntil, setWatchUntil] = useState(0)
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: api.hostsList })
  const here = useQuery({
    queryKey: ['localMachine'],
    queryFn: api.localMachine,
    refetchInterval: () => (Date.now() < watchUntil ? 3_000 : false),
  })
  const action = useAction()

  async function install() {
    const done = await action.run('install', () => api.localInstall().then(() => true))
    if (done) setWatchUntil(Date.now() + INSTALL_WATCH)
  }

  const paired = (hosts.data ?? []).find((host) => host.local)
  const overSsh = paired ? undefined : (hosts.data ?? []).find(onThisPc)

  async function pair() {
    const host = await action.run('pair', () => api.localPair(null, overSsh?.id ?? null))
    if (host) onPaired(host)
  }

  // Neither Linux nor macOS.
  if (!here.data) return null
  const installable = here.data.installable
  return (
    <div className="callout small">
      <div className="row">
        <span className="grow">
          <strong>Ce PC</strong>
          <span className="muted">
            {' '}
            · Claude tourne ici, sous ton utilisateur{here.data.user ? ` (${here.data.user})` : ''} : terminaux et fichiers sans
            SSH{installable ? ', serveur joignable seulement depuis ce PC' : ''}.
          </span>
        </span>
        {paired ? (
          <Badge tone="ok">appairé : {paired.label}</Badge>
        ) : here.data.server ? (
          <>
            {installable && (
              <button type="button" className="link" onClick={install} disabled={action.busy !== null}>
                Réinstaller
              </button>
            )}
            <button type="button" className="primary" onClick={pair} disabled={action.busy !== null}>
              {action.busy === 'pair' ? 'Appairage…' : 'Appairer ce PC'}
            </button>
          </>
        ) : installable ? (
          <button type="button" className="primary" onClick={install} disabled={action.busy !== null}>
            Installer sur ce PC
          </button>
        ) : null}
      </div>
      {overSsh && here.data.server && (
        <p className="muted">
          « {overSsh.label} » est ce PC, joint par SSH : l’appairer ici le garde (nom, icône, réglages) et lui retire SSH.
        </p>
      )}
      {!paired && !here.data.server && !installable && (
        <p className="muted">
          Sur Mac, l’app n’installe pas le serveur : mets remote-control-conductor-server dans ~/.local/bin et lance-le, puis
          « Appairer ce PC » apparaît ici.
        </p>
      )}
      {!here.data.tmux && !installable && <p className="warn-text">tmux manque sur ce Mac : brew install tmux.</p>}
      {!paired && !here.data.server && installable && (
        <p className="muted">
          Une console installe {here.data.tmux ? '' : 'tmux, '}Claude Code et le serveur (ton mot de passe sudo peut être demandé
          une fois), puis « Appairer ce PC » apparaît ici.
        </p>
      )}
      {Date.now() < watchUntil && !here.data.server && <p className="muted">Une console travaille… la suite apparaît ici quand elle a fini.</p>}
      <ErrorText error={action.error} />
    </div>
  )
}

/** How long to keep looking after the install console opens. */
const INSTALL_WATCH = 5 * 60 * 1000

/**
 * The distributions seen with the server: whether one has it is only
 * checked while it runs (checking would start it), and WSL stops a
 * distribution soon after its last console closes.
 */
const SEEN_KEY = 'wslServers'
function seenServers(): string[] {
  try {
    const seen: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]')
    return Array.isArray(seen) ? seen.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

/**
 * This PC's WSL distributions (Windows): installing the server in one, in
 * a console, then pairing with it in one click, through 127.0.0.1.
 */
function WslMachines({ onPaired }: { onPaired: (host: RemoteHost) => void }) {
  const [watchUntil, setWatchUntil] = useState(0)
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: api.hostsList })
  const distros = useQuery({
    queryKey: ['wslDistros'],
    queryFn: api.wslDistros,
    refetchInterval: () => (Date.now() < watchUntil ? 4_000 : false),
  })
  const action = useAction()

  async function install(distro: WslDistro) {
    const done = await action.run(`install-${distro.name}`, () => api.wslInstall(distro.name).then(() => true))
    if (done) setWatchUntil(Date.now() + INSTALL_WATCH)
  }

  async function create(name: string, folder: string) {
    const done = await action.run('create', () => api.wslCreate(name, folder).then(() => true))
    if (done) setWatchUntil(Date.now() + INSTALL_WATCH)
    return Boolean(done)
  }

  async function pair(distro: WslDistro) {
    const host = await action.run(`pair-${distro.name}`, () => api.wslPair(distro.name, distro.serverUser, null))
    if (host) onPaired(host)
  }

  // Not Windows, or no WSL.
  if (!distros.data) return null
  const seen = seenServers()
  const found = distros.data.filter((distro) => distro.server && !seen.includes(distro.name)).map((distro) => distro.name)
  if (found.length) localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, ...found]))
  // Stopped, but seen with the server: pairing starts it.
  const list = distros.data.map((distro) =>
    distro.server === null && seen.includes(distro.name) ? { ...distro, server: true } : distro,
  )
  return (
    <div className="callout small">
      <strong>Ce PC : WSL</strong>
      <span className="muted">
        {' '}
        · Claude tourne dans une distribution Linux de ce PC, joignable seulement depuis lui. Il y voit aussi tes fichiers
        Windows (/mnt/c).
      </span>
      <table className="table">
        <tbody>
          {list.map((distro) => {
            const paired = (hosts.data ?? []).find((host) => host.wslDistro === distro.name)
            return (
              <tr key={distro.name}>
                <td>
                  <strong>{distro.name}</strong> {distro.default && <span className="muted">(par défaut)</span>}
                </td>
                <td>
                  {paired ? (
                    <Badge tone="ok">appairée : {paired.label}</Badge>
                  ) : distro.version !== 2 ? (
                    <span className="muted">WSL 1 : le serveur demande WSL 2 (wsl --set-version {distro.name} 2)</span>
                  ) : distro.server ? (
                    <Badge tone="ok">serveur installé</Badge>
                  ) : distro.running ? (
                    <span className="muted">pas de serveur</span>
                  ) : (
                    <span className="muted">arrêtée</span>
                  )}
                </td>
                <td className="actions">
                  {!paired && distro.version === 2 && distro.server && (
                    <>
                      <button type="button" className="link" onClick={() => install(distro)} disabled={action.busy !== null}>
                        Réinstaller
                      </button>
                      <button type="button" className="primary" onClick={() => pair(distro)} disabled={action.busy !== null}>
                        {action.busy === `pair-${distro.name}` ? 'Appairage…' : 'Appairer'}
                      </button>
                    </>
                  )}
                  {!paired && distro.version === 2 && !distro.server && (
                    <button type="button" onClick={() => install(distro)} disabled={action.busy !== null}>
                      Installer le serveur
                    </button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <NewDistro busy={action.busy !== null} onCreate={create} />
      {Date.now() < watchUntil && (
        <p className="muted">
          Une console travaille (téléchargement, installation, questions). Quand elle a fini, la suite apparaît ici.
        </p>
      )}
      <ErrorText error={action.error} />
    </div>
  )
}

/** A new distribution just for Claude: Ubuntu, in a folder of one's choice. */
function NewDistro({ busy, onCreate }: { busy: boolean; onCreate: (name: string, folder: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('claude-manager')
  const [folder, setFolder] = useState<string | null>(null)
  const defaultFolder = useQuery({ queryKey: ['wslDefaultFolder', name], queryFn: () => api.wslDefaultFolder(name), enabled: open })
  const shownFolder = folder ?? defaultFolder.data ?? ''

  if (!open)
    return (
      <p>
        <button type="button" className="link" onClick={() => setOpen(true)}>
          Nouvelle distribution pour Claude…
        </button>
      </p>
    )
  return (
    <form
      className="stack"
      onSubmit={async (event) => {
        event.preventDefault()
        if (await onCreate(name.trim(), shownFolder.trim())) setOpen(false)
      }}
    >
      <p className="muted">
        Une Ubuntu 24.04 à part, rien que pour Claude : environ 2 Go une fois Claude installé. Pour la supprimer plus tard :
        wsl --unregister {name || '<nom>'} (efface tout ce qu’elle contient).
      </p>
      <label>
        Nom <input aria-label="Nom de la distribution" value={name} onChange={(event) => setName(event.target.value)} spellCheck={false} />
      </label>
      <label>
        Dossier <input aria-label="Dossier de la distribution" value={shownFolder} onChange={(event) => setFolder(event.target.value)} spellCheck={false} />
      </label>
      <div className="row">
        <button type="submit" className="primary" disabled={busy || !name.trim() || !shownFolder.trim()}>
          Créer
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Annuler
        </button>
      </div>
    </form>
  )
}
