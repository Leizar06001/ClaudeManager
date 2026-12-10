import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Atom,
  Binary,
  Bot,
  Box,
  Bug,
  Cable,
  CircuitBoard,
  Cloud,
  Code,
  Container,
  Cpu,
  Database,
  Gamepad2,
  GitBranch,
  Globe,
  HardDrive,
  Keyboard,
  Laptop,
  Layers,
  type LucideIcon,
  MemoryStick,
  Monitor,
  Network,
  Rocket,
  Router,
  Satellite,
  Server,
  Shield,
  Smartphone,
  Terminal,
  Tv,
  Webhook,
  Zap,
} from 'lucide-react'
import { useCallback, useRef, useState } from 'react'

import { api, errorMessage, type RemoteHost } from '../api'
import { tell } from '../dialogs'
import { DEFAULT_HOST_ICON, HOST_ICONS, type HostIconName, hostIconLabel, iconsForMissing, isHostIcon } from '../hostIcons'
import { Popover } from './Popover'

const DRAWINGS: Record<HostIconName, LucideIcon> = {
  server: Server,
  monitor: Monitor,
  laptop: Laptop,
  cpu: Cpu,
  'hard-drive': HardDrive,
  database: Database,
  cloud: Cloud,
  terminal: Terminal,
  router: Router,
  network: Network,
  globe: Globe,
  code: Code,
  bug: Bug,
  rocket: Rocket,
  box: Box,
  container: Container,
  binary: Binary,
  'circuit-board': CircuitBoard,
  'memory-stick': MemoryStick,
  keyboard: Keyboard,
  smartphone: Smartphone,
  satellite: Satellite,
  bot: Bot,
  shield: Shield,
  zap: Zap,
  atom: Atom,
  cable: Cable,
  webhook: Webhook,
  'git-branch': GitBranch,
  layers: Layers,
  gamepad: Gamepad2,
  tv: Tv,
}

/**
 * The machine's icon; the default one while it has none (or one this version
 * doesn't know). Drawn in `color` (an account's), else in the text's.
 */
export function HostIcon({
  host,
  size = 14,
  color,
}: {
  host: Pick<RemoteHost, 'icon'> | null | undefined
  size?: number
  color?: string | null
}) {
  const icon = host?.icon
  const name = isHostIcon(icon) ? icon : DEFAULT_HOST_ICON
  const Drawing = DRAWINGS[name]
  return (
    <Drawing
      size={size}
      color={color ?? 'currentColor'}
      className={color ? 'host-icon colored' : 'host-icon'}
      data-icon={name}
      aria-hidden
    />
  )
}

/** Saves a change to a host and shows it at once everywhere; an error shows in an alert. */
export function useSaveHost() {
  const queryClient = useQueryClient()
  return useCallback(
    async (change: () => Promise<RemoteHost>) => {
      try {
        const saved = await change()
        queryClient.setQueryData<RemoteHost[]>(['hosts'], (list) => list?.map((each) => (each.id === saved.id ? saved : each)))
        await queryClient.invalidateQueries({ queryKey: ['hosts'] })
      } catch (caught) {
        void tell(errorMessage(caught))
      }
    },
    [queryClient],
  )
}

/**
 * Gives an icon to the hosts that have none (paired before icons, or just
 * now), each among those still unused. Asks once per host: no loop when the
 * list comes back, no second pick while the first is being saved.
 */
export function useGiveIcons() {
  const queryClient = useQueryClient()
  const asked = useRef(new Map<string, string>())
  return useCallback(
    (hosts: readonly RemoteHost[]) => {
      const picks = iconsForMissing(hosts.map((host) => ({ id: host.id, icon: host.icon ?? asked.current.get(host.id) ?? null })))
      if (picks.length === 0) return
      for (const { id, icon } of picks) asked.current.set(id, icon)
      void Promise.allSettled(picks.map(({ id, icon }) => api.hostSetIcon(id, icon))).then(() =>
        queryClient.invalidateQueries({ queryKey: ['hosts'] }),
      )
    },
    [queryClient],
  )
}

/**
 * The machine's icon, which a click (or Enter) changes: the icons in a grid,
 * those other machines wear marked, yet free to take. A span, not a button:
 * it sits in the sidebar's rows, which are buttons.
 */
export function IconChooser({ host, size = 14 }: { host: RemoteHost; size?: number }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: api.hostsList })
  const save = useSaveHost()
  const close = useCallback(() => setOpen(false), [])
  const toggle = (event: React.SyntheticEvent) => {
    // Not the row's click too: that would open the machine.
    event.stopPropagation()
    setOpen((was) => !was)
  }

  return (
    <>
      <span
        ref={anchor}
        role="button"
        tabIndex={0}
        className="icon-chooser"
        title={`${hostIconLabel(host.icon)} : changer l’icône`}
        aria-label="Changer l’icône"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggle(event)
        }}
      >
        <HostIcon host={host} size={size} />
      </span>
      {open && (
        <Popover anchor={anchor} label={`Icône pour ${host.label}`} columns={8} className="icon-grid" onClose={close}>
          {HOST_ICONS.map(([name, label]) => {
            const Drawing = DRAWINGS[name]
            const wornBy = (hosts.data ?? []).filter((other) => other.id !== host.id && other.icon === name).map((other) => other.label)
            return (
              <button
                key={name}
                type="button"
                data-choice
                className={wornBy.length > 0 ? 'icon-choice worn' : 'icon-choice'}
                aria-pressed={host.icon === name}
                aria-label={label}
                title={wornBy.length > 0 ? `${label} (déjà pour ${wornBy.join(', ')})` : label}
                onClick={() => {
                  setOpen(false)
                  anchor.current?.focus()
                  if (name !== host.icon) void save(() => api.hostSetIcon(host.id, name))
                }}
              >
                <Drawing size={18} aria-hidden />
              </button>
            )
          })}
        </Popover>
      )}
    </>
  )
}
