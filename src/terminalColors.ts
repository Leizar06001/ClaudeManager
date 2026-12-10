/**
 * Colors for a Claude Code screen, which the server gives as plain text:
 * guessed from what each line looks like (your messages, the prompt box,
 * tool calls and their results, diffs, Claude's status line, questions), so
 * the window is easier to read until the real colors come.
 */

export type LineKind =
  | 'plain'
  | 'user'
  | 'prompt'
  | 'frame'
  | 'hint'
  | 'claude'
  | 'tool'
  | 'result'
  | 'add'
  | 'del'
  | 'error'
  | 'status'
  | 'ask'
  | 'option'
  | 'selected'

export type Tone = 'frame' | 'mark' | 'bullet' | 'toolName' | 'glyph'

export interface Part {
  text: string
  tone?: Tone
}

export interface PaintedLine {
  kind: LineKind
  parts: Part[]
}

const RULE = /^\s*[╭╰]?[─━]{8,}[╮╯]?\s*$/
const BOX_EDGE = /^\s*[╭╰]─/
const USER = /^( ?)([>❯])( .*|)$/
const BULLET = /^( ?)([⏺●])( .*)$/
const TOOL = /^ ([A-Za-z][\w .:-]{0,40}?)(\(.*)$/
const RESULT = /^(\s+)(⎿)(.*)$/
const ERROR = /^\s+⎿\s+(Error|error:|Interrupted)/
const ADD = /^\s+\d+ \+/
const DEL = /^\s+\d+ -/
const STATUS = /^(\s*)([·✢✳✶✻✽✺*])(\s+[A-Z]\S*(?:…| for \d).*)$/
const QUESTION = /(Do you want to|Would you like to|wants to)\b.*\?|^\s*Claude wants to/
const OPTION = /^(\s*)([❯>]?)(\s*\d+\.\s+\S.*)$/

function line(kind: LineKind, text: string): PaintedLine {
  return { kind, parts: text ? [{ text }] : [] }
}

/** `│ inner │` → the edges as frame, the inside painted by `inner`. */
function boxed(text: string, inner: (text: string) => PaintedLine): PaintedLine {
  const match = /^(\s*│)(.*?)(│\s*)$/.exec(text)
  if (!match) return inner(text)
  const painted = inner(match[2])
  return {
    kind: painted.kind,
    parts: [{ text: match[1], tone: 'frame' }, ...painted.parts, { text: match[3], tone: 'frame' }],
  }
}

function dialogLine(text: string): PaintedLine {
  if (RULE.test(text) || BOX_EDGE.test(text)) return line('frame', text)
  if (QUESTION.test(text)) return line('ask', text)
  const option = OPTION.exec(text)
  if (option) {
    const [, lead, mark, rest] = option
    if (mark) return { kind: 'selected', parts: [{ text: lead }, { text: mark, tone: 'mark' }, { text: rest }] }
    return line('option', text)
  }
  return line('plain', text)
}

function promptLine(text: string): PaintedLine {
  if (RULE.test(text) || BOX_EDGE.test(text)) return line('frame', text)
  const user = USER.exec(text)
  if (user) return { kind: 'prompt', parts: [{ text: user[1] }, { text: user[2], tone: 'mark' }, { text: user[3] }] }
  return line('prompt', text)
}

function isDialog(lines: string[]): boolean {
  return lines.some((text) => QUESTION.test(text)) || lines.filter((text) => OPTION.test(text)).length >= 2
}

/** Pure: each line of the screen, with its kind and its colored parts. */
export function paint(lines: string[]): PaintedLine[] {
  const out: PaintedLine[] = lines.map((text) => line('plain', text))
  let historyEnd = lines.length

  // The bottom: the prompt box between two rules and the hints under it, or
  // a question with its options.
  let last = -1
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 12); i--) {
    if (RULE.test(lines[i]) || /^\s*╰─/.test(lines[i])) {
      last = i
      break
    }
  }
  if (last >= 0) {
    const after = lines.slice(last + 1)
    if (isDialog(after)) {
      for (let i = last; i < lines.length; i++) out[i] = boxed(lines[i], dialogLine)
      historyEnd = last
    } else {
      for (let i = last + 1; i < lines.length; i++) out[i] = line('hint', lines[i])
      let first = -1
      for (let i = last - 1; i >= Math.max(0, last - 40); i--) {
        if (RULE.test(lines[i]) || /^\s*╭─/.test(lines[i])) {
          first = i
          break
        }
      }
      if (first >= 0) {
        const zone = lines.slice(first + 1, last)
        const paintZone = isDialog(zone) ? dialogLine : promptLine
        for (let i = first; i <= last; i++) out[i] = boxed(lines[i], paintZone)
        historyEnd = first
      } else {
        out[last] = line('frame', lines[last])
        historyEnd = last
      }
    }
  }

  // The history above it.
  let mode: 'none' | 'user' | 'result' = 'none'
  for (let i = 0; i < historyEnd; i++) {
    const text = lines[i]
    if (!text.trim()) {
      mode = 'none'
      continue
    }
    if (RULE.test(text) || BOX_EDGE.test(text)) {
      out[i] = line('frame', text)
      mode = 'none'
      continue
    }
    if (/^\s*│.*│\s*$/.test(text)) {
      out[i] = boxed(text, (inner) => line('plain', inner))
      continue
    }
    const user = USER.exec(text)
    if (user) {
      out[i] = { kind: 'user', parts: [{ text: user[1] }, { text: user[2], tone: 'mark' }, { text: user[3] }] }
      mode = 'user'
      continue
    }
    if (mode === 'user' && text.startsWith('  ')) {
      out[i] = line('user', text)
      continue
    }
    const bullet = BULLET.exec(text)
    if (bullet) {
      const [, lead, mark, rest] = bullet
      const tool = TOOL.exec(rest)
      out[i] = tool
        ? { kind: 'tool', parts: [{ text: lead }, { text: mark, tone: 'bullet' }, { text: ' ' }, { text: tool[1], tone: 'toolName' }, { text: tool[2] }] }
        : { kind: 'claude', parts: [{ text: lead }, { text: mark, tone: 'bullet' }, { text: rest }] }
      mode = 'none'
      continue
    }
    const result = RESULT.exec(text)
    if (result) {
      out[i] = line(ERROR.test(text) ? 'error' : 'result', text)
      mode = 'result'
      continue
    }
    if (mode === 'result' && /^\s{3,}/.test(text)) {
      out[i] = line(ADD.test(text) ? 'add' : DEL.test(text) ? 'del' : 'result', text)
      continue
    }
    const status = STATUS.exec(text)
    if (status) {
      out[i] = { kind: 'status', parts: [{ text: status[1] }, { text: status[2], tone: 'glyph' }, { text: status[3] }] }
      mode = 'none'
      continue
    }
    mode = 'none'
  }

  // Empty parts aren't worth a node.
  for (const painted of out) painted.parts = painted.parts.filter((part) => part.text)
  return out
}
