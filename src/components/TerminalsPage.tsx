import { useQuery } from '@tanstack/react-query'
import { Columns2, PanelTopOpen, Rows2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../api'
import { edgeAt, panes, type Edge, type LayoutNode } from '../terminal/layout'
import {
  activate,
  closePane,
  closeTab,
  detach,
  focus,
  movePane,
  moveToTab,
  openTab,
  resizeSplit,
  split,
  useTerminals,
  type PaneInfo,
  type Tab,
} from '../terminal/store'
import { TerminalPane } from './TerminalPane'

/** Where a dragged pane would land. */
type Target = { kind: 'pane'; id: string; edge: Edge } | { kind: 'tab'; id: string } | null

interface Drag {
  paneId: string
  x: number
  y: number
  target: Target
}

function paneTitle(info: PaneInfo | undefined): string {
  if (!info) return ''
  return info.title && !info.attach ? `${info.label} · ${info.title}` : info.label
}

function tabTitle(tab: Tab, all: Record<string, PaneInfo>): string {
  const names = panes(tab.root).map((id) => all[id]?.label.split(' · ').at(-1) ?? '')
  return names.length > 2 ? `${names[0]} + ${names.length - 1}` : names.join(' | ')
}

/**
 * The app's terminals: tabs, each split between terminals as wanted. A
 * pane's title bar drags it elsewhere: onto another pane's side (or its
 * middle, to swap them), or onto a tab.
 */
export function TerminalsPage({ hidden }: { hidden: boolean }) {
  const { tabs, active, panes: all } = useTerminals()
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: api.hostsList })
  const [drag, setDragState] = useState<Drag | null>(null)
  // The same, for the drop (no side effect in a state update).
  const dragRef = useRef<Drag | null>(null)
  const setDrag = (next: Drag | null) => {
    dragRef.current = next
    setDragState(next)
  }
  const [adding, setAdding] = useState(false)
  const dragging = drag !== null

  // The pointer while dragging: what's under it, then the drop.
  useEffect(() => {
    if (!drag) return
    const onMove = (event: PointerEvent) => {
      const under = document.elementFromPoint(event.clientX, event.clientY)
      const tab = under?.closest<HTMLElement>('[data-tab]')
      const paneBox = under?.closest<HTMLElement>('[data-pane]')
      let target: Target = null
      if (tab) target = { kind: 'tab', id: tab.dataset.tab! }
      else if (paneBox) {
        const rect = paneBox.getBoundingClientRect()
        target = { kind: 'pane', id: paneBox.dataset.pane!, edge: edgeAt(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height) }
      }
      const before = dragRef.current
      if (before) setDrag({ ...before, x: event.clientX, y: event.clientY, target })
    }
    const onUp = () => {
      const before = dragRef.current
      const target = before?.target
      if (before && target?.kind === 'pane' && target.id !== before.paneId) movePane(before.paneId, target.id, target.edge)
      if (before && target?.kind === 'tab') moveToTab(before.paneId, target.id)
      setDrag(null)
    }
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setDrag(null)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('keydown', onKey)
    }
  }, [dragging])

  const startDrag = (paneId: string) => (event: React.PointerEvent) => {
    if ((event.target as Element).closest('button')) return
    const start = { x: event.clientX, y: event.clientY }
    const onMove = (move: PointerEvent) => {
      if (Math.hypot(move.clientX - start.x, move.clientY - start.y) < 6) return
      cleanup()
      setDrag({ paneId, x: move.clientX, y: move.clientY, target: null })
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
  }

  function renderNode(tab: Tab, node: LayoutNode): React.ReactNode {
    if (node.kind === 'split') return <SplitView key={node.id} tab={tab} node={node} render={(child) => renderNode(tab, child)} />
    const info = all[node.id]
    if (!info) return null
    const target = drag?.target?.kind === 'pane' && drag.target.id === node.id && drag.paneId !== node.id ? drag.target.edge : null
    return (
      <div key={node.id} className={`term-frame${drag?.paneId === node.id ? ' dragged' : ''}`} data-pane={node.id}>
        <div className="term-bar" onPointerDown={startDrag(node.id)} title="Glisser pour déplacer">
          <span className="grow ellipsis">{paneTitle(info)}</span>
          <button type="button" className="ghost icon" title="Partager à droite" onClick={() => split(node.id, 'right')}>
            <Columns2 size={14} />
          </button>
          <button type="button" className="ghost icon" title="Partager en bas" onClick={() => split(node.id, 'bottom')}>
            <Rows2 size={14} />
          </button>
          {tab.root.kind === 'split' && (
            <button type="button" className="ghost icon" title="Dans un onglet à part" onClick={() => detach(node.id)}>
              <PanelTopOpen size={14} />
            </button>
          )}
          <button type="button" className="ghost icon" title="Fermer" onClick={() => closePane(node.id)}>
            <X size={14} />
          </button>
        </div>
        <TerminalPane
          info={info}
          focused={tab.focused === node.id && tab.id === active && !hidden}
          inSplit={tab.root.kind === 'split'}
          onFocus={() => focus(node.id)}
        />
        {target && <div className={`term-drop ${target}`} />}
      </div>
    )
  }

  return (
    <div className="terminals" hidden={hidden}>
      <div className="term-tabs">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            data-tab={tab.id}
            className={[
              'term-tab',
              tab.id === active ? 'active' : '',
              drag?.target?.kind === 'tab' && drag.target.id === tab.id ? 'drop' : '',
            ].join(' ')}
            onMouseDown={(event) => {
              // The middle button closes (and mustn't start the browser's autoscroll).
              if (event.button === 1) event.preventDefault()
              else if (event.button === 0) activate(tab.id)
            }}
            onAuxClick={(event) => event.button === 1 && closeTab(tab.id)}
            title="Clic milieu : fermer"
          >
            <span className="ellipsis">{tabTitle(tab, all)}</span>
            <button type="button" className="ghost icon" title="Fermer l’onglet" onClick={() => closeTab(tab.id)}>
              <X size={12} />
            </button>
          </div>
        ))}
        <div className="term-add">
          <button type="button" className="ghost" onClick={() => setAdding((open) => !open)} title="Nouveau terminal">
            +
          </button>
          {adding && (
            <div className="context-menu term-add-menu" onMouseLeave={() => setAdding(false)}>
              {(hosts.data ?? []).map((host) => (
                <button
                  key={host.id}
                  type="button"
                  className="context-item"
                  onClick={() => {
                    setAdding(false)
                    openTab(host.id, host.label)
                  }}
                >
                  {host.label}
                </button>
              ))}
              {!hosts.data?.length && <span className="muted small">Aucune machine</span>}
            </div>
          )}
        </div>
      </div>
      {tabs.length === 0 && (
        <div className="page empty">
          <h1>Terminaux</h1>
          <p className="muted">
            Un shell sur une machine : « + » ci-dessus, « Terminal SSH » sur la page d’une machine, ou le bouton SSH d’une session pour sa
            fenêtre tmux. Partage un onglet entre plusieurs terminaux, de machines différentes si tu veux, et glisse leurs barres de titre
            pour les réarranger.
          </p>
        </div>
      )}
      {tabs.map((tab) => (
        <div key={tab.id} className="term-tab-body" hidden={tab.id !== active}>
          {renderNode(tab, tab.root)}
        </div>
      ))}
      {drag && (
        <div className="term-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>
          {paneTitle(all[drag.paneId])}
        </div>
      )}
    </div>
  )
}

function SplitView({
  tab,
  node,
  render,
}: {
  tab: Tab
  node: Extract<LayoutNode, { kind: 'split' }>
  render: (child: LayoutNode) => React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)

  function startResize(event: React.PointerEvent) {
    event.preventDefault()
    const rect = box.current?.getBoundingClientRect()
    if (!rect) return
    const onMove = (move: PointerEvent) => {
      const ratio = node.dir === 'row' ? (move.clientX - rect.left) / rect.width : (move.clientY - rect.top) / rect.height
      resizeSplit(tab.id, node.id, ratio)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div ref={box} className={`term-split dir-${node.dir}`}>
      <div className="term-part" style={{ flexGrow: node.ratio }}>
        {render(node.a)}
      </div>
      <div className="term-divider" onPointerDown={startResize} />
      <div className="term-part" style={{ flexGrow: 1 - node.ratio }}>
        {render(node.b)}
      </div>
    </div>
  )
}
