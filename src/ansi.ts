/**
 * Reads a tmux screen captured with its colors (`capture-pane -e`): text
 * with SGR escapes (`ESC [ … m`) for colors and attributes. An attribute
 * holds until changed, across lines too. Any other escape is dropped.
 */

export interface Style {
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  inverse?: boolean
  strike?: boolean
}

export interface Span {
  text: string
  style: Style
}

/** The 16 base colors, readable on the terminal's dark background. */
export const PALETTE = [
  '#000000',
  '#cd3131',
  '#0dbc79',
  '#e5e510',
  '#2472c8',
  '#bc3fbc',
  '#11a8cd',
  '#e5e5e5',
  '#666666',
  '#f14c4c',
  '#23d18b',
  '#f5f543',
  '#3b8eea',
  '#d670d6',
  '#29b8db',
  '#ffffff',
]

const hex = (n: number) => n.toString(16).padStart(2, '0')
const rgb = (r: number, g: number, b: number) => `#${hex(r)}${hex(g)}${hex(b)}`

/** xterm's 256 colors: the 16, a 6×6×6 cube, 24 grays. */
export function color256(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 255) return undefined
  if (n < 16) return PALETTE[n]
  if (n < 232) {
    const level = (v: number) => (v === 0 ? 0 : 55 + v * 40)
    const i = n - 16
    return rgb(level(Math.floor(i / 36)), level(Math.floor(i / 6) % 6), level(i % 6))
  }
  const gray = 8 + (n - 232) * 10
  return rgb(gray, gray, gray)
}

/**
 * An extended color from its parameters after 38/48: `5;n` or `2;r;g;b`
 * (`2;cs;r;g;b` with a color space when written with colons), and how many
 * parameters it took.
 */
function extended(params: number[], colons: boolean): [string | undefined, number] {
  if (params[0] === 5) return [color256(params[1]), 2]
  if (params[0] === 2) {
    const values = colons && params.length >= 5 ? params.slice(2, 5) : params.slice(1, 4)
    const used = colons && params.length >= 5 ? 5 : 4
    if (values.length < 3 || values.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return [undefined, used]
    return [rgb(values[0], values[1], values[2]), used]
  }
  return [undefined, 1]
}

/** Pure: a style changed by one SGR sequence's parameters (`1;38;5;196`). */
export function applySgr(style: Style, params: string): Style {
  const next: Style = { ...style }
  const groups = params === '' ? ['0'] : params.split(';')
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]
    // 38:2::255:0:0 — the whole color in one parameter.
    if (group.includes(':')) {
      const parts = group.split(':').map((part) => (part === '' ? -1 : Number(part)))
      const [code, ...rest] = parts
      if (code === 38 || code === 48) {
        const [value] = extended(rest, true)
        if (code === 38) next.fg = value
        else next.bg = value
      } else if (code === 4) next.underline = rest[0] !== 0
      continue
    }
    const code = Number(group || '0')
    if (code === 38 || code === 48) {
      const rest = groups.slice(i + 1).map(Number)
      const [value, used] = extended(rest, false)
      if (code === 38) next.fg = value
      else next.bg = value
      i += used
      continue
    }
    if (code === 0) {
      for (const key of Object.keys(next) as (keyof Style)[]) delete next[key]
    } else if (code === 1) next.bold = true
    else if (code === 2) next.dim = true
    else if (code === 3) next.italic = true
    else if (code === 4) next.underline = true
    else if (code === 7) next.inverse = true
    else if (code === 9) next.strike = true
    else if (code === 22) {
      delete next.bold
      delete next.dim
    } else if (code === 23) delete next.italic
    else if (code === 24) delete next.underline
    else if (code === 27) delete next.inverse
    else if (code === 29) delete next.strike
    else if (code >= 30 && code <= 37) next.fg = PALETTE[code - 30]
    else if (code === 39) delete next.fg
    else if (code >= 40 && code <= 47) next.bg = PALETTE[code - 40]
    else if (code === 49) delete next.bg
    else if (code >= 90 && code <= 97) next.fg = PALETTE[code - 90 + 8]
    else if (code >= 100 && code <= 107) next.bg = PALETTE[code - 100 + 8]
  }
  for (const key of Object.keys(next) as (keyof Style)[]) if (next[key] === undefined) delete next[key]
  return next
}

// CSI (ESC [ … final), OSC (ESC ] … BEL or ESC \), and two-byte escapes.
const ESCAPE = /\x1b\[([0-9;:?<=>]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[()*+][0-~]|\x1b[@-_]?/g

/** Pure: the screen's lines, each as runs of text with one style. */
export function parseAnsi(text: string): Span[][] {
  const lines: Span[][] = [[]]
  let style: Style = {}
  const push = (chunk: string) => {
    const parts = chunk.replace(/\r/g, '').split('\n')
    parts.forEach((part, index) => {
      if (index > 0) lines.push([])
      if (!part) return
      const line = lines[lines.length - 1]
      const last = line[line.length - 1]
      if (last && last.style === style) last.text += part
      else line.push({ text: part, style })
    })
  }
  let at = 0
  for (const match of text.matchAll(ESCAPE)) {
    push(text.slice(at, match.index))
    at = match.index + match[0].length
    if (match[2] === 'm' && !match[1].startsWith('?')) style = applySgr(style, match[1])
  }
  push(text.slice(at))
  // The text ends with a newline: no empty line after it.
  if (lines.length > 1 && lines[lines.length - 1].length === 0 && text.endsWith('\n')) lines.pop()
  return lines
}

/** CSS for a style, on the terminal's own default colors. */
export function css(style: Style): React.CSSProperties | undefined {
  if (Object.keys(style).length === 0) return undefined
  let fg = style.fg
  let bg = style.bg
  if (style.inverse) {
    ;[fg, bg] = [bg ?? 'var(--term-bg)', fg ?? 'var(--term-text)']
  }
  const decoration = [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean).join(' ')
  return {
    color: fg,
    background: bg,
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? 'italic' : undefined,
    opacity: style.dim ? 0.6 : undefined,
    textDecoration: decoration || undefined,
  }
}
