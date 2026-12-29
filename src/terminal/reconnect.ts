/**
 * A terminal whose connection is lost (Wi-Fi gone, the PC asleep, a router that drops idle
 * connections): a session's window lives on in tmux on the machine, so it connects again on its own.
 */

/** ssh's code when the connection is lost, or can't be made. */
export const LOST = 255

/** Before each try: quick at first, then every 30 s, for about ten minutes. */
const DELAYS = [1_000, 2_000, 5_000, 10_000, 20_000]
const STEADY = 30_000
export const MAX_TRIES = 25

/** A connection that held this long was good: the tries count from zero again. */
export const HELD = 30_000

/** Pure: how long to wait before try number `tries` (0: the first), or null: it gives up. */
export function reconnectDelay(tries: number): number | null {
  if (tries >= MAX_TRIES) return null
  return DELAYS[tries] ?? STEADY
}

/** What a pane needs to know whether to try again. */
export interface PaneState {
  attach: string | null
  exited: number | null | undefined
  error: string | null
  reconnecting?: number
  wslStopped?: boolean
}

/**
 * Pure: the pane tries again on its own. A session's window whose ssh lost its connection, or which
 * failed to come back while trying (the network not there yet). Not a shell: the one on the machine
 * ended with the connection, a new one would take its place unasked. Not on `final` errors (the
 * session is gone, or stopped: it opens on its own when it starts again).
 */
export function shouldReconnect(pane: PaneState, final: (error: string) => boolean): boolean {
  if (pane.attach === null) return false
  if (pane.exited === LOST) return true
  return pane.reconnecting !== undefined && pane.error !== null && !pane.wslStopped && !final(pane.error)
}
