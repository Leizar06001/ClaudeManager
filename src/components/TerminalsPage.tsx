import { useQueries, useQuery } from '@tanstack/react-query'
import { AppWindow, Columns2, ExternalLink, FolderOpen, House, LogIn, PanelTopOpen, RotateCw, Rows2, SquareTerminal, StickyNote, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { api, errorMessage } from '../api'
import { edgeAt, pane, panes, type Edge, type LayoutNode } from '../terminal/layout'
import {
  activate,
  closePane,
  closeTab,
  detach,
  focus,
  movePane,
  mergeTab,
  moveTab,
  moveToTab,
  openFiles,
  openNote,
  openWeb,
  openTab,
  renameTab,
  resizeSplit,
  split,
  splitFiles,
  splitNote,
  updatePane,
  useTerminals,
  type Tab,
} from '../terminal/store'
import { sessionTitle } from './SessionsPanel'
import { TerminalPane } from './TerminalPane'
import { markSeen, shownActivity, useActivityVersion } from '../activity'
import { ActivityBadge } from './ActivityBadge'
import { HostIcon } from './HostIcon'
import { Popover } from './Popover'
import { NotePane } from './NotePane'
import { FilesPane } from './FilesPane'
import { ClaudeWebPane } from './ClaudeWebPane'
import { useClaudeWeb } from '../claudeWeb'
import { useContextMenu } from './ContextMenu'
import { ask, askText, tell } from '../dialogs'

/**
 * Where a dragged pane would land (a pane's side, a tab), or where a
 * dragged tab would go among the tabs.
 */
type Target = { kind: 'pane'; id: string; edge: Edge } | { kind: 'tab'; id: string } | { kind: 'order'; id: string; after: boolean } | null

interface Drag {
  what: 'pane' | 'tab'
  id: string
  x: number
  y: number
  target: Target
}

const STATE_TEXT = { question: 'Claude attend ta réponse', done: 'Claude a fini', working: 'Claude travaille' }

/** What a pane shows: its name (a session's, as it is now), its color (its account's). */
interface Look {
  label: string
  color: string | null
}

function tabTitle(tab: Tab, looks: (id: string) => Look): string {
  if (tab.title) return tab.title
  const names = panes(tab.root).map((id) => looks(id).label.split(' · ').at(-1) ?? '')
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
  const claudeWeb = useClaudeWeb()
  const [drag, setDragState] = useState<Drag | null>(null)
  // The same, for the drop (no side effect in a state update).
  const dragRef = useRef<Drag | null>(null)
  const setDrag = (next: Drag | null) => {
    dragRef.current = next
    setDragState(next)
  }
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const closeAdding = useCallback(() => setAdding(false), [])
  const dragging = drag !== null

  // The sessions shown in panes, to keep their names up to date (shared with the other pages).
  const pairs = [...new Set(Object.values(all).flatMap((info) => (info.sessionId && info.account ? [`${info.hostId}\n${info.account}`] : [])))]
  const sessionLists = useQueries({
    queries: pairs.map((pair) => {
      const [hostId, account] = pair.split('\n')
      return { queryKey: ['sessions', hostId, account], queryFn: () => api.sessionsList({ hostId, account }), refetchInterval: 10_000 }
    }),
  })
  function looks(id: string): Look {
    const info = all[id]
    if (!info) return { label: '', color: null }
    if (info.note) return { label: tabs.find((tab) => panes(tab.root).includes(id))?.title ?? 'Note', color: null }
    if (info.web) {
      const w = claudeWeb.windows.find((each) => each.id === info.web)
      return { label: `claude.ai · ${w?.name ?? info.label}`, color: w?.color ?? null }
    }
    const host = hosts.data?.find((each) => each.id === info.hostId)
    if (info.files) {
      const folder = info.files.path?.replace(/\/+$/, '').split('/').at(-1) || (info.files.path ? '/' : '~')
      return { label: `${host?.label ?? info.label} · ${folder}`, color: null }
    }
    const color = (info.account && host?.profiles[info.account]?.color) || null
    if (info.sessionId && info.account) {
      const list = sessionLists[pairs.indexOf(`${info.hostId}\n${info.account}`)]?.data
      const session = list?.find((each) => each.id === info.sessionId)
      if (session) return { label: `${host?.label ?? info.label.split(' · ')[0]} · ${sessionTitle(session)}`, color }
    }
    return { label: info.title && !info.attach ? `${info.label} · ${info.title}` : info.label, color }
  }
  // Claude's state in the tab: the one that most needs the user.
  const activityVersion = useActivityVersion()
  function tabState(tab: Tab): 'question' | 'done' | 'working' | null {
    const shown = panes(tab.root).flatMap((id) => {
      const info = all[id]
      return info?.sessionId ? [shownActivity(info.hostId, info.sessionId)] : []
    })
    return (['question', 'done', 'working'] as const).find((state) => shown.includes(state)) ?? null
  }
  // Back in the app, wherever the click: the keyboard goes to the pane in view (unless a text field took it).
  // The click that brings the app back comes after the window's focus and moves the focus where it lands
  // (the page itself): so again once that click is over.
  const focusedPane = useRef<string | null>(null)
  focusedPane.current = tabs.find((each) => each.id === active)?.focused ?? null
  useEffect(() => {
    if (hidden) return
    let frame = 0
    let clickAfter = 0
    const refocus = () => {
      const now = document.activeElement
      // A text field, a dialog, the palette, or a pane (another one, clicked): left as is.
      if (now?.closest('input, textarea, select, [contenteditable], [role="dialog"], .palette, .term-frame')) return
      if (focusedPane.current) document.querySelector<HTMLElement>(`[data-pane="${focusedPane.current}"] [data-focus]`)?.focus({ preventScroll: true })
    }
    const onWindowFocus = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(refocus)
      clickAfter = performance.now() + 1500
    }
    // After the click that brings the app back, or any click that leaves the focus nowhere (empty space).
    const onMouseUp = () => {
      const back = performance.now() <= clickAfter
      clickAfter = 0
      setTimeout(() => {
        if (back || document.activeElement === document.body) refocus()
      }, 0)
    }
    window.addEventListener('focus', onWindowFocus)
    window.addEventListener('mouseup', onMouseUp, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('focus', onWindowFocus)
      window.removeEventListener('mouseup', onMouseUp, true)
    }
  }, [hidden])

  // The tab in view, in a window that has the focus: what Claude finished there is seen.
  useEffect(() => {
    if (hidden || !active) return
    const look = () => {
      if (!document.hasFocus()) return
      const tab = tabs.find((each) => each.id === active)
      for (const id of tab ? panes(tab.root) : []) {
        const info = all[id]
        if (info?.sessionId && shownActivity(info.hostId, info.sessionId) === 'done') markSeen(info.hostId, info.sessionId)
      }
    }
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [hidden, active, tabs, all, activityVersion])
  function tabColor(tab: Tab): string | null {
    return panes(tab.root).map((id) => looks(id).color).find(Boolean) ?? null
  }
  const hostOf = (hostId: string | undefined) => hosts.data?.find((each) => each.id === hostId)
  /** The tab wears the icon of its first terminal's machine, in its account's color. */
  const tabHost = (tab: Tab) => hostOf(panes(tab.root).map((id) => all[id]).find((info) => info && !info.note)?.hostId)
  const onlyNotes = (tab: Tab) => panes(tab.root).every((id) => all[id]?.note)
  const onlyWeb = (tab: Tab) => panes(tab.root).every((id) => all[id]?.web || all[id]?.note)
  /** The folder a pane's Claude session works in (the files open there), else null: the home folder. */
  function sessionFolder(id: string): string | null {
    const info = all[id]
    if (!info?.sessionId || !info.account) return null
    const list = sessionLists[pairs.indexOf(`${info.hostId}\n${info.account}`)]?.data
    return list?.find((each) => each.id === info.sessionId)?.cwd ?? null
  }
  /** The files of the machine of the tab's focused pane (a terminal's), next to it. */
  function filesBeside(paneId: string) {
    const info = all[paneId]
    if (info && !info.note && !info.web) splitFiles(paneId, 'right', info.files ? info.files.path : sessionFolder(paneId))
  }
  const menu = useContextMenu()

  /** Closing a note throws its text away: asked first. */
  async function closing(ids: string[], close: () => void) {
    if (ids.some((id) => all[id]?.note) && !(await ask('Fermer ? Le texte de la note sera effacé (Ctrl S pour le mettre dans un fichier avant).', { ok: 'Fermer', danger: true })))
      return
    close()
  }
  const closeTabAsked = (tab: Tab) => void closing(panes(tab.root), () => closeTab(tab.id))
  async function rename(tab: Tab) {
    const title = await askText('Nom de l’onglet (vide : celui de ses terminaux)', tabTitle(tab, looks))
    if (title !== null) renameTab(tab.id, title)
  }

  // The pointer while dragging: what's under it, then the drop.
  useEffect(() => {
    if (!drag) return
    const onMove = (event: PointerEvent) => {
      const under = document.elementFromPoint(event.clientX, event.clientY)
      const tab = under?.closest<HTMLElement>('[data-tab]')
      const paneBox = under?.closest<HTMLElement>('[data-pane]')
      let target: Target = null
      if (dragRef.current?.what === 'tab') {
        const moved = dragRef.current.id
        if (tab) {
          // Its sides: before or after. Its middle: into that tab.
          const rect = tab.getBoundingClientRect()
          const at = (event.clientX - rect.left) / rect.width
          target =
            at > 0.3 && at < 0.7 && tab.dataset.tab !== moved
              ? { kind: 'tab', id: tab.dataset.tab! }
              : { kind: 'order', id: tab.dataset.tab!, after: at >= 0.5 }
        } else if (paneBox && !panes(tabs.find((each) => each.id === moved)?.root ?? pane('')).includes(paneBox.dataset.pane!)) {
          const rect = paneBox.getBoundingClientRect()
          target = { kind: 'pane', id: paneBox.dataset.pane!, edge: edgeAt(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height) }
        }
      } else if (tab) target = { kind: 'tab', id: tab.dataset.tab! }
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
      if (before?.what === 'tab') {
        if (target?.kind === 'tab') mergeTab(before.id, { tabId: target.id })
        if (target?.kind === 'pane') mergeTab(before.id, { paneId: target.id, edge: target.edge })
      } else {
        if (before && target?.kind === 'pane' && target.id !== before.id) movePane(before.id, target.id, target.edge)
        if (before && target?.kind === 'tab') moveToTab(before.id, target.id)
      }
      if (before && target?.kind === 'order') moveTab(before.id, target.id, target.after)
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

  const startDrag = (what: Drag['what'], id: string) => (event: React.PointerEvent) => {
    if (event.button !== 0 || (event.target as Element).closest('button')) return
    const start = { x: event.clientX, y: event.clientY }
    const onMove = (move: PointerEvent) => {
      if (Math.hypot(move.clientX - start.x, move.clientY - start.y) < 6) return
      cleanup()
      setDrag({ what, id, x: move.clientX, y: move.clientY, target: null })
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
    const target = drag?.target?.kind === 'pane' && drag.target.id === node.id && drag.id !== node.id ? drag.target.edge : null
    const look = looks(node.id)
    if (info.files)
      return (
        <div key={node.id} className={`term-frame${drag?.what === 'pane' && drag.id === node.id ? ' dragged' : ''}`} data-pane={node.id}>
          <div className="term-bar" onPointerDown={startDrag('pane', node.id)} title="Glisser pour déplacer">
            <FolderOpen size={13} aria-hidden />
            <span className="grow ellipsis">{look.label}</span>
            {tab.root.kind === 'split' && (
              <button type="button" className="ghost icon" title="Dans un onglet à part" onClick={() => detach(node.id)}>
                <PanelTopOpen size={14} />
              </button>
            )}
            <button type="button" className="ghost icon" title="Fermer" onClick={() => closePane(node.id)}>
              <X size={14} />
            </button>
          </div>
          <div className="files-host" onPointerDown={() => focus(node.id)}>
            <FilesPane hostId={info.hostId} path={info.files.path} onPath={(path) => updatePane(node.id, { files: { path } })} />
          </div>
          {target && <div className={`term-drop ${target}`} />}
        </div>
      )
    if (info.web) {
      const web = info.web
      const failed = (caught: unknown) => void tell(errorMessage(caught))
      return (
        <div key={node.id} className={`term-frame${drag?.what === 'pane' && drag.id === node.id ? ' dragged' : ''}`} data-pane={node.id}>
          <div className="term-bar" onPointerDown={startDrag('pane', node.id)} title="Glisser pour déplacer">
            <AppWindow size={13} aria-hidden style={look.color ? { color: look.color } : undefined} />
            <span className="grow ellipsis">{look.label}</span>
            <button
              type="button"
              className="ghost icon"
              title="Se connecter ou vérifier l’appareil, dans une fenêtre à part (claude.ai refuse la connexion dans un onglet) : elle se ferme une fois l’appareil vérifié, et l’onglet suit"
              onClick={() => api.claudeWebSignIn(web).catch(failed)}
            >
              <LogIn size={14} />
            </button>
            <button type="button" className="ghost icon" title="Retour à claude.ai/code" onClick={() => api.claudeWebGo(web, true).catch(failed)}>
              <House size={14} />
            </button>
            <button type="button" className="ghost icon" title="Recharger" onClick={() => api.claudeWebGo(web, false).catch(failed)}>
              <RotateCw size={14} />
            </button>
            <button type="button" className="ghost icon" title="Ouvrir cette page dans le navigateur" onClick={() => api.claudeWebInBrowser(web).catch(failed)}>
              <ExternalLink size={14} />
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
          <ClaudeWebPane web={web} onFocus={() => focus(node.id)} />
          {target && <div className={`term-drop ${target}`} />}
        </div>
      )
    }
    if (info.note)
      return (
        <div key={node.id} className={`term-frame${drag?.what === 'pane' && drag.id === node.id ? ' dragged' : ''}`} data-pane={node.id}>
          <div className="term-bar" onPointerDown={startDrag('pane', node.id)} title="Glisser pour déplacer">
            <StickyNote size={13} aria-hidden />
            <span className="grow ellipsis">{look.label}</span>
            {tab.root.kind === 'split' && (
              <button type="button" className="ghost icon" title="Dans un onglet à part" onClick={() => detach(node.id)}>
                <PanelTopOpen size={14} />
              </button>
            )}
            <button type="button" className="ghost icon" title="Fermer" onClick={() => void closing([node.id], () => closePane(node.id))}>
              <X size={14} />
            </button>
          </div>
          <NotePane
            info={info}
            name={tabTitle(tab, looks)}
            focused={tab.focused === node.id && tab.id === active && !hidden}
            onFocus={() => focus(node.id)}
          />
          {target && <div className={`term-drop ${target}`} />}
        </div>
      )
    return (
      <div key={node.id} className={`term-frame${drag?.what === 'pane' && drag.id === node.id ? ' dragged' : ''}`} data-pane={node.id}>
        <div className="term-bar" onPointerDown={startDrag('pane', node.id)} title="Glisser pour déplacer">
          <HostIcon host={hostOf(info.hostId)} size={13} color={look.color} />
          <span className="grow ellipsis">{look.label}</span>
          {info.sessionId && <ActivityBadge hostId={info.hostId} sessionId={info.sessionId} />}
          <button type="button" className="ghost icon" title="Partager à droite" onClick={() => split(node.id, 'right')}>
            <Columns2 size={14} />
          </button>
          <button type="button" className="ghost icon" title="Partager en bas" onClick={() => split(node.id, 'bottom')}>
            <Rows2 size={14} />
          </button>
          <button type="button" className="ghost icon" title="Une note à droite" onClick={() => splitNote(node.id, 'right')}>
            <StickyNote size={14} />
          </button>
          <button
            type="button"
            className="ghost icon"
            title={info.sessionId ? 'Les fichiers à droite (le dossier de la session)' : 'Les fichiers de la machine à droite'}
            onClick={() => filesBeside(node.id)}
          >
            <FolderOpen size={14} />
          </button>
          <button type="button" className="ghost icon" title="Un terminal de la machine à droite" onClick={() => split(node.id, 'right')}>
            <SquareTerminal size={14} />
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
          onFocus={() => {
            focus(node.id)
            // Seen here: « a fini » goes away, as in the lists.
            if (info.sessionId) markSeen(info.hostId, info.sessionId)
          }}
        />
        {target && <div className={`term-drop ${target}`} />}
      </div>
    )
  }

  return (
    <div className="terminals" hidden={hidden}>
      <div className="term-tabs">
        {tabs.map((tab) => {
          const color = tabColor(tab)
          const order = drag?.target?.kind === 'order' && drag.target.id === tab.id && drag.id !== tab.id ? drag.target : null
          return (
            <div
              key={tab.id}
              data-tab={tab.id}
              className={[
                'term-tab',
                tab.id === active ? 'active' : '',
                // Done or asking, and not in view: it blinks until the tab is opened.
                (tabState(tab) === 'done' || tabState(tab) === 'question') && (tab.id !== active || hidden) ? 'blink' : '',
                drag?.target?.kind === 'tab' && drag.target.id === tab.id ? 'drop' : '',
                order ? (order.after ? 'insert-after' : 'insert-before') : '',
                drag?.what === 'tab' && drag.id === tab.id ? 'dragged' : '',
              ].join(' ')}
              style={color ? ({ '--tab-color': color } as React.CSSProperties) : undefined}
              onPointerDown={startDrag('tab', tab.id)}
              onMouseDown={(event) => {
                // The middle button closes (and mustn't start the browser's autoscroll); the left one
                // leaves the keyboard in the terminal.
                if (event.button === 1) event.preventDefault()
                else if (event.button === 0) {
                  event.preventDefault()
                  activate(tab.id)
                }
              }}
              onAuxClick={(event) => event.button === 1 && closeTabAsked(tab)}
              onDoubleClick={() => void rename(tab)}
              onContextMenu={(event) =>
                menu.open(event, [
                  { label: 'Renommer…', onClick: () => void rename(tab) },
                  tab.title ? { label: 'Nom automatique', onClick: () => renameTab(tab.id, '') } : null,
                  'separator',
                  { label: 'Ajouter une note', onClick: () => splitNote(tab.focused, 'right') },
                  all[tab.focused]?.hostId ? { label: 'Ajouter un terminal', onClick: () => split(tab.focused, 'right') } : null,
                  all[tab.focused] && !all[tab.focused].note && !all[tab.focused].web ? { label: 'Ajouter les fichiers', onClick: () => filesBeside(tab.focused) } : null,
                  'separator',
                  { label: 'Fermer l’onglet', onClick: () => closeTabAsked(tab) },
                ])
              }
              title="Double clic : renommer · clic milieu : fermer"
            >
              {onlyNotes(tab) ? (
                <StickyNote size={13} aria-hidden />
              ) : onlyWeb(tab) ? (
                <AppWindow size={13} aria-hidden style={tabColor(tab) ? { color: tabColor(tab)! } : undefined} />
              ) : (
                <HostIcon host={tabHost(tab)} size={13} color={tabColor(tab)} />
              )}
              <span className="ellipsis">{tabTitle(tab, looks)}</span>
              {tabState(tab) && <span className={`term-state ${tabState(tab)}`} title={STATE_TEXT[tabState(tab)!]} />}
              <button type="button" className="ghost icon" title="Fermer l’onglet" onClick={() => closeTabAsked(tab)}>
                <X size={12} />
              </button>
            </div>
          )
        })}
        <div className="term-add">
          <button ref={addButton} type="button" className="ghost" onClick={() => setAdding((open) => !open)} title="Nouveau terminal ou note">
            +
          </button>
          {/* Out of the tab bar, which would cut it off (it hides its overflow). */}
          {adding && (
            <Popover anchor={addButton} label="Nouveau terminal" columns={1} className="term-add-menu" onClose={closeAdding}>
              <button
                type="button"
                data-choice
                className="context-item"
                onClick={() => {
                  setAdding(false)
                  openNote()
                }}
              >
                <StickyNote size={13} aria-hidden />
                Note
              </button>
              {(hosts.data ?? []).map((host) => (
                <button
                  key={host.id}
                  type="button"
                  data-choice
                  className="context-item"
                  onClick={() => {
                    setAdding(false)
                    openTab(host.id, host.label)
                  }}
                >
                  <HostIcon host={host} size={13} />
                  {host.label}
                </button>
              ))}
              {(hosts.data ?? []).map((host) => (
                <button
                  key={`files-${host.id}`}
                  type="button"
                  data-choice
                  className="context-item"
                  onClick={() => {
                    setAdding(false)
                    openFiles(host.id, host.label)
                  }}
                >
                  <FolderOpen size={13} aria-hidden />
                  Fichiers · {host.label}
                </button>
              ))}
              {claudeWeb.windows.map((w) => (
                <button
                  key={`web-${w.id}`}
                  type="button"
                  data-choice
                  className="context-item"
                  onClick={() => {
                    setAdding(false)
                    openWeb(w.id, w.name)
                  }}
                >
                  <AppWindow size={13} aria-hidden style={w.color ? { color: w.color } : undefined} />
                  claude.ai · {w.name}
                </button>
              ))}
              {!hosts.data?.length && <span className="muted small">Aucune machine</span>}
            </Popover>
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
          {drag.what === 'pane' ? looks(drag.id).label : tabTitle(tabs.find((tab) => tab.id === drag.id) ?? tabs[0], looks)}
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
