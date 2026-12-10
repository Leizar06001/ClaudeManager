import { useState } from 'react'

import { api, errorMessage, type PairingPreview, type RemoteHost } from '../api'
import { ErrorText, Modal, useAction } from './ui'

/** Prepares a Linux machine in one go: see scripts/install-linux.sh. */
export const INSTALL_COMMAND =
  'curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | bash'

export function PairDialog({ onClose, onPaired }: { onClose: () => void; onPaired: (host: RemoteHost) => void }) {
  const [code, setCode] = useState('')
  const [label, setLabel] = useState('')
  const [preview, setPreview] = useState<PairingPreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const action = useAction()
  const [copied, setCopied] = useState(false)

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
    const host = await action.run('pair', () => api.hostPair(code.trim(), label.trim() || null))
    if (host) onPaired(host)
  }

  return (
    <Modal title="Appairer une machine" onClose={onClose}>
      <ol className="steps">
        <li>
          Sur la machine Linux, lance cette commande. Elle te demande comment l'app joindra la machine (Tailscale,
          réseau local ou SSH seulement) et si Claude doit tourner sous un utilisateur dédié, sans sudo. Elle installe
          ensuite tmux, Claude Code et le serveur, puis affiche un code d'appairage :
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
      <label className="field">
        Nom (facultatif)
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="nom de la machine par défaut" />
      </label>
      <ErrorText error={action.error} />
      <div className="actions">
        <button type="button" className="ghost" onClick={onClose}>
          Annuler
        </button>
        <button type="button" className="primary" disabled={!preview || action.busy !== null} onClick={pair}>
          {action.busy ? 'Appairage…' : 'Appairer'}
        </button>
      </div>
    </Modal>
  )
}
