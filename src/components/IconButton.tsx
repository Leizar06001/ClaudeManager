import type { LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export type Tone = 'claude' | 'window' | 'restart' | 'stop' | 'go' | 'neutral'

/** How long the pointer rests on a button before its help shows. */
const DELAY = 350

/**
 * A button that shows only an icon; what it does shows in a bubble when the
 * pointer rests on it (and to screen readers, as its label).
 */
export function IconButton({
  icon: Icon,
  label,
  tone = 'neutral',
  disabled,
  onClick,
}: {
  icon: LucideIcon
  label: string
  tone?: Tone
  disabled?: boolean
  onClick: () => unknown
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [hover, setHover] = useState(false)
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (!hover) {
      setShown(false)
      return
    }
    const timer = setTimeout(() => setShown(true), DELAY)
    return () => clearTimeout(timer)
  }, [hover])

  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`icon-btn tone-${tone}`}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          setHover(false)
          void onClick()
        }}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
      >
        <Icon size={16} strokeWidth={2} aria-hidden />
      </button>
      {shown && ref.current && <Tip anchor={ref.current} text={label} />}
    </>
  )
}

/** The help bubble, under the button (above it near the bottom), kept inside the window. */
function Tip({ anchor, text }: { anchor: HTMLElement; text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' })

  useLayoutEffect(() => {
    const tip = ref.current
    if (!tip) return
    const button = anchor.getBoundingClientRect()
    const { width, height } = tip.getBoundingClientRect()
    const below = button.bottom + 6 + height < window.innerHeight
    setStyle({
      left: Math.max(4, Math.min(button.left + button.width / 2 - width / 2, window.innerWidth - width - 4)),
      top: below ? button.bottom + 6 : button.top - height - 6,
    })
  }, [anchor])

  return createPortal(
    <div ref={ref} className="tooltip" role="tooltip" style={style}>
      {text}
    </div>,
    document.body,
  )
}
