import { useQuery } from '@tanstack/react-query'
import { ArchiveRestore, Trash2 } from 'lucide-react'

import { api, errorMessage, type RemoteHost } from '../api'
import { useContextMenu } from './ContextMenu'
import { IconButton } from './IconButton'
import { ErrorText, formatBytes, useAction } from './ui'
import { ask } from '../dialogs'

/** `20261210-143000` → a readable date. */
function stampDate(stamp: string): string {
  const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(stamp)
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}` : stamp
}

export function ArchivesPanel({ host, account }: { host: RemoteHost; account: string }) {
  const ids = { hostId: host.id, account }
  const archived = useQuery({ queryKey: ['archived', host.id, account], queryFn: () => api.archivedList(ids) })
  const action = useAction()
  const menu = useContextMenu()

  return (
    <section className="card">
      <h3>Sessions archivées</h3>
      {archived.isError && <p className="error">{errorMessage(archived.error)}</p>}
      <ErrorText error={action.error} />
      <table className="table rows">
        <tbody>
          {archived.data?.map((item) => {
            const s = { ...ids, sessionId: item.id, archive: item.archive }
            const title = item.title ?? item.id.slice(0, 8)
            const restore = () => action.run('restore', () => api.archiveRestore(s))
            const remove = async () =>
              await ask(`Supprimer définitivement l'archive de « ${title} » ?`) &&
              action.run('delete', () => api.archiveDelete(s))
            return (
              <tr
                key={`${item.id}/${item.archive}`}
                onContextMenu={(event) =>
                  menu.open(event, [
                    menu.copySelection(),
                    'separator',
                    { label: 'Restaurer', onClick: restore, disabled: action.busy !== null },
                    { label: 'Supprimer…', onClick: remove, danger: true, disabled: action.busy !== null },
                    'separator',
                    menu.copy('Copier le dossier', item.cwd),
                    menu.copy("Copier l'ID de session", item.id),
                  ])
                }
              >
                <td className="grow">
                  <strong>{title}</strong>
                  <div className="small muted">
                    {item.cwd} · archivée le {stampDate(item.stamp)} · {formatBytes(item.sizeBytes)}
                  </div>
                </td>
                <td className="actions nowrap">
                  <IconButton icon={ArchiveRestore} tone="go" label="Restaurer" disabled={action.busy !== null} onClick={restore} />
                  <IconButton icon={Trash2} tone="stop" label="Supprimer définitivement" disabled={action.busy !== null} onClick={remove} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {archived.data?.length === 0 && <p className="muted">Aucune archive.</p>}
    </section>
  )
}
