import { useCallback, useRef, useState } from 'react'

import { clamp, type Hsv, hexToHsv, hsvToHex, parseHex, PRESET_COLORS } from '../colorPick'
import { Popover } from './Popover'

/**
 * An account's color square, which a click (or Enter) changes: colors to take
 * in one click, and a picker for any other. Ours, not the system's: its
 * eyedropper doesn't work in WebView2. A span, not a button: it sits in the
 * sidebar's rows, which are buttons.
 */
export function ColorChooser({ color, big = false, onChange }: { color: string; big?: boolean; onChange: (color: string) => void }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const toggle = (event: React.SyntheticEvent) => {
    // Not the row's click too: that would open the account.
    event.stopPropagation()
    setOpen((was) => !was)
  }

  return (
    <>
      <span
        ref={anchor}
        role="button"
        tabIndex={0}
        className={big ? 'swatch big color-chooser' : 'swatch color-chooser'}
        style={{ background: color }}
        title="Changer la couleur"
        aria-label="Changer la couleur"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggle(event)
        }}
      />
      {open && (
        <Popover anchor={anchor} label="Couleur du compte" columns={8} className="color-grid" onClose={close}>
          {PRESET_COLORS.map(([value, name]) => (
            <button
              key={value}
              type="button"
              data-choice
              className="color-choice"
              style={{ background: value }}
              aria-pressed={value === color.toLowerCase()}
              aria-label={name}
              title={name}
              onClick={() => {
                setOpen(false)
                anchor.current?.focus()
                if (value !== color.toLowerCase()) onChange(value)
              }}
            />
          ))}
          <CustomColor color={color} onPick={onChange} />
        </Popover>
      )}
    </>
  )
}

/** Small steps with the arrow keys, big ones with Shift. */
const step = (event: React.KeyboardEvent, small: number, big: number) => (event.shiftKey ? big : small)
const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']

/**
 * Any color: saturation and brightness in the square, hue on the bar, or its
 * code. Moves only show; the color is saved on the pointer's release, the
 * arrow key's, Enter or « Appliquer ».
 */
function CustomColor({ color, onPick }: { color: string; onPick: (color: string) => void }) {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(color) ?? { h: 0, s: 0, v: 0.6 })
  const [text, setText] = useState(color)
  const hex = hsvToHex(hsv)
  const typed = parseHex(text)
  const pure = hsvToHex({ h: hsv.h, s: 1, v: 1 })

  const show = (next: Hsv) => {
    setHsv(next)
    setText(hsvToHex(next))
  }
  const save = (value: string) => {
    if (value !== color.toLowerCase()) onPick(value)
  }

  /** Pointer handlers for a slider: `at` turns where the pointer is (0–1 across, 0–1 down) into a color. */
  function drag(at: (x: number, y: number) => Hsv) {
    const place = (event: React.PointerEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect()
      return at(clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height))
    }
    return {
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        show(place(event))
      },
      onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) show(place(event))
      },
      onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const next = place(event)
        show(next)
        save(hsvToHex(next))
      },
    }
  }

  /** Key handlers for a slider: `move` gives the color an arrow leads to; saved when the key goes up. */
  function keys(move: (event: React.KeyboardEvent) => Hsv | null) {
    return {
      onKeyDown: (event: React.KeyboardEvent) => {
        const next = move(event)
        if (!next) return
        event.preventDefault()
        show(next)
      },
      onKeyUp: (event: React.KeyboardEvent) => {
        if (ARROWS.includes(event.key)) save(hex)
      },
    }
  }

  const percent = (value: number) => Math.round(value * 100)
  return (
    <div className="color-custom">
      <div className="small muted">Autre couleur</div>
      <div
        className="color-sv"
        role="slider"
        tabIndex={0}
        aria-label="Saturation et luminosité"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent(hsv.s)}
        aria-valuetext={`saturation ${percent(hsv.s)} %, luminosité ${percent(hsv.v)} %`}
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})` }}
        {...drag((x, y) => ({ h: hsv.h, s: x, v: 1 - y }))}
        {...keys((event) => {
          const by = step(event, 0.02, 0.1)
          if (event.key === 'ArrowLeft') return { ...hsv, s: clamp(hsv.s - by) }
          if (event.key === 'ArrowRight') return { ...hsv, s: clamp(hsv.s + by) }
          if (event.key === 'ArrowUp') return { ...hsv, v: clamp(hsv.v + by) }
          if (event.key === 'ArrowDown') return { ...hsv, v: clamp(hsv.v - by) }
          return null
        })}
      >
        <span className="color-thumb" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hex }} />
      </div>
      <div
        className="color-hue"
        role="slider"
        tabIndex={0}
        aria-label="Teinte"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        {...drag((x) => ({ ...hsv, h: x * 360 }))}
        {...keys((event) => {
          const by = step(event, 2, 15)
          if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') return { ...hsv, h: clamp(hsv.h - by, 0, 360) }
          if (event.key === 'ArrowRight' || event.key === 'ArrowUp') return { ...hsv, h: clamp(hsv.h + by, 0, 360) }
          return null
        })}
      >
        <span className="color-thumb" style={{ left: `${(hsv.h / 360) * 100}%`, background: pure }} />
      </div>
      <div className="color-code">
        <span className="color-preview" style={{ background: typed ?? hex }} title="Aperçu" />
        <input
          value={text}
          maxLength={7}
          spellCheck={false}
          aria-label="Code de la couleur (#rrggbb)"
          aria-invalid={!typed}
          onChange={(event) => {
            setText(event.target.value)
            const parsed = hexToHsv(event.target.value)
            if (parsed) setHsv(parsed)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !typed) return
            event.preventDefault()
            setText(typed)
            save(typed)
          }}
        />
        <button type="button" disabled={!typed || typed === color.toLowerCase()} onClick={() => typed && save(typed)}>
          Appliquer
        </button>
      </div>
    </div>
  )
}
