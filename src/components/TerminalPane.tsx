import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useQuery, useQueryClient } from '@tanstack/react-query'

import { api, errorMessage, isWslStopped, tmuxAttach, type RemoteSession, type TermRun } from '../api'
import { color256 } from '../ansi'
import { pieces } from '../terminal/cells'
import { keyBytes, pasteBytes, wheelBytes } from '../terminal/keys'
import { newWheel, wheelSteps } from '../terminal/wheel'
import { HELD, LOST, reconnectDelay, shouldReconnect } from '../terminal/reconnect'
import {
  closePane,
  detach,
  listenOnce,
  setFontSize,
  split,
  splitFiles,
  splitNote,
  updatePane,
  useFontSize,
  useFrame,
  zoom,
  type PaneInfo,
} from '../terminal/store'
import { readClipboard, useContextMenu, writeClipboard } from './ContextMenu'

/** The pixels of a wheel notch, for the programs that take the wheel (tmux goes 5 lines a notch). */
const WHEEL_STEP = 60
const FONT = "'Cascadia Mono', Consolas, 'DejaVu Sans Mono', Menlo, monospace"

/** Width of one character of the terminal font. */
function charWidth(size: number): number {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return size * 0.6
  context.font = `${size}px ${FONT}`
  return context.measureText('M'.repeat(20)).width / 20
}

/** Ctrl with + − 0, as in VS Code: the font size (not sent to the program). */
function zoomKey(event: React.KeyboardEvent): number | 'reset' | null {
  if (!event.ctrlKey || event.altKey || event.metaKey) return null
  if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') return 1
  if (event.key === '-' || event.code === 'NumpadSubtract') return -1
  if (event.code === 'Digit0' || event.code === 'Numpad0') return 'reset'
  return null
}

/** A CSS color as [r, g, b] (the engine answers programs that ask). */
function rgbOf(css: string): number[] {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return [0, 0, 0]
  context.fillStyle = css
  const hex = context.fillStyle
  return /^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) : [0, 0, 0]
}

function cssColor(value: string | undefined): string | undefined {
  if (!value) return undefined
  return value.startsWith('p') ? color256(Number(value.slice(1))) : value
}

function runStyle(run: TermRun): React.CSSProperties | undefined {
  const f = run.f ?? 0
  if (!run.fg && !run.bg && !f) return undefined
  let fg = cssColor(run.fg)
  let bg = cssColor(run.bg)
  if (f & 32) [fg, bg] = [bg ?? 'var(--term-bg)', fg ?? 'var(--term-text)']
  const decorations = [f & 4 ? 'underline' : '', f & 8 ? 'line-through' : ''].filter(Boolean).join(' ')
  return {
    color: f & 64 ? 'transparent' : fg,
    background: bg,
    fontWeight: f & 1 ? 700 : undefined,
    fontStyle: f & 2 ? 'italic' : undefined,
    textDecoration: decorations || undefined,
    opacity: f & 16 ? 0.6 : undefined,
  }
}

/** Opening is asked once per pane, even if React mounts it twice. */
const opening = new Set<string>()

/**
 * One terminal of the app: draws the engine's frames, sends keys, paste and
 * the wheel, and keeps the engine's size to the space it's given.
 */
export function TerminalPane({
  info,
  focused,
  inSplit,
  onFocus,
}: {
  info: PaneInfo
  focused: boolean
  /** It shares its tab: it can go to one of its own. */
  inSplit: boolean
  onFocus: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  /** When Ctrl+V (Cmd+V) was last pressed here: the only paste the browser's paste event brings. */
  const pasteKey = useRef(0)
  const wheel = useRef(newWheel())
  /** Notches up in a session's window, not yet come back down: see `type`. */
  const scrolledUp = useRef(0)
  const frame = useFrame(info.termId)
  const menu = useContextMenu()
  const queryClient = useQueryClient()
  /** The folder its Claude session works in (from the lists already loaded), else the home folder. */
  const sessionFolder = () =>
    (info.sessionId && info.account
      ? queryClient.getQueryData<RemoteSession[]>(['sessions', info.hostId, info.account])?.find((each) => each.id === info.sessionId)?.cwd
      : null) ?? null
  const fontSize = useFontSize()
  const LINE_HEIGHT = Math.round(fontSize * 1.3)
  const width = useMemo(() => charWidth(fontSize), [fontSize])
  const [size, setSize] = useState<{ columns: number; rows: number } | null>(null)

  // The space given, in cells; nothing while hidden (another tab).
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const measure = () => {
      const style = getComputedStyle(element)
      const w = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const h = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      if (w <= 0 || h <= 0) return
      const next = { columns: Math.max(10, Math.floor(w / width)), rows: Math.max(3, Math.floor(h / LINE_HEIGHT)) }
      setSize((before) => (before && before.columns === next.columns && before.rows === next.rows ? before : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [width, LINE_HEIGHT])

  // Start the engine at the first size, then follow the size.
  useEffect(() => {
    if (!size) return
    if (info.termId !== null) {
      void api.terminalResize(info.termId, size.columns, size.rows)
      return
    }
    if (opening.has(info.id) || info.error) return
    opening.add(info.id)
    const style = getComputedStyle(document.documentElement)
    const theme = {
      foreground: rgbOf(style.getPropertyValue('--term-text').trim() || '#e5e5e5'),
      background: rgbOf(style.getPropertyValue('--term-bg').trim() || '#111111'),
    }
    // A tab put back at start hasn't listened yet.
    listenOnce()
    const { hostId, account, sessionId } = info
    /**
     * A session's window, as its server says now: tmux numbers its windows again when it starts again (the
     * machine restarted), and the number kept could be another session's, or none (tmux then shows its first).
     */
    const attach = async (): Promise<string | null> => {
      if (!sessionId || !account) return info.attach
      let list: RemoteSession[]
      try {
        list = await queryClient.fetchQuery({
          queryKey: ['sessions', hostId, account],
          queryFn: () => api.sessionsList({ hostId, account }),
          staleTime: 0,
        })
      } catch (error) {
        // A stopped WSL distribution: its own message, and « Démarrer ».
        if (isWslStopped(error)) throw error
        throw new Error(`Impossible de retrouver la fenêtre de la session : ${errorMessage(error)}`)
      }
      const session = list.find((each) => each.id === sessionId)
      if (!session) throw new Error(GONE)
      if (!session.window) throw new Error(NOT_RUNNING)
      const current = tmuxAttach(session.window)
      if (current !== info.attach) updatePane(info.id, { attach: current })
      return current
    }
    attach()
      .then((command) => api.terminalOpen(hostId, command, size.columns, size.rows, theme, !info.restored))
      .then((termId) => updatePane(info.id, { termId }))
      .catch((error: unknown) => updatePane(info.id, { error: errorMessage(error), wslStopped: isWslStopped(error) }))
      .finally(() => opening.delete(info.id))
  }, [size, info.id, info.termId, info.hostId, info.attach, info.error])

  // The session's window, as its server says now (the terminals page keeps the list up to date).
  const sessions = useQuery({
    queryKey: ['sessions', info.hostId, info.account],
    queryFn: () => api.sessionsList({ hostId: info.hostId, account: info.account ?? '' }),
    enabled: Boolean(info.sessionId && info.account),
  })
  const liveWindow = sessions.data?.find((each) => each.id === info.sessionId)?.window?.windowId ?? null
  // Restarted (here, from another app, by the server): tmux closed its window and moved this terminal's view
  // to another session's window. Opened again, on the session's new window.
  useEffect(() => {
    // Started again: it opens, on its window.
    if (liveWindow && info.termId === null && info.error === NOT_RUNNING) {
      updatePane(info.id, { error: null })
      return
    }
    const shown = shownWindow(info.attach)
    if (!liveWindow || !shown || shown === liveWindow || info.termId === null) return
    const old = info.termId
    updatePane(info.id, { termId: null, exited: undefined, error: null })
    void api.terminalClose(old).catch(() => {})
  }, [liveWindow, info.attach, info.termId, info.id, info.error])

  /** Connects again: after a lost connection, or as another try. `tries`: the ones done on its own. */
  function reconnect(tries?: number) {
    const old = info.termId
    updatePane(info.id, { termId: null, exited: undefined, error: null, reconnecting: tries })
    if (old !== null) void api.terminalClose(old).catch(() => {})
  }

  // A session's window whose connection was lost: tried again on its own, later each time, and at
  // once when the network comes back.
  const tries = info.reconnecting ?? 0
  const delay = shouldReconnect(info, (error) => error === NOT_RUNNING || error === GONE) ? reconnectDelay(tries) : null
  useEffect(() => {
    if (delay === null) return
    const again = () => reconnect(tries + 1)
    const timer = setTimeout(again, delay)
    window.addEventListener('online', again)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('online', again)
    }
  }, [delay, tries, info.id, info.termId, info.exited, info.error])

  // A connection that held: the next loss starts its tries from the first again.
  useEffect(() => {
    if (info.termId === null || info.exited !== undefined || info.reconnecting === undefined) return
    const timer = setTimeout(() => updatePane(info.id, { reconnecting: undefined }), HELD)
    return () => clearTimeout(timer)
  }, [info.id, info.termId, info.exited, info.reconnecting])

  // A pane that comes back (moved, another tab) gets the screen again.
  useEffect(() => {
    if (info.termId !== null) void api.terminalRedraw(info.termId)
  }, [info.termId])

  // Typing goes here as soon as it's the pane in view. On the next frame: the
  // click that changed the tab would otherwise take the focus back.
  useEffect(() => {
    if (!focused) return
    box.current?.focus({ preventScroll: true })
    const frame = requestAnimationFrame(() => box.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [focused, info.termId])

  const send = (data: string) => {
    if (info.termId !== null && info.exited === undefined) void api.terminalInput(info.termId, data)
  }

  /**
   * What the user types. A session's window scrolled up is in tmux's copy
   * mode, which would take the keys for itself: back down first (it leaves
   * the mode at the bottom; the notches too many do nothing).
   */
  const type = (data: string) => {
    const back = info.attach !== null && frame?.mouse ? scrolledUp.current : 0
    scrolledUp.current = 0
    send(wheelBytes(false, 1, 1).repeat(back) + data)
  }

  async function paste() {
    const text = await readClipboard()
    if (text) type(pasteBytes(text, frame?.bracketedPaste ?? false))
  }

  // A tab put back at start on a stopped WSL distribution: started on request, then it connects.
  const [starting, setStarting] = useState(false)
  async function startWsl() {
    setStarting(true)
    try {
      await api.wslStart(info.hostId)
      updatePane(info.id, { error: null, wslStopped: false, restored: false })
    } catch (error) {
      updatePane(info.id, { error: errorMessage(error), wslStopped: false })
    } finally {
      setStarting(false)
    }
  }

  function external() {
    void (info.attach ? api.openTerminal(info.hostId, info.attach) : api.openShell(info.hostId)).catch((error: unknown) =>
      updatePane(info.id, { error: errorMessage(error) }),
    )
  }

  function selectAll() {
    const screen = box.current?.querySelector('.term-screen')
    if (!screen) return
    const range = document.createRange()
    range.selectNodeContents(screen)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
  }

  function onContextMenu(event: React.MouseEvent) {
    const selected = window.getSelection()?.toString() ?? ''
    menu.open(event, [
      { label: 'Copier', onClick: () => void writeClipboard(selected), disabled: !selected },
      { label: 'Coller', onClick: () => void paste(), disabled: info.termId === null },
      { label: 'Tout sélectionner', onClick: selectAll },
      'separator',
      { label: 'Partager à droite', onClick: () => split(info.id, 'right') },
      { label: 'Partager en bas', onClick: () => split(info.id, 'bottom') },
      { label: 'Une note à droite', onClick: () => splitNote(info.id, 'right') },
      { label: 'Les fichiers à droite', onClick: () => splitFiles(info.id, 'right', sessionFolder()) },
      inSplit ? { label: 'Dans un onglet à part', onClick: () => detach(info.id) } : null,
      'separator',
      { label: 'Police plus grande (Ctrl +)', onClick: () => zoom(1) },
      { label: 'Police plus petite (Ctrl −)', onClick: () => zoom(-1) },
      { label: 'Taille normale (Ctrl 0)', onClick: () => setFontSize(null) },
      'separator',
      { label: 'Ouvrir un terminal externe', onClick: external },
      { label: 'Fermer', onClick: () => closePane(info.id), danger: true },
    ])
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'v') pasteKey.current = Date.now()
    const zoomed = zoomKey(event)
    if (zoomed !== null) {
      event.preventDefault()
      if (zoomed === 'reset') setFontSize(null)
      else zoom(zoomed)
      return
    }
    const selected = window.getSelection()?.toString() ?? ''
    const ctrlShift = event.ctrlKey && event.shiftKey && !event.altKey
    if ((ctrlShift && event.code === 'KeyC') || (event.ctrlKey && !event.shiftKey && event.key === 'c' && selected)) {
      event.preventDefault()
      if (selected) void writeClipboard(selected)
      window.getSelection()?.removeAllRanges()
      return
    }
    // ⌘V: read here, WebKit sends no paste event outside a text field.
    const commandV = event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v'
    if (commandV || (ctrlShift && event.code === 'KeyV') || (event.shiftKey && event.key === 'Insert')) {
      event.preventDefault()
      void paste()
      return
    }
    // Ctrl+V: the browser's paste event, below.
    if (event.ctrlKey && !event.shiftKey && !event.altKey && event.key === 'v') return
    // The app's own shortcuts (palette, settings).
    if (event.ctrlKey && !event.altKey && (event.key === 'k' || event.key === ',')) return
    if (event.shiftKey && (event.key === 'PageUp' || event.key === 'PageDown') && info.termId !== null) {
      event.preventDefault()
      void api.terminalScroll(info.termId, (event.key === 'PageUp' ? 1 : -1) * Math.max(1, (size?.rows ?? 24) - 2))
      return
    }
    const bytes = keyBytes(
      {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        altGraph: event.getModifierState('AltGraph'),
      },
      { appCursor: frame?.appCursor ?? false },
    )
    if (bytes === null) return
    event.preventDefault()
    window.getSelection()?.removeAllRanges()
    type(bytes)
  }

  function onWheel(event: WheelEvent) {
    // Only the terminal scrolls, not the page under it.
    event.preventDefault()
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * LINE_HEIGHT : event.deltaY
    const steps = (unit: number) => wheelSteps(wheel.current, pixels, unit, event.timeStamp)
    if (event.ctrlKey) {
      const zoomed = steps(WHEEL_STEP)
      if (zoomed) zoom(zoomed < 0 ? 1 : -1)
      return
    }
    if (info.termId === null || !frame) return
    if (!frame.mouse && !(frame.altScreen && frame.alternateScroll)) {
      // The history follows the fingers: a line per line's height.
      const lines = steps(LINE_HEIGHT)
      if (lines) void api.terminalScroll(info.termId, -lines)
      return
    }
    const count = steps(WHEEL_STEP)
    if (!count) return
    const up = count < 0
    if (frame.mouse) {
      const rect = box.current?.getBoundingClientRect()
      if (!rect) return
      const column = Math.floor((event.clientX - rect.left) / width) + 1
      const row = Math.floor((event.clientY - rect.top) / LINE_HEIGHT) + 1
      scrolledUp.current = Math.max(0, scrolledUp.current - count)
      send(wheelBytes(up, column, row).repeat(Math.abs(count)))
    } else {
      send((up ? (frame.appCursor ? '\x1bOA' : '\x1b[A') : frame.appCursor ? '\x1bOB' : '\x1b[B').repeat(Math.abs(count)))
    }
  }
  // Not React's onWheel: it can't keep the page from scrolling (passive).
  const wheelHandler = useRef(onWheel)
  wheelHandler.current = onWheel
  useEffect(() => {
    const pane = box.current
    if (!pane) return
    const listen = (event: WheelEvent) => wheelHandler.current(event)
    pane.addEventListener('wheel', listen, { passive: false })
    return () => pane.removeEventListener('wheel', listen)
  }, [])

  const cursor = frame?.cursor
  return (
    <div
      ref={box}
      className={focused ? 'term-pane focused' : 'term-pane'}
      data-focus
      tabIndex={0}
      style={{ font: `${fontSize}px/${LINE_HEIGHT}px ${FONT}` }}
      onKeyDown={onKeyDown}
      onPaste={(event) => {
        event.preventDefault()
        // Only after Ctrl+V: on Linux a middle click anywhere in the window also
        // pastes (the last text selected, anywhere), into the terminal clicked last.
        if (Date.now() - pasteKey.current > 2000) return
        pasteKey.current = 0
        const text = event.clipboardData.getData('text/plain')
        if (text) type(pasteBytes(text, frame?.bracketedPaste ?? false))
      }}
      onContextMenu={onContextMenu}
      onMouseDown={onFocus}
      onFocus={onFocus}
    >
      {info.error &&
        (info.wslStopped ? (
          <p className="term-note">
            {info.error}{' '}
            <button type="button" className="primary" disabled={starting} onClick={() => void startWsl()}>
              {starting ? 'Démarrage…' : 'Démarrer'}
            </button>
          </p>
        ) : (
          <p className="term-note error">
            {info.error}
            {delay !== null && ' Nouvel essai automatique…'}{' '}
            <button type="button" onClick={() => updatePane(info.id, { error: null, reconnecting: undefined })}>
              Réessayer
            </button>
          </p>
        ))}
      {!info.error && !frame && <p className="term-note muted">Connexion…</p>}
      {frame && (
        <div className="term-screen">
          {frame.rows.map((runs, row) => (
            <div className="term-row" key={row} style={{ height: LINE_HEIGHT }}>
              {runs.map((run, index) => (
                <span key={index} style={runStyle(run)}>
                  {pieces(run.t, ((run.f ?? 0) & 128) !== 0).map((piece, at) =>
                    piece.cells === undefined ? (
                      piece.text
                    ) : (
                      <span key={at} className="term-held" style={{ width: piece.cells * width }}>
                        {piece.text}
                      </span>
                    ),
                  )}
                </span>
              ))}
            </div>
          ))}
          {cursor && (
            <span
              className={`term-cursor ${frame.cursorShape}${focused ? '' : ' unfocused'}`}
              style={{ left: cursor[1] * width, top: cursor[0] * LINE_HEIGHT, width, height: LINE_HEIGHT }}
            />
          )}
          {frame.offset > 0 && (
            <span className="term-offset">
              ↑ {frame.offset} / {frame.history}
            </span>
          )}
        </div>
      )}
      {info.exited !== undefined && (
        <p className="term-note term-ended">
          {info.exited === LOST
            ? delay !== null
              ? 'Connexion perdue, nouvel essai automatique…'
              : 'Connexion perdue.'
            : `Terminé${info.exited !== null ? ` (code ${info.exited})` : ''}.`}
          <button type="button" onClick={() => reconnect()}>
            {info.exited === LOST ? 'Reconnecter' : 'Rouvrir'}
          </button>
        </p>
      )}
    </div>
  )
}

/** A session's terminal whose session is gone (archived, deleted). */
const GONE = 'Cette session n’existe plus.'

/** A session's terminal whose session doesn't run: it opens on its own when the session starts again. */
const NOT_RUNNING = 'Cette session ne tourne pas : son terminal s’ouvrira quand elle sera relancée.'

/** Pure: the tmux window a session's attach command shows (`@12`), else null. */
export function shownWindow(attach: string | null): string | null {
  return attach?.match(/select-window -t (@\d+)$/)?.[1] ?? null
}
