/** The terminal modes that change what keys send. */
export interface KeyModes {
  appCursor: boolean
}

/** What of a KeyboardEvent matters here (pure, testable). */
export interface Key {
  key: string
  code?: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
  /** AltGr (Ctrl+Alt on Windows): a printable character, not a shortcut. */
  altGraph?: boolean
}

const ESC = '\x1b'

/** xterm's modifier number: 1 + shift 1 + alt 2 + ctrl 4. */
function modifier(key: Key): number {
  return 1 + (key.shiftKey ? 1 : 0) + (key.altKey ? 2 : 0) + (key.ctrlKey ? 4 : 0)
}

const CURSOR: Record<string, string> = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' }
const TILDE: Record<string, number> = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 }
const SS3: Record<string, string> = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' }

/**
 * Pure: the bytes a terminal (xterm) sends for a key, or null when the key
 * is the app's or sends nothing (a dead key, a lone modifier).
 */
export function keyBytes(key: Key, modes: KeyModes): string | null {
  const mods = modifier(key)
  const printable = key.key.length === 1 || [...key.key].length === 1
  // AltGr gives @ # { [ … on many layouts: the character itself.
  if (printable && (key.altGraph || (key.ctrlKey && key.altKey && !key.metaKey))) return key.key
  if (key.metaKey) return null

  if (key.key in CURSOR) {
    const letter = CURSOR[key.key]
    if (mods > 1) return `${ESC}[1;${mods}${letter}`
    return modes.appCursor ? `${ESC}O${letter}` : `${ESC}[${letter}`
  }
  if (key.key in TILDE) return mods > 1 ? `${ESC}[${TILDE[key.key]};${mods}~` : `${ESC}[${TILDE[key.key]}~`
  if (key.key in SS3) return mods > 1 ? `${ESC}[1;${mods}${SS3[key.key]}` : `${ESC}O${SS3[key.key]}`

  switch (key.key) {
    case 'Enter':
      return key.altKey ? `${ESC}\r` : '\r'
    case 'Backspace':
      if (key.ctrlKey) return '\x08'
      return key.altKey ? `${ESC}\x7f` : '\x7f'
    case 'Tab':
      return key.shiftKey ? `${ESC}[Z` : '\t'
    case 'Escape':
      return ESC
  }

  if (!printable) return null
  if (key.ctrlKey) {
    const control = controlByte(key)
    if (control === null) return null
    return key.altKey ? ESC + control : control
  }
  return key.altKey ? ESC + key.key : key.key
}

/**
 * Ctrl with a key: ^A … ^Z, ^@, ^[, ^\, ^], ^^, ^_. By the letter the key
 * types (AZERTY's A is ^A), by its place for other alphabets.
 */
function controlByte(key: Key): string | null {
  const typed = key.key.toLowerCase()
  const letter = typed >= 'a' && typed <= 'z' ? typed : key.code?.startsWith('Key') ? key.code.slice(3).toLowerCase() : typed
  if (letter.length === 1 && letter >= 'a' && letter <= 'z') return String.fromCharCode(letter.charCodeAt(0) - 96)
  switch (key.key) {
    case ' ':
    case '@':
    case '2':
      return '\x00'
    case '[':
    case '3':
      return ESC
    case '\\':
    case '4':
      return '\x1c'
    case ']':
    case '5':
      return '\x1d'
    case '^':
    case '6':
      return '\x1e'
    case '_':
    case '-':
    case '7':
      return '\x1f'
    case '?':
    case '8':
      return '\x7f'
  }
  return null
}

/** Text pasted, wrapped when the program asked for it (bracketed paste). */
export function pasteBytes(text: string, bracketed: boolean): string {
  const clean = text.replace(/\r?\n/g, '\r')
  // A paste can't end the bracket early.
  return bracketed ? `${ESC}[200~${clean.replaceAll(`${ESC}[201~`, '')}${ESC}[201~` : clean
}

/** The mouse wheel, as a program that takes the mouse reads it (SGR). Rows and columns from 1. */
export function wheelBytes(up: boolean, column: number, row: number): string {
  return `${ESC}[<${up ? 64 : 65};${column};${row}M`
}
