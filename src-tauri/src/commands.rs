//! What the webview can ask for. Thin wrappers over [`crate::remote`]: every
//! argument the hosts see is checked there.

use conductor_core::api::{
    ArchiveResult, ArchivedSession, DeleteArchiveResult, DeletedAccount, DirListing, HostInfo,
    HostSettings, LaunchResult, LoginStart, LogoutResult, NewSessionRequest, RcServer,
    RemoteAccount, RemoteSession, RenameSessionResult, RestoreResult, StartRcServerRequest,
    StartRcServerResult, StopResult, WindowKey, WindowScreen,
};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::remote::{self, hosts::HostList, hosts::RemoteHost, secrets, PairingPreview};

fn list() -> AppResult<HostList> {
    HostList::default_list()
}

fn open(app: &AppHandle, url: &str) -> AppResult<()> {
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))
}

// ---- Machines ----

#[tauri::command]
pub fn hosts_list() -> AppResult<Vec<RemoteHost>> {
    list()?.load()
}

#[tauri::command]
pub fn pairing_preview(code: String) -> AppResult<PairingPreview> {
    remote::preview(&code)
}

#[tauri::command]
pub async fn host_pair(code: String, label: Option<String>) -> AppResult<RemoteHost> {
    remote::pair(&list()?, secrets::store(), &code, label).await
}

#[tauri::command]
pub fn host_rename(host_id: String, label: String) -> AppResult<RemoteHost> {
    remote::rename(&list()?, &host_id, &label)
}

#[tauri::command]
pub async fn host_remove(host_id: String) -> AppResult<()> {
    remote::remove(&list()?, secrets::store(), &host_id).await
}

#[tauri::command]
pub async fn host_info(host_id: String) -> AppResult<HostInfo> {
    remote::info(&list()?, secrets::store(), &host_id).await
}

#[tauri::command]
pub async fn host_set_settings(host_id: String, settings: HostSettings) -> AppResult<HostSettings> {
    remote::set_settings(&list()?, secrets::store(), &host_id, &settings).await
}

#[tauri::command]
pub async fn dirs_list(host_id: String, path: Option<String>) -> AppResult<DirListing> {
    remote::dirs(&list()?, secrets::store(), &host_id, path.as_deref()).await
}

// ---- Comptes ----

#[tauri::command]
pub async fn accounts_list(host_id: String) -> AppResult<Vec<RemoteAccount>> {
    remote::accounts(&list()?, secrets::store(), &host_id).await
}

#[tauri::command]
pub async fn account_create(host_id: String, name: String) -> AppResult<RemoteAccount> {
    remote::create_account(&list()?, secrets::store(), &host_id, &name).await
}

#[tauri::command]
pub async fn account_delete(host_id: String, account: String) -> AppResult<DeletedAccount> {
    remote::delete_account(&list()?, secrets::store(), &host_id, &account).await
}

#[tauri::command]
pub async fn account_rename(
    host_id: String,
    account: String,
    new_name: String,
    stop_running: bool,
) -> AppResult<RemoteAccount> {
    remote::rename_account(
        &list()?,
        secrets::store(),
        &host_id,
        &account,
        &new_name,
        stop_running,
    )
    .await
}

#[tauri::command]
pub fn account_set_color(host_id: String, account: String, color: String) -> AppResult<RemoteHost> {
    remote::set_profile_color(&list()?, &host_id, &account, &color)
}

#[tauri::command]
pub async fn account_logout(
    host_id: String,
    account: String,
    stop_running: bool,
    resume_after_sign_in: bool,
) -> AppResult<LogoutResult> {
    remote::logout(
        &list()?,
        secrets::store(),
        &host_id,
        &account,
        stop_running,
        resume_after_sign_in,
    )
    .await
}

/// Starts a sign-in on the host and opens its page in the browser here.
#[tauri::command]
pub async fn login_start(app: AppHandle, host_id: String, account: String) -> AppResult<LoginStart> {
    let started = remote::start_login(&list()?, secrets::store(), &host_id, &account).await?;
    // `start_login` has checked the URL is Claude's sign-in page.
    let _ = open(&app, &started.url);
    Ok(started)
}

#[tauri::command]
pub async fn login_submit(host_id: String, login_id: String, code: String) -> AppResult<RemoteAccount> {
    remote::submit_login(&list()?, secrets::store(), &host_id, &login_id, &code).await
}

#[tauri::command]
pub async fn login_cancel(host_id: String, login_id: String) -> AppResult<()> {
    remote::cancel_login(&list()?, secrets::store(), &host_id, &login_id).await
}

// ---- Sessions ----

#[tauri::command]
pub async fn sessions_list(host_id: String, account: String) -> AppResult<Vec<RemoteSession>> {
    remote::sessions(&list()?, secrets::store(), &host_id, &account).await
}

#[tauri::command]
pub async fn session_new(
    host_id: String,
    account: String,
    request: NewSessionRequest,
) -> AppResult<LaunchResult> {
    remote::new_session(&list()?, secrets::store(), &host_id, &account, &request).await
}

#[tauri::command]
pub async fn session_resume(
    host_id: String,
    account: String,
    session_id: String,
    trust_folder: bool,
) -> AppResult<LaunchResult> {
    remote::resume(&list()?, secrets::store(), &host_id, &account, &session_id, trust_folder).await
}

#[tauri::command]
pub async fn session_restart(
    host_id: String,
    account: String,
    session_id: String,
    trust_folder: bool,
) -> AppResult<LaunchResult> {
    remote::restart(&list()?, secrets::store(), &host_id, &account, &session_id, trust_folder).await
}

#[tauri::command]
pub async fn session_stop(host_id: String, account: String, session_id: String) -> AppResult<StopResult> {
    remote::stop(&list()?, secrets::store(), &host_id, &account, &session_id).await
}

#[tauri::command]
pub async fn session_rename(
    host_id: String,
    account: String,
    session_id: String,
    name: String,
) -> AppResult<RenameSessionResult> {
    remote::rename_session(&list()?, secrets::store(), &host_id, &account, &session_id, &name).await
}

#[tauri::command]
pub async fn session_archive(host_id: String, account: String, session_id: String) -> AppResult<ArchiveResult> {
    remote::archive(&list()?, secrets::store(), &host_id, &account, &session_id).await
}

#[tauri::command]
pub async fn archived_list(host_id: String, account: String) -> AppResult<Vec<ArchivedSession>> {
    remote::archived(&list()?, secrets::store(), &host_id, &account).await
}

#[tauri::command]
pub async fn archive_restore(
    host_id: String,
    account: String,
    session_id: String,
    archive: String,
) -> AppResult<RestoreResult> {
    remote::restore(&list()?, secrets::store(), &host_id, &account, &session_id, &archive).await
}

#[tauri::command]
pub async fn archive_delete(
    host_id: String,
    account: String,
    session_id: String,
    archive: String,
) -> AppResult<DeleteArchiveResult> {
    remote::delete_archive(&list()?, secrets::store(), &host_id, &account, &session_id, &archive).await
}

// ---- Serveurs Remote Control ----

#[tauri::command]
pub async fn rc_servers_list(host_id: String, account: String) -> AppResult<Vec<RcServer>> {
    remote::rc_servers(&list()?, secrets::store(), &host_id, &account).await
}

#[tauri::command]
pub async fn rc_server_start(
    host_id: String,
    account: String,
    request: StartRcServerRequest,
) -> AppResult<StartRcServerResult> {
    remote::start_rc_server(&list()?, secrets::store(), &host_id, &account, &request).await
}

#[tauri::command]
pub async fn rc_server_stop(host_id: String, account: String, pid: i32) -> AppResult<StopResult> {
    remote::stop_rc_server(&list()?, secrets::store(), &host_id, &account, pid).await
}

// ---- Fenêtres tmux ----

#[tauri::command]
pub async fn window_screen(host_id: String, account: String, window_id: String) -> AppResult<WindowScreen> {
    remote::window_screen(&list()?, secrets::store(), &host_id, &account, &window_id).await
}

#[tauri::command]
pub async fn window_keys(
    host_id: String,
    account: String,
    window_id: String,
    keys: Vec<WindowKey>,
) -> AppResult<WindowScreen> {
    remote::window_keys(&list()?, secrets::store(), &host_id, &account, &window_id, keys).await
}

/// Opens a new console running `ssh -t <host> 'tmux attach …'`.
#[tauri::command]
pub fn open_terminal(host_id: String, attach: String) -> AppResult<()> {
    let host = list()?.find(&host_id)?;
    let args = remote::terminal_attach_args(&host, &attach)?;
    let mut command = std::process::Command::new("ssh");
    command.args(&args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
    command.spawn().map(|_| ()).map_err(|err| {
        AppError::Io(std::io::Error::other(format!(
            "could not start ssh ({err}). Is OpenSSH installed?"
        )))
    })
}

// ---- Ouvrir dans Claude ----

/// Opens a Remote Control session: in the Claude app (`claude://`) or on
/// claude.ai.
#[tauri::command]
pub fn open_in_claude(app: AppHandle, bridge_session_id: String, in_app: bool) -> AppResult<()> {
    let plain = bridge_session_id.starts_with("session_")
        && bridge_session_id.len() <= 100
        && bridge_session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if !plain {
        return Err(AppError::Validation(format!(
            "{bridge_session_id:?} isn't a Remote Control session"
        )));
    }
    let url = if in_app {
        format!("claude://code/{bridge_session_id}")
    } else {
        format!("https://claude.ai/code/{bridge_session_id}")
    };
    open(&app, &url)
}

/// Opens a page on claude.ai, such as a Remote Control server's environment.
#[tauri::command]
pub fn open_claude_url(app: AppHandle, url: String) -> AppResult<()> {
    if !url.starts_with("https://claude.ai/") {
        return Err(AppError::Validation("only claude.ai pages open from here".into()));
    }
    open(&app, &url)
}
