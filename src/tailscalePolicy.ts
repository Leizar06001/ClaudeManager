/**
 * The tailnet's rules for Claude Manager, merged into the user's own policy
 * (Tailscale's policy file, as JSON):
 *
 * - the machines that run Claude carry `tag:claude-host`, and can reach
 *   nothing: no rule lets them start a connection, so one taken over can't
 *   go to the other devices;
 * - your own devices (and any carrying `tag:claude-admin`) reach them, on
 *   the server's port and SSH;
 * - everything else keeps working as before: a rule open to every device
 *   (`*`) becomes one open to every device but those machines.
 *
 * Merging twice changes nothing more.
 */

export const HOST_TAG = 'tag:claude-host'
export const ADMIN_TAG = 'tag:claude-admin'
export const SERVER_PORT = 7443

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

export interface MergeOptions {
  /** Tailscale SSH to the Claude machines, in check mode (asks to sign in again now and then). */
  ssh: boolean
}

export interface Merged {
  policy: Json
  /** What changes, in words. Empty: nothing to do. */
  changes: string[]
  /** What the user should look at: rules that may still let the Claude machines out. */
  warnings: string[]
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const unique = (items: string[]) => [...new Set(items)]

/** Every device but the Claude machines: users' own devices, and every other tag. */
function everyoneElse(policy: Json): string[] {
  const tags = Object.keys(policy.tagOwners ?? {}).filter((tag) => tag !== HOST_TAG)
  return unique(['autogroup:member', ...tags])
}

/** A rule's sources with `*` and `autogroup:tagged` narrowed to leave the Claude machines out. */
function narrowed(src: string[], others: string[]): string[] | null {
  if (!src.includes('*') && !src.includes('autogroup:tagged')) return null
  const out: string[] = []
  for (const item of src) {
    if (item === '*') out.push(...others)
    else if (item === 'autogroup:tagged') out.push(...others.filter((other) => other.startsWith('tag:')))
    else out.push(item)
  }
  return unique(out)
}

/** A source that is an address range: it may include the Claude machines. */
const isRange = (item: string) => /^[0-9a-f:.]+\/\d+$/i.test(item) || /^[0-9.]+$/.test(item)

export function mergePolicy(original: Json, options: MergeOptions): Merged {
  const policy = clone(original ?? {})
  const changes: string[] = []
  const warnings: string[] = []

  // Who may give the tags: the tailnet's admins.
  policy.tagOwners ??= {}
  for (const tag of [HOST_TAG, ADMIN_TAG]) {
    if (!policy.tagOwners[tag]) {
      policy.tagOwners[tag] = ['autogroup:admin']
      changes.push(`Nouveau tag ${tag}, donné par les administrateurs du Tailnet.`)
    }
  }
  const others = everyoneElse(policy)

  // Rules open to everyone: open to everyone but the Claude machines.
  for (const section of ['acls', 'grants'] as const) {
    const rules: Json[] = Array.isArray(policy[section]) ? policy[section] : []
    rules.forEach((rule, index) => {
      if (!Array.isArray(rule?.src)) return
      const src: string[] = rule.src
      const narrower = narrowed(src, others)
      if (narrower) {
        rule.src = narrower
        changes.push(
          `Règle ${index + 1} (${section}) : la source ${JSON.stringify(src)} devient ${JSON.stringify(narrower)}, sans les machines Claude.`,
        )
      }
      if (src.includes(HOST_TAG))
        warnings.push(`Règle ${index + 1} (${section}) : elle laisse les machines Claude se connecter à ${JSON.stringify(rule.dst)}.`)
      const ranges = src.filter(isRange)
      if (ranges.length)
        warnings.push(
          `Règle ${index + 1} (${section}) : la source ${ranges.join(', ')} est une plage d'adresses, qui peut contenir des machines Claude.`,
        )
    })
  }

  // Your devices reach the Claude machines: the server and SSH.
  const usesGrants = Array.isArray(policy.grants) && !Array.isArray(policy.acls)
  const sources = ['autogroup:member', ADMIN_TAG]
  if (usesGrants) {
    const grant = { src: sources, dst: [HOST_TAG], ip: [`tcp:${SERVER_PORT}`, 'tcp:22'] }
    if (!policy.grants.some((rule: Json) => same(rule, grant))) {
      policy.grants.push(grant)
      changes.push(`Tes appareils joignent les machines Claude (port ${SERVER_PORT} et SSH).`)
    }
  } else {
    policy.acls ??= []
    const acl = { action: 'accept', src: sources, dst: [`${HOST_TAG}:${SERVER_PORT},22`] }
    if (!policy.acls.some((rule: Json) => same(rule, acl))) {
      policy.acls.push(acl)
      changes.push(`Tes appareils joignent les machines Claude (port ${SERVER_PORT} et SSH).`)
    }
  }

  // Tailscale SSH, asking to sign in again now and then. Only untagged
  // devices can be asked: a tagged one has no user.
  if (options.ssh) {
    policy.ssh ??= []
    const rule = { action: 'check', src: ['autogroup:member'], dst: [HOST_TAG], users: ['autogroup:nonroot'] }
    if (!policy.ssh.some((existing: Json) => same(existing, rule))) {
      policy.ssh.push(rule)
      changes.push('Tailscale SSH vers les machines Claude, en mode check : il redemande de se connecter de temps en temps.')
    }
  }

  return { policy, changes, warnings }
}

// ---- Devices ----

export interface TailscaleDevice {
  id: string
  name: string
  hostname: string
  addresses: string[]
  tags: string[]
  user: string
  os: string
}

/** The host part of `host:port` (IPv6 in brackets too). */
function hostPart(address: string): string {
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address)
  if (bracketed) return bracketed[1].toLowerCase()
  const colons = address.split(':').length - 1
  return (colons === 1 ? address.slice(0, address.lastIndexOf(':')) : address).toLowerCase()
}

/** The Tailscale device a paired machine is, by its addresses or its name. */
export function findDevice(
  host: { hostname: string; addresses: string[] },
  devices: TailscaleDevice[],
): TailscaleDevice | undefined {
  const wanted = new Set(host.addresses.map(hostPart))
  const name = host.hostname.toLowerCase()
  return (
    devices.find((device) => device.addresses.some((address) => wanted.has(address.toLowerCase()))) ??
    devices.find((device) => wanted.has(device.name.toLowerCase().replace(/\.$/, ''))) ??
    devices.find((device) => device.hostname.toLowerCase() === name || device.name.toLowerCase().split('.')[0] === name)
  )
}

// ---- A line diff, to show what changes ----

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string }

/** Pure: the lines of `before` and `after` (longest common subsequence). */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const rows = a.length + 1
  const cols = b.length + 1
  const table = new Uint32Array(rows * cols)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * cols + j] = a[i] === b[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1])
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) out.push({ kind: 'del', text: a[i++] })
    else out.push({ kind: 'add', text: b[j++] })
  }
  while (i < a.length) out.push({ kind: 'del', text: a[i++] })
  while (j < b.length) out.push({ kind: 'add', text: b[j++] })
  return out
}
