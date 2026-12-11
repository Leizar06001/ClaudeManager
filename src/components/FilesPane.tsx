import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open, save } from '@tauri-apps/plugin-dialog'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  File,
  FileSymlink,
  FileText,
  Folder,
  FolderPlus,
  FolderSymlink,
  House,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react'
import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'

import { type AppError, api, errorMessage, isWslStopped } from '../api'
import { ask, askText } from '../dialogs'
import {
  countLabel,
  FILES_PROGRESS,
  type FileEntry,
  type FileProgress,
  type FileSort,
  filesApi,
  formatModified,
  joinPath,
  localName,
  modeText,
  nameOk,
  parentPath,
  shownEntries,
  type SortKey,
  type Transferred,
  typedPath,
} from '../files'
import { type MenuItem, useContextMenu } from './ContextMenu'
import { IconButton } from './IconButton'
import { formatBytes } from './ui'
import './FilesPane.css'

/** Hidden files (`.x`) shown: remembered for every machine. */
const HIDDEN_KEY = 'files.hidden'

/** Files that read as text: their own icon. */
const TEXT = /\.(md|txt|log|json|ya?ml|toml|ini|conf|cfg|csv|sh|py|rs|ts|tsx|js|jsx|html|css|xml|env)$/i

/** A transfer, as its line at the bottom shows it. */
interface Transfer {
  id: string
  up: boolean
  /** What moves: "notes.md", "3 éléments". */
  label: string
  done: number
  total: number
  file: string | null
  state: 'running' | 'done' | 'error'
  /** When done, what moved; on error, why. */
  message: string | null
}

type Outcome = { result: 'done' | 'cancelled' | 'failed' } | { result: 'exists'; message: string }

/** "0 fichier", "1 fichier", "2 fichiers": French keeps 0 singular. */
const plural = (count: number, one: string, many: string) => `${count} ${count < 2 ? one : many}`

/**
 * A machine's files, over SFTP (WSL: through wsl.exe): the folder `path`
 * (null: the home folder), entered by a click, its parent by ↑ or
 * Retour arrière. Files are fetched (Télécharger…, a double click) and sent
 * (the button, or dropped from this computer onto the pane or a folder),
 * with their progress at the bottom; renamed, deleted and copied from the
 * right-click menu. Fills its parent.
 */
export function FilesPane({ hostId, path, onPath }: { hostId: string; path: string | null; onPath: (path: string) => void }) {
  const queryClient = useQueryClient()
  const menu = useContextMenu()
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === '1')
  const [sort, setSort] = useState<FileSort>({ key: 'name', desc: false })
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const anchor = useRef<string | null>(null)
  /** The path bar while it's being typed in (null: it shows the folder). */
  const [typed, setTyped] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [transfers, setTransfers] = useState<Transfer[]>([])
  /** Where files dragged over the pane would go. */
  const [drop, setDrop] = useState<string | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)

  const listing = useQuery({
    queryKey: ['files', hostId, path],
    queryFn: () => filesApi.list(hostId, path),
    // The folder before stays on screen while the next one comes.
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 5_000,
  })
  const current = listing.isPlaceholderData ? undefined : listing.data
  /** The folder shown, once it's the one asked for: what actions work in. */
  const dir = current?.path ?? null
  const entries = listing.data?.entries ?? []
  const shown = useMemo(() => shownEntries(entries, sort, showHidden), [entries, sort, showHidden])
  const byName = useMemo(() => new Map(entries.map((entry) => [entry.name, entry])), [entries])
  const hiddenCount = showHidden ? 0 : entries.filter((entry) => entry.name.startsWith('.')).length

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['files', hostId] })

  function go(next: string) {
    setError(null)
    setSelected(new Set())
    setTyped(null)
    anchor.current = null
    if (next === path) void listing.refetch()
    else onPath(next)
  }

  /** An action on the folder: its error shows above the list. */
  async function act(work: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
      await refresh()
    }
  }

  function patch(id: string, change: Partial<Transfer>) {
    setTransfers((list) => list.map((transfer) => (transfer.id === id ? { ...transfer, ...change } : transfer)))
  }

  function dismiss(id: string) {
    setTransfers((list) => list.filter((transfer) => transfer.id !== id))
  }

  /** Runs a transfer with its line at the bottom. `exists`: nothing was sent, the caller asks. */
  async function transfer(up: boolean, label: string, run: (id: string) => Promise<Transferred>): Promise<Outcome> {
    const id = crypto.randomUUID()
    setTransfers((list) => [...list, { id, up, label, done: 0, total: 0, file: null, state: 'running', message: null }])
    try {
      const moved = await run(id)
      const message = moved.files === 1 ? formatBytes(moved.bytes) : `${plural(moved.files, 'fichier', 'fichiers')}, ${formatBytes(moved.bytes)}`
      patch(id, { state: 'done', done: moved.bytes, total: moved.bytes, file: null, message })
      setTimeout(() => dismiss(id), 6_000)
      return { result: 'done' }
    } catch (caught) {
      const code = (caught as Partial<AppError> | null)?.code
      if (code === 'cancelled') {
        dismiss(id)
        return { result: 'cancelled' }
      }
      if (up && code === 'exists') {
        dismiss(id)
        return { result: 'exists', message: errorMessage(caught) }
      }
      patch(id, { state: 'error', message: errorMessage(caught) })
      return { result: 'failed' }
    } finally {
      if (up) void refresh()
    }
  }

  /** Sends files of this computer into `into`; asks before replacing anything. */
  async function upload(locals: string[], into: string) {
    if (locals.length === 0) return
    const label = countLabel(locals.map(localName))
    const first = await transfer(true, label, (id) => filesApi.upload(hostId, id, locals, into, false))
    if (first.result !== 'exists') return
    const taken = first.message.replace(/^Existe déjà : /, '')
    if (!(await ask(`Déjà dans ${into} : ${taken}. Remplacer ?`, { ok: 'Remplacer', danger: true }))) return
    await transfer(true, label, (id) => filesApi.upload(hostId, id, locals, into, true))
  }

  async function pickUpload() {
    if (!dir) return
    const into = dir
    try {
      const picked = await open({ title: 'Envoyer vers la machine', multiple: true })
      if (picked?.length) await upload(picked, into)
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  /** One file, where the save dialog says; a folder goes to downloadMany. */
  async function downloadOne(entry: FileEntry) {
    if (!dir) return
    if (entry.kind === 'dir') return downloadMany([entry.name])
    const remote = joinPath(dir, entry.name)
    try {
      const local = await save({ title: 'Télécharger', defaultPath: entry.name })
      if (local) await transfer(false, entry.name, (id) => filesApi.download(hostId, id, [remote], local, false))
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  /** Files and folders, into a folder of this computer. */
  async function downloadMany(names: string[]) {
    if (!dir || names.length === 0) return
    const remotes = names.map((name) => joinPath(dir, name))
    try {
      const folder = await open({ title: 'Télécharger dans ce dossier', directory: true })
      if (typeof folder === 'string') await transfer(false, countLabel(names), (id) => filesApi.download(hostId, id, remotes, folder, true))
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  function downloadSelected() {
    const names = [...selected].filter((name) => byName.has(name))
    const one = names.length === 1 ? byName.get(names[0]) : undefined
    return one ? downloadOne(one) : downloadMany(names)
  }

  async function rename(entry: FileEntry) {
    if (!dir) return
    const from = joinPath(dir, entry.name)
    const name = (await askText(`Renommer « ${entry.name} »`, entry.name))?.trim()
    if (!name || name === entry.name) return
    if (!nameOk(name)) return setError(`« ${name} » : un nom, sans /.`)
    await act(async () => {
      await filesApi.rename(hostId, from, name)
      setSelected(new Set([name]))
    })
  }

  async function remove(names: string[]) {
    if (!dir || names.length === 0) return
    const paths = names.map((name) => joinPath(dir, name))
    const folders = names.some((name) => byName.get(name)?.kind === 'dir' && !byName.get(name)?.link)
    const what = names.length === 1 ? `« ${names[0]} »` : `ces ${names.length} éléments`
    const inside = folders ? (names.length === 1 ? ' et tout ce qu’il contient' : ', dossiers compris') : ''
    if (!(await ask(`Supprimer ${what}${inside} ? C’est définitif.`))) return
    await act(async () => {
      await filesApi.remove(hostId, paths)
      setSelected(new Set())
    })
  }

  async function newFolder() {
    if (!dir) return
    const into = dir
    const name = (await askText('Nouveau dossier', '', 'Nom du dossier'))?.trim()
    if (!name) return
    if (!nameOk(name)) return setError(`« ${name} » : un nom, sans /.`)
    await act(async () => {
      await filesApi.mkdir(hostId, into, name)
      setSelected(new Set([name]))
    })
  }

  function toggleHidden() {
    setShowHidden((before) => {
      localStorage.setItem(HIDDEN_KEY, before ? '0' : '1')
      return !before
    })
  }

  async function startWsl() {
    setBusy(true)
    try {
      await api.wslStart(hostId)
      await listing.refetch()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  // A transfer's progress, as Rust tells it.
  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    listen<FileProgress>(FILES_PROGRESS, ({ payload }) => {
      setTransfers((list) =>
        list.map((transfer) =>
          transfer.id === payload.id && transfer.state === 'running'
            ? { ...transfer, done: payload.done, total: payload.total, file: payload.file }
            : transfer,
        ),
      )
    })
      .then((unlisten) => (live ? (stop = unlisten) : unlisten()))
      .catch(() => {})
    return () => {
      live = false
      stop?.()
    }
  }, [])

  // Files dropped from this computer: into the folder row under the
  // pointer, else the folder shown. Each pane checks the drop is its own.
  const latest = useRef({ dir, upload })
  latest.current = { dir, upload }
  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    const target = (position: { x: number; y: number }): string | null => {
      const pane = paneRef.current
      const here = latest.current.dir
      if (!pane || !here) return null
      const ratio = window.devicePixelRatio || 1
      const [x, y] = [position.x / ratio, position.y / ratio]
      const box = pane.getBoundingClientRect()
      if (!box.width || x < box.left || x > box.right || y < box.top || y > box.bottom) return null
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-dir]')
      return row && pane.contains(row) ? (row.dataset.dir ?? here) : here
    }
    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === 'leave') return setDrop(null)
        const into = target(payload.position)
        if (payload.type !== 'drop') return setDrop(into)
        setDrop(null)
        if (into && payload.paths.length) void latest.current.upload(payload.paths, into)
      })
      .then((unlisten) => (live ? (stop = unlisten) : unlisten()))
      .catch(() => {})
    return () => {
      live = false
      stop?.()
    }
  }, [])

  function select(event: MouseEvent, entry: FileEntry) {
    if (event.ctrlKey || event.metaKey) {
      anchor.current = entry.name
      setSelected((before) => {
        const next = new Set(before)
        if (!next.delete(entry.name)) next.add(entry.name)
        return next
      })
      return
    }
    if (event.shiftKey && anchor.current) {
      const names = shown.map((one) => one.name)
      const [from, to] = [names.indexOf(anchor.current), names.indexOf(entry.name)]
      if (from >= 0 && to >= 0) {
        setSelected(new Set(names.slice(Math.min(from, to), Math.max(from, to) + 1)))
        return
      }
    }
    anchor.current = entry.name
    // The second click of a double click: not into the folder that came.
    if (entry.kind === 'dir' && dir) {
      if (event.detail <= 1) go(joinPath(dir, entry.name))
      return
    }
    setSelected(new Set([entry.name]))
  }

  function rowMenu(event: MouseEvent, entry: FileEntry) {
    const names = selected.has(entry.name) ? [...selected].filter((name) => byName.has(name)) : [entry.name]
    if (!selected.has(entry.name)) setSelected(new Set([entry.name]))
    const items: MenuItem[] =
      names.length > 1
        ? [
            { label: `Télécharger ${names.length} éléments…`, onClick: () => downloadMany(names) },
            'separator',
            { label: `Supprimer ${names.length} éléments…`, danger: true, onClick: () => remove(names) },
          ]
        : [
            entry.kind === 'dir' && dir ? { label: 'Ouvrir', onClick: () => go(joinPath(dir, entry.name)) } : null,
            // A socket, a device, a link that leads nowhere: nothing to fetch.
            { label: 'Télécharger…', disabled: entry.kind === 'other', onClick: () => downloadOne(entry) },
            { label: 'Renommer…', onClick: () => rename(entry) },
            menu.copy('Copier le chemin', dir && joinPath(dir, entry.name)),
            'separator',
            { label: 'Supprimer…', danger: true, onClick: () => remove([entry.name]) },
          ]
    menu.open(event, items.map((item) => (item && item !== 'separator' && !dir ? { ...item, disabled: true } : item)))
  }

  function listMenu(event: MouseEvent) {
    menu.open(event, [
      { label: 'Nouveau dossier…', disabled: !dir, onClick: newFolder },
      { label: 'Envoyer des fichiers…', disabled: !dir, onClick: pickUpload },
      'separator',
      { label: showHidden ? 'Masquer les fichiers cachés' : 'Afficher les fichiers cachés', onClick: toggleHidden },
      { label: 'Actualiser', onClick: () => listing.refetch() },
      menu.copy('Copier le chemin du dossier', dir),
    ])
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const names = [...selected].filter((name) => byName.has(name))
    const one = names.length === 1 ? byName.get(names[0]) : undefined
    const key = event.key
    if (key === 'Backspace' || (event.altKey && key === 'ArrowUp')) {
      if (dir && dir !== '/') go(parentPath(dir))
    } else if (key === 'Enter' && one && dir) {
      if (one.kind === 'dir') go(joinPath(dir, one.name))
      else if (one.kind === 'file') void downloadOne(one)
    } else if (key === 'Delete' && names.length) {
      void remove(names)
    } else if (key === 'F2' && one) {
      void rename(one)
    } else if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'a') {
      setSelected(new Set(shown.map((entry) => entry.name)))
    } else if (key === 'Escape') {
      setSelected(new Set())
    } else if ((key === 'ArrowDown' || key === 'ArrowUp') && shown.length) {
      const at = shown.findIndex((entry) => entry.name === (anchor.current ?? ''))
      const next = shown[Math.max(0, Math.min(shown.length - 1, at < 0 ? 0 : at + (key === 'ArrowDown' ? 1 : -1)))]
      anchor.current = next.name
      setSelected(new Set([next.name]))
      event.currentTarget.querySelector(`[data-name="${CSS.escape(next.name)}"]`)?.scrollIntoView({ block: 'nearest' })
    } else {
      return
    }
    event.preventDefault()
  }

  function header(key: SortKey, label: string) {
    const active = sort.key === key
    const Arrow = sort.desc ? ChevronDown : ChevronUp
    return (
      <button
        type="button"
        className={`files-col files-col-${key}${active ? ' active' : ''}`}
        onClick={() => setSort((before) => ({ key, desc: before.key === key ? !before.desc : false }))}
      >
        {label}
        {active && <Arrow size={12} aria-hidden />}
      </button>
    )
  }

  const bar = typed ?? current?.path ?? path ?? '~'
  const listError = listing.isError ? listing.error : null

  let body: ReactNode
  if (listError) {
    body = (
      <div className="files-message">
        <p className="error">{errorMessage(listError)}</p>
        {isWslStopped(listError) ? (
          <button type="button" className="primary" disabled={busy} onClick={startWsl}>
            Démarrer
          </button>
        ) : (
          <button type="button" onClick={() => listing.refetch()}>
            Réessayer
          </button>
        )}
      </div>
    )
  } else if (!listing.data) {
    body = <p className="files-message muted">Chargement…</p>
  } else if (shown.length === 0) {
    body = <p className="files-message muted">{hiddenCount ? `Rien à montrer : ${plural(hiddenCount, 'fichier caché', 'fichiers cachés')}.` : 'Dossier vide.'}</p>
  } else {
    body = (
      <div className="files-rows" role="listbox" aria-multiselectable aria-label="Fichiers">
        {shown.map((entry) => {
          const full = dir && entry.kind === 'dir' ? joinPath(dir, entry.name) : undefined
          const Icon = entry.kind === 'dir' ? (entry.link ? FolderSymlink : Folder) : entry.link ? FileSymlink : TEXT.test(entry.name) ? FileText : File
          const classes = ['files-row', selected.has(entry.name) && 'selected', full && drop === full && 'drop', entry.name.startsWith('.') && 'hidden']
          return (
            <div
              key={entry.name}
              className={classes.filter(Boolean).join(' ')}
              role="option"
              aria-selected={selected.has(entry.name)}
              data-name={entry.name}
              data-dir={full}
              title={[entry.name, entry.link ? 'lien' : '', modeText(entry.mode)].filter(Boolean).join(' · ')}
              onClick={(event) => select(event, entry)}
              onDoubleClick={() => entry.kind === 'file' && void downloadOne(entry)}
              onContextMenu={(event) => rowMenu(event, entry)}
            >
              <span className="files-name">
                <Icon size={15} className={entry.kind === 'dir' ? 'files-icon dir' : 'files-icon'} aria-hidden />
                <span className="files-label">{entry.name}</span>
              </span>
              <span className="files-size">{entry.kind === 'dir' ? '' : formatBytes(entry.size)}</span>
              <span className="files-date">{formatModified(entry.modified)}</span>
            </div>
          )
        })}
      </div>
    )
  }

  const status = [
    plural(shown.length, 'élément', 'éléments'),
    hiddenCount ? plural(hiddenCount, 'caché', 'cachés') : '',
    selected.size ? plural(selected.size, 'sélectionné', 'sélectionnés') : '',
  ]
  const dropName = drop && (drop === dir ? 'ce dossier' : `« ${drop.split('/').pop()} »`)

  return (
    <div ref={paneRef} className={drop ? 'files-pane dropping' : 'files-pane'} data-host={hostId}>
      <div className="files-toolbar">
        <IconButton icon={ArrowUp} label="Dossier parent" disabled={!dir || dir === '/'} onClick={() => dir && go(parentPath(dir))} />
        <IconButton icon={House} label="Dossier personnel" onClick={() => go(current?.home ?? '~')} />
        <input
          className="files-path"
          value={bar}
          spellCheck={false}
          aria-label="Chemin"
          onFocus={(event) => {
            setTyped(bar)
            event.currentTarget.select()
          }}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={() => setTyped(null)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
              go(typedPath(event.currentTarget.value, dir))
            } else if (event.key === 'Escape') {
              setTyped(null)
              event.currentTarget.blur()
            }
          }}
        />
        <span className={listing.isFetching ? 'files-spin' : undefined}>
          <IconButton icon={RefreshCw} label="Actualiser" onClick={() => listing.refetch()} />
        </span>
        <span className="files-sep" />
        <IconButton
          icon={showHidden ? Eye : EyeOff}
          label={showHidden ? 'Masquer les fichiers cachés' : 'Afficher les fichiers cachés'}
          onClick={toggleHidden}
        />
        <IconButton icon={FolderPlus} label="Nouveau dossier…" disabled={!dir || busy} onClick={newFolder} />
        <IconButton icon={Upload} label="Envoyer des fichiers… (ou dépose-les ici)" disabled={!dir} onClick={pickUpload} />
        <IconButton
          icon={Download}
          label={selected.size > 1 ? `Télécharger ${selected.size} éléments…` : 'Télécharger…'}
          disabled={!dir || selected.size === 0}
          onClick={downloadSelected}
        />
      </div>
      {error && (
        <div className="files-error" role="alert">
          <span>{error}</span>
          <button type="button" className="ghost" aria-label="Fermer" onClick={() => setError(null)}>
            <X size={14} aria-hidden />
          </button>
        </div>
      )}
      <div
        className={listing.isPlaceholderData || busy ? 'files-list waiting' : 'files-list'}
        tabIndex={0}
        onKeyDown={onKey}
        onContextMenu={listMenu}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest('.files-row')) setSelected(new Set())
        }}
      >
        <div className="files-head">
          {header('name', 'Nom')}
          {header('size', 'Taille')}
          {header('modified', 'Modifié')}
        </div>
        {body}
      </div>
      {transfers.length > 0 && (
        <div className="files-transfers">
          {transfers.map((transfer) => {
            const percent = transfer.total ? Math.min(100, Math.floor((transfer.done / transfer.total) * 100)) : 0
            const Arrow = transfer.up ? Upload : Download
            return (
              <div key={transfer.id} className={`files-transfer ${transfer.state}`} data-id={transfer.id}>
                {transfer.state === 'done' ? <Check size={15} className="files-done" aria-hidden /> : <Arrow size={15} aria-hidden />}
                <div className="files-transfer-main">
                  <div className="files-transfer-line">
                    <span className="files-transfer-label">
                      {transfer.up ? 'Envoi de ' : 'Téléchargement de '}
                      {transfer.label}
                    </span>
                    <span className="files-transfer-info">
                      {transfer.state === 'running'
                        ? transfer.total
                          ? `${formatBytes(transfer.done)} / ${formatBytes(transfer.total)} · ${percent} %`
                          : 'Préparation…'
                        : transfer.state === 'done'
                          ? `Terminé · ${transfer.message}`
                          : ''}
                    </span>
                  </div>
                  {transfer.state === 'running' && (
                    <div className="files-progress" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                      <span style={{ width: `${percent}%` }} />
                    </div>
                  )}
                  {transfer.state === 'running' && transfer.file && transfer.file !== transfer.label && (
                    <div className="files-transfer-file">{transfer.file}</div>
                  )}
                  {transfer.state === 'error' && <div className="error small">{transfer.message}</div>}
                </div>
                {transfer.state === 'running' ? (
                  <IconButton icon={X} label="Annuler" onClick={() => filesApi.cancel(transfer.id)} />
                ) : (
                  <IconButton icon={X} label="Fermer" onClick={() => dismiss(transfer.id)} />
                )}
              </div>
            )
          })}
        </div>
      )}
      <div className="files-status">{status.filter(Boolean).join(' · ')}</div>
      {dropName && <div className="files-drop">Déposer pour envoyer dans {dropName}</div>}
    </div>
  )
}
