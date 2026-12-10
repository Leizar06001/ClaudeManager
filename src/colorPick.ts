// The account color picker's arithmetic (components/ColorChooser.tsx): hex
// and HSV, the colors offered first. Pure, for scripts/tests/colorPick.test.mjs.

/** Hue in degrees [0, 360), saturation and value (brightness) in [0, 1]. */
export interface Hsv {
  h: number
  s: number
  v: number
}

/** Offered first: bright enough on the dark theme, deep enough on the light one. */
export const PRESET_COLORS: [string, string][] = [
  ['#ef4444', 'Rouge'],
  ['#f97316', 'Orange'],
  ['#f59e0b', 'Ambre'],
  ['#eab308', 'Jaune'],
  ['#84cc16', 'Vert pomme'],
  ['#22c55e', 'Vert'],
  ['#10b981', 'Émeraude'],
  ['#14b8a6', 'Sarcelle'],
  ['#06b6d4', 'Cyan'],
  ['#0ea5e9', 'Bleu ciel'],
  ['#3b82f6', 'Bleu'],
  ['#6366f1', 'Indigo'],
  ['#8b5cf6', 'Violet'],
  ['#d946ef', 'Fuchsia'],
  ['#ec4899', 'Rose'],
  ['#64748b', 'Ardoise'],
]

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))

/** `#rrggbb` (lowercase) from what was typed: `#RRGGBB`, `rrggbb`, `#rgb`; null for anything else. */
export function parseHex(text: string): string | null {
  const bare = text.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{6}$/.test(bare)) return `#${bare}`
  if (/^[0-9a-f]{3}$/.test(bare)) return `#${[...bare].map((digit) => digit + digit).join('')}`
  return null
}

export function hexToHsv(hex: string): Hsv | null {
  const color = parseHex(hex)
  if (!color) return null
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const span = max - Math.min(r, g, b)
  let h = 0
  if (span > 0) {
    if (max === r) h = ((g - b) / span) % 6
    else if (max === g) h = (b - r) / span + 2
    else h = (r - g) / span + 4
  }
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : span / max, v: max }
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const hue = (((h % 360) + 360) % 360) / 60
  const [sat, value] = [clamp(s), clamp(v)]
  const chroma = value * sat
  const x = chroma * (1 - Math.abs((hue % 2) - 1))
  const [r, g, b] =
    hue < 1 ? [chroma, x, 0] : hue < 2 ? [x, chroma, 0] : hue < 3 ? [0, chroma, x] : hue < 4 ? [0, x, chroma] : hue < 5 ? [x, 0, chroma] : [chroma, 0, x]
  const m = value - chroma
  return `#${[r, g, b].map((part) => Math.round((part + m) * 255).toString(16).padStart(2, '0')).join('')}`
}
