import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, type RemoteHost } from '../api'
import { SERVER_VERSION } from '../serverVersion'
import { ErrorText, useAction } from './ui'
import { ask } from '../dialogs'

/** Puts the server version the app knows on the machine, over ssh. */
export function ServerUpdate({ host }: { host: RemoteHost }) {
  const action = useAction()
  const queryClient = useQueryClient()
  const [done, setDone] = useState<string | null>(null)

  async function update() {
    const sure = await ask(
      `Mettre à jour le serveur de ${host.label} en ${SERVER_VERSION} ? L’app s’y connecte en SSH, télécharge cette version (SHA-256 vérifié) et redémarre le service : les sessions Claude continuent.`,
    )
    if (!sure) return
    const version = await action.run('update', () => api.serverUpdate(host.id))
    if (!version) return
    setDone(version)
    // Then what depends on the version (badges, cards) catches up.
    setTimeout(() => {
      for (const key of ['info', 'security', 'clients']) void queryClient.invalidateQueries({ queryKey: [key, host.id] })
    }, 3000)
  }

  if (done) return <span className="small ok-text">Serveur mis à jour : {done}.</span>
  return (
    <>
      <button type="button" className="primary" onClick={update} disabled={action.busy !== null}>
        {action.busy ? 'Mise à jour…' : `Mettre à jour le serveur (${SERVER_VERSION})`}
      </button>
      <ErrorText error={action.error} />
    </>
  )
}

/**
 * Uninstalling the server from the machine, in a console there: the script
 * asks about each program installed with it (No by default). Then the
 * machine can leave the app.
 */
export function ServerUninstall({ host, onRemove }: { host: RemoteHost; onRemove: () => void }) {
  const action = useAction()
  const [opened, setOpened] = useState(false)

  async function start() {
    const sure = await ask(
      `Désinstaller le serveur de ${host.label} ? Une console s’ouvre sur la machine : elle arrête le service et retire le serveur, puis demande pour chaque programme installé avec lui (Tailscale, tmux, Claude Code, le dossier des comptes…) s’il faut le retirer aussi. Non par défaut.`,
      { ok: 'Désinstaller' },
    )
    if (!sure) return
    const done = await action.run('uninstall', () => api.serverUninstall(host.id).then(() => true))
    if (done) setOpened(true)
  }

  return (
    <div className="uninstall small">
      {opened ? (
        <span>
          Quand la console a fini :{' '}
          <button type="button" className="link danger-text" onClick={onRemove}>
            retirer {host.label} de l’app
          </button>
        </span>
      ) : (
        <button type="button" className="link muted" onClick={start} disabled={action.busy !== null}>
          Désinstaller le serveur de cette machine…
        </button>
      )}
      <ErrorText error={action.error} />
    </div>
  )
}
