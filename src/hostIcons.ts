// The icons a machine can wear: their names and what they show. The names
// are saved on the host (`RemoteHost.icon`); the drawings are lucide's, in
// components/HostIcon.tsx. Pure, for scripts/tests/hostIcons.test.mjs.

/** Name (saved), and what it shows (the picker's tooltips). */
export const HOST_ICONS = [
  ['server', 'Serveur'],
  ['monitor', 'Écran'],
  ['laptop', 'Portable'],
  ['cpu', 'Processeur'],
  ['hard-drive', 'Disque dur'],
  ['database', 'Base de données'],
  ['cloud', 'Nuage'],
  ['terminal', 'Terminal'],
  ['router', 'Routeur'],
  ['network', 'Réseau'],
  ['globe', 'Globe'],
  ['code', 'Code'],
  ['bug', 'Bogue'],
  ['rocket', 'Fusée'],
  ['box', 'Boîte'],
  ['container', 'Conteneur'],
  ['binary', 'Binaire'],
  ['circuit-board', 'Circuit imprimé'],
  ['memory-stick', 'Barrette mémoire'],
  ['keyboard', 'Clavier'],
  ['smartphone', 'Téléphone'],
  ['satellite', 'Satellite'],
  ['bot', 'Robot'],
  ['shield', 'Bouclier'],
  ['zap', 'Éclair'],
  ['atom', 'Atome'],
  ['cable', 'Câble'],
  ['webhook', 'Webhook'],
  ['git-branch', 'Branche Git'],
  ['layers', 'Couches'],
  ['gamepad', 'Manette'],
  ['tv', 'Télévision'],
] as const

export type HostIconName = (typeof HOST_ICONS)[number][0]

/** What a host without an icon (or with a name this version doesn't know) shows. */
export const DEFAULT_HOST_ICON: HostIconName = 'server'

const NAMES: readonly string[] = HOST_ICONS.map(([name]) => name)

export function isHostIcon(name: unknown): name is HostIconName {
  return typeof name === 'string' && NAMES.includes(name)
}

export function hostIconLabel(name: string | null | undefined): string {
  return HOST_ICONS.find(([each]) => each === name)?.[1] ?? 'Serveur'
}

/**
 * An icon at random among those no other machine wears; any icon once they
 * all are. `random` returns [0, 1), like Math.random (tests pass their own).
 */
export function pickHostIcon(used: Iterable<string | null | undefined>, random: () => number = Math.random): HostIconName {
  const taken = new Set(used)
  const free = HOST_ICONS.map(([name]) => name).filter((name) => !taken.has(name))
  const among = free.length > 0 ? free : HOST_ICONS.map(([name]) => name)
  return among[Math.min(among.length - 1, Math.floor(random() * among.length))]
}

/**
 * Icons for the hosts that have none, each among those still unused: the
 * ones picked for the hosts before it count as used.
 */
export function iconsForMissing(
  hosts: readonly { id: string; icon?: string | null }[],
  random: () => number = Math.random,
): { id: string; icon: HostIconName }[] {
  const used = hosts.flatMap((host) => (host.icon ? [host.icon] : []))
  const picked: { id: string; icon: HostIconName }[] = []
  for (const host of hosts) {
    if (host.icon) continue
    const icon = pickHostIcon(used, random)
    used.push(icon)
    picked.push({ id: host.id, icon })
  }
  return picked
}
