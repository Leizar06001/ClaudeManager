/** A pause this long (ms) starts a new gesture. */
const PAUSE = 150

/** What is left of the gesture: pixels not yet a step (or owed), when, and which way. */
export type WheelState = { rest: number; at: number; last: number }

export const newWheel = (): WheelState => ({ rest: 0, at: -Infinity, last: 0 })

/**
 * How many steps a wheel event makes: up is negative, as `deltaY`. A
 * trackpad sends dozens of events of a few pixels: they add up, one step per
 * `unit` pixels. The first of a gesture always makes one, so that a slow
 * notch of a mouse wheel, a few pixels on macOS, isn't lost; what it took
 * ahead is owed.
 */
export function wheelSteps(state: WheelState, pixels: number, unit: number, now: number): number {
  if (!pixels) return 0
  const fresh = now - state.at > PAUSE || state.last * pixels < 0
  state.at = now
  state.last = Math.sign(pixels)
  if (fresh) state.rest = 0
  state.rest += pixels
  let steps = Math.trunc(state.rest / unit)
  if (fresh && steps === 0) steps = Math.sign(pixels)
  // Owed pixels aren't a step the other way.
  else if (steps * pixels < 0) steps = 0
  state.rest -= steps * unit
  return steps || 0
}
