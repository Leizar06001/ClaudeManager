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
