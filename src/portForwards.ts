// Les redirections de ports : ce que les champs du formulaire acceptent, comme
// le Rust (src-tauri/src/port_forward.rs) qui vérifie de nouveau.

/** A port typed in a field: 1 to 65535, else null. */
export function parsePort(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d{1,5}$/.test(trimmed)) return null
  const port = Number(trimmed)
  return port >= 1 && port <= 65535 ? port : null
}

/**
 * Where a forward leads, as the host sees it: a host name or an IP (`[::1]`
 * too). No spaces, no leading `-` or `.`, nothing a shell would read.
 */
export function remoteHostOk(text: string): boolean {
  const bare = text.trim().replace(/^\[(.*)\]$/, '$1')
  if (!bare || bare.length > 253 || /^[-.]/.test(bare)) return false
  return /^[A-Za-z0-9.-]+$/.test(bare) || (bare.includes(':') && /^[0-9A-Fa-f:.]+$/.test(bare))
}

/** A site behind 443 or 8443 opens in https. */
export function opensSecure(remotePort: number): boolean {
  return remotePort === 443 || remotePort === 8443
}

/** What the browser opens for a forward's end on this computer. */
export function localUrl(localPort: number, remotePort: number): string {
  return `${opensSecure(remotePort) ? 'https' : 'http'}://localhost:${localPort}`
}
