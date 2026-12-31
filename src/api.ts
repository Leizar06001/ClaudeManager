// Les types de l'API de remote-control-conductor-server (conductor-core,
// v0.11.0) tels que le Rust les renvoie, et les commandes Tauri.

import { invoke } from '@tauri-apps/api/core'

import type { TailscaleDevice } from './tailscalePolicy'

export type { TailscaleDevice }

export interface RemoteHost {
  id: string
  label: string
  hostname: string
  addresses: string[]
  fingerprint: string
  clientId: string
  pairedAt: string
  lastGoodAddress: string | null
  profiles: Record<string, { color: string }>
  sshUser: string | null
  sshKey: string | null
  /** How ssh gets in: with a key, or through Tailscale SSH. */
  sshVia: 'key' | 'tailscale'
  /** The address ssh uses (null: the host's name). */
  sshHost: string | null
  /** The server listens on the host itself only: through an SSH tunnel to this port there. */
  tunnelPort: number | null
  /** A WSL distribution on this PC, reached on 127.0.0.1 and through wsl.exe instead of ssh. */
  wslDistro: string | null
  /** The computer the app runs on: 127.0.0.1, and its shells and files right here, without ssh. */
  local?: boolean
  /** Its icon, a name from src/hostIcons.ts (null: none yet). */
  icon: string | null
  /** Ports of this computer that lead, through ssh, to ports on the host. */
  portForwards?: PortForward[]
}

/** A port on this computer (127.0.0.1) that leads, through ssh, to a port as the host sees it. */
export interface PortForward {
  id: string
  localPort: number
  /** As the host sees it: `localhost` unless told. */
  remoteHost: string
  remotePort: number
  /** Started when the app starts. */
  autoStart: boolean
}

/** A forward and how it runs now. */
export interface PortForwardState extends PortForward {
  state: 'stopped' | 'starting' | 'running' | 'error'
  /** Why it stopped (`error`), or what goes wrong while it runs. */
  message: string | null
}

export interface SshKey {
  path: string
  kind: string
  comment: string
}

export type SshAccess =
  | { status: 'ready' }
  | { status: 'asksPassword' }
  | { status: 'keyRefused' }
  | { status: 'keyLocked' }
  | { status: 'hostKeyChanged' }
  | { status: 'unreachable'; detail: string }

/** A key's passphrase, and whether the system's ssh-agent holds it unlocked. */
export interface KeyLock {
  path: string
  encrypted: boolean
  /** `stopped`: Windows' OpenSSH Authentication Agent service; `missing`: no agent in this session. */
  agent: 'running' | 'stopped' | 'missing'
  unlocked: boolean
  /** When the app locks it again, unix seconds. */
  until: number | null
}

export interface Settings {
  theme: 'system' | 'light' | 'dark'
  refreshSeconds: number
  autoUpdate: boolean
  defaultSshKey: string | null
  sshAcceptNewHostKeys: boolean
  /** `ssh`: the app's terminal; `external`: the computer's own. */
  sessionClick: 'window' | 'ssh' | 'external' | 'none'
  /** Where a session's terminal button opens it. */
  terminalOpen: 'app' | 'external'
  /** The terminal button goes to the tab already on the session. */
  terminalReuse: boolean
  notify: boolean
  favorites: Favorite[]
  defaultModel: string | null
  defaultEffort: string | null
  /** claude.ai/code windows, each with its own sign-in (changed by `claudeWeb*`). */
  claudeWeb: ClaudeWeb[]
}

/** A claude.ai/code window of the app, for one Claude account. */
export interface ClaudeWeb {
  id: string
  name: string
  /** The account's e-mail, when opened from an account's page. */
  email: string | null
  /** Its color (#rrggbb) in the sidebar and on its tab, when chosen. */
  color: string | null
}

/** An account's settings.json: model, every model's effort (`effortLevel`, absent before server 0.11.0-cm.7), and each model's own. */
export type ClaudeSettings =
  | { model: string | null; effort?: string | null; efforts: Record<string, string>; activity?: boolean }
  | { error: string }

export interface Favorite {
  id: string
  name: string
  hostId: string
  account: string
  cwd: string
  trustFolder: boolean
}

export interface Health {
  diskTotal: number
  diskFree: number
  memTotal: number
  memAvailable: number
  load1: number
  load5: number
  cpus: number
  uptimeSeconds: number
}

export interface PlanLimit {
  /** Percent used, 0–100. */
  utilization: number | null
  resetsAt: string | null
}

export type AccountLimits =
  | {
      plan: string | null
      limits: Record<string, PlanLimit>
      extra: { is_enabled: boolean | null; monthly_limit: number | null; used_credits: number | null; utilization: number | null } | null
      error?: undefined
    }
  | { error: string; plan?: string | null }

/** `[hourUtc, model, input, output, cacheWrite, cacheRead, replies]` */
export type UsageHour = [string, string, number, number, number, number, number]
/** `[sessionId, cwd, last, input, output, cacheWrite, cacheRead, replies]` */
export type UsageSession = [string, string | null, string, number, number, number, number, number]

export interface UsageReport {
  accounts: Record<string, { hours: UsageHour[]; sessions: UsageSession[] }>
  errors: string[]
}

/** A run of cells with one look, in a terminal of the app. `f`: bold 1, italic 2, underline 4, strikeout 8, dim 16, inverse 32, hidden 64. Colors: `#rrggbb` or `pN` (palette entry N). */
export interface TermRun {
  t: string
  fg?: string
  bg?: string
  f?: number
}

/** The visible screen of a terminal of the app, and the modes that change what keys send. */
export interface TermFrame {
  id: number
  rows: TermRun[][]
  columns: number
  cursor: [number, number] | null
  cursorShape: 'block' | 'underline' | 'beam' | 'hollow'
  /** Lines scrolled back, and how many there are. */
  offset: number
  history: number
  appCursor: boolean
  bracketedPaste: boolean
  altScreen: boolean
  mouse: boolean
  alternateScroll: boolean
}

/** Moving a session to another account of the same machine (the server's plan). */
export interface TransferPlan {
  running: unknown[]
  destinationNewer: boolean
  memory: { path: string; action: string }[]
}

export interface TransferRequest {
  to: string
  stopFirst: boolean
  replaceNewer: boolean
  confirmRunning: boolean
  memory: Record<string, { take: 'source' | 'destination' }>
}

/** What Claude does on a host (server 0.11.0-cm.4). */
export interface HostActivity {
  sessions: { sessionId: string; state: string; at: number }[]
  accounts: Record<string, { agents: { sessionId: string; status: string | null; state: string | null }[] }>
}

/** The computer the app runs on (Linux), as a machine. */
export interface LocalMachine {
  /** Who the app runs as: the server runs as this user too. */
  user: string | null
  /** The server is installed for this user. */
  server: boolean
  tmux: boolean
  /** The app can install the server here (Linux), not on a Mac. */
  installable: boolean
}

/** A WSL distribution on this PC. */
export interface WslDistro {
  name: string
  running: boolean
  version: number
  default: boolean
  /** The server is installed for its default user (null: not checked, it doesn't run). */
  server: boolean | null
  /** Who the server is installed for (a dedicated user, or the default one). */
  serverUser: string | null
}

/** A device of the tailnet, as this computer's Tailscale sees it. */
export interface TailnetPeer {
  name: string
  dnsName: string
  addresses: string[]
  os: string
  online: boolean
  tags: string[]
  /** A Claude Manager server answers on it. */
  server: boolean
}

export interface PairingPreview {
  addresses: string[]
  fingerprint: string
}

export interface HostSettings {
  remoteControlSuffix: string | null
}

export interface HostInfo {
  hostname: string
  home: string
  serverVersion: string
  apiVersion: number
  tmux: { version: string; session: string } | null
  claude: { path: string; version: string | null } | null
  accountsBase: string
  includesDefault: boolean
  settings: HostSettings | null
}

export interface ProfileAccount {
  email: string | null
  name: string | null
  organization: string | null
  plan: string | null
}

export interface RemoteAccount {
  name: string
  isDefault: boolean
  configDir: string
  account: ProfileAccount | null
  signedIn: boolean
  signedInUntil: string | null
  sessions: number
  runningSessions: number
  pendingResume: number
  linked: boolean
}

export interface TmuxWindow {
  session: string
  windowId: string
  paneId: string
}

export interface RemoteSession {
  id: string
  cwd: string | null
  title: string | null
  named: boolean
  lastPrompt: string | null
  updatedAt: string
  sizeBytes: number
  running: boolean
  window: TmuxWindow | null
  remoteControl: boolean
  bridgeSessionId: string | null
  waiting: boolean
  remoteControlConnecting: boolean
  empty: boolean
  claudeVersion: string | null
  updatePending: boolean
  installedVersion: string | null
  served: boolean
}

export interface Attention {
  kind: string
  text: string
}

export interface LaunchResult {
  window: TmuxWindow
  alreadyRunning: boolean
  sessionId: string | null
  remoteControlName: string | null
  attention: Attention | null
  attachCommand: string
}

export interface RcServer {
  pid: number
  folder: string
  name: string | null
  spawn: string
  sessions: number
  window: TmuxWindow | null
  environmentUrl: string | null
  attention: Attention | null
  claudeVersion: string | null
  updatePending: boolean
  installedVersion: string | null
}

export interface StartRcServerResult {
  server: RcServer
  alreadyRunning: boolean
  attachCommand: string | null
}

/** The tailnet as the Tailscale API gives it, to prepare a change of its rules. */
export interface Tailnet {
  policy: unknown
  hujson: string
  etag: string
  devices: TailscaleDevice[]
  thisComputer: string
}

export interface TagChange {
  deviceId: string
  name: string
  tags: string[]
}

export interface TailscaleApplied {
  backup: string
  tagged: string[]
  errors: string[]
}

/** A window's screen with its colors (SGR escapes) and scrollback: Claude Manager's server only. */
export interface ColoredScreen {
  text: string
  width: number
  height: number
  /** How many of the first lines are scrollback. */
  history: number
  sessionId: string | null
  remoteControl: boolean
}

export interface WindowScreen {
  text: string
  width: number
  height: number
  sessionId: string | null
  remoteControl: boolean
}

export type WindowKey = { key: string } | { text: string }

export interface LoginStart {
  loginId: string
  url: string
  expiresAt: string
}

export interface DirListing {
  path: string
  parent: string | null
  home: string
  entries: { name: string; path: string }[]
  truncated: boolean
}

export interface ArchivedSession {
  id: string
  archive: string
  stamp: string
  title: string | null
  cwd: string | null
  sizeBytes: number
}

/** What the Rust side rejects with. */
export interface AppError {
  kind: string
  message: string
  code?: string
}

/** The host's server doesn't have this route: older than the fork's version that brought it. */
/** A WSL machine whose distribution doesn't run (the user starts it). */
export function isWslStopped(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'wsl_stopped'
}

export function isMissingRoute(error: unknown): boolean {
  const { code, message } = (error ?? {}) as Partial<AppError> & { code?: string }
  return code === 'not_found' && /no such route/i.test(message ?? '')
}

/** How a host is really set up, as its server sees it (fork 0.11.0-cm.3 and later). */
export interface HostSecurity {
  serverVersion: string
  /** Who the server, and so every Claude session, runs as. */
  user: string
  uid: number
  /** That user can become root. */
  sudo: boolean
  listen: string
  allowFrom: string[]
  mode: 'ssh' | 'tailscale' | 'lan' | 'custom'
  tailscale: HostTailscale | null
  firewall: string | null
  sshd: boolean | null
  linger: boolean | null
}

export interface HostTailscale {
  running: boolean
  ip: string | null
  dnsName: string | null
  tags: string[]
  ssh: boolean | null
  operator: string | null
}

/** A computer paired with a host's server. */
export interface PairedClient {
  id: string
  name: string
  pairedAt: string
  /** This computer. */
  thisOne: boolean
}

export interface PairingCode {
  code: string
  expiresAt: string
  addresses: string[]
  fingerprint: string
}

export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as AppError).message)
  }
  return String(error)
}

type HA = { hostId: string; account: string }
type HAS = HA & { sessionId: string }

export const api = {
  hostsList: () => invoke<RemoteHost[]>('hosts_list'),
  pairingPreview: (code: string) => invoke<PairingPreview>('pairing_preview', { code }),
  /** `replace`: the paired machine this code is for again (it keeps its id, name and settings). */
  hostPair: (code: string, label: string | null, overSsh: { user: string | null; host: string } | null = null, replace: string | null = null) =>
    invoke<RemoteHost>('host_pair', { code, label, overSsh, replace }),
  /** null: not Linux. */
  localMachine: () => invoke<LocalMachine | null>('local_machine'),
  localInstall: () => invoke<void>('local_install'),
  localPair: (label: string | null, replace: string | null = null) => invoke<RemoteHost>('local_pair', { label, replace }),
  hostSetSshHost: (hostId: string, sshHost: string | null) => invoke<RemoteHost>('host_set_ssh_host', { hostId, sshHost }),
  hostSetTunnel: (hostId: string, port: number | null) => invoke<RemoteHost>('host_set_tunnel', { hostId, port }),
  hostTunnelPort: (hostId: string) => invoke<number | null>('host_tunnel_port', { hostId }),
  tailnetPeers: () => invoke<TailnetPeer[]>('tailnet_peers'),
  /** null: no WSL on this PC (or not Windows). */
  wslDistros: () => invoke<WslDistro[] | null>('wsl_distros'),
  wslCreate: (name: string, folder: string) => invoke<void>('wsl_create', { name, folder }),
  /** Start a paired WSL machine's distribution: the user's call, never the app's on its own. */
  wslStart: (hostId: string) => invoke<void>('wsl_start', { hostId }),
  wslDefaultFolder: (name: string) => invoke<string>('wsl_default_folder', { name }),
  wslInstall: (distro: string) => invoke<void>('wsl_install', { distro }),
  wslPair: (distro: string, user: string | null, label: string | null, replace: string | null = null) =>
    invoke<RemoteHost>('wsl_pair', { distro, user, label, replace }),
  /** The server's new version. */
  serverUpdate: (hostId: string) => invoke<string>('server_update', { hostId }),
  pairingCodeOverSsh: (user: string | null, host: string) => invoke<string>('pairing_code_over_ssh', { user, host }),
  hostRename: (hostId: string, label: string) => invoke<RemoteHost>('host_rename', { hostId, label }),
  hostSetIcon: (hostId: string, icon: string) => invoke<RemoteHost>('host_set_icon', { hostId, icon }),
  hostRemove: (hostId: string) => invoke<void>('host_remove', { hostId }),
  hostSetSshUser: (hostId: string, user: string | null) => invoke<RemoteHost>('host_set_ssh_user', { hostId, user }),
  hostInfo: (hostId: string) => invoke<HostInfo>('host_info', { hostId }),
  hostSetSettings: (hostId: string, settings: HostSettings) =>
    invoke<HostSettings>('host_set_settings', { hostId, settings }),
  dirsList: (hostId: string, path: string | null) => invoke<DirListing>('dirs_list', { hostId, path }),

  accountsList: (hostId: string) => invoke<RemoteAccount[]>('accounts_list', { hostId }),
  accountCreate: (hostId: string, name: string) => invoke<RemoteAccount>('account_create', { hostId, name }),
  accountDelete: (a: HA) => invoke<{ trashedTo: string }>('account_delete', a),
  accountRename: (a: HA & { newName: string; stopRunning: boolean }) => invoke<RemoteAccount>('account_rename', a),
  accountSetColor: (a: HA & { color: string }) => invoke<RemoteHost>('account_set_color', a),
  accountLogout: (a: HA & { stopRunning: boolean; resumeAfterSignIn: boolean }) =>
    invoke<{ stopped: number; stoppedIds: string[] }>('account_logout', a),
  loginStart: (a: HA) => invoke<LoginStart>('login_start', a),
  loginSubmit: (hostId: string, loginId: string, code: string) =>
    invoke<RemoteAccount>('login_submit', { hostId, loginId, code }),
  loginCancel: (hostId: string, loginId: string) => invoke<void>('login_cancel', { hostId, loginId }),

  sessionsList: (a: HA) => invoke<RemoteSession[]>('sessions_list', a),
  sessionNew: (a: HA & { request: { cwd: string; name: string | null; trustFolder: boolean } }) =>
    invoke<LaunchResult>('session_new', a),
  sessionResume: (a: HAS & { trustFolder: boolean }) => invoke<LaunchResult>('session_resume', a),
  sessionRestart: (a: HAS & { trustFolder: boolean }) => invoke<LaunchResult>('session_restart', a),
  sessionStop: (a: HAS) => invoke<{ wasRunning: boolean }>('session_stop', a),
  sessionRename: (a: HAS & { name: string }) => invoke<{ name: string; live: boolean }>('session_rename', a),
  sessionArchive: (a: HAS) => invoke<{ archivedTo: string }>('session_archive', a),
  /** The notes of the terminals page, one file each in the app's folder. */
  /** Stops the tunnels, port forwards and terminals: the installer ends the app without its exit cleanup. */
  beforeUpdate: () => invoke<void>('before_update'),
  updateFailed: () => invoke<void>('update_failed'),
  noteRead: (id: string) => invoke<string>('note_read', { id }),
  noteWrite: (id: string, text: string) => invoke<void>('note_write', { id, text }),
  noteDelete: (id: string) => invoke<void>('note_delete', { id }),
  noteExport: (path: string, text: string) => invoke<void>('note_export', { path, text }),
  /** What moving a session to another account of the machine would do, and what it needs decided. */
  sessionTransferPlan: (a: HAS & { to: string }) => invoke<TransferPlan>('session_transfer_plan', a),
  sessionTransfer: (a: HAS & { request: TransferRequest }) => invoke<unknown>('session_transfer', a),
  archivedList: (a: HA) => invoke<ArchivedSession[]>('archived_list', a),
  archiveRestore: (a: HAS & { archive: string }) => invoke<{ transcript: string }>('archive_restore', a),
  archiveDelete: (a: HAS & { archive: string }) => invoke<{ freedBytes: number }>('archive_delete', a),

  rcServersList: (a: HA) => invoke<RcServer[]>('rc_servers_list', a),
  rcServerStart: (a: HA & { request: { folder: string; name: string | null; spawn: string | null; trustFolder: boolean } }) =>
    invoke<StartRcServerResult>('rc_server_start', a),
  rcServerStop: (a: HA & { pid: number }) => invoke<{ wasRunning: boolean }>('rc_server_stop', a),

  windowScreen: (a: HA & { windowId: string }) => invoke<WindowScreen>('window_screen', a),
  windowScreenColored: (a: HA & { windowId: string; history: number }) =>
    invoke<ColoredScreen>('window_screen_colored', a),
  windowKeys: (a: HA & { windowId: string; keys: WindowKey[] }) => invoke<WindowScreen>('window_keys', a),
  openTerminal: (hostId: string, attach: string) => invoke<void>('open_terminal', { hostId, attach }),
  /** A console with a shell on the host, over ssh, without Claude. */
  openShell: (hostId: string) => invoke<void>('open_shell', { hostId }),
  /** A terminal in the app: a shell on the host, or a session's tmux window (`attach`). */
  terminalOpen: (
    hostId: string,
    attach: string | null,
    columns: number,
    rows: number,
    theme: { foreground: number[]; background: number[] },
    /** False: a stopped WSL distribution stays stopped (an error says so). */
    wake = true,
  ) => invoke<number>('terminal_open', { hostId, attach, columns, rows, theme, wake }),
  terminalInput: (id: number, data: string) => invoke<void>('terminal_input', { id, data }),
  terminalResize: (id: number, columns: number, rows: number) => invoke<void>('terminal_resize', { id, columns, rows }),
  terminalScroll: (id: number, lines: number) => invoke<void>('terminal_scroll', { id, lines }),
  terminalRedraw: (id: number) => invoke<void>('terminal_redraw', { id }),
  terminalClose: (id: number) => invoke<void>('terminal_close', { id }),
  /** A console on the host that uninstalls the server, asking about each program installed with it. */
  serverUninstall: (hostId: string) => invoke<void>('server_uninstall', { hostId }),
  sshKeysList: () => invoke<SshKey[]>('ssh_keys_list'),
  sshKeyGenerate: () => invoke<SshKey>('ssh_key_generate'),
  hostSetSshKey: (hostId: string, key: string | null) => invoke<RemoteHost>('host_set_ssh_key', { hostId, key }),
  sshProbe: (hostId: string) => invoke<SshAccess>('ssh_probe', { hostId }),
  sshInstallKey: (hostId: string) => invoke<void>('ssh_install_key', { hostId }),
  sshKeyState: (path: string) => invoke<KeyLock>('ssh_key_state', { path }),
  sshKeyUnlock: (path: string, minutes: number) => invoke<void>('ssh_key_unlock', { path, minutes }),
  sshKeyLock: (path: string) => invoke<void>('ssh_key_lock', { path }),
  sshKeySetPassphrase: (path: string) => invoke<void>('ssh_key_set_passphrase', { path }),
  /** `on`, or `already` when it was. */
  tailscaleSshEnable: (hostId: string) => invoke<'on' | 'already'>('tailscale_ssh_enable', { hostId }),
  tailscaleSshDisable: (hostId: string) => invoke<void>('tailscale_ssh_disable', { hostId }),
  openTailscaleCheck: (url: string) => invoke<void>('open_tailscale_check', { url }),
  hostSecurity: (hostId: string) => invoke<HostSecurity>('host_security', { hostId }),
  hostClients: (hostId: string) => invoke<PairedClient[]>('host_clients', { hostId }),
  hostClientRevoke: (hostId: string, clientId: string) => invoke<void>('host_client_revoke', { hostId, clientId }),
  hostPairingCode: (hostId: string, label: string | null) => invoke<PairingCode>('host_pairing_code', { hostId, label }),
  settingsGet: () => invoke<Settings>('settings_get'),
  settingsSet: (settings: Settings) => invoke<Settings>('settings_set', { settings }),
  claudeSettingsGet: (hostId: string) => invoke<Record<string, ClaudeSettings>>('claude_settings_get', { hostId }),
  claudeSettingsSet: (a: {
    hostId: string
    /** `null`: every account of the host. */
    accounts: string[] | null
    model: string | null
    effort: string | null
    /** The effort for every model: `effortLevel`, each model's own taken out, then `effortModels`. */
    everyModel: boolean
    /** The model ids and aliases the effort is also written under: the recent models ignore `effortLevel`. */
    effortModels: string[]
  }) => invoke<Record<string, ClaudeSettings>>('claude_settings_set', a),
  hostLimits: (hostId: string) => invoke<Record<string, AccountLimits>>('host_limits', { hostId }),
  hostHealth: (hostId: string) => invoke<Health>('host_health', { hostId }),
  /** What Claude does, as the server sees it (0.11.0-cm.4): the hooks' states, and Claude Code's own per account. */
  hostActivity: (hostId: string) => invoke<HostActivity>('host_activity', { hostId }),
  hostUsage: (hostId: string, days: number) => invoke<UsageReport>('host_usage', { hostId, days }),
  openDataFolder: () => invoke<void>('open_data_folder'),
  openProjectPage: () => invoke<void>('open_project_page'),
  openTailscaleKeys: () => invoke<void>('open_tailscale_keys'),
  tailscaleTailnet: (token: string) => invoke<Tailnet>('tailscale_tailnet', { token }),
  tailscaleValidate: (token: string, policy: unknown) => invoke<string | null>('tailscale_validate', { token, policy }),
  tailscaleApply: (a: { token: string; policy: unknown | null; etag: string; hujson: string; tags: TagChange[] }) =>
    invoke<TailscaleApplied>('tailscale_apply', a),
  openInClaude: (bridgeSessionId: string, inApp: boolean) =>
    invoke<void>('open_in_claude', { bridgeSessionId, inApp }),
  openClaudeUrl: (url: string) => invoke<void>('open_claude_url', { url }),
  /** Shows the account's claude.ai page over `place` (CSS pixels of the window). */
  claudeWebPlace: (id: string, place: { x: number; y: number; width: number; height: number }) =>
    invoke<void>('claude_web_place', { id, place }),
  claudeWebHide: (id: string) => invoke<void>('claude_web_hide', { id }),
  claudeWebClose: (id: string) => invoke<void>('claude_web_close', { id }),
  claudeWebGo: (id: string, home: boolean) => invoke<void>('claude_web_go', { id, home }),
  claudeWebInBrowser: (id: string) => invoke<void>('claude_web_in_browser', { id }),
  /** The account's sign-in window: claude.ai refuses to sign in a page smaller than its window, as a tab is. */
  claudeWebSignIn: (id: string) => invoke<void>('claude_web_sign_in', { id }),
  /** The settings saved, and the new one's id. */
  claudeWebAdd: (name: string, email: string | null) => invoke<[Settings, string]>('claude_web_add', { name, email }),
  claudeWebRename: (id: string, name: string) => invoke<Settings>('claude_web_rename', { id, name }),
  claudeWebSetColor: (id: string, color: string) => invoke<Settings>('claude_web_set_color', { id, color }),
  claudeWebRemove: (id: string) => invoke<Settings>('claude_web_remove', { id }),
  /** The host's port forwards, and how each runs now. */
  portForwardsList: (hostId: string) => invoke<PortForwardState[]>('port_forwards_list', { hostId }),
  /** Saved, not started. `localPort` null: the same as the host's, or the next free one; `remoteHost` null: localhost. */
  portForwardAdd: (a: { hostId: string; remotePort: number; remoteHost: string | null; localPort: number | null; autoStart: boolean }) =>
    invoke<PortForward>('port_forward_add', a),
  portForwardRemove: (hostId: string, forwardId: string) => invoke<void>('port_forward_remove', { hostId, forwardId }),
  portForwardSetAutoStart: (hostId: string, forwardId: string, autoStart: boolean) =>
    invoke<PortForward>('port_forward_set_auto_start', { hostId, forwardId, autoStart }),
  /** Waits until the port answers here; why it failed also shows in the forward's state. */
  portForwardStart: (hostId: string, forwardId: string) => invoke<void>('port_forward_start', { hostId, forwardId }),
  portForwardStop: (hostId: string, forwardId: string) => invoke<void>('port_forward_stop', { hostId, forwardId }),
  /** http(s)://localhost:<port> in the browser. */
  openLocalPort: (port: number, https = false) => invoke<void>('open_local_port', { port, https }),
}

/** Who SSH logs in as when no user is set: the owner of the home folder, as the Rust side does. */
export function userFromHome(home: string | undefined): string | null {
  const name = home?.replace(/\/+$/, '').split('/').pop()
  return name && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$/.test(name) ? name : null
}

/** `tmux attach` for a window, as the server spells it. */
export function tmuxAttach(window: TmuxWindow): string {
  return `tmux attach -t ${window.session} \\; select-window -t ${window.windowId}`
}
