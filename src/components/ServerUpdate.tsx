import { useState } from 'react'

import { api, type RemoteHost } from '../api'
import { SERVER_VERSION } from '../serverVersion'
import { ErrorText, useAction } from './ui'
import { ask } from '../dialogs'

/** Puts the server version the app knows on the machine, over ssh. */
export function ServerUpdate({ host }: { host: RemoteHost }) {
  const action = useAction()
  const [done, setDone] = useState<string | null>(null)

  async function update() {
    const sure = await ask(
      `Mettre à jour le serveur de ${host.label} en ${SERVER_VERSION} ? L’app s’y connecte en SSH, télécharge cette version (SHA-256 vérifié) et redémarre le service : les sessions Claude continuent.`,
    )
    if (!sure) return
    const version = await action.run('update', () => api.serverUpdate(host.id))
    if (version) setDone(version)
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
