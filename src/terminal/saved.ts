import type { LayoutNode } from './layout'

/** The panes of a tab (layout's own, here so the tests load this file alone). */
function panes(node: LayoutNode): string[] {
  return node.kind === 'pane' ? [node.id] : [...panes(node.a), ...panes(node.b)]
}

/** What's kept of a pane between runs: where it was, not its live state. */
export interface SavedPane {
  hostId: string
  /** A note instead of a terminal: its file's id. */
  note?: string
  /** The machine's files instead of a terminal: the folder shown (null: the home folder). */
  files?: { path: string | null }
  /** claude.ai instead of a terminal: the account's id (settings' `claudeWeb`). */
  web?: string
  label: string
  attach: string | null
  account: string | null
  sessionId: string | null
}

export interface SavedTabs {
  tabs: { id: string; root: LayoutNode; focused: string; title?: string }[]
  active: string | null
  panes: Record<string, SavedPane>
}

/** The tabs put back: each pane not yet connected, marked `restored`. */
export interface Restored<P> {
  tabs: SavedTabs['tabs']
  active: string | null
  panes: Record<string, P>
}

/** Pure: the saved tabs, as panes not yet connected; nothing when it doesn't hold together. */
export function restoredState<P extends SavedPane>(text: string | null): Restored<P> {
  const empty: Restored<P> = { tabs: [], active: null, panes: {} }
  try {
    const saved = JSON.parse(text ?? 'null') as SavedTabs | null
    if (!saved || !Array.isArray(saved.tabs) || typeof saved.panes !== 'object') return empty
    const tabs = saved.tabs.filter((tab) => panes(tab.root).length > 0 && panes(tab.root).every((id) => saved.panes[id]?.hostId || saved.panes[id]?.note || saved.panes[id]?.web))
    if (tabs.length === 0) return empty
    const kept: Record<string, P> = {}
    for (const tab of tabs)
      for (const id of panes(tab.root))
        kept[id] = { ...saved.panes[id], id, termId: null, title: '', exited: undefined, error: null, restored: true } as unknown as P
    const active = tabs.some((tab) => tab.id === saved.active) ? saved.active : tabs[0].id
    return { tabs, active, panes: kept }
  } catch {
    return empty
  }
}

