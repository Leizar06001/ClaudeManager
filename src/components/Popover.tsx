import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/**
 * A small box of choices under `anchor`, above everything: closes on Escape
 * (focus back on the anchor), a click elsewhere, the window resizing or
 * losing the focus. The arrow keys move between its `[data-choice]` items,
 * `columns` a row.
 *
 * In <body>, so it can open from inside a button (a sidebar row). React still
 * passes its events up to the anchor's parents: they stop here, or choosing
 * would also open the row.
 */
export function Popover({
  anchor,
  label,
  columns,
  className,
  onClose,
  children,
}: {
  anchor: RefObject<HTMLElement | null>
  /** What it is, for screen readers. */
  label: string
  columns: number
  className?: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  // The latest onClose, without opening again on each render.
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  // Under the anchor (above it when there's no room), inside the window.
  // Hidden until then (styles.css); set here, not in state: the focus below
  // needs it visible.
  useLayoutEffect(() => {
    const element = ref.current
    const at = anchor.current?.getBoundingClientRect()
    if (!element || !at) return
    const box = element.getBoundingClientRect()
    const top = at.bottom + 4 + box.height > window.innerHeight - 4 ? Math.max(4, at.top - box.height - 4) : at.bottom + 4
    element.style.left = `${Math.max(4, Math.min(at.left, window.innerWidth - box.width - 4))}px`
    element.style.top = `${top}px`
    element.style.visibility = 'visible'
  }, [anchor])

  useEffect(() => {
    // Focus inside, on the current choice when there's one.
    const box = ref.current
    const first = box?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? box?.querySelector<HTMLElement>('[data-choice]')
    first?.focus()
    const back = anchor.current
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      // The anchor opens and closes it itself.
      if (ref.current?.contains(target) || back?.contains(target)) return
      close.current()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close.current()
      back?.focus()
    }
    const onAway = () => close.current()
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onAway)
    window.addEventListener('blur', onAway)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onAway)
      window.removeEventListener('blur', onAway)
    }
  }, [anchor])

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation()
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns } as Record<string, number>)[event.key]
    if (!step) return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-choice]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    // Not from a field or a slider: their arrows are their own.
    const next = at < 0 ? undefined : items[at + step]
    if (!next) return
    event.preventDefault()
    next.focus()
  }

  const stop = (event: React.SyntheticEvent) => event.stopPropagation()
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      className={`popover ${className ?? ''}`}
      onClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      onDoubleClick={stop}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.stopPropagation()
        event.preventDefault()
      }}
    >
      {children}
    </div>,
    document.body,
  )
}
