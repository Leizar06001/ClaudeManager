import type { HostInfo, HostSecurity } from './api'

/** The server version (Claude Manager's fork) the app knows: Rust's remote::SERVER_VERSION, the install script's. */
export const SERVER_VERSION = '0.11.0-cm.3'

function parts(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-cm\.(\d+))?/.exec(version.trim())
  return match ? [match[1], match[2], match[3], match[4] ?? '0'].map(Number) : null
}

/** Pure: `version` is older than the one the app knows (upstream's, without -cm.N, counts as -cm.0). */
export function isOlder(version: string, than: string = SERVER_VERSION): boolean {
  const a = parts(version)
  const b = parts(than)
  if (!a || !b) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]
  return false
}

export const HOST_TAG = 'tag:claude-host'

export interface HostAlert {
  /** `update`: the server can be updated from the app. */
  kind: 'update' | 'security'
  text: string
}

/** Pure: what's worth saying about a machine, most important first. */
export function hostAlerts(info: HostInfo | undefined, security: HostSecurity | undefined): HostAlert[] {
  const alerts: HostAlert[] = []
  if (info && isOlder(info.serverVersion))
    alerts.push({ kind: 'update', text: `Mise à jour du serveur disponible : ${info.serverVersion} → ${SERVER_VERSION}` })
  if (!security) return alerts
  if (security.uid === 0) alerts.push({ kind: 'security', text: 'Claude tourne en root : il a tous les droits sur la machine' })
  else if (security.sudo) alerts.push({ kind: 'security', text: `Claude tourne sous ${security.user}, qui peut devenir root (sudo)` })
  if (security.mode === 'custom') alerts.push({ kind: 'security', text: 'Réseau personnalisé : vérifie qui peut joindre le serveur' })
  const tailscale = security.tailscale
  if (tailscale && !tailscale.running) alerts.push({ kind: 'security', text: 'Tailscale est installé mais arrêté' })
  if (tailscale?.running && !tailscale.tags.includes(HOST_TAG))
    alerts.push({
      kind: 'security',
      text: `Sans le tag ${HOST_TAG}, elle peut joindre tes autres appareils (Paramètres → Sécurité → Tailscale)`,
    })
  if (security.linger === false)
    alerts.push({ kind: 'security', text: 'Les sessions s’arrêtent quand l’utilisateur se déconnecte' })
  return alerts
}
