import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

export interface MenuAction {
  label: string
  onClick: () => unknown
  danger?: boolean
  disabled?: boolean
}
/** `null` entries are skipped, so a list can say `cond ? item : null`. */
export type MenuItem = MenuAction | 'separator' | null

interface MenuApi {
  /** Shows `items` at the pointer, instead of the browser's menu. */
  open: (event: React.MouseEvent | MouseEvent, items: MenuItem[]) => void
  /** "Copier", when text is selected on the page. */
  copySelection: () => MenuItem
  /** An action copying `text`, labelled `label`. */
  copy: (label: string, text: string | null | undefined) => MenuItem
  readClipboard: () => Promise<string>
}

const Context = createContext<MenuApi | null>(null)

export function useContextMenu(): MenuApi {
  const api = useContext(Context)
  if (!api) throw new Error('useContextMenu outside ContextMenuProvider')
  return api
}

export async function writeClipboard(text: string) {
  try {
    await writeText(text)
  } catch {
    await navigator.clipboard.writeText(text)
  }
}

export async function readClipboard(): Promise<string> {
  try {
    return (await readText()) ?? ''
  } catch {
    return navigator.clipboard.readText()
  }
}

function selectedText(): string {
  return window.getSelection()?.toString() ?? ''
}

type Editable = HTMLInputElement | HTMLTextAreaElement

function editableTarget(target: EventTarget | null): Editable | null {
  if (target instanceof HTMLTextAreaElement) return target
  if (target instanceof HTMLInputElement && ['text', 'search', 'url', 'email', 'password', ''].includes(target.type))
    return target
  return null
}

/** Cut, copy, paste and select all in a text field, through the editing commands so React sees the change. */
function fieldItems(field: Editable): MenuItem[] {
  const selected = field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
  const editable = !field.readOnly && !field.disabled
  return [
    {
      label: 'Couper',
      disabled: !selected || !editable,
      onClick: async () => {
        await writeClipboard(selected)
        field.focus()
        document.execCommand('delete')
      },
    },
    { label: 'Copier', disabled: !selected, onClick: () => writeClipboard(selected) },
    {
      label: 'Coller',
      disabled: !editable,
      onClick: async () => {
        const text = await readClipboard()
        field.focus()
        if (text) document.execCommand('insertText', false, text)
      },
    },
    'separator',
    {
      label: 'Tout sélectionner',
      onClick: () => {
        field.focus()
        field.select()
      },
    },
  ]
}

interface OpenMenu {
  x: number
  y: number
  items: MenuItem[]
}

/**
 * Replaces the browser's right-click menu everywhere: a component can offer
 * its own actions (`useContextMenu().open`), text fields get cut / copy /
 * paste, selected text gets copy, and elsewhere nothing opens.
 */
export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<OpenMenu | null>(null)

  const open = useCallback((event: React.MouseEvent | MouseEvent, items: MenuItem[]) => {
    event.preventDefault()
    event.stopPropagation()
    const field = editableTarget(event.target)
    const all = field ? [...fieldItems(field), 'separator' as const, ...items] : items
    setMenu({ x: event.clientX, y: event.clientY, items: all })
  }, [])

  const api = useMemo<MenuApi>(
    () => ({
      open,
      copySelection: () => {
        const text = selectedText()
        return text ? { label: 'Copier', onClick: () => writeClipboard(text) } : null
      },
      copy: (label, text) => (text ? { label, onClick: () => writeClipboard(text) } : null),
      readClipboard,
    }),
    [open],
  )

  // Anywhere no component handled it: fields and selections only.
  useEffect(() => {
    function onContextMenu(event: MouseEvent) {
      event.preventDefault()
      const field = editableTarget(event.target)
      if (field) {
        setMenu({ x: event.clientX, y: event.clientY, items: fieldItems(field) })
        return
      }
      const text = selectedText()
      if (text) setMenu({ x: event.clientX, y: event.clientY, items: [{ label: 'Copier', onClick: () => writeClipboard(text) }] })
    }
    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [])

  return (
    <Context.Provider value={api}>
      {children}
      {menu && <Menu menu={menu} onClose={() => setMenu(null)} />}
    </Context.Provider>
  )
}

function Menu({ menu, onClose }: { menu: OpenMenu; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: menu.x, top: menu.y })

  // Keep it inside the window.
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const { width, height } = element.getBoundingClientRect()
    setPosition({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - height - 4)),
    })
  }, [menu])

  useEffect(() => {
    const close = (event: Event) => {
      if (event instanceof MouseEvent && ref.current?.contains(event.target as Node)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    document.addEventListener('mousedown', close, true)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    document.addEventListener('scroll', onClose, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
      document.removeEventListener('scroll', onClose, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  // No separator first, last, or twice in a row.
  const items: MenuItem[] = []
  for (const item of menu.items) {
    if (item === null) continue
    if (item === 'separator' && (items.length === 0 || items[items.length - 1] === 'separator')) continue
    items.push(item)
  }
  while (items[items.length - 1] === 'separator') items.pop()
  if (items.length === 0) return null

  return (
    <div className="context-menu" ref={ref} style={position} role="menu" onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, index) =>
        item === 'separator' || item === null ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: separators have nothing else to key on
          <div key={`sep-${index}`} className="context-sep" />
        ) : (
          <button
            key={`${item.label}-${index}`}
            type="button"
            role="menuitem"
            className={item.danger ? 'context-item danger' : 'context-item'}
            disabled={item.disabled}
            onClick={() => {
              onClose()
              void item.onClick()
            }}
          >
            {item.label}
          </button>
        ),
      )}
    </div>
  )
}
