import { useEffect, useRef, useState } from 'react'

import { api, errorMessage } from '../api'

/**
 * What the app shows over everything (dialogs, menus, the palette, a dragged tab): the claude.ai page,
 * a webview of its own laid over the app, would hide it. It steps aside meanwhile.
 */
const OVERLAYS = '.modal-backdrop, .context-menu, .popover, .palette-backdrop, .term-ghost'

/**
 * An account's claude.ai/code in a pane. claude.ai refuses frames: the page is a webview of the
 * window, kept over this box (moved with it, hidden when the box is out of sight or something
 * shows above it). It keeps its own sign-in.
 */
export function ClaudeWebPane({ web, onFocus }: { web: string; onFocus: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let last = ''
    let frame = 0
    let gone = false

    function update() {
      frame = 0
      const el = box.current
      if (!el || gone) return
      const rect = el.getBoundingClientRect()
      const seen = el.offsetParent !== null && rect.width > 1 && rect.height > 1 && !document.querySelector(OVERLAYS)
      const now = seen ? `${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)},${Math.round(rect.height)}` : 'hidden'
      if (now === last) return
      last = now
      const done = seen
        ? api.claudeWebPlace(web, { x: rect.left, y: rect.top, width: rect.width, height: rect.height })
        : api.claudeWebHide(web)
      done.then(() => setError(null)).catch((caught) => {
        last = ''
        setError(errorMessage(caught))
      })
    }
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }

    soon()
    const resized = new ResizeObserver(soon)
    if (box.current) resized.observe(box.current)
    resized.observe(document.body)
    // Tabs switched, a page or a dialog opened, the sidebar folded: all change the DOM.
    const changed = new MutationObserver(soon)
    changed.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] })
    window.addEventListener('resize', soon)
    // What no observer sees (a move without a resize): checked now and then.
    const timer = window.setInterval(soon, 500)
    return () => {
      gone = true
      if (frame) cancelAnimationFrame(frame)
      resized.disconnect()
      changed.disconnect()
      window.removeEventListener('resize', soon)
      window.clearInterval(timer)
      void api.claudeWebHide(web).catch(() => {})
    }
  }, [web])

  return (
    <div ref={box} className="claude-web-host" onPointerDown={onFocus}>
      {error ? <p className="term-note error">{error}</p> : <p className="term-note muted">claude.ai…</p>}
    </div>
  )
}
