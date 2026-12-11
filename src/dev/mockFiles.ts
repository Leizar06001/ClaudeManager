// Les fichiers simulés de l'explorateur (?mock) : un petit arbre sous
// /home/alex (celui de vps-ovh, « h2 » ; les autres machines ont le même),
// des transferts qui avancent, et les boîtes de dialogue d'enregistrement et
// d'ouverture qu'il ouvre. Appelé par src/dev/mock.ts avant ses propres
// réponses : undefined quand la commande n'est pas la sienne.

import { emit } from '@tauri-apps/api/event'

import type { FileEntry, FileListing, Transferred } from '../files'

interface Node {
  kind: 'dir' | 'file'
  size: number
  /** Unix seconds. */
  modified: number
  mode: number
  /** A link: where it leads. */
  link?: string
  children?: Map<string, Node>
}

const now = Math.floor(Date.now() / 1000)
const ago = (hours: number) => now - Math.round(hours * 3600)

const file = (size: number, hours: number, mode = 0o644): Node => ({ kind: 'file', size, modified: ago(hours), mode })
const dir = (hours: number, children: Record<string, Node>, mode = 0o755): Node => ({
  kind: 'dir',
  size: 4096,
  modified: ago(hours),
  mode,
  children: new Map(Object.entries(children)),
})

function tree(): Node {
  return dir(9000, {
    home: dir(9000, {
      alex: dir(1, {
        '.bashrc': file(3771, 2400),
        '.profile': file(807, 9000),
        '.ssh': dir(800, { authorized_keys: file(742, 800, 0o600), known_hosts: file(1998, 30, 0o600) }, 0o700),
        '.claude': dir(0.5, { 'settings.json': file(412, 0.5) }),
        projets: dir(3, {
          parser: dir(3, {
            'Cargo.toml': file(512, 26),
            'README.md': file(2304, 50),
            src: dir(3, { 'main.rs': file(8191, 3), 'lib.rs': file(21_877, 4), 'tests.rs': file(6022, 28) }),
          }),
          site: dir(70, { 'index.html': file(4120, 70), 'style.css': file(2890, 70), images: dir(200, { 'logo.png': file(48_210, 200) }) }),
          'notes-reunion.md': file(1530, 22),
        }),
        'notes.md': file(2458, 0.2),
        'deploy.sh': file(1312, 120, 0o755),
        'photo-chantier.jpg': file(3_354_112, 340),
        'sauvegarde-2026-12.tar.gz': file(734_003_200, 48),
        logs: { kind: 'dir', size: 8, modified: ago(5000), mode: 0o777, link: '/var/log' },
      }),
    }),
    var: dir(9000, { log: dir(0.1, { syslog: file(1_245_184, 0.1), 'auth.log': file(88_120, 0.3, 0o640) }) }),
    root: dir(9000, {}, 0o700),
    etc: dir(9000, { hostname: file(8, 9000), hosts: file(221, 9000), 'os-release': file(386, 9000) }),
  })
}

/** Each machine's tree, made when first looked at. */
const trees = new Map<string, Node>()
const HOME = '/home/alex'

function rootOf(hostId: unknown): Node {
  const id = String(hostId)
  if (!trees.has(id)) trees.set(id, tree())
  return trees.get(id)!
}

function refuse(code: string, message: string): never {
  throw { kind: 'Remote', code, message }
}

function normalize(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

function expand(path: unknown): string {
  const text = typeof path === 'string' && path ? path : '~'
  if (text === '~') return HOME
  if (text.startsWith('~/')) return `${HOME}/${text.slice(2)}`
  if (!text.startsWith('/')) throw { kind: 'Validation', message: `« ${text} » : un chemin complet, qui commence par / ou ~` }
  return text
}

/** The node at `path`, links followed; the path they lead to. */
function find(root: Node, path: string): { node: Node; path: string } | null {
  let node = root
  let resolved = ''
  for (const name of normalize(path).split('/').filter(Boolean)) {
    const next = node.children?.get(name)
    if (!next) return null
    if (next.link) {
      const target = find(root, next.link)
      if (!target) return null
      node = target.node
      resolved = target.path === '/' ? '' : target.path
    } else {
      node = next
      resolved += `/${name}`
    }
  }
  return { node, path: resolved || '/' }
}

function parentOf(root: Node, path: string): { folder: Node; name: string } {
  const full = normalize(path)
  const name = full.split('/').pop() ?? ''
  const found = find(root, full.slice(0, full.length - name.length - 1) || '/')
  if (!found?.node.children || !name) refuse('not_found', `Introuvable : ${path}`)
  return { folder: found.node, name }
}

function entry(root: Node, name: string, node: Node): FileEntry {
  const target = node.link ? find(root, node.link)?.node : node
  return {
    name,
    kind: target ? target.kind : 'other',
    link: Boolean(node.link),
    size: target && target.kind === 'file' ? target.size : node.size,
    modified: node.modified,
    mode: node.mode,
  }
}

function list(hostId: unknown, path: unknown): FileListing {
  const root = rootOf(hostId)
  const wanted = expand(path)
  if (normalize(wanted).startsWith('/root')) refuse('permission', 'Permission refusée : /root')
  const found = find(root, wanted)
  if (!found) refuse('not_found', `Introuvable : ${wanted}`)
  if (found.node.kind !== 'dir') refuse('not_dir', `Pas un dossier : ${found.path}`)
  const entries = [...found.node.children!.entries()].map(([name, node]) => entry(root, name, node))
  return { path: found.path, home: HOME, entries }
}

function size(node: Node): number {
  if (node.link) return 0
  if (node.kind === 'file') return node.size
  return [...node.children!.values()].reduce((total, child) => total + size(child), 0)
}

function count(node: Node): number {
  if (node.link) return 0
  if (node.kind === 'file') return 1
  return [...node.children!.values()].reduce((total, child) => total + count(child), 0)
}

const cancelled = new Set<string>()

/** A transfer of `total` bytes that takes a moment, told through `files-progress`. */
function progress(id: string, total: number, files: number, name: string): Promise<Transferred> {
  // About two seconds whatever the size, in steps.
  const steps = 16
  return new Promise((resolve, reject) => {
    let step = 0
    const tick = () => {
      if (cancelled.delete(id)) return reject({ kind: 'Remote', code: 'cancelled', message: 'Annulé' })
      const done = Math.round((total * step) / steps)
      void emit('files-progress', { id, done, total, file: name })
      if (step++ >= steps) return resolve({ files, bytes: total })
      setTimeout(tick, 130)
    }
    tick()
  })
}

const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path

export function mockFiles(cmd: string, args: Record<string, unknown>): unknown {
  const options = (args.options ?? {}) as { title?: string; defaultPath?: string }
  switch (cmd) {
    case 'files_list':
      return new Promise((resolve, reject) => setTimeout(() => {
        try {
          resolve(list(args.hostId, args.path))
        } catch (error) {
          reject(error)
        }
      }, 120))
    case 'files_mkdir': {
      const root = rootOf(args.hostId)
      const path = `${normalize(String(args.dir))}/${args.name}`.replace('//', '/')
      const { folder, name } = parentOf(root, path)
      if (folder.children!.has(name)) refuse('exists', `Existe déjà : ${path}`)
      folder.children!.set(name, dir(0, {}))
      return path
    }
    case 'files_rename': {
      const root = rootOf(args.hostId)
      const { folder, name } = parentOf(root, String(args.path))
      const node = folder.children!.get(name)
      if (!node) refuse('not_found', `Introuvable : ${args.path}`)
      const to = String(args.name)
      if (folder.children!.has(to) && to !== name) refuse('exists', `Existe déjà : ${to}`)
      folder.children!.delete(name)
      folder.children!.set(to, node)
      return `${normalize(String(args.path)).replace(/[^/]*$/, '')}${to}`
    }
    case 'files_delete': {
      const root = rootOf(args.hostId)
      for (const path of args.paths as string[]) {
        const { folder, name } = parentOf(root, path)
        if (!folder.children!.delete(name)) refuse('not_found', `Introuvable : ${path}`)
      }
      return null
    }
    case 'files_download': {
      const root = rootOf(args.hostId)
      const nodes = (args.paths as string[]).map((path) => {
        const found = find(root, path)
        if (!found) refuse('not_found', `Introuvable : ${path}`)
        return found.node
      })
      const total = nodes.reduce((sum, node) => sum + size(node), 0)
      const files = nodes.reduce((sum, node) => sum + count(node), 0)
      return progress(String(args.id), total, files, baseName(String((args.paths as string[])[0])))
    }
    case 'files_upload': {
      const root = rootOf(args.hostId)
      const into = find(root, String(args.dir))
      if (!into || into.node.kind !== 'dir') refuse('not_found', `Introuvable : ${args.dir}`)
      const names = (args.locals as string[]).map(baseName)
      const taken = names.filter((name) => into.node.children!.has(name))
      if (taken.length && !args.replace) refuse('exists', `Existe déjà : ${taken.join(', ')}`)
      const sizes = names.map((_, index) => 48_000 + index * 731_000)
      return progress(String(args.id), sizes.reduce((sum, one) => sum + one, 0), names.length, names[0]).then((moved) => {
        names.forEach((name, index) => into.node.children!.set(name, file(sizes[index], 0)))
        return moved
      })
    }
    case 'files_cancel':
      cancelled.add(String(args.id))
      return null
    // The explorer's dialogs, told by their titles.
    case 'plugin:dialog|save':
      return options.title === 'Télécharger' ? `C:\\Users\\alex\\Downloads\\${options.defaultPath ?? 'fichier'}` : undefined
    case 'plugin:dialog|open':
      if (options.title === 'Envoyer vers la machine') return ['C:\\Users\\alex\\Documents\\rapport.pdf', 'C:\\Users\\alex\\Documents\\schema.png']
      if (options.title === 'Télécharger dans ce dossier') return 'C:\\Users\\alex\\Downloads'
      return undefined
    default:
      return undefined
  }
}
