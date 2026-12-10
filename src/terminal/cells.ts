/** A piece of a run: plain text, or characters held to their cells. */
export interface Piece {
  text: string
  /** Cells it takes when held (its characters may come from another font); none for plain text. */
  cells?: number
}

/** Marks and joiners draw on the character before: no cell of their own. */
const NO_CELL = /[\p{M}\u200d]/u

/** Pure: how many cells `text` takes, each character one (two when `wide`). */
export function cellCount(text: string, wide = false): number {
  let count = 0
  for (const char of text) if (!NO_CELL.test(char)) count += 1
  return wide ? count * 2 : count
}

/**
 * Pure: a run cut so that it stays on the grid. Plain ASCII is drawn as is
 * (the terminal font's own width); anything else (an arrow in a prompt, a
 * theme's glyphs, a box-drawing line) may come from a wider fallback font,
 * so it's held to its cells and the text after it starts where it should.
 * A wide run (CJK, emoji) takes two cells a character.
 */
export function pieces(text: string, wide: boolean): Piece[] {
  if (wide) return [{ text, cells: cellCount(text, true) }]
  const out: Piece[] = []
  for (const match of text.matchAll(/[\x20-\x7e]+|[^\x20-\x7e]+/g)) {
    const part = match[0]
    out.push(/^[\x20-\x7e]/.test(part) ? { text: part } : { text: part, cells: cellCount(part) })
  }
  return out
}
