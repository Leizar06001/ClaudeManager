import { api, tmuxAttach, type Settings, type TmuxWindow } from '../api'
import { openInApp, paneFor, type From } from './store'

/** Where a terminal opens: the app's own, or the computer's. */
export type TerminalWhere = Settings['terminalOpen']

/**
 * A tmux window (a session's) in a terminal. The computer's own may fail:
 * its promise says so.
 */
export function openWindowTerminal(
  where: TerminalWhere,
  hostId: string,
  label: string,
  window: TmuxWindow,
  from: From = {},
  reuse = false,
): Promise<void> | undefined {
  if (where === 'external') return api.openTerminal(hostId, tmuxAttach(window))
  openInApp(hostId, label, tmuxAttach(window), from, reuse)
  return undefined
}

/** A terminal of the app already shows this window: the menu then offers a new one too. */
export function hasTerminal(hostId: string, window: TmuxWindow | null | undefined, from: From = {}): boolean {
  return Boolean(window) && paneFor(hostId, tmuxAttach(window!), from) !== null
}

/** The terminal button's help, as it opens. */
export function terminalButtonLabel(where: TerminalWhere): string {
  return where === 'external' ? 'Terminal : la fenêtre dans un terminal externe' : 'Terminal : la fenêtre dans un terminal de l’app'
}
