/** One account's limits on one machine, and who it's signed in as. */
export interface LimitsEntry<T> {
  hostId: string
  hostLabel: string
  name: string
  email: string | null
  limits: T & { error?: string }
}

/** The same Claude account, wherever it's signed in. */
export interface LimitsGroup<T> {
  key: string
  email: string | null
  /** The entry shown: one that could read its limits, when there's one. */
  shown: LimitsEntry<T>
  /** Every machine and account it's signed in on. */
  places: { hostId: string; hostLabel: string; name: string }[]
}

/**
 * Pure: one card per Claude account. Signed in on several machines (or
 * accounts), its plan limits are the same everywhere: shown once, saying
 * where. Accounts without a known e-mail stay apart.
 */
export function groupLimits<T>(entries: LimitsEntry<T>[]): LimitsGroup<T>[] {
  const groups = new Map<string, LimitsGroup<T>>()
  for (const entry of entries) {
    const key = entry.email ? `mail:${entry.email.toLowerCase()}` : `acct:${entry.hostId}/${entry.name}`
    const place = { hostId: entry.hostId, hostLabel: entry.hostLabel, name: entry.name }
    const group = groups.get(key)
    if (!group) {
      groups.set(key, { key, email: entry.email, shown: entry, places: [place] })
      continue
    }
    group.places.push(place)
    if (group.shown.limits.error && !entry.limits.error) group.shown = entry
  }
  // Readable limits first.
  return [...groups.values()].sort((a, b) => Number(Boolean(a.shown.limits.error)) - Number(Boolean(b.shown.limits.error)))
}
