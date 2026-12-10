import { useQueries } from '@tanstack/react-query'

import { api, isMissingRoute, type RemoteHost } from '../api'
import { hostAlerts } from '../serverVersion'
import { ServerUpdate } from './ServerUpdate'

/** What needs a look on the machines: a server to update, security worth fixing. */
export function HostAlerts({ hosts }: { hosts: RemoteHost[] }) {
  const infos = useQueries({
    queries: hosts.map((host) => ({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })),
  })
  const securities = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['security', host.id],
      queryFn: () => api.hostSecurity(host.id),
      staleTime: 5 * 60_000,
      retry: (count: number, error: unknown) => !isMissingRoute(error) && count < 2,
    })),
  })
  const rows = hosts.flatMap((host, index) =>
    hostAlerts(infos[index]?.data, securities[index]?.data).map((alert) => ({ host, alert })),
  )
  if (rows.length === 0) return null
  return (
    <section className="card alerts">
      <h3>À voir</h3>
      <table className="table">
        <tbody>
          {rows.map(({ host, alert }) => (
            <tr key={`${host.id}/${alert.text}`}>
              <td>
                <strong>{host.label}</strong>
              </td>
              <td className={alert.kind === 'update' ? '' : 'warn-text'}>{alert.text}</td>
              <td className="actions">{alert.kind === 'update' && <ServerUpdate host={host} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
