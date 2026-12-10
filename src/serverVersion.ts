import type { HostInfo, HostSecurity } from './api'

/** The server version (Claude Manager's fork) the app knows: Rust's remote::SERVER_VERSION, the install script's. */
export const SERVER_VERSION = '0.11.0-cm.4'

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

/** Where on a machine's page a badge leads. */
export type HostFocus = 'machine' | 'security'

export interface HostBadge {
  label: string
  /** The whole story, on hover. */
  title: string
  tone: 'info' | 'warn'
  focus: HostFocus
}

/**
 * Pure: what calls for doing something on a machine, most important first.
 * Choices (sudo, root, no Tailscale tag) aren't here: the Sécurité card
 * shows them.
 */
export function hostBadges(info: HostInfo | undefined, security: HostSecurity | undefined): HostBadge[] {
  const badges: HostBadge[] = []
  if (info && isOlder(info.serverVersion))
    badges.push({
      label: 'màj serveur',
      title: `Mise à jour du serveur : ${info.serverVersion} → ${SERVER_VERSION}, en un clic depuis la page de la machine`,
      tone: 'info',
      focus: 'machine',
    })
  if (security?.mode === 'tailscale' && security.tailscale && !security.tailscale.running)
    badges.push({
      label: 'Tailscale arrêté',
      title: 'Tailscale est arrêté sur la machine : l’app ne la joint plus par le Tailnet',
      tone: 'warn',
      focus: 'security',
    })
  if (security?.linger === false)
    badges.push({
      label: 'arrêt à la déconnexion',
      title: 'Les sessions s’arrêtent quand l’utilisateur se déconnecte de la machine',
      tone: 'warn',
      focus: 'security',
    })
  return badges
}
