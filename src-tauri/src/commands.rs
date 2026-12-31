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
use crate::{claude_config, settings, ssh, ssh_agent, tailscale, usage};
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
pub async fn host_pair(
    code: String,
    label: Option<String>,
    over_ssh: Option<remote::PairOverSsh>,
    replace: Option<String>,
) -> AppResult<RemoteHost> {
    remote::pair(&list()?, secrets::store(), &code, label, over_ssh, None, replace.as_deref()).await
}

/// This computer as a machine (Linux, macOS): `None` elsewhere.
#[tauri::command]
pub async fn local_machine() -> AppResult<Option<crate::local::Machine>> {
    tauri::async_runtime::spawn_blocking(crate::local::machine)
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// Opens a console that installs the server on this computer, for this
/// user, listening on 127.0.0.1 only.
#[tauri::command]
pub fn local_install() -> AppResult<()> {
    let hosts = list()?.load()?;
    let mine = hosts.iter().find(|host| host.local).map(|host| crate::tunnel::remote_port(&host.addresses));
    let taken: Vec<u16> = hosts
        .iter()
        .filter(|host| host.wsl_distro.is_some())
        .map(|host| crate::tunnel::remote_port(&host.addresses))
        .collect();
    crate::local::install(mine, &taken)
}

/// Pairs with the server on this computer in one go: its code made right
/// here. `replace`: the paired host it is again.
#[tauri::command]
pub async fn local_pair(label: Option<String>, replace: Option<String>) -> AppResult<RemoteHost> {
    let code = tauri::async_runtime::spawn_blocking(crate::local::pairing_code)
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))??;
    remote::pair(&list()?, secrets::store(), &code, label, None, Some(remote::PairHere::Local), replace.as_deref()).await
}

/// This PC's WSL distributions, and which have the server.
#[tauri::command]
pub async fn wsl_distros() -> AppResult<Option<Vec<crate::wsl::Distro>>> {
    tauri::async_runtime::spawn_blocking(crate::wsl::distros)
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// Starts a paired WSL machine's distribution (the user asked), and waits
/// for its server.
#[tauri::command]
pub async fn wsl_start(host_id: String) -> AppResult<()> {
    let host = list()?.find(&host_id)?;
    let distro = host.wsl_distro.clone().ok_or_else(|| AppError::Validation(format!("{} isn't a WSL machine", host.label)))?;
    let port = crate::tunnel::remote_port(&host.addresses);
    tauri::async_runtime::spawn_blocking(move || crate::wsl::wake(&distro, port))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// Opens a console that makes a new WSL distribution, for Claude.
#[tauri::command]
pub fn wsl_create(name: String, folder: String) -> AppResult<()> {
    crate::wsl::create(&name, &folder)
}

/// Where a new WSL distribution goes unless told otherwise.
#[tauri::command]
pub fn wsl_default_folder(name: String) -> String {
    crate::wsl::default_folder(&name)
}

/// Opens a console that installs the server in a WSL distribution.
#[tauri::command]
pub fn wsl_install(distro: String) -> AppResult<()> {
    let taken: Vec<u16> = list()?
        .load()?
        .iter()
        .filter(|host| host.wsl_distro.is_some())
        .map(|host| crate::tunnel::remote_port(&host.addresses))
        .collect();
    crate::wsl::install(&distro, &taken)
}

/// Pairs with the server in a WSL distribution: its code, fetched through
/// `wsl.exe`, and 127.0.0.1 as its address.
#[tauri::command]
pub async fn wsl_pair(distro: String, user: Option<String>, label: Option<String>, replace: Option<String>) -> AppResult<RemoteHost> {
    let user = user.map(|user| user.trim().to_owned()).filter(|user| !user.is_empty());
    let (for_code, user_for_code) = (distro.clone(), user.clone());
    let (code, user) = tauri::async_runtime::spawn_blocking(move || crate::wsl::pairing_code(&for_code, user_for_code.as_deref()))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))??;
    let label = label.or_else(|| Some(format!("{distro} (WSL)")));
    let in_wsl = remote::PairInWsl { distro: distro.clone(), user };
    let replace = replace.as_deref();
    remote::pair(&list()?, secrets::store(), &code, label, None, Some(remote::PairHere::Wsl(in_wsl)), replace).await.map_err(|err| match err {
        AppError::Validation(_) => err,
        // Installed for the local network only, it turns 127.0.0.1 away.
        other => AppError::Remote {
            code: "wsl".into(),
            message: format!(
                "{other}. Le serveur de {distro} n’accepte peut-être pas 127.0.0.1 (installé pour le réseau local) : « Réinstaller », mode « SSH seulement »."
            ),
        },
    })
}

/// Puts the server version the app knows on the host, over ssh as the
/// server's user, restarts its service (its sessions keep running), and
/// waits for it to answer again. Its new version.
#[tauri::command]
pub async fn server_update(host_id: String) -> AppResult<String> {
    let list = list()?;
    let command = format!("sh -s -- {}", remote::SERVER_VERSION);
    let said = run_remote(&list, &host_id, command, include_bytes!("server_update.sh")).await?;
    let said = String::from_utf8_lossy(&said);
    let last = said.trim().lines().last().unwrap_or_default();
    let (what, detail) = last.split_once(' ').unwrap_or((last, ""));
    let problem = match what {
        "cm:done" => None,
        "cm:no-server" => Some("le serveur n'est pas installé pour cet utilisateur SSH : indique celui qui le fait tourner (Accès SSH)".to_owned()),
        "cm:os" | "cm:arch" => Some(format!("pas de serveur publié pour {detail}")),
        "cm:download" => Some(format!("téléchargement impossible ({detail})")),
        "cm:sha" => Some("le binaire téléchargé ne correspond pas à son SHA-256".to_owned()),
        "cm:broken" => Some("le binaire téléchargé ne démarre pas".to_owned()),
        "cm:write" => Some(format!("impossible d'écrire {detail}")),
        "cm:service" => Some(format!("le service ne redémarre pas : {detail}")),
        _ => Some(format!("réponse inattendue : {last}")),
    };
    if let Some(problem) = problem {
        return Err(AppError::Remote {
            code: "update".into(),
            message: format!("Mise à jour du serveur impossible : {problem}."),
        });
    }
    // The service restarts: wait for it.
    for _ in 0..15 {
        if remote::info(&list, secrets::store(), &host_id).await.is_ok() {
            return Ok(detail.to_owned());
        }
        let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(std::time::Duration::from_secs(1))).await;
    }
    Err(AppError::Remote {
        code: "update".into(),
        message: format!("Serveur mis à jour ({detail}), mais il ne répond pas encore : réessaie dans un moment."),
    })
}

/// The tailnet's devices, as this computer's Tailscale sees them, and which
/// run a Claude Manager server.
#[tauri::command]
pub async fn tailnet_peers() -> AppResult<Vec<crate::discover::Peer>> {
    tauri::async_runtime::spawn_blocking(|| crate::discover::peers(7443))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// Logs into a machine over ssh and has its server make a pairing code.
#[tauri::command]
pub async fn pairing_code_over_ssh(user: Option<String>, host: String) -> AppResult<String> {
    let settings = settings::load()?;
    let user = user.map(|user| user.trim().to_owned()).filter(|user| !user.is_empty());
    if user.as_deref().is_some_and(|user| !remote::ssh_user_ok(user)) {
        return Err(AppError::Validation("that isn't a Linux user name".into()));
    }
    tauri::async_runtime::spawn_blocking(move || crate::discover::pairing_code(user.as_deref(), &host, &settings))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// The address ssh uses for the host (`None`: its name).
#[tauri::command]
pub fn host_set_ssh_host(host_id: String, ssh_host: Option<String>) -> AppResult<RemoteHost> {
    remote::set_ssh_host(&list()?, &host_id, ssh_host.as_deref())
}

/// The port on this computer where the host's SSH tunnel ends, if it's open.
#[tauri::command]
pub fn host_tunnel_port(host_id: String) -> Option<u16> {
    crate::tunnel::running(&host_id)
}

/// Through an SSH tunnel to the server's port on the host (`None`: directly).
#[tauri::command]
pub fn host_set_tunnel(host_id: String, port: Option<u16>) -> AppResult<RemoteHost> {
    remote::set_tunnel(&list()?, &host_id, port)
}

#[tauri::command]
pub fn host_rename(host_id: String, label: String) -> AppResult<RemoteHost> {
    remote::rename(&list()?, &host_id, &label)
}

/// The icon the app shows for the host: a name from the app's list.
#[tauri::command]
pub fn host_set_icon(host_id: String, icon: String) -> AppResult<RemoteHost> {
    remote::set_icon(&list()?, &host_id, &icon)
}

#[tauri::command]
pub fn host_set_ssh_user(host_id: String, user: Option<String>) -> AppResult<RemoteHost> {
    remote::set_ssh_user(&list()?, &host_id, user.as_deref())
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
pub async fn session_transfer_plan(host_id: String, account: String, session_id: String, to: String) -> AppResult<serde_json::Value> {
    remote::transfer_plan(&list()?, secrets::store(), &host_id, &account, &session_id, &to).await
}

#[tauri::command]
pub async fn session_transfer(
    host_id: String,
    account: String,
    session_id: String,
    request: serde_json::Value,
) -> AppResult<serde_json::Value> {
    remote::transfer(&list()?, secrets::store(), &host_id, &account, &session_id, &request).await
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
pub async fn window_screen_colored(
    host_id: String,
    account: String,
    window_id: String,
    history: u32,
) -> AppResult<conductor_core::cm::Screen> {
    remote::window_screen_colored(&list()?, secrets::store(), &host_id, &account, &window_id, history).await
}

/// How the host is really set up, as its server sees it.
#[tauri::command]
pub async fn host_security(host_id: String) -> AppResult<conductor_core::cm::Security> {
    remote::security(&list()?, secrets::store(), &host_id).await
}

/// The computers paired with the host.
#[tauri::command]
pub async fn host_clients(host_id: String) -> AppResult<Vec<conductor_core::cm::PairedClient>> {
    remote::clients(&list()?, secrets::store(), &host_id).await
}

/// Unpairs another computer from the host.
#[tauri::command]
pub async fn host_client_revoke(host_id: String, client_id: String) -> AppResult<()> {
    remote::revoke_client(&list()?, secrets::store(), &host_id, &client_id).await
}

/// A one-time code to pair another computer with the host.
#[tauri::command]
pub async fn host_pairing_code(host_id: String, label: Option<String>) -> AppResult<conductor_core::cm::PairingCode> {
    remote::pairing_code(&list()?, secrets::store(), &host_id, label).await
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

/// Who ssh logs in as on `host`: its own setting, else the owner of its
/// home folder (`/home/alex` → `alex`), who the server runs as.
async fn ssh_user(list: &HostList, host: &RemoteHost) -> Option<String> {
    if host.ssh_user.is_some() {
        return host.ssh_user.clone();
    }
    let info = remote::info(list, secrets::store(), &host.id).await.ok()?;
    remote::user_from_home(&info.home)
}

/// Opens a new console attached to a tmux window over ssh.
#[tauri::command]
pub async fn open_terminal(host_id: String, attach: String) -> AppResult<()> {
    let list = list()?;
    let host = list.find(&host_id)?;
    // Checks that `attach` is exactly a tmux attach for one window, and
    // shows it in a tmux view of its own.
    let view = remote::terminal_view(&host, &attach)?;
    let user = ssh_user(&list, &host).await;
    ssh::open_attach(&host, user.as_deref(), &view, &settings::load()?)
}

/// Opens a console that uninstalls the server from the host; the script
/// asks about each program installed with it (No by default).
#[tauri::command]
pub async fn server_uninstall(host_id: String) -> AppResult<()> {
    let list = list()?;
    let host = list.find(&host_id)?;
    let user = ssh_user(&list, &host).await;
    let script = "curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/uninstall-linux.sh";
    // WSL: as root, for the server's user, so nothing asks for a sudo password.
    if host.wsl_distro.is_some() {
        let line = match user.as_deref().filter(|user| remote::ssh_user_ok(user)) {
            Some(user) => format!("{script} | CM_USER={user} bash"),
            None => format!("{script} | bash"),
        };
        return ssh::open_running(&host, Some("root"), &line, &settings::load()?);
    }
    ssh::open_running(&host, user.as_deref(), &format!("{script} | bash"), &settings::load()?)
}

// ---- Terminaux dans l'app ----

/// A terminal on the host in the app: a shell, or a session's tmux window
/// (`attach`). Its id; frames come as `terminal-frame` events.
#[tauri::command]
pub async fn terminal_open(
    app: tauri::AppHandle,
    host_id: String,
    attach: Option<String>,
    columns: u16,
    rows: u16,
    theme: crate::terminal::Theme,
    wake: Option<bool>,
) -> AppResult<u64> {
    let list = list()?;
    let host = list.find(&host_id)?;
    // A terminal put back at start doesn't start a stopped WSL distribution:
    // that's the user's call.
    if let (Some(distro), Some(false)) = (&host.wsl_distro, wake) {
        if !crate::wsl::running(distro) {
            return Err(AppError::Remote {
                code: "wsl_stopped".into(),
                message: format!("{distro} (WSL) est arrêtée."),
            });
        }
    }
    // A tmux window: checked, and shown in a view of its own (see
    // `remote::app_terminal_view`).
    let view = attach.as_deref().map(|attach| remote::app_terminal_view(&host, attach)).transpose()?;
    let user = ssh_user(&list, &host).await;
    let (program, words) = ssh::terminal_command(&host, user.as_deref(), view.as_deref(), &settings::load()?)?;
    crate::terminal::open(app, &program, words, columns, rows, theme)
}

#[tauri::command]
pub fn terminal_input(id: u64, data: String) -> AppResult<()> {
    crate::terminal::input(id, data)
}

#[tauri::command]
pub fn terminal_resize(id: u64, columns: u16, rows: u16) -> AppResult<()> {
    crate::terminal::resize(id, columns, rows)
}

#[tauri::command]
pub fn terminal_scroll(id: u64, lines: i32) -> AppResult<()> {
    crate::terminal::scroll(id, lines)
}

#[tauri::command]
pub fn terminal_redraw(id: u64) -> AppResult<()> {
    crate::terminal::redraw(id)
}

#[tauri::command]
pub fn terminal_close(id: u64) -> AppResult<()> {
    crate::terminal::close(id)
}

/// Opens a new console with a shell on the host over ssh, without Claude.
#[tauri::command]
pub async fn open_shell(host_id: String) -> AppResult<()> {
    let list = list()?;
    let host = list.find(&host_id)?;
    let user = ssh_user(&list, &host).await;
    ssh::open_shell(&host, user.as_deref(), &settings::load()?)
}

// ---- Clés SSH ----

#[tauri::command]
pub fn ssh_keys_list() -> AppResult<Vec<ssh::SshKey>> {
    ssh::list_keys()
}

#[tauri::command]
pub fn ssh_key_generate() -> AppResult<ssh::SshKey> {
    ssh::generate_key()
}

/// The key ssh uses for one host (`None`: the app's default).
#[tauri::command]
pub fn host_set_ssh_key(host_id: String, key: Option<String>) -> AppResult<RemoteHost> {
    let key = key.filter(|key| !key.trim().is_empty());
    if let Some(key) = &key {
        if !std::path::Path::new(key).is_file() {
            return Err(AppError::Validation(format!("{key} isn't a file")));
        }
    }
    list()?.update(&host_id, |host| host.ssh_key = key)
}

/// Turns Tailscale SSH on on the host (over ssh with the key), then gets in
/// through it, which may ask to sign in again (check mode). If that fails,
/// the app goes back to the key, and the host turns Tailscale SSH off by
/// itself 10 minutes later: nobody is locked out.
#[tauri::command]
pub async fn tailscale_ssh_enable(host_id: String) -> AppResult<String> {
    let list = list()?;
    let host = list.find(&host_id)?;
    if ssh::tailscale_address(&host.addresses).is_none() {
        return Err(AppError::Validation(
            "Pas d'adresse Tailscale pour cette machine : appaire-la par son adresse Tailscale.".into(),
        ));
    }
    if host.ssh_via == remote::hosts::SshVia::Key {
        let said = String::from_utf8_lossy(
            &run_remote(&list, &host_id, "sh -s".into(), include_bytes!("tailscale_ssh_on.sh")).await?,
        )
        .trim()
        .to_owned();
        let state = match said.lines().last().unwrap_or_default() {
            "cm:on" => "on",
            "cm:already" => "already",
            "cm:no-tailscale" => {
                return Err(AppError::Validation("Tailscale n'est pas installé sur la machine.".into()));
            }
            other => {
                let detail = other.strip_prefix("cm:denied ").unwrap_or(other);
                return Err(AppError::Remote {
                    code: "tailscale".into(),
                    message: format!(
                        "Tailscale refuse : {detail}. L'utilisateur doit être opérateur de Tailscale : sur la machine, sudo tailscale set --operator=$USER (le script d'installation le fait)."
                    ),
                });
            }
        };
        list.update(&host_id, |host| host.ssh_via = remote::hosts::SshVia::Tailscale)?;
        // Through Tailscale SSH now: the mark disarms the switch.
        let mark: &'static [u8] = b"mkdir -p \"$HOME/.claude-manager\" && touch \"$HOME/.claude-manager/tailscale-ssh-ok\"\n";
        match run_remote(&list, &host_id, "sh -s".into(), mark).await {
            Ok(_) => Ok(state.to_owned()),
            Err(err) => {
                list.update(&host_id, |host| host.ssh_via = remote::hosts::SshVia::Key)?;
                Err(AppError::Remote {
                    code: "tailscale".into(),
                    message: format!(
                        "Impossible d'entrer par Tailscale SSH : {}. L'app reprend la clé ; la machine coupe Tailscale SSH toute seule dans 10 minutes. La politique du Tailnet le permet-elle (Paramètres → Sécurité → Tailscale, option SSH) ?",
                        err
                    ),
                })
            }
        }
    } else {
        Ok("already".into())
    }
}

/// Turns Tailscale SSH off on the host, and goes back to the key.
#[tauri::command]
pub async fn tailscale_ssh_disable(host_id: String) -> AppResult<()> {
    let list = list()?;
    let host = list.find(&host_id)?;
    if host.ssh_via == remote::hosts::SshVia::Tailscale {
        // The session is cut when Tailscale SSH stops: what it says is moot.
        let _ = run_remote(&list, &host_id, "sh -s".into(), include_bytes!("tailscale_ssh_off.sh")).await;
    }
    list.update(&host_id, |host| host.ssh_via = remote::hosts::SshVia::Key)?;
    Ok(())
}

/// Opens the page where Tailscale asks to sign in again.
#[tauri::command]
pub fn open_tailscale_check(app: AppHandle, url: String) -> AppResult<()> {
    if !ssh::url_ok(&url) {
        return Err(AppError::Validation("not a Tailscale sign-in page".into()));
    }
    open(&app, &url)
}

/// Whether a key has a passphrase, and whether the agent holds it.
#[tauri::command]
pub async fn ssh_key_state(path: String) -> AppResult<ssh_agent::KeyLock> {
    tauri::async_runtime::spawn_blocking(move || ssh_agent::state(&path))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// Opens a console where ssh-add asks the key's passphrase, to hold it for `minutes`.
#[tauri::command]
pub fn ssh_key_unlock(path: String, minutes: u32) -> AppResult<()> {
    ssh_agent::unlock(&path, minutes)
}

/// Takes the key out of the agent now.
#[tauri::command]
pub async fn ssh_key_lock(path: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || ssh_agent::lock(&path))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// Opens a console where ssh-keygen sets the key's passphrase.
#[tauri::command]
pub fn ssh_key_set_passphrase(path: String) -> AppResult<()> {
    ssh_agent::set_passphrase(&path)
}

/// Whether ssh gets into the host without a password.
#[tauri::command]
pub async fn ssh_probe(host_id: String) -> AppResult<ssh::SshAccess> {
    let list = list()?;
    let host = list.find(&host_id)?;
    let user = ssh_user(&list, &host).await;
    let settings = settings::load()?;
    tauri::async_runtime::spawn_blocking(move || ssh::probe(&host, user.as_deref(), &settings))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

/// Opens a console that installs the key on the host (asks its password once).
#[tauri::command]
pub async fn ssh_install_key(host_id: String) -> AppResult<()> {
    let list = list()?;
    let host = list.find(&host_id)?;
    let user = ssh_user(&list, &host).await;
    ssh::install_key(&host, user.as_deref(), &settings::load()?)
}

// ---- Usage ----

/// The host's accounts, as `(name, config dir)`.
async fn account_dirs(list: &HostList, host_id: &str) -> AppResult<Vec<(String, String)>> {
    Ok(remote::accounts(list, secrets::store(), host_id)
        .await?
        .into_iter()
        .map(|account| (account.name, account.config_dir))
        .collect())
}

/// Runs `remote` on the host over ssh, `script` on its stdin; its stdout.
async fn run_remote(list: &HostList, host_id: &str, remote_command: String, script: &'static [u8]) -> AppResult<Vec<u8>> {
    let host = list.find(host_id)?;
    let user = ssh_user(list, &host).await;
    let settings = settings::load()?;
    let output = tauri::async_runtime::spawn_blocking(move || {
        let output = ssh::run_batch(&host, user.as_deref(), &settings, &remote_command, script);
        let locked = matches!(&output, Ok(output) if !output.status.success()) && ssh::key_locked(&host, &settings);
        output.map(|output| (output, locked))
    })
    .await
    .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))??;
    let (output, locked) = output;
    if output.status.success() {
        return Ok(output.stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let message = match (output.status.code(), ssh::access(false, &stderr)) {
        (Some(127), _) => "python3 n'est pas installé sur la machine".to_owned(),
        (_, ssh::SshAccess::AsksPassword | ssh::SshAccess::KeyRefused) if locked => {
            "La clé SSH est verrouillée : déverrouille-la depuis la page de la machine (Accès SSH)".to_owned()
        }
        (_, ssh::SshAccess::AsksPassword | ssh::SshAccess::KeyRefused | ssh::SshAccess::KeyLocked) => {
            "Il faut un accès SSH par clé : installe la clé depuis la page de la machine".to_owned()
        }
        (_, ssh::SshAccess::HostKeyChanged) => "La clé SSH de la machine a changé".to_owned(),
        (_, ssh::SshAccess::Unreachable(said)) => said,
        (_, ssh::SshAccess::Ready) => "ssh a échoué".to_owned(),
    };
    Err(AppError::Remote { code: "ssh".into(), message })
}

/// Tokens used on the host over the last `days`, per account, read from
/// the transcripts over ssh.
#[tauri::command]
pub async fn host_usage(host_id: String, days: u32) -> AppResult<usage::UsageReport> {
    let list = list()?;
    match remote::usage(&list, secrets::store(), &host_id, days).await {
        Err(err) if remote::missing_route(&err) => {}
        done => return done,
    }
    let command = usage::command(days, &account_dirs(&list, &host_id).await?)?;
    usage::parse(&run_remote(&list, &host_id, command, usage::script()).await?)
}

/// How much of each account's plan limits is used, and when they reset.
#[tauri::command]
pub async fn host_limits(host_id: String) -> AppResult<serde_json::Value> {
    let list = list()?;
    match remote::limits(&list, secrets::store(), &host_id).await {
        Err(err) if remote::missing_route(&err) => {}
        done => return done,
    }
    let command = usage::limits_command(&account_dirs(&list, &host_id).await?)?;
    let stdout = run_remote(&list, &host_id, command, usage::limits_script()).await?;
    Ok(serde_json::from_slice(&stdout)?)
}

/// What Claude does in each session, as the server sees it (0.11.0-cm.4).
#[tauri::command]
pub async fn host_activity(host_id: String) -> AppResult<serde_json::Value> {
    remote::activity(&list()?, secrets::store(), &host_id).await
}

/// Disk, memory and load of the host.
#[tauri::command]
pub async fn host_health(host_id: String) -> AppResult<usage::Health> {
    let list = list()?;
    match remote::health(&list, secrets::store(), &host_id).await {
        Err(err) if remote::missing_route(&err) => {}
        done => return done,
    }
    let stdout = run_remote(&list, &host_id, "sh -s".into(), usage::health_script()).await?;
    usage::parse_health(&String::from_utf8_lossy(&stdout))
}

// ---- Modèle et effort ----

/// Each account's model and efforts, as its settings.json says.
#[tauri::command]
pub async fn claude_settings_get(host_id: String) -> AppResult<serde_json::Value> {
    let list = list()?;
    match remote::claude_settings(&list, secrets::store(), &host_id).await {
        Err(err) if remote::missing_route(&err) => {}
        done => return done,
    }
    let command = claude_config::get_command(&account_dirs(&list, &host_id).await?)?;
    Ok(serde_json::from_slice(&run_remote(&list, &host_id, command, claude_config::script()).await?)?)
}

/// Sets the model and the effort new sessions start with, for `accounts`
/// (every account of the host when `None`). `None` for a value: Claude
/// Code's default. `every_model`: the effort for every model (`effortLevel`,
/// each model's own taken out), then under `effort_models` too: Claude Code
/// ignores `effortLevel` there for Opus 5.5 and the models after it. The
/// server does one or the other, so this takes two changes.
#[tauri::command]
pub async fn claude_settings_set(
    host_id: String,
    accounts: Option<Vec<String>>,
    model: Option<String>,
    effort: Option<String>,
    effort_models: Vec<String>,
    every_model: bool,
) -> AppResult<serde_json::Value> {
    let done = set_claude_model(&host_id, &accounts, &model, &effort, &effort_models, every_model).await?;
    if every_model && effort.is_some() && !effort_models.is_empty() {
        return set_claude_model(&host_id, &accounts, &model, &effort, &effort_models, false).await;
    }
    Ok(done)
}

async fn set_claude_model(
    host_id: &str,
    accounts: &Option<Vec<String>>,
    model: &Option<String>,
    effort: &Option<String>,
    effort_models: &[String],
    every_model: bool,
) -> AppResult<serde_json::Value> {
    let list = list()?;
    let change = serde_json::json!({
        "accounts": accounts,
        "model": model,
        "effort": effort,
        "effortModels": effort_models,
        "everyModel": every_model,
    });
    match remote::set_claude_settings(&list, secrets::store(), host_id, &change).await {
        Err(err) if remote::missing_route(&err) => {}
        done => return done,
    }
    let mut dirs = account_dirs(&list, host_id).await?;
    if let Some(names) = accounts {
        dirs.retain(|(name, _)| names.contains(name));
        if dirs.is_empty() {
            return Err(AppError::NotFound(format!("account {}", names.join(", "))));
        }
    }
    let command = claude_config::set_command(model.as_deref(), effort.as_deref(), effort_models, every_model, &dirs)?;
    Ok(serde_json::from_slice(&run_remote(&list, host_id, command, claude_config::script()).await?)?)
}

// ---- Tailscale : les règles du Tailnet ----

#[tauri::command]
pub async fn tailscale_tailnet(token: String) -> AppResult<tailscale::Tailnet> {
    tailscale::tailnet(&token).await
}

#[tauri::command]
pub async fn tailscale_validate(token: String, policy: serde_json::Value) -> AppResult<Option<String>> {
    tailscale::validate(&token, &policy).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagChange {
    device_id: String,
    name: String,
    tags: Vec<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleApplied {
    /// Where the policy as it was is kept.
    backup: String,
    tagged: Vec<String>,
    errors: Vec<String>,
}

/// Keeps the policy as it was, writes the new one (if any) if nobody changed
/// it meanwhile, then tags the devices (the policy first: it says who may).
#[tauri::command]
pub async fn tailscale_apply(
    token: String,
    policy: Option<serde_json::Value>,
    etag: String,
    hujson: String,
    tags: Vec<TagChange>,
) -> AppResult<TailscaleApplied> {
    let dir = crate::paths::app_data_dir()?.join("tailscale");
    std::fs::create_dir_all(&dir)?;
    let backup = dir.join(format!("policy-{}.hujson", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    std::fs::write(&backup, hujson)?;
    if let Some(policy) = &policy {
        tailscale::set_policy(&token, policy, &etag).await?;
    }
    let mut tagged = Vec::new();
    let mut errors = Vec::new();
    for change in tags {
        match tailscale::set_tags(&token, &change.device_id, &change.tags).await {
            Ok(()) => tagged.push(change.name),
            Err(err) => errors.push(format!("{} : {err}", change.name)),
        }
    }
    Ok(TailscaleApplied {
        backup: backup.display().to_string(),
        tagged,
        errors,
    })
}

// ---- Paramètres ----

#[tauri::command]
pub fn settings_get() -> AppResult<settings::Settings> {
    settings::load()
}

#[tauri::command]
pub fn settings_set(mut settings: settings::Settings) -> AppResult<settings::Settings> {
    // The claude.ai windows change only through their own commands.
    settings.claude_web = settings::load()?.claude_web;
    settings::save(&settings)
}

/// Shows the app's data folder (hosts, settings) in the file explorer.
#[tauri::command]
pub fn open_data_folder(app: AppHandle) -> AppResult<()> {
    let dir = crate::paths::app_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))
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

// ---- claude.ai dans l'app ----
// Async: a webview made in a synchronous command deadlocks on Windows.

/// Shows an account's claude.ai/code page at `place` in the main window.
#[tauri::command]
pub async fn claude_web_place(app: AppHandle, id: String, place: crate::claude_web::Place) -> AppResult<()> {
    crate::claude_web::place(&app, &id, place)
}

#[tauri::command]
pub async fn claude_web_hide(app: AppHandle, id: String) -> AppResult<()> {
    crate::claude_web::hide(&app, &id)
}

#[tauri::command]
pub async fn claude_web_close(app: AppHandle, id: String) -> AppResult<()> {
    crate::claude_web::close(&app, &id)
}

/// Back to claude.ai/code (`home`), or the same page again.
#[tauri::command]
pub async fn claude_web_go(app: AppHandle, id: String, home: bool) -> AppResult<()> {
    crate::claude_web::go(&app, &id, home)
}

/// The account's sign-in window (claude.ai refuses to sign in a tab).
#[tauri::command]
pub async fn claude_web_sign_in(app: AppHandle, id: String) -> AppResult<()> {
    crate::claude_web::sign_in(&app, &id)
}

/// The page in the computer's browser.
#[tauri::command]
pub async fn claude_web_in_browser(app: AppHandle, id: String) -> AppResult<()> {
    let url = crate::claude_web::url(&app, &id)?;
    if !url.starts_with("https://") {
        return Err(AppError::Validation("only web pages open in the browser".into()));
    }
    open(&app, &url)
}

#[tauri::command]
pub async fn claude_web_add(name: String, email: Option<String>) -> AppResult<(settings::Settings, String)> {
    let (settings, profile) = crate::claude_web::add(&name, email.as_deref())?;
    Ok((settings, profile.id))
}

#[tauri::command]
pub async fn claude_web_rename(id: String, name: String) -> AppResult<settings::Settings> {
    crate::claude_web::rename(&id, &name)
}

#[tauri::command]
pub async fn claude_web_set_color(id: String, color: String) -> AppResult<settings::Settings> {
    crate::claude_web::set_color(&id, &color)
}

#[tauri::command]
pub async fn claude_web_remove(app: AppHandle, id: String) -> AppResult<settings::Settings> {
    crate::claude_web::remove(&app, &id)
}

/// Opens the app's GitHub page.
#[tauri::command]
pub fn open_project_page(app: AppHandle) -> AppResult<()> {
    open(&app, "https://github.com/Leizar06001/ClaudeManager")
}

/// Tailscale's page for making an API access token.
#[tauri::command]
pub fn open_tailscale_keys(app: AppHandle) -> AppResult<()> {
    open(&app, "https://login.tailscale.com/admin/settings/keys")
}

/// Opens a page on claude.ai, such as a Remote Control server's environment.
#[tauri::command]
pub fn open_claude_url(app: AppHandle, url: String) -> AppResult<()> {
    if !url.starts_with("https://claude.ai/") {
        return Err(AppError::Validation("only claude.ai pages open from here".into()));
    }
    open(&app, &url)
}

#[tauri::command]
pub fn note_read(id: String) -> AppResult<String> {
    crate::notes::read(&id)
}

#[tauri::command]
pub fn note_write(id: String, text: String) -> AppResult<()> {
    crate::notes::write(&id, &text)
}

#[tauri::command]
pub fn note_delete(id: String) -> AppResult<()> {
    crate::notes::delete(&id)
}

/// A note saved where the user chose (the path comes from the save dialog).
#[tauri::command]
pub fn note_export(path: String, text: String) -> AppResult<()> {
    std::fs::write(path, text)?;
    Ok(())
}

// ---- Redirections de ports ----

/// The host's port forwards, and how each runs now.
#[tauri::command]
pub fn port_forwards_list(host_id: String) -> AppResult<Vec<crate::port_forward::ForwardState>> {
    Ok(crate::port_forward::states(&list()?.find(&host_id)?))
}

/// Save a forward from a port here (`None`: the same as the host's, or the
/// next free one) to `remote_host:remote_port` as the host sees it
/// (`None`: localhost). Not started.
#[tauri::command]
pub fn port_forward_add(
    host_id: String,
    remote_port: u32,
    remote_host: Option<String>,
    local_port: Option<u32>,
    auto_start: bool,
) -> AppResult<crate::port_forward::PortForward> {
    crate::port_forward::add(&list()?, &host_id, remote_port, remote_host.as_deref(), local_port, auto_start)
}

/// Stops the forward and forgets it.
#[tauri::command]
pub fn port_forward_remove(host_id: String, forward_id: String) -> AppResult<()> {
    crate::port_forward::remove(&list()?, &host_id, &forward_id)
}

/// Start the forward with the app, or not.
#[tauri::command]
pub fn port_forward_set_auto_start(
    host_id: String,
    forward_id: String,
    auto_start: bool,
) -> AppResult<crate::port_forward::PortForward> {
    crate::port_forward::set_auto_start(&list()?, &host_id, &forward_id, auto_start)
}

/// Starts the forward (ssh, as the app's terminals log in) and waits until
/// its port answers here. Why it failed shows in its state too.
#[tauri::command]
pub async fn port_forward_start(host_id: String, forward_id: String) -> AppResult<()> {
    let list = list()?;
    let host = list.find(&host_id)?;
    let user = ssh_user(&list, &host).await;
    tauri::async_runtime::spawn_blocking(move || crate::port_forward::start(&host, user.as_deref(), &forward_id))
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

#[tauri::command]
pub fn port_forward_stop(host_id: String, forward_id: String) {
    crate::port_forward::stop(&host_id, &forward_id)
}

/// Opens `http://localhost:<port>` (`https` for a secure site) in the
/// browser: a forward's end on this computer, or a WSL machine's port.
#[tauri::command]
pub fn open_local_port(app: AppHandle, port: u32, https: Option<bool>) -> AppResult<()> {
    let port = crate::port_forward::port(port)?;
    let scheme = if https == Some(true) { "https" } else { "http" };
    open(&app, &format!("{scheme}://localhost:{port}"))
}

/// Starts the forwards ticked "au démarrage", each on its own: the app
/// starts.
pub fn port_forwards_at_launch() {
    let Ok(saved) = list() else { return };
    for (host, forward_id) in crate::port_forward::at_launch(&saved) {
        tauri::async_runtime::spawn(async move {
            let Ok(hosts) = list() else { return };
            let user = ssh_user(&hosts, &host).await;
            let _ = tauri::async_runtime::spawn_blocking(move || {
                crate::port_forward::start(&host, user.as_deref(), &forward_id)
            })
            .await;
        });
    }
}

/// Before an update installs (on Windows the installer ends the app without
/// its exit cleanup): the ssh the app runs stop now. On macOS, the next version
/// gets the keychain items (see `keychain`).
#[tauri::command]
pub fn before_update() {
    crate::tunnel::close_all();
    crate::port_forward::stop_all();
    crate::terminal::close_all();
    #[cfg(target_os = "macos")]
    crate::keychain::hand_over();
}

/// The update didn't install: what `before_update` handed over goes.
#[tauri::command]
pub fn update_failed() {
    #[cfg(target_os = "macos")]
    crate::keychain::forget_handover();
}
