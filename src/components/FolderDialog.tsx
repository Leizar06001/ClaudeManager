import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost } from '../api'
import { ErrorText, Modal, shortPath } from './ui'

export interface FolderChoice {
  folder: string
  name: string | null
  trustFolder: boolean
  worktree: boolean
  favorite: boolean
}

/** Pick a folder on the host, for a new session or a Remote Control server. */
export function FolderDialog({
  host,
  title,
  submitLabel,
  forServer,
  error,
  busy,
  onSubmit,
  onClose,
}: {
  host: RemoteHost
  title: string
  submitLabel: string
  forServer?: boolean
  error: string | null
  busy: boolean
  onSubmit: (choice: FolderChoice) => void
  onClose: () => void
}) {
  const [path, setPath] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [trustFolder, setTrustFolder] = useState(true)
  const [worktree, setWorktree] = useState(false)
  const [favorite, setFavorite] = useState(false)
  const listing = useQuery({
    queryKey: ['dirs', host.id, path],
    queryFn: () => api.dirsList(host.id, path),
  })
  const data = listing.data

  return (
    <Modal title={title} onClose={onClose}>
      <div className="row">
        <button type="button" disabled={!data?.parent} onClick={() => data?.parent && setPath(data.parent)}>
          ↑
        </button>
        <code className="grow">{data ? shortPath(data.path, data.home) : '…'}</code>
      </div>
      {listing.isError && <p className="error">{errorMessage(listing.error)}</p>}
      <ul className="dir-list">
        {data?.entries.map((entry) => (
          <li key={entry.path}>
            <button type="button" className="ghost" onClick={() => setPath(entry.path)}>
              📁 {entry.name}
            </button>
          </li>
        ))}
        {data && data.entries.length === 0 && <li className="muted small">Aucun sous-dossier.</li>}
        {data?.truncated && <li className="muted small">… liste tronquée</li>}
      </ul>
      <label className="field">
        Nom {forServer ? 'du serveur' : 'de la session'} (facultatif)
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="nom du dossier par défaut" />
      </label>
      <label className="check">
        <input type="checkbox" checked={trustFolder} onChange={(e) => setTrustFolder(e.target.checked)} />
        Répondre oui à « Trust this folder? » (sinon Remote Control ne se connecte pas)
      </label>
      {forServer && (
        <label className="check">
          <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />
          Chaque session dans son propre git worktree
        </label>
      )}
      {!forServer && (
        <label className="check">
          <input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} />
          Ajouter ce dossier aux favoris (une session en un clic, depuis la barre latérale)
        </label>
      )}
      <ErrorText error={error} />
      <div className="actions">
        <button type="button" className="ghost" onClick={onClose}>
          Annuler
        </button>
        <button
          type="button"
          className="primary"
          disabled={!data || busy}
          onClick={() =>
            data && onSubmit({ folder: data.path, name: name.trim() || null, trustFolder, worktree, favorite })
          }
        >
          {busy ? '…' : `${submitLabel} ici`}
        </button>
      </div>
    </Modal>
  )
}
