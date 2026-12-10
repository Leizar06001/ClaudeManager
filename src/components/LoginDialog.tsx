import { useState } from 'react'

import { api, type LoginStart, type RemoteHost } from '../api'
import { ErrorText, Modal, useAction } from './ui'

/** Signs an account in on the host: Claude's page opens here, the code goes back to the host. */
export function LoginDialog({
  host,
  account,
  switching,
  onClose,
}: {
  host: RemoteHost
  account: string
  switching?: boolean
  onClose: () => void
}) {
  const [login, setLogin] = useState<LoginStart | null>(null)
  const [code, setCode] = useState('')
  const action = useAction()

  async function start() {
    const started = await action.run('start', () => api.loginStart({ hostId: host.id, account }))
    if (started) setLogin(started)
  }

  async function submit() {
    if (!login) return
    const done = await action.run('submit', () => api.loginSubmit(host.id, login.loginId, code))
    if (done) onClose()
  }

  function close() {
    if (login) void api.loginCancel(host.id, login.loginId).catch(() => {})
    onClose()
  }

  return (
    <Modal title={`Connecter « ${account} » sur ${host.label}`} onClose={close}>
      {switching && (
        <p className="callout">
          Le compte a été déconnecté. Ses sessions reprendront toutes seules une fois connecté au nouveau compte.
          Pense à te déconnecter de l'ancien compte dans ton navigateur si besoin.
        </p>
      )}
      <ol className="steps">
        <li>
          <button type="button" className="primary" onClick={start} disabled={action.busy !== null}>
            {login ? 'Rouvrir la page de connexion' : 'Ouvrir la page de connexion Claude'}
          </button>
        </li>
        <li>Connecte-toi avec le compte voulu, puis copie le code affiché.</li>
        <li>
          <label className="field">
            Code
            <input value={code} onChange={(e) => setCode(e.target.value)} disabled={!login} spellCheck={false} />
          </label>
        </li>
      </ol>
      {login && (
        <p className="small muted">
          Lien : <code className="wrap">{login.url}</code>
        </p>
      )}
      <ErrorText error={action.error} />
      <div className="actions">
        <button type="button" className="ghost" onClick={close}>
          Annuler
        </button>
        <button type="button" className="primary" disabled={!login || !code.trim() || action.busy !== null} onClick={submit}>
          {action.busy === 'submit' ? 'Connexion…' : 'Valider'}
        </button>
      </div>
    </Modal>
  )
}
