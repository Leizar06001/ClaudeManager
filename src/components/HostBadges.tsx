import { useQuery } from '@tanstack/react-query'

import { api, isMissingRoute, type RemoteHost } from '../api'
import type { Selection } from '../App'
import { hostBadges, type HostBadge } from '../serverVersion'

/** What calls for doing something on the machine (shared queries). */
export function useHostBadges(host: RemoteHost): HostBadge[] {
  const info = useQuery({ queryKey: ['info', host.id], queryFn: () => api.hostInfo(host.id) })
  const security = useQuery({
    queryKey: ['security', host.id],
    queryFn: () => api.hostSecurity(host.id),
    staleTime: 5 * 60_000,
    retry: (count: number, error: unknown) => !isMissingRoute(error) && count < 2,
  })
  return hostBadges(info.data, security.data)
}

/**
 * The machine's badges, each leading to where it's dealt with. `first`:
 * only the most important, the others in its tooltip (the sidebar).
 * Spans, not buttons: they may sit in a button.
 */
export function HostBadges({
  host,
  onSelect,
  first = false,
}: {
  host: RemoteHost
  onSelect: (selection: Selection) => void
  first?: boolean
}) {
  const badges = useHostBadges(host)
  const shown = first ? badges.slice(0, 1) : badges
  return (
    <>
      {shown.map((badge) => (
        <span
          key={badge.label}
          role="link"
          tabIndex={0}
          className={`badge ${badge.tone} badge-link`}
          title={first ? badges.map((each) => each.title).join('\n') : badge.title}
          onClick={(event) => {
            event.stopPropagation()
            onSelect({ kind: 'host', hostId: host.id, focus: badge.focus })
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.stopPropagation()
            onSelect({ kind: 'host', hostId: host.id, focus: badge.focus })
          }}
        >
          {badge.label}
          {first && badges.length > 1 ? ` +${badges.length - 1}` : ''}
        </span>
      ))}
    </>
  )
}
