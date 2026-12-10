// Les types de l'API de remote-control-conductor-server (conductor-core,
// v0.11.0) tels que le Rust les renvoie, et les commandes Tauri.

import { invoke } from '@tauri-apps/api/core'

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
  hostPair: (code: string, label: string | null) => invoke<RemoteHost>('host_pair', { code, label }),
  hostRename: (hostId: string, label: string) => invoke<RemoteHost>('host_rename', { hostId, label }),
  hostRemove: (hostId: string) => invoke<void>('host_remove', { hostId }),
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
  archivedList: (a: HA) => invoke<ArchivedSession[]>('archived_list', a),
  archiveRestore: (a: HAS & { archive: string }) => invoke<{ transcript: string }>('archive_restore', a),
  archiveDelete: (a: HAS & { archive: string }) => invoke<{ freedBytes: number }>('archive_delete', a),

  rcServersList: (a: HA) => invoke<RcServer[]>('rc_servers_list', a),
  rcServerStart: (a: HA & { request: { folder: string; name: string | null; spawn: string | null; trustFolder: boolean } }) =>
    invoke<StartRcServerResult>('rc_server_start', a),
  rcServerStop: (a: HA & { pid: number }) => invoke<{ wasRunning: boolean }>('rc_server_stop', a),

  windowScreen: (a: HA & { windowId: string }) => invoke<WindowScreen>('window_screen', a),
  windowKeys: (a: HA & { windowId: string; keys: WindowKey[] }) => invoke<WindowScreen>('window_keys', a),
  openTerminal: (hostId: string, attach: string) => invoke<void>('open_terminal', { hostId, attach }),
  openInClaude: (bridgeSessionId: string, inApp: boolean) =>
    invoke<void>('open_in_claude', { bridgeSessionId, inApp }),
  openClaudeUrl: (url: string) => invoke<void>('open_claude_url', { url }),
}

/** `tmux attach` for a window, as the server spells it. */
export function tmuxAttach(window: TmuxWindow): string {
  return `tmux attach -t ${window.session} \\; select-window -t ${window.windowId}`
}
