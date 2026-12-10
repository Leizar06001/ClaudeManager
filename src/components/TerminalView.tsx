import { useLayoutEffect, useRef, useState } from 'react'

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
 * the space given, and when it can't (very small window) it scrolls and
 * stays at the bottom, where Claude's prompt is.
 */
export function TerminalView({
  text,
  columns,
  rows,
  onContextMenu,
}: {
  text: string
  columns: number
  rows: number
  onContextMenu?: (event: React.MouseEvent) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [fontSize, setFontSize] = useState(12)
  const [ratio] = useState(charRatio)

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

  // Always show the bottom of the screen.
  useLayoutEffect(() => {
    const element = box.current
    if (element) element.scrollTop = element.scrollHeight
  }, [text, fontSize])

  // tmux trims trailing blanks: pad to the pane's height so the prompt sits
  // where it does in a real terminal.
  const lines = text.replace(/\n$/, '').split('\n')
  while (lines.length < rows) lines.push('')

  return (
    <div className="terminal" ref={box} onContextMenu={onContextMenu}>
      <pre style={{ fontSize, lineHeight: LINE_HEIGHT, fontFamily: FONT }}>{lines.join('\n')}</pre>
    </div>
  )
}
