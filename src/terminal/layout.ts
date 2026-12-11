/**
 * Pure: how a tab's terminals share it. A tree: a pane, or a split of two
 * parts side by side (`row`) or one above the other (`column`).
 */
export interface PaneNode {
  kind: 'pane'
  id: string
}
export interface SplitNode {
  kind: 'split'
  id: string
  dir: 'row' | 'column'
  /** The first part's share, 0.1 to 0.9. */
  ratio: number
  a: LayoutNode
  b: LayoutNode
}
export type LayoutNode = PaneNode | SplitNode

/** Where a pane dropped on another goes: one of its sides, or its place (swap). */
export type Edge = 'left' | 'right' | 'top' | 'bottom' | 'center'

let next = 0
const newId = () => `s${Date.now().toString(36)}${(next++).toString(36)}`

export const pane = (id: string): PaneNode => ({ kind: 'pane', id })

/** The panes, left to right, top to bottom. */
export function panes(node: LayoutNode): string[] {
  return node.kind === 'pane' ? [node.id] : [...panes(node.a), ...panes(node.b)]
}

/** `added` next to `target`, on `edge`. */
export function insert(node: LayoutNode, target: string, added: string | LayoutNode, edge: Exclude<Edge, 'center'>): LayoutNode {
  if (node.kind === 'pane') {
    if (node.id !== target) return node
    const dir = edge === 'left' || edge === 'right' ? 'row' : 'column'
    const first = edge === 'left' || edge === 'top'
    // A pane, or a whole tab's layout (a tab dropped into another).
    const put = typeof added === 'string' ? pane(added) : added
    return { kind: 'split', id: newId(), dir, ratio: 0.5, a: first ? put : node, b: first ? node : put }
  }
  return { ...node, a: insert(node.a, target, added, edge), b: insert(node.b, target, added, edge) }
}

/** Without the pane; null when it was the last. */
export function remove(node: LayoutNode, id: string): LayoutNode | null {
  if (node.kind === 'pane') return node.id === id ? null : node
  const a = remove(node.a, id)
  const b = remove(node.b, id)
  if (!a) return b
  if (!b) return a
  return a === node.a && b === node.b ? node : { ...node, a, b }
}

function swap(node: LayoutNode, x: string, y: string): LayoutNode {
  if (node.kind === 'pane') return node.id === x ? pane(y) : node.id === y ? pane(x) : node
  return { ...node, a: swap(node.a, x, y), b: swap(node.b, x, y) }
}

/** `moved` dropped on `target`'s `edge` (its place, for `center`). */
export function move(node: LayoutNode, moved: string, target: string, edge: Edge): LayoutNode {
  if (moved === target) return node
  if (edge === 'center') return swap(node, moved, target)
  const without = remove(node, moved)
  return without ? insert(without, target, moved, edge) : node
}

export function setRatio(node: LayoutNode, split: string, ratio: number): LayoutNode {
  if (node.kind === 'pane') return node
  if (node.id === split) return { ...node, ratio: Math.min(0.9, Math.max(0.1, ratio)) }
  return { ...node, a: setRatio(node.a, split, ratio), b: setRatio(node.b, split, ratio) }
}

/** Which side of a pane a point falls on: its edges' quarters, else its middle. */
export function edgeAt(x: number, y: number, width: number, height: number): Edge {
  const fx = x / width
  const fy = y / height
  const distances: [Edge, number][] = [
    ['left', fx],
    ['right', 1 - fx],
    ['top', fy],
    ['bottom', 1 - fy],
  ]
  const [edge, distance] = distances.reduce((best, each) => (each[1] < best[1] ? each : best))
  return distance < 0.25 ? edge : 'center'
}
