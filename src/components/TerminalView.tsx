import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import { css, parseAnsi } from '../ansi'
import { paint } from '../terminalColors'

const FONT = "Consolas, 'Cascadia Mono', monospace"
const LINE_HEIGHT = 1.25
const MIN_SIZE = 7
const MAX_SIZE = 15

/** Width of one monospace character, per pixel of font size. */
function charRatio(): number {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return 0.55
  context.font = `100px ${FONT}`
  return context.measureText('M'.repeat(10)).width / 1000
}

/**
 * A tmux screen, whole: the font shrinks until every column and row fits
 * the space given, and when it can't (very small window) it scrolls. With
 * its colors when the server gives them (`colored`: SGR escapes in the
 * text), else with colors guessed from the text. Scrollback above the
 * screen scrolls; the view follows the bottom unless the user scrolled up,
 * which `onAway` says.
 */
export function TerminalView({
  text,
  colored = false,
  columns,
  rows,
  history = 0,
  follow = 0,
  onAway,
  onContextMenu,
}: {
  text: string
  colored?: boolean
  columns: number
  rows: number
  /** Lines of scrollback at the top of `text`, above the screen. */
  history?: number
  /** Changing it goes back to the bottom. */
  follow?: number
  onAway?: (away: boolean) => void
  onContextMenu?: (event: React.MouseEvent) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [fontSize, setFontSize] = useState(12)
  const [ratio] = useState(charRatio)
  // How far the view is from the bottom: kept when the text changes, so
  // reading the scrollback isn't moved by new lines. 0 follows the bottom.
  const fromBottom = useRef(0)
  const away = useRef(false)

  // Fit the font to the box, and again whenever the box changes size.
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const fit = () => {
      const style = getComputedStyle(element)
      const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const height = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      const byWidth = width / (Math.max(columns, 1) * ratio)
      const byHeight = height / (Math.max(rows, 1) * LINE_HEIGHT)
      setFontSize(Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.floor(Math.min(byWidth, byHeight) * 10) / 10)))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [columns, rows, ratio])

  // Back to the bottom when asked.
  useLayoutEffect(() => {
    fromBottom.current = 0
  }, [follow])

  // Where the view was, from the bottom, after every change.
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    element.scrollTop = element.scrollHeight - element.clientHeight - fromBottom.current
  }, [text, fontSize, follow])

  function scrolled() {
    const element = box.current
    if (!element) return
    fromBottom.current = Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop)
    const now = fromBottom.current > 4
    if (now !== away.current) {
      away.current = now
      onAway?.(now)
    }
  }

  const lines = useMemo(
    () =>
      colored
        ? parseAnsi(text).map((spans, index) => (
            <span key={index} className="tl">
              {spans.length === 0
                ? ' '
                : spans.map((span, at) => {
                    const style = css(span.style)
                    return style ? (
                      <span key={at} style={style}>
                        {span.text}
                      </span>
                    ) : (
                      span.text
                    )
                  })}
            </span>
          ))
        : paint(text.replace(/\n$/, '').split('\n')).map((line, index) => (
            <span key={index} className={`tl tl-${line.kind}`}>
              {line.parts.length === 0
                ? ' '
                : line.parts.map((part, at) =>
                    part.tone ? (
                      <span key={at} className={`tt-${part.tone}`}>
                        {part.text}
                      </span>
                    ) : (
                      part.text
                    ),
                  )}
            </span>
          )),
    [text, colored],
  )
  // tmux trims trailing blank lines: pad to the pane's height so the prompt
  // sits where it does in a real terminal.
  const padding = Math.max(0, history + rows - lines.length)

  return (
    <div className="terminal" ref={box} onScroll={scrolled} onContextMenu={onContextMenu}>
      <pre style={{ fontSize, lineHeight: LINE_HEIGHT, fontFamily: FONT }}>
        {lines}
        {Array.from({ length: padding }, (_, index) => (
          <span key={`pad${index}`} className="tl">
            {' '}
          </span>
        ))}
      </pre>
    </div>
  )
}
