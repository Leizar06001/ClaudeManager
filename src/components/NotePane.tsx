import { save } from '@tauri-apps/plugin-dialog'
import { Save } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { api, errorMessage } from '../api'
import { tell } from '../dialogs'
import type { PaneInfo } from '../terminal/store'

/**
 * A note of the terminals page: written to its file as it's typed (a short
 * pause after, on leaving the app and on closing), and saved where the user
 * wants with Ctrl S or the button.
 */
export function NotePane({ info, focused, name, onFocus }: { info: PaneInfo; focused: boolean; name: string; onFocus: () => void }) {
  const id = info.note!
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef<string | null>(null)
  const dirty = useRef(false)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let live = true
    api
      .noteRead(id)
      .then((read) => {
        if (!live) return
        latest.current = read
        setText(read)
      })
      .catch((caught) => live && setError(errorMessage(caught)))
    return () => {
      live = false
    }
  }, [id])

  const flush = useCallback(() => {
    if (!dirty.current || latest.current === null) return
    dirty.current = false
    api.noteWrite(id, latest.current).then(
      () => setError(null),
      (caught) => {
        dirty.current = true
        setError(`Pas enregistrée : ${errorMessage(caught)}`)
      },
    )
  }, [id])

  // A short pause after typing; on leaving the app; on closing the pane.
  useEffect(() => {
    const timer = setTimeout(flush, 600)
    return () => clearTimeout(timer)
  }, [text, flush])
  useEffect(() => {
    window.addEventListener('blur', flush)
    window.addEventListener('beforeunload', flush)
    return () => {
      flush()
      window.removeEventListener('blur', flush)
      window.removeEventListener('beforeunload', flush)
    }
  }, [flush])

  useEffect(() => {
    if (focused && text !== null) requestAnimationFrame(() => box.current?.focus({ preventScroll: true }))
  }, [focused, text])

  async function saveAs() {
    try {
      const path = await save({ defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '_') || 'note'}.md`, filters: [{ name: 'Texte', extensions: ['md', 'txt'] }] })
      if (path) await api.noteExport(path, latest.current ?? '')
    } catch (caught) {
      void tell(errorMessage(caught))
    }
  }

  return (
    <div className="note-pane">
      <textarea
        ref={box}
        data-focus
        value={text ?? ''}
        disabled={text === null}
        spellCheck={false}
        placeholder={text === null ? 'Chargement…' : 'Tes notes : enregistrées toutes seules. Ctrl S pour les mettre dans un fichier.'}
        onFocus={onFocus}
        onChange={(event) => {
          latest.current = event.target.value
          dirty.current = true
          setText(event.target.value)
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault()
            void saveAs()
          }
        }}
      />
      <button type="button" className="ghost icon note-save" title="Enregistrer dans un fichier… (Ctrl S)" onClick={() => void saveAs()}>
        <Save size={14} />
      </button>
      {error && <p className="error small note-error">{error}</p>}
    </div>
  )
}
