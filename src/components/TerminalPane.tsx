import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { api, errorMessage, type TermRun } from '../api'
import { color256 } from '../ansi'
import { keyBytes, pasteBytes, wheelBytes } from '../terminal/keys'
import { updatePane, useFrame, type PaneInfo } from '../terminal/store'
import { readClipboard, writeClipboard } from './ContextMenu'

const FONT = "'Cascadia Mono', Consolas, 'DejaVu Sans Mono', Menlo, monospace"
const FONT_SIZE = 13
const LINE_HEIGHT = Math.round(FONT_SIZE * 1.3)

/** Width of one character of the terminal font. */
function charWidth(): number {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return FONT_SIZE * 0.6
  context.font = `${FONT_SIZE}px ${FONT}`
  return context.measureText('M'.repeat(20)).width / 20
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
export function TerminalPane({ info, focused, onFocus }: { info: PaneInfo; focused: boolean; onFocus: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const frame = useFrame(info.termId)
  const width = useMemo(charWidth, [])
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
  }, [width])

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
    api
      .terminalOpen(info.hostId, info.attach, size.columns, size.rows, theme)
      .then((termId) => updatePane(info.id, { termId }))
      .catch((error: unknown) => updatePane(info.id, { error: errorMessage(error) }))
      .finally(() => opening.delete(info.id))
  }, [size, info.id, info.termId, info.hostId, info.attach, info.error])

  // A pane that comes back (moved, another tab) gets the screen again.
  useEffect(() => {
    if (info.termId !== null) void api.terminalRedraw(info.termId)
  }, [info.termId])

  useEffect(() => {
    if (focused) box.current?.focus({ preventScroll: true })
  }, [focused, info.termId])

  const send = (data: string) => {
    if (info.termId !== null && info.exited === undefined) void api.terminalInput(info.termId, data)
  }

  async function paste() {
    const text = await readClipboard()
    if (text) send(pasteBytes(text, frame?.bracketedPaste ?? false))
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const selected = window.getSelection()?.toString() ?? ''
    const ctrlShift = event.ctrlKey && event.shiftKey && !event.altKey
    if ((ctrlShift && event.code === 'KeyC') || (event.ctrlKey && !event.shiftKey && event.key === 'c' && selected)) {
      event.preventDefault()
      if (selected) void writeClipboard(selected)
      window.getSelection()?.removeAllRanges()
      return
    }
    if ((ctrlShift && event.code === 'KeyV') || (event.shiftKey && event.key === 'Insert')) {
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
    send(bytes)
  }

  function onWheel(event: React.WheelEvent) {
    if (info.termId === null || !frame) return
    const up = event.deltaY < 0
    const lines = Math.max(1, Math.round(Math.abs(event.deltaY) / 40))
    if (frame.mouse) {
      const rect = event.currentTarget.getBoundingClientRect()
      const column = Math.floor((event.clientX - rect.left) / width) + 1
      const row = Math.floor((event.clientY - rect.top) / LINE_HEIGHT) + 1
      send(wheelBytes(up, column, row).repeat(lines))
    } else if (frame.altScreen && frame.alternateScroll) {
      send((up ? (frame.appCursor ? '\x1bOA' : '\x1b[A') : frame.appCursor ? '\x1bOB' : '\x1b[B').repeat(lines))
    } else {
      void api.terminalScroll(info.termId, (up ? 1 : -1) * lines * 3)
    }
  }

  const cursor = frame?.cursor
  return (
    <div
      ref={box}
      className={focused ? 'term-pane focused' : 'term-pane'}
      tabIndex={0}
      style={{ font: `${FONT_SIZE}px/${LINE_HEIGHT}px ${FONT}` }}
      onKeyDown={onKeyDown}
      onPaste={(event) => {
        event.preventDefault()
        const text = event.clipboardData.getData('text/plain')
        if (text) send(pasteBytes(text, frame?.bracketedPaste ?? false))
      }}
      onWheel={onWheel}
      onMouseDown={onFocus}
      onFocus={onFocus}
    >
      {info.error && <p className="term-note error">{info.error}</p>}
      {!info.error && !frame && <p className="term-note muted">Connexion…</p>}
      {frame && (
        <div className="term-screen">
          {frame.rows.map((runs, row) => (
            <div className="term-row" key={row} style={{ height: LINE_HEIGHT }}>
              {runs.map((run, index) => (
                <span key={index} style={runStyle(run)}>
                  {run.t}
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
          Terminé{info.exited !== null ? ` (code ${info.exited})` : ''}.
        </p>
      )}
    </div>
  )
}
