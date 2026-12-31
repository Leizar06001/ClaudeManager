// Fake hosts for looking at the UI in a plain browser (`npm run dev`, then
// http://localhost:1420/?mock). Loaded only in dev: never part of a build.

import { emit } from '@tauri-apps/api/event'
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'

import type { LaunchResult, RcServer, RemoteAccount, RemoteHost, RemoteSession, WindowScreen } from '../api'
import { mockFiles } from './mockFiles'

const now = Date.now()
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

const hosts: RemoteHost[] = [
  {
    id: 'h1',
    label: 'Atelier',
    hostname: 'atelier',
    addresses: ['100.101.102.103:7443', 'atelier:7443'],
    fingerprint: 'ab'.repeat(32),
    clientId: 'c1',
    pairedAt: ago(600),
    lastGoodAddress: '100.101.102.103:7443',
    profiles: { default: { color: '#d97706' }, work: { color: '#2563eb' } },
    sshUser: null,
    sshKey: null,
    sshVia: 'key',
    sshHost: null,
    tunnelPort: null,
    wslDistro: null,
    icon: 'cpu',
  },
  {
    id: 'h2',
    label: 'vps-ovh',
    hostname: 'vps-ovh',
    addresses: ['100.64.0.9:7443'],
    fingerprint: 'cd'.repeat(32),
    clientId: 'c2',
    pairedAt: ago(9000),
    lastGoodAddress: null,
    profiles: {},
    sshUser: 'ubuntu',
    sshKey: null,
    sshVia: 'key',
    sshHost: null,
    tunnelPort: null,
    wslDistro: null,
    icon: 'cloud',
  },
]

const wslInstalled = new Set<string>(['Ubuntu-22.04'])
let localInstalled = false
let nextWindow = 40

/** The demo's terminals: a prompt that echoes, Claude's screen for a tmux window. */
let nextTerm = 1
const terms = new Map<number, { prompt: string; typed: string; attach: string | null; lines: string[] }>()
async function drawTerm(id: number) {
  const term = terms.get(id)
  if (!term) return
  const rows = term.attach
    ? [
        [{ t: '╭─ Claude Code ─────────────────────────────╮', fg: 'p3' }],
        [{ t: '│ ', fg: 'p3' }, { t: 'Refactor du parser', f: 1 }, { t: '                        │', fg: 'p3' }],
        [{ t: '╰───────────────────────────────────────────╯', fg: 'p3' }],
        [],
        [{ t: '● ', fg: 'p2' }, { t: 'Lecture de src/parser.rs…' }],
        [],
        [{ t: '> ', fg: 'p8' }, { t: term.typed }],
      ]
    : [
        [{ t: 'Welcome to Ubuntu 24.04 LTS', fg: 'p8' }],
        ...term.lines.map((line) => (line.startsWith(term.prompt) ? [{ t: term.prompt, fg: 'p2', f: 1 }, { t: line.slice(term.prompt.length) }] : [{ t: line, fg: 'p4' }])),
        [{ t: term.prompt, fg: 'p2', f: 1 }, { t: term.typed }],
      ]
  const last = rows.length - 1
  const cursorColumn = rows[last].reduce((width, run) => width + run.t.length, 0)
  await emit('terminal-frame', {
    id,
    rows,
    columns: 80,
    cursor: [last, cursorColumn],
    cursorShape: 'block',
    offset: 0,
    history: 0,
    appCursor: false,
    bracketedPaste: false,
    altScreen: Boolean(term.attach),
    mouse: false,
    alternateScroll: false,
  })
}
/** Atelier's server is one version behind: « màj serveur ». */
let atelierVersion = '0.11.0-cm.3'
const wslCreated = new Set<string>()

/** The demo machines that answer: Atelier, and what's paired in WSL. */
const answers = (hostId: unknown) => hostId === 'h1' || String(hostId).startsWith('wsl-')

let pairedClients = [
  { id: 'c1', name: 'PC-ALEX', pairedAt: ago(600), thisOne: true },
  { id: 'c9', name: 'portable-ancien', pairedAt: ago(60 * 24 * 40), thisOne: false },
]

// What ssh_key_state answers, by key: id_ed25519 has a passphrase.
const keyLocks: Record<string, { encrypted?: boolean; unlocked?: boolean; until?: number | null }> = {
  'C:\\Users\\Alex\\.ssh\\id_ed25519': { encrypted: true, unlocked: false },
}

const accounts: Record<string, RemoteAccount[]> = {
  h1: [
    {
      name: 'default',
      isDefault: true,
      configDir: '/home/alex/.claude',
      account: { email: 'perso@example.com', name: 'Alex', organization: null, plan: 'Max' },
      signedIn: true,
      signedInUntil: ago(-60 * 24 * 20),
      sessions: 5,
      runningSessions: 3,
      pendingResume: 0,
      linked: false,
    },
    {
      name: 'work',
      isDefault: false,
      configDir: '/home/alex/.claude-accounts/work',
      account: null,
      signedIn: false,
      signedInUntil: null,
      sessions: 0,
      runningSessions: 0,
      pendingResume: 0,
      linked: false,
    },
  ],
}

function session(partial: Partial<RemoteSession> & { id: string }): RemoteSession {
  return {
    cwd: '/home/alex/projets/claude-manager',
    title: null,
    named: false,
    lastPrompt: null,
    updatedAt: ago(3),
    sizeBytes: 420_000,
    running: false,
    window: null,
    remoteControl: false,
    bridgeSessionId: null,
    waiting: false,
    remoteControlConnecting: false,
    empty: false,
    claudeVersion: null,
    updatePending: false,
    installedVersion: null,
    served: false,
    ...partial,
  }
}

const sessions: Record<string, RemoteSession[]> = {
  'h1/default': [
    session({
      id: '1a2b3c4d-0000-4000-8000-000000000001',
      title: 'Plan.md listing',
      running: true,
      window: { session: 'main', windowId: '@0', paneId: '%0' },
      remoteControl: true,
      bridgeSessionId: 'session_01ABCDEF',
      claudeVersion: '2.1.320',
    }),
    session({
      id: '1a2b3c4d-0000-4000-8000-000000000002',
      title: 'Refactor du parser',
      cwd: '/home/alex/projets/parser',
      running: true,
      window: { session: 'ai', windowId: '@3', paneId: '%5' },
      remoteControl: true,
      bridgeSessionId: 'session_01GHIJKL',
      claudeVersion: '2.1.318',
      updatePending: true,
      installedVersion: '2.1.320',
      updatedAt: ago(12),
    }),
    session({
      id: '1a2b3c4d-0000-4000-8000-000000000003',
      title: 'Nouveau dossier',
      cwd: '/home/alex/projets/site',
      running: true,
      window: { session: 'ai', windowId: '@4', paneId: '%6' },
      waiting: true,
      claudeVersion: '2.1.320',
      updatedAt: ago(1),
    }),
    session({
      id: '1a2b3c4d-0000-4000-8000-000000000004',
      title: 'Migration base de données',
      cwd: '/home/alex/projets/api',
      updatedAt: ago(60 * 26),
      sizeBytes: 3_400_000,
    }),
  ],
}

const rcServers: Record<string, RcServer[]> = {
  'h1/default': [
    {
      pid: 4242,
      folder: '/home/alex/projets/claude-manager',
      name: 'claude-manager',
      spawn: 'same-dir',
      sessions: 2,
      window: { session: 'ai', windowId: '@2', paneId: '%3' },
      environmentUrl: 'https://claude.ai/code?environment=env_01XYZ',
      attention: null,
      claudeVersion: '2.1.320',
      updatePending: false,
      installedVersion: null,
    },
  ],
}

/** The same screen as tmux gives it with its colors (`capture-pane -e`), below some scrollback. */
function coloredScreen(history: number) {
  const screen = claudeScreen()
  const E = '\x1b['
  const rgb = (r: number, g: number, b: number) => `${E}38;2;${r};${g};${b}m`
  const bg = (r: number, g: number, b: number) => `${E}48;2;${r};${g};${b}m`
  const orange = rgb(215, 119, 87)
  const gray = rgb(136, 136, 136)
  const green = rgb(78, 186, 101)
  const red = rgb(255, 107, 128)
  const reset = `${E}0m`
  const paint = (line: string): string => {
    if (/^[╭│╰]/.test(line)) return `${orange}${line}${reset}`
    if (/^─+$/.test(line)) return `${gray}${line}${reset}`
    if (line.startsWith('> ')) return `${bg(55, 55, 55)}${gray}>${E}39m${line.slice(1)}${reset}`
    if (/^⏺ \w+\(/.test(line)) {
      const [, name, rest] = /^⏺ (\w+)(.*)$/.exec(line)!
      return `${green}⏺${E}39m ${E}1m${name}${E}22m${rest}`
    }
    if (line.startsWith('⏺ ')) return `${E}97m⏺${E}39m${line.slice(1)}`
    if (/^\s+⎿\s+Error/.test(line)) return `${red}${line}${reset}`
    if (/^\s+\d+ -/.test(line)) return `${bg(94, 38, 46)}${line.padEnd(100)}${reset}`
    if (/^\s+\d+ \+/.test(line)) return `${bg(34, 92, 43)}${line.padEnd(100)}${reset}`
    if (/^\s+(⎿|…|test)/.test(line)) return `${E}2m${line}${E}22m`
    if (line.startsWith('✻')) return `${orange}✻${E}39m${E}2m${line.slice(1)}${E}22m`
    if (line.startsWith('  ⏵⏵')) return `${rgb(175, 135, 255)}${line.replace('Remote Control: connected', `${reset}${green}Remote Control: connected`)}${reset}`
    return line
  }
  const older = Array.from({ length: Math.min(history, 60) }, (_, i) => `${E}2mLigne ${i + 1} de l’historique, au-dessus de l’écran${E}22m`)
  return {
    text: [...older, ...screen.text.split('\n').map(paint)].join('\n'),
    width: screen.width,
    height: screen.height,
    history: older.length,
    sessionId: null,
    remoteControl: true,
  }
}

/** A Claude Code screen bigger than the dialog: 160 × 48, prompt at the bottom. */
function claudeScreen(): WindowScreen {
  const width = 160
  const height = 48
  const lines: string[] = []
  lines.push('╭─── Claude Code v2.1.320 ' + '─'.repeat(width - 28) + '╮')
  lines.push('│' + '  Welcome back Alex!'.padEnd(width - 2) + '│')
  lines.push('╰' + '─'.repeat(width - 2) + '╯')
  lines.push('')
  const history = [
    '> corrige le test du parser qui échoue depuis hier',
    '  et lance la suite complète',
    '',
    '⏺ Je regarde le test en échec.',
    '',
    '⏺ Read(src/parser.rs)',
    '  ⎿  Read 182 lines',
    '',
    '⏺ Update(src/parser.rs)',
    '  ⎿  Updated src/parser.rs with 2 additions and 1 removal',
    '       40      fn parse_header(input: &str) -> Result<Header> {',
    '       41 -        let line = input.lines().next().unwrap();',
    '       41 +        let line = input.lines().next()',
    '       42 +            .ok_or(Error::Empty)?;',
    '       43          Header::from_line(line)',
    '',
    '⏺ Bash(cargo test --release)',
    '  ⎿  running 48 tests',
    '     test parser::header ... ok',
    '     … +46 lines (ctrl+o to expand)',
    '',
    '⏺ Bash(cargo clippy)',
    '  ⎿  Error: 1 warning emitted',
    '',
    '⏺ Le test passe : la ligne vide ne fait plus paniquer le parser. Clippy signale un avertissement',
    '  sans rapport (une variable inutilisée dans src/cli.rs).',
    '',
    '✻ Cogitated for 1m 45s · done 18:03',
    '',
    '> merci, corrige aussi l’avertissement de clippy',
    '',
    '⏺ TOUT EN BAS : voici la dernière réponse de Claude, juste au-dessus du prompt.',
    '',
  ]
  // Fill the 48 rows: older history on top.
  for (let i = 1; lines.length + history.length + 4 < height; i++) lines.push(`⏺ Ancienne réponse ${i}`, '')
  lines.push(...history)
  lines.push('─'.repeat(width))
  lines.push('> █')
  lines.push('─'.repeat(width))
  lines.push('  ⏵⏵ accept edits on (shift+tab to cycle)' + ' '.repeat(width - 70) + 'Remote Control: connected')
  return { text: lines.join('\n'), width, height, sessionId: null, remoteControl: true }
}

const windowsGone = new Set(['@0'])

const claudeSettings: Record<string, { model: string | null; effort?: string | null; efforts: Record<string, string>; activity?: boolean }> = {
  default: { model: 'claude-opus-5-5', effort: null, efforts: { 'claude-opus-5-5': 'xhigh' }, activity: true },
  work: { model: 'opus', effort: 'high', efforts: {}, activity: false },
}

let stateLooks = 0

/** The demo's port forwards, by machine: Atelier's site runs. */
const portForwards: Record<string, { id: string; localPort: number; remoteHost: string; remotePort: number; autoStart: boolean; state: string; message: string | null }[]> = {
  h1: [{ id: 'pf1', localPort: 8080, remoteHost: 'localhost', remotePort: 8080, autoStart: true, state: 'running', message: null }],
}
let nextForward = 2
const portForward = (args: Record<string, unknown>) => portForwards[args.hostId as string]?.find((forward) => forward.id === args.forwardId)

let settings = { theme: 'system', refreshSeconds: 5, autoUpdate: true, defaultSshKey: null, sshAcceptNewHostKeys: true, sessionClick: 'window', terminalOpen: 'app', terminalReuse: true, notify: true, favorites: [{ id: 'f1', name: 'Parser', hostId: 'h1', account: 'default', cwd: '/home/alex/projets/parser', trustFolder: true }], defaultModel: null, defaultEffort: null, claudeWeb: [{ id: 'w1', name: 'Perso', email: null, color: null }] as { id: string; name: string; email: string | null; color: string | null }[] }

function reply(cmd: string, args: Record<string, unknown>): unknown {
  const key = `${args.hostId}/${args.account}`
  // The file explorer's commands, and its own dialogs.
  const files = mockFiles(cmd, args)
  if (files !== undefined) return files
  switch (cmd) {
    case 'hosts_list':
      // Copies, as from the real app: a change then shows as new data.
      return structuredClone(hosts)
    case 'host_set_icon': {
      const host = hosts.find((candidate) => candidate.id === args.hostId)!
      host.icon = args.icon as string
      return structuredClone(host)
    }
    case 'account_set_color': {
      const host = hosts.find((candidate) => candidate.id === args.hostId)!
      host.profiles = { ...host.profiles, [args.account as string]: { color: (args.color as string).toLowerCase() } }
      return structuredClone(host)
    }
    case 'host_info':
      return {
        hostname: 'atelier',
        home: '/home/alex',
        serverVersion: args.hostId === 'h1' ? atelierVersion : '0.11.0-cm.4',
        apiVersion: 1,
        tmux: { version: '3.4', session: 'ai' },
        claude: { path: '/home/alex/.local/bin/claude', version: '2.1.320' },
        accountsBase: '/home/alex/.claude-accounts',
        includesDefault: true,
        settings: { remoteControlSuffix: null },
      }
    case 'accounts_list':
      if (args.hostId === 'h2') throw { kind: 'Remote', code: 'offline', message: "vps-ovh can't be reached." }
      return accounts[args.hostId as string] ?? []
    case 'sessions_list':
      return sessions[key] ?? []
    case 'session_restart': {
      // As the server does: the session's window closed, a new one opened (another id).
      const restarted = (sessions[key] ?? []).find((each) => each.id === args.sessionId)
      if (!restarted?.window) throw { kind: 'Remote', code: 'not_running', message: 'That session is not running.' }
      restarted.window = { ...restarted.window, windowId: `@${nextWindow++}` }
      const result: LaunchResult = {
        window: restarted.window,
        alreadyRunning: false,
        sessionId: restarted.id,
        remoteControlName: null,
        attention: null,
        attachCommand: `tmux attach -t ${restarted.window.session} \\; select-window -t ${restarted.window.windowId}`,
      }
      return result
    }
    case 'rc_servers_list':
      return rcServers[key] ?? []
    case 'archived_list':
      return [
        { id: '9f9f9f9f-0000-4000-8000-000000000009', archive: '20261201-101500-archived', stamp: '20261201-101500', title: 'Vieux test', cwd: '/home/alex/tmp', sizeBytes: 81_000 },
      ]
    case 'dirs_list':
      if (args.path === '~/.claude-manager/state') {
        if (!answers(args.hostId)) throw { kind: 'Remote', code: 'not_found', message: "~/.claude-manager/state doesn't exist." }
        // Refactor du parser works for a few looks, is done, and starts again: every check gets its « a fini ».
        stateLooks += 1
        const t = Math.floor(Date.now() / 1000)
        return {
          path: '/home/alex/.claude-manager/state',
          parent: null,
          home: '/home/alex',
          truncated: false,
          entries: [
            `1a2b3c4d-0000-4000-8000-000000000001.working.${t - 30}`,
            `1a2b3c4d-0000-4000-8000-000000000002.${stateLooks % 6 >= 1 && stateLooks % 6 <= 2 ? 'working' : 'idle'}.${t - 5}`,
            `1a2b3c4d-0000-4000-8000-000000000003.question.${t - 60}`,
          ].map((name) => ({ name, path: `/home/alex/.claude-manager/state/${name}` })),
        }
      }
      return {
        path: (args.path as string) ?? '/home/alex',
        parent: args.path ? '/home/alex' : null,
        home: '/home/alex',
        entries: ['projets', 'documents', 'scripts'].map((name) => ({ name, path: `/home/alex/${name}` })),
        truncated: false,
      }
    case 'window_screen_colored':
      // The first machine runs Claude Manager's server, the second upstream's.
      if (!answers(args.hostId)) throw { kind: 'Remote', code: 'not_found', message: 'No such route.' }
      if (windowsGone.has(args.windowId as string))
        throw { kind: 'Remote', code: 'window_gone', message: 'That window has closed.' }
      return coloredScreen(args.history as number)
    case 'window_screen':
    case 'window_keys':
      if (windowsGone.has(args.windowId as string))
        throw { kind: 'Remote', code: 'window_gone', message: 'That window has closed.' }
      return claudeScreen()
    case 'tailscale_ssh_enable': {
      // Tailscale asks to sign in again, then lets the app in.
      const host = hosts.find((candidate) => candidate.id === args.hostId)!
      const check = { hostId: host.id, label: host.label, url: 'https://login.tailscale.com/a/demo123' }
      return (async () => {
        await emit('ssh-check', check)
        await new Promise((resolve) => setTimeout(resolve, 1500))
        await emit('ssh-check', { ...check, url: null })
        host.sshVia = 'tailscale'
        return 'on'
      })()
    }
    case 'tailscale_ssh_disable':
      hosts.find((candidate) => candidate.id === args.hostId)!.sshVia = 'key'
      return null
    case 'open_tailscale_check':
      return null
    case 'host_security':
      if (!answers(args.hostId)) throw { kind: 'Remote', code: 'not_found', message: 'No such route.' }
      if (String(args.hostId).startsWith('wsl-'))
        return {
          serverVersion: '0.11.0-cm.3',
          user: 'alex',
          uid: 1000,
          sudo: false,
          listen: '127.0.0.1:7443',
          allowFrom: ['127.0.0.1/32'],
          mode: 'ssh',
          tailscale: null,
          firewall: null,
          sshd: false,
          linger: true,
        }
      return {
        serverVersion: '0.11.0-cm.3',
        user: 'claude',
        uid: 1001,
        sudo: false,
        listen: '0.0.0.0:7443',
        allowFrom: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48', '127.0.0.0/8', '::1/128'],
        mode: 'tailscale',
        tailscale: { running: true, ip: '100.101.102.103', dnsName: 'atelier.tail1234.ts.net', tags: [], ssh: false, operator: 'claude' },
        firewall: 'ufw inactive',
        sshd: true,
        linger: true,
      }
    case 'host_clients':
      if (!answers(args.hostId)) throw { kind: 'Remote', code: 'not_found', message: 'No such route.' }
      return pairedClients
    case 'host_client_revoke':
      pairedClients = pairedClients.filter((client) => client.id !== args.clientId)
      return null
    case 'host_pairing_code':
      return {
        code: 'aip1.eyJ2IjoxLCJob3N0cyI6WyIxMDAuMTAxLjEwMi4xMDM6NzQ0MyJdfQ.c2VjcmV0',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        addresses: ['100.101.102.103:7443', 'atelier.tail1234.ts.net:7443'],
        fingerprint: 'ab'.repeat(32),
      }
    case 'host_set_ssh_host': {
      const host = hosts.find((candidate) => candidate.id === args.hostId)!
      host.sshHost = (args.sshHost as string | null) ?? null
      return host
    }
    case 'host_set_tunnel': {
      const host = hosts.find((candidate) => candidate.id === args.hostId)!
      host.tunnelPort = (args.port as number | null) ?? null
      return host
    }
    case 'server_update':
      return new Promise((resolve) =>
        setTimeout(() => {
          if (args.hostId === 'h1') atelierVersion = '0.11.0-cm.4'
          resolve('0.11.0-cm.4')
        }, 800),
      )
    case 'terminal_open': {
      const id = nextTerm++
      const host = hosts.find((each) => each.id === args.hostId)
      terms.set(id, { prompt: `alex@${host?.hostname ?? 'machine'}:~$ `, typed: '', attach: args.attach as string | null, lines: [] })
      setTimeout(() => void drawTerm(id), 150)
      return id
    }
    case 'terminal_input': {
      const term = terms.get(args.id as number)
      if (!term) return null
      for (const char of args.data as string) {
        // ssh's own way out (Entrée, ~, .): the connection lost, as when the network goes.
        if (char === '\r' && term.typed === '~.') {
          setTimeout(() => void emit('terminal-exit', { id: args.id, code: 255 }), 50)
          term.typed = ''
        } else if (char === '\r') {
          term.lines.push(term.prompt + term.typed)
          if (term.typed === 'ls') term.lines.push('projets  notes.md  .claude-accounts')
          term.typed = ''
        } else if (char === '\x7f') term.typed = term.typed.slice(0, -1)
        else if (char >= ' ') term.typed += char
      }
      void drawTerm(args.id as number)
      return null
    }
    case 'terminal_redraw':
    case 'terminal_resize':
      void drawTerm(args.id as number)
      return null
    case 'terminal_scroll':
      return null
    case 'host_activity':
      // The demo's servers are older: the app reads the state folders.
      throw { kind: 'Remote', code: 'not_found', message: 'No such route.' }
    case 'session_transfer_plan':
      return { running: [], destinationNewer: false, memory: [] }
    case 'session_transfer':
      return { moved: true }
    case 'before_update':
    case 'update_failed':
      return null
    case 'note_read':
      return localStorage.getItem(`demo-note-${(args as { id: string }).id}`) ?? ''
    case 'note_write':
      localStorage.setItem(`demo-note-${(args as { id: string }).id}`, (args as { text: string }).text)
      return null
    case 'note_delete':
      localStorage.removeItem(`demo-note-${(args as { id: string }).id}`)
      return null
    case 'note_export':
      return null
    case 'wsl_start':
      return new Promise((resolve) => setTimeout(() => resolve(null), 600))
    case 'terminal_close':
      terms.delete(args.id as number)
      return null
    case 'wsl_distros':
      return [
        { name: 'Ubuntu-22.04', running: true, version: 2, default: true, server: wslInstalled.has('Ubuntu-22.04'), serverUser: 'alex' },
        { name: 'Debian', running: false, version: 2, default: false, server: wslInstalled.has('Debian') ? true : null, serverUser: null },
        ...[...wslCreated].map((name) => ({ name, running: false, version: 2, default: false, server: wslInstalled.has(name) ? true : null, serverUser: wslInstalled.has(name) ? 'claude' : null })),
      ]
    case 'wsl_default_folder':
      return `C:\\Users\\Alex\\AppData\\Local\\ClaudeManager\\wsl\\${args.name}`
    case 'wsl_create':
      if (!/^[A-Za-z]:\\/.test(args.folder as string)) throw { kind: 'Validation', message: `"${args.folder}" : un dossier complet, comme D:\\WSL\\${args.name}` }
      wslCreated.add(args.name as string)
      return null
    case 'wsl_install':
      wslInstalled.add(args.distro as string)
      return null
    case 'wsl_pair': {
      const host: RemoteHost = {
        ...hosts[0],
        id: `wsl-${args.distro}`,
        label: (args.label as string | null) ?? `${args.distro} (WSL)`,
        hostname: 'PC-ALEX',
        addresses: ['127.0.0.1:7443'],
        lastGoodAddress: '127.0.0.1:7443',
        profiles: {},
        wslDistro: args.distro as string,
        icon: null,
      }
      hosts.push(host)
      return host
    }
    case 'local_machine':
      return { user: 'alex', server: localInstalled, tmux: true, installable: true }
    case 'local_install':
      localInstalled = true
      return null
    case 'local_pair': {
      const replaced = hosts.find((each) => each.id === args.replace)
      const host: RemoteHost = {
        ...hosts[0],
        id: replaced?.id ?? 'local',
        label: replaced?.label ?? (args.label as string | null) ?? 'PC-ALEX',
        hostname: 'PC-ALEX',
        addresses: ['127.0.0.1:7443'],
        lastGoodAddress: '127.0.0.1:7443',
        profiles: replaced?.profiles ?? {},
        local: true,
        icon: replaced?.icon ?? null,
      }
      if (!replaced) hosts.push(host)
      return host
    }
    case 'tailnet_peers':
      return [
        { name: 'atelier', dnsName: 'atelier.tail1234.ts.net', addresses: ['100.101.102.103'], os: 'linux', online: true, tags: [], server: true },
        { name: 'nas', dnsName: 'nas.tail1234.ts.net', addresses: ['100.70.0.5'], os: 'linux', online: true, tags: [], server: true },
        { name: 'raspberry', dnsName: 'raspberry.tail1234.ts.net', addresses: ['100.70.0.6'], os: 'linux', online: true, tags: [], server: false },
        { name: 'phone', dnsName: 'phone.tail1234.ts.net', addresses: ['100.70.0.7'], os: 'android', online: true, tags: [], server: false },
        { name: 'vieux-serveur', dnsName: 'vieux-serveur.tail1234.ts.net', addresses: ['100.70.0.8'], os: 'linux', online: false, tags: [], server: false },
      ]
    case 'pairing_code_over_ssh':
      if (args.host !== 'nas.tail1234.ts.net') throw { kind: 'Remote', code: 'ssh', message: 'Impossible d’obtenir le code par SSH : la machine refuse la clé SSH de ce PC' }
      return 'aip1.eyJ2IjoxLCJob3N0cyI6WyIxMDAuNzAuMC41Ojc0NDMiXX0.c2VjcmV0'
    case 'pairing_preview':
      if (!(args.code as string).startsWith('aip1.')) throw { kind: 'Validation', message: 'Ce n’est pas un code d’appairage.' }
      return { addresses: ['100.70.0.5:7443', 'nas.tail1234.ts.net:7443'], fingerprint: 'CD:'.repeat(31) + 'CD' }
    case 'host_tunnel_port':
      return hosts.find((candidate) => candidate.id === args.hostId)?.tunnelPort ? 52811 : null
    case 'host_set_ssh_key': {
      const host = hosts.find((candidate) => candidate.id === args.hostId)!
      host.sshKey = (args.key as string | null) ?? null
      return host
    }
    case 'host_set_ssh_user': {
      const host = hosts.find((candidate) => candidate.id === args.hostId)!
      host.sshUser = (args.user as string | null) ?? null
      return host
    }
    case 'ssh_keys_list':
      return [
        { path: 'C:\\Users\\Alex\\.ssh\\id_ed25519', kind: 'ssh-ed25519', comment: 'alex@PC' },
        { path: 'C:\\Users\\Alex\\.ssh\\id_rsa', kind: 'ssh-rsa', comment: '' },
      ]
    case 'ssh_probe':
      if (!answers(args.hostId)) return { status: 'unreachable', detail: 'ssh: connect to host vps-ovh port 22: Connection timed out' }
      if (hosts[0].sshVia === 'tailscale') return { status: 'ready' }
      return hosts[0].sshKey && keyLocks[hosts[0].sshKey]?.encrypted && !keyLocks[hosts[0].sshKey].unlocked ? { status: 'keyLocked' } : { status: 'asksPassword' }
    case 'ssh_key_state':
      return { path: args.path, encrypted: false, agent: 'running', unlocked: false, until: null, ...keyLocks[args.path as string] }
    case 'ssh_key_unlock':
      keyLocks[args.path as string] = { ...keyLocks[args.path as string], unlocked: true, until: Math.floor(Date.now() / 1000) + (args.minutes as number) * 60 }
      return null
    case 'ssh_key_lock':
      keyLocks[args.path as string] = { ...keyLocks[args.path as string], unlocked: false, until: null }
      return null
    case 'ssh_key_set_passphrase':
      keyLocks[args.path as string] = { ...keyLocks[args.path as string], encrypted: true }
      return null
    case 'host_usage': {
      if (!answers(args.hostId)) throw { kind: 'Remote', code: 'usage', message: 'ssh: connect to host vps-ovh port 22: Connection timed out' }
      const hours: [string, string, number, number, number, number, number][] = []
      const now = Date.now()
      for (let h = 0; h < (args.days as number) * 24; h += 1) {
        const at = new Date(now - h * 3_600_000)
        const busy = at.getUTCHours() >= 8 && at.getUTCHours() <= 20 && (at.getUTCDay() + 1) % 7 > 1
        if (!busy || h % 3 === 1) continue
        const k = 1 + ((h * 7919) % 13) / 6
        hours.push([at.toISOString().slice(0, 13), 'claude-opus-5-5', Math.round(4e3 * k), Math.round(22e3 * k), Math.round(90e3 * k), Math.round(1.8e6 * k), Math.round(30 * k)])
        if (h % 4 === 0) hours.push([at.toISOString().slice(0, 13), 'claude-haiku-5-5', Math.round(2e3 * k), Math.round(4e3 * k), Math.round(10e3 * k), Math.round(1e5 * k), Math.round(8 * k)])
      }
      const work = hours.filter((_, i) => i % 5 === 0).map(([a, b, ...n]) => [a, b, ...n.map((x) => Math.round(x / 3))])
      return {
        accounts: {
          default: {
            hours,
            sessions: [
              ['3f2a9c1e-aaaa', '/home/alex/projets/parser', new Date(now - 7e5).toISOString(), 2e5, 9e5, 4e6, 8e7, 900],
              ['7b1d22aa-bbbb', '/home/alex/projets/claude-manager', new Date(now - 2e5).toISOString(), 1e5, 5e5, 2e6, 4e7, 500],
            ],
          },
          work: { hours: work, sessions: [['c0ffee00-cccc', '/home/alex/projets/site', new Date(now - 9e6).toISOString(), 3e4, 1e5, 6e5, 9e6, 120]] },
        },
        errors: [],
      }
    }
    case 'open_tailscale_keys':
      return null
    case 'tailscale_tailnet':
      if (args.token !== 'jeton-de-demo') throw { kind: 'Remote', code: 'unauthorized', message: 'Tailscale refuse ce jeton : expiré, révoqué, ou sans droit d’administration ?' }
      return {
        policy: {
          acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
          ssh: [{ action: 'check', src: ['autogroup:member'], dst: ['autogroup:self'], users: ['autogroup:nonroot', 'root'] }],
        },
        hujson: '// Example/default ACLs\n{\n\t"acls": [{"action": "accept", "src": ["*"], "dst": ["*:*"]}],\n}\n',
        etag: '"e1"',
        thisComputer: 'PC-ALEX',
        devices: [
          { id: 'n1', name: 'atelier.tail1234.ts.net', hostname: 'atelier', addresses: ['100.101.102.103'], tags: [], user: 'alex@example.com', os: 'linux' },
          { id: 'n3', name: 'pc-alex.tail1234.ts.net', hostname: 'PC-ALEX', addresses: ['100.90.9.9'], tags: [], user: 'alex@example.com', os: 'windows' },
          { id: 'n4', name: 'phone.tail1234.ts.net', hostname: 'phone', addresses: ['100.90.9.10'], tags: [], user: 'alex@example.com', os: 'android' },
        ],
      }
    case 'tailscale_validate':
      return null
    case 'tailscale_apply':
      return {
        backup: 'C:\\Users\\Alex\\AppData\\Roaming\\ClaudeManager\\tailscale\\policy-20261210-190000.hujson',
        tagged: (args.tags as { name: string }[]).map((tag) => tag.name),
        errors: [],
      }
    case 'claude_settings_get':
      if (!answers(args.hostId)) throw { kind: 'Remote', code: 'ssh', message: 'ssh: connect to host vps-ovh port 22: Connection timed out' }
      return claudeSettings
    case 'claude_settings_set': {
      const names = (args.accounts as string[] | null) ?? Object.keys(claudeSettings)
      for (const name of names) {
        const every = args.everyModel === true
        const efforts = every ? {} : { ...claudeSettings[name].efforts }
        for (const id of every ? [] : (args.effortModels as string[])) {
          if (args.effort) efforts[id] = args.effort as string
          else delete efforts[id]
        }
        const effort = every ? ((args.effort as string | null) ?? null) : (claudeSettings[name].effort ?? null)
        claudeSettings[name] = { ...claudeSettings[name], model: (args.model as string | null) ?? null, effort, efforts }
      }
      return Object.fromEntries(names.map((name) => [name, claudeSettings[name]]))
    }
    case 'host_limits': {
      if (!answers(args.hostId)) throw { kind: 'Remote', code: 'ssh', message: 'ssh: connect to host vps-ovh port 22: Connection timed out' }
      const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
      return {
        default: {
          plan: 'max',
          limits: {
            five_hour: { utilization: 63, resetsAt: at(1.7) },
            seven_day: { utilization: 41, resetsAt: at(80) },
            seven_day_opus: { utilization: 88, resetsAt: at(80) },
            seven_day_sonnet: { utilization: 0, resetsAt: null },
          },
          extra: null,
        },
        work: { error: 'signedOut' },
      }
    }
    case 'port_forwards_list':
      return structuredClone(portForwards[args.hostId as string] ?? [])
    case 'port_forward_add': {
      const kept = Object.values(portForwards).flat().map((forward) => forward.localPort)
      let localPort = (args.localPort as number | null) ?? (args.remotePort as number)
      while (args.localPort == null && kept.includes(localPort)) localPort++
      const forward = { id: `pf${nextForward++}`, localPort, remoteHost: (args.remoteHost as string | null) ?? 'localhost', remotePort: args.remotePort as number, autoStart: Boolean(args.autoStart) }
      ;(portForwards[args.hostId as string] ??= []).push({ ...forward, state: 'stopped', message: null })
      return forward
    }
    case 'port_forward_start': {
      const forward = portForward(args)
      if (forward) forward.state = 'starting'
      return new Promise((resolve) =>
        setTimeout(() => {
          if (forward) Object.assign(forward, { state: 'running', message: null })
          resolve(null)
        }, 600),
      )
    }
    case 'port_forward_stop': {
      const forward = portForward(args)
      if (forward) Object.assign(forward, { state: 'stopped', message: null })
      return null
    }
    case 'port_forward_remove':
      portForwards[args.hostId as string] = (portForwards[args.hostId as string] ?? []).filter((forward) => forward.id !== args.forwardId)
      return null
    case 'port_forward_set_auto_start': {
      const forward = portForward(args)!
      forward.autoStart = Boolean(args.autoStart)
      return structuredClone(forward)
    }
    case 'open_local_port':
      return null
    case 'host_health':
      if (!answers(args.hostId)) throw { kind: 'Remote', code: 'ssh', message: 'ssh: connect to host vps-ovh port 22: Connection timed out' }
      return { diskTotal: 512e9, diskFree: 61e9, memTotal: 32e9, memAvailable: 9e9, load1: 2.4, load5: 1.9, cpus: 8, uptimeSeconds: 864000 }
    case 'settings_get':
    case 'settings_set':
      settings = { ...settings, ...((args.settings as object) ?? {}), claudeWeb: settings.claudeWeb }
      return settings
    case 'claude_web_place':
    case 'claude_web_hide':
    case 'claude_web_close':
    case 'claude_web_go':
    case 'claude_web_in_browser':
    case 'claude_web_sign_in':
      return null
    case 'claude_web_add':
    {
      const id = crypto.randomUUID()
      settings = { ...settings, claudeWeb: [...settings.claudeWeb, { id, name: args.name as string, email: (args.email as string | null) ?? null, color: null }] }
      return [settings, id]
    }
    case 'claude_web_rename':
      settings = { ...settings, claudeWeb: settings.claudeWeb.map((w) => (w.id === args.id ? { ...w, name: args.name as string } : w)) }
      return settings
    case 'claude_web_set_color':
      settings = { ...settings, claudeWeb: settings.claudeWeb.map((w) => (w.id === args.id ? { ...w, color: args.color as string } : w)) }
      return settings
    case 'claude_web_remove':
      settings = { ...settings, claudeWeb: settings.claudeWeb.filter((w) => w.id !== args.id) }
      return settings
    case 'plugin:dialog|save':
      return null
    case 'plugin:app|version':
      return '0.1.1'
    case 'plugin:updater|check':
      return null
    case 'plugin:clipboard-manager|read_text':
      return 'texte du presse-papiers'
    default:
      return null
  }
}

export function install() {
  mockWindows('main')
  mockIPC((cmd, args) => reply(cmd, (args ?? {}) as Record<string, unknown>), { shouldMockEvents: true })
  console.info('Claude Manager: données simulées (?mock)')
}
