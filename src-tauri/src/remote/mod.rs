//! Adapted from remote-control-conductor (MIT, see THIRD_PARTY_NOTICES.md).
//!
//! Remote hosts: Linux machines running remote-control-conductor-server, whose
//! Claude accounts and sessions the app shows.
//!
//! The webview never talks to a host. Every call goes through here, so the
//! token stays in Rust and the OS credential store, and the app's CSP stays
//! IPC-only.

pub mod client;
pub mod hosts;
pub mod secrets;

use conductor_core::api::{
    ArchiveResult, ArchivedSession, CreateAccountRequest, DeleteArchiveResult, DeletedAccount,
    DirListing, HostInfo, HostSettings, LaunchResult, LoginCodeRequest, LoginStart, LogoutRequest,
    LogoutResult, NewSessionRequest,
    PairRequest, PairResponse, RcServer, RemoteAccount, RemoteSession, RenameAccountRequest,
    RenameSessionRequest, RenameSessionResult, RestoreResult, ResumeRequest, StartRcServerRequest,
    StartRcServerResult, StopResult, WindowKey,
    WindowKeysRequest, WindowScreen,
};
use conductor_core::cm;
use conductor_core::pairing::{self, display_fingerprint};
use serde::Serialize;

use self::client::{remote_error, Answer, HostClient};
use self::hosts::{HostList, RemoteHost};
use self::secrets::SecretStore;
use crate::error::{AppError, AppResult};

/// What a pairing code says, shown before pairing so the user can compare the
/// fingerprint with what `remote-control-conductor-server pair` printed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingPreview {
    pub addresses: Vec<String>,
    /// `AB:CD:…`
    pub fingerprint: String,
}

fn read_code(code: &str) -> AppResult<pairing::PairingCode> {
    pairing::decode(code).map_err(|err| AppError::Validation(err.to_string()))
}

pub fn preview(code: &str) -> AppResult<PairingPreview> {
    let code = read_code(code)?;
    Ok(PairingPreview {
        addresses: code.hosts,
        fingerprint: display_fingerprint(&code.fp),
    })
}

/// This computer's name, as the server's `clients` list shows it.
fn this_computer() -> String {
    hostname::get()
        .ok()
        .and_then(|name| name.into_string().ok())
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "claude-manager".into())
}

/// The version of the server (Claude Manager's fork) the app knows: what
/// the install script puts on a machine, and what "update" puts there.
pub const SERVER_VERSION: &str = "v0.11.0-cm.8";

/// Pairing with a host whose server listens on the host itself only:
/// through an SSH tunnel to it, logging in as `user` (ssh's default when
/// `None`) at `host`.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairOverSsh {
    pub user: Option<String>,
    pub host: String,
}

/// Pairing with the server in one of this PC's WSL distributions, run by
/// `user` (the distribution's default when `None`).
#[derive(Debug, Clone)]
pub struct PairInWsl {
    pub distro: String,
    pub user: Option<String>,
}

/// A server on this PC: in a WSL distribution, or on the computer itself.
#[derive(Debug, Clone)]
pub enum PairHere {
    Wsl(PairInWsl),
    Local,
}

/// Pair with the host a code names: trade its secret for a token over a
/// connection pinned to its certificate, keep the token in `secrets`, and
/// add (or, when already paired with that certificate, refresh) the host.
/// `replace`: the paired host this pairing is for, whatever its certificate
/// (its server was reinstalled, its token lost): it keeps its id, name and
/// settings.
pub async fn pair(
    list: &HostList,
    secrets: &dyn SecretStore,
    code: &str,
    label: Option<String>,
    over_ssh: Option<PairOverSsh>,
    here: Option<PairHere>,
    replace: Option<&str>,
) -> AppResult<RemoteHost> {
    let code = read_code(code)?;
    let in_wsl = match &here {
        Some(PairHere::Wsl(wsl)) => Some(wsl.clone()),
        _ => None,
    };
    let local = matches!(here, Some(PairHere::Local));
    if let Some(over) = &over_ssh {
        if !crate::ssh::ssh_host_ok(over.host.trim()) {
            return Err(AppError::Validation(format!("{:?} isn't a host name or an IP address", over.host)));
        }
        if over.user.as_deref().is_some_and(|user| !ssh_user_ok(user)) {
            return Err(AppError::Validation("that isn't a Linux user name".into()));
        }
    }
    // WSL: the distribution may have just started; wait for its server.
    if let Some(wsl) = &in_wsl {
        let (distro, port) = (wsl.distro.clone(), crate::tunnel::remote_port(&code.hosts));
        tauri::async_runtime::spawn_blocking(move || crate::wsl::wake(&distro, port))
            .await
            .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))??;
    }
    let existing = match replace {
        Some(id) => Some(list.find(id)?),
        None => list.load()?.into_iter().find(|host| host.fingerprint == code.fp),
    };
    let candidate = RemoteHost {
        id: existing
            .as_ref()
            .map(|host| host.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        label: "the server".into(),
        hostname: String::new(),
        // WSL, this computer: on this PC, through localhost.
        addresses: match &here {
            Some(_) => vec![format!("127.0.0.1:{}", crate::tunnel::remote_port(&code.hosts))],
            None => code.hosts.clone(),
        },
        fingerprint: code.fp.clone(),
        client_id: String::new(),
        paired_at: chrono::Utc::now().to_rfc3339(),
        last_good_address: None,
        // Pairing again keeps how its profiles look, and its ssh user.
        profiles: existing
            .as_ref()
            .map(|host| host.profiles.clone())
            .unwrap_or_default(),
        ssh_user: match (&over_ssh, &in_wsl) {
            (Some(over), _) => over.user.clone(),
            (_, Some(wsl)) => wsl.user.clone(),
            _ if local => crate::local::user(),
            _ => existing.as_ref().and_then(|host| host.ssh_user.clone()),
        },
        ssh_key: existing.as_ref().and_then(|host| host.ssh_key.clone()),
        ssh_via: existing.as_ref().map(|host| host.ssh_via).unwrap_or_default(),
        ssh_host: match &over_ssh {
            Some(over) => Some(over.host.trim().to_owned()),
            None => existing.as_ref().and_then(|host| host.ssh_host.clone()),
        },
        tunnel_port: match (&over_ssh, &here) {
            (Some(_), _) => Some(crate::tunnel::remote_port(&code.hosts)),
            (_, Some(_)) => None,
            _ => existing.as_ref().and_then(|host| host.tunnel_port),
        },
        wsl_distro: match (&in_wsl, &here) {
            (Some(wsl), _) => Some(wsl.distro.clone()),
            (None, Some(_)) => None,
            _ => existing.as_ref().and_then(|host| host.wsl_distro.clone()),
        },
        local: match &here {
            Some(_) => local,
            None => existing.as_ref().is_some_and(|host| host.local),
        },
        // Pairing again keeps its icon too, and its port forwards.
        icon: existing.as_ref().and_then(|host| host.icon.clone()),
        port_forwards: existing
            .as_ref()
            .map(|host| host.port_forwards.clone())
            .unwrap_or_default(),
    };
    // A tunnel opened for an earlier pairing goes to an old address.
    crate::tunnel::close(&candidate.id);
    let Answer {
        value: paired,
        address,
    } = HostClient::new(through_tunnel(candidate.clone()).await?, None)?
        .post::<_, PairResponse>(
            "/v1/pair",
            &PairRequest {
                secret: code.secret,
                client_name: this_computer(),
            },
        )
        .await?;

    let label = label
        .map(|label| label.trim().to_owned())
        .filter(|label| !label.is_empty())
        .or_else(|| existing.as_ref().map(|host| host.label.clone()))
        .unwrap_or_else(|| paired.info.hostname.clone());
    let host = RemoteHost {
        label,
        hostname: paired.info.hostname,
        client_id: paired.client_id,
        last_good_address: Some(address),
        ..candidate
    };
    if let Err(error) = secrets.set(&host.id, &paired.token) {
        // Without the token this pairing is useless; don't leave the server
        // holding a client that can never come back.
        if let Ok(client) = HostClient::new(through_tunnel(host.clone()).await?, Some(paired.token)) {
            let _ = client.delete("/v1/clients/self").await;
        }
        return Err(error);
    }
    if existing.is_some() {
        list.update(&host.id, |saved| *saved = host.clone())?;
    } else {
        list.add(host.clone())?;
    }
    Ok(host)
}

/// Forget a host: tell it this client is gone (best effort: it may be off),
/// then drop the token and the entry.
pub async fn remove(list: &HostList, secrets: &dyn SecretStore, host_id: &str) -> AppResult<()> {
    if let Ok((_, client)) = connect(list, secrets, host_id).await {
        let _ = client.delete("/v1/clients/self").await;
    }
    crate::tunnel::close(host_id);
    crate::port_forward::stop_host(host_id);
    secrets.delete(host_id)?;
    list.remove(host_id)?;
    Ok(())
}

/// Set (or clear) the address ssh uses for the host.
pub fn set_ssh_host(list: &HostList, host_id: &str, ssh_host: Option<&str>) -> AppResult<RemoteHost> {
    let ssh_host = ssh_host.map(str::trim).filter(|name| !name.is_empty());
    if let Some(name) = ssh_host {
        if !crate::ssh::ssh_host_ok(name) {
            return Err(AppError::Validation(format!("{name:?} isn't a host name or an IP address")));
        }
    }
    crate::tunnel::close(host_id);
    list.update(host_id, |host| host.ssh_host = ssh_host.map(str::to_owned))
}

/// Go through an SSH tunnel to the server's port on the host, or not.
pub fn set_tunnel(list: &HostList, host_id: &str, port: Option<u16>) -> AppResult<RemoteHost> {
    if port == Some(0) {
        return Err(AppError::Validation("port 0".into()));
    }
    crate::tunnel::close(host_id);
    list.update(host_id, |host| host.tunnel_port = port)
}

pub fn rename(list: &HostList, host_id: &str, label: &str) -> AppResult<RemoteHost> {
    let label = label.trim();
    if label.is_empty() || label.chars().count() > 64 {
        return Err(AppError::Validation(
            "a host's name must be 1–64 characters".into(),
        ));
    }
    list.update(host_id, |host| host.label = label.to_owned())
}

/// Give a host its icon. The app owns the list of names: only their shape is
/// checked here (`server`, `hard-drive`…).
pub fn set_icon(list: &HostList, host_id: &str, icon: &str) -> AppResult<RemoteHost> {
    let name = !icon.is_empty()
        && icon.len() <= 32
        && icon.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !name {
        return Err(AppError::Validation(format!("{icon:?} isn't an icon name")));
    }
    list.update(host_id, |host| host.icon = Some(icon.to_owned()))
}

/// Set (or, with `None` or blank, clear) the user "Open in SSH" logs in as.
pub fn set_ssh_user(list: &HostList, host_id: &str, user: Option<&str>) -> AppResult<RemoteHost> {
    let user = user.map(str::trim).filter(|user| !user.is_empty());
    if let Some(user) = user {
        if !ssh_user_ok(user) {
            return Err(AppError::Validation(format!(
                "{user:?} isn't a Linux user name (letters, digits, . _ -)"
            )));
        }
    }
    list.update(host_id, |host| host.ssh_user = user.map(str::to_owned))
}

/// The user whose home `home` is: its last folder (`/home/alex` → `alex`,
/// `/root` → `root`), when that is a plain user name.
pub fn user_from_home(home: &str) -> Option<String> {
    let name = home.trim_end_matches('/').rsplit('/').next()?;
    ssh_user_ok(name).then(|| name.to_owned())
}

/// A Linux user name: also what keeps it safe to write on a command line.
pub fn ssh_user_ok(user: &str) -> bool {
    !user.is_empty()
        && user.len() <= 32
        && !user.starts_with(['-', '.'])
        && user
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

async fn connect(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
) -> AppResult<(RemoteHost, HostClient)> {
    let host = list.find(host_id)?;
    let token = secrets.get(host_id)?.ok_or_else(|| {
        remote_error(
            "unauthorized",
            format!(
                "The token for {} is missing from the credential store. Pair it again.",
                host.label
            ),
        )
    })?;
    let client = HostClient::new(through_tunnel(host.clone()).await?, Some(token))?;
    Ok((host, client))
}

/// The host as the client reaches it: through its SSH tunnel, if it has
/// one, opened if need be (which may wait on ssh).
async fn through_tunnel(mut host: RemoteHost) -> AppResult<RemoteHost> {
    // WSL: the distribution has to run for its server to answer; starting
    // it is the user's call.
    if let Some(distro) = host.wsl_distro.clone() {
        let port = crate::tunnel::remote_port(&host.addresses);
        tauri::async_runtime::spawn_blocking(move || crate::wsl::reach(&distro, port))
            .await
            .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))??;
    }
    if let Some(port) = host.tunnel_port {
        let for_ssh = host.clone();
        let address = tauri::async_runtime::spawn_blocking(move || crate::tunnel::address(&for_ssh, port))
            .await
            .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))??;
        host.addresses = vec![address];
        host.last_good_address = None;
    }
    Ok(host)
}

/// Note which address answered, so it's tried first next time. Through a
/// tunnel, the address is the tunnel's, of no use next time.
fn remember(list: &HostList, host: &RemoteHost, address: &str) {
    if host.tunnel_port.is_none() && host.last_good_address.as_deref() != Some(address) {
        let _ = list.update(&host.id, |saved| {
            saved.last_good_address = Some(address.to_owned())
        });
    }
}

async fn get<T: serde::de::DeserializeOwned>(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    path: &str,
    query: &[(&str, &str)],
) -> AppResult<T> {
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client.get(path, query).await?;
    remember(list, &host, &answer.address);
    Ok(answer.value)
}

async fn post<B: Serialize, T: serde::de::DeserializeOwned>(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    path: &str,
    body: &B,
) -> AppResult<T> {
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client.post(path, body).await?;
    remember(list, &host, &answer.address);
    Ok(answer.value)
}

async fn put<B: Serialize, T: serde::de::DeserializeOwned>(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    path: &str,
    body: &B,
) -> AppResult<T> {
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client.put(path, body).await?;
    remember(list, &host, &answer.address);
    Ok(answer.value)
}

/// Change a server's own settings; it answers with them as saved.
pub async fn set_settings(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    settings: &HostSettings,
) -> AppResult<HostSettings> {
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client.put("/v1/settings", settings).await?;
    remember(list, &host, &answer.address);
    Ok(answer.value)
}

pub async fn info(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
) -> AppResult<HostInfo> {
    get(list, secrets, host_id, "/v1/info", &[]).await
}

pub async fn accounts(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
) -> AppResult<Vec<RemoteAccount>> {
    get(list, secrets, host_id, "/v1/accounts", &[]).await
}

/// Account names are folder names the server validated; anything else is
/// refused here rather than escaped into a URL.
fn account_segment(account: &str) -> AppResult<&str> {
    let plain = !account.is_empty()
        && account.len() <= 64
        && account
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
        && !account.starts_with('.');
    plain
        .then_some(account)
        .ok_or_else(|| AppError::Validation(format!("{account:?} isn't an account name")))
}

pub async fn sessions(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
) -> AppResult<Vec<RemoteSession>> {
    let path = format!("/v1/accounts/{}/sessions", account_segment(account)?);
    get(list, secrets, host_id, &path, &[]).await
}

/// The subfolders of `path` on the host (its home when `None`).
pub async fn dirs(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    path: Option<&str>,
) -> AppResult<DirListing> {
    let query: Vec<(&str, &str)> = path.map(|path| ("path", path)).into_iter().collect();
    get(list, secrets, host_id, "/v1/fs/dirs", &query).await
}

/// Start a session for `account` in `request.cwd`, in the host's tmux.
pub async fn new_session(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    request: &NewSessionRequest,
) -> AppResult<LaunchResult> {
    let path = format!("/v1/accounts/{}/sessions", account_segment(account)?);
    post(list, secrets, host_id, &path, request).await
}

/// `/v1/accounts/<account>/sessions/<session_id>/<action>`, once both are
/// checked to be plain.
fn session_path(account: &str, session_id: &str, action: &str) -> AppResult<String> {
    Ok(format!(
        "/v1/accounts/{}/sessions/{}/{action}",
        account_segment(account)?,
        uuid_segment(session_id)?
    ))
}

/// `id`, once checked to be plain hex and dashes, as session ids are.
fn uuid_segment(id: &str) -> AppResult<&str> {
    let plain =
        !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    if plain {
        Ok(id)
    } else {
        Err(AppError::Validation(format!("{id:?} isn't a session id")))
    }
}

/// Resume a session in the host's tmux, or find the window it's running in.
pub async fn resume(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
    trust_folder: bool,
) -> AppResult<LaunchResult> {
    let path = session_path(account, session_id, "resume")?;
    post(
        list,
        secrets,
        host_id,
        &path,
        &ResumeRequest { trust_folder },
    )
    .await
}

/// End a running session on the host.
pub async fn stop(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
) -> AppResult<StopResult> {
    let path = session_path(account, session_id, "stop")?;
    post(list, secrets, host_id, &path, &serde_json::json!({})).await
}

/// The account's Remote Control servers (`claude remote-control` in a
/// folder), wherever they were started.
pub async fn rc_servers(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
) -> AppResult<Vec<RcServer>> {
    let path = format!("/v1/accounts/{}/rc-servers", account_segment(account)?);
    get(list, secrets, host_id, &path, &[]).await
}

/// Start a Remote Control server in a folder, or find the one running there.
pub async fn start_rc_server(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    request: &StartRcServerRequest,
) -> AppResult<StartRcServerResult> {
    let path = format!("/v1/accounts/{}/rc-servers", account_segment(account)?);
    post(list, secrets, host_id, &path, request).await
}

/// Stop a Remote Control server the host started.
pub async fn stop_rc_server(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    pid: i32,
) -> AppResult<StopResult> {
    let path = format!(
        "/v1/accounts/{}/rc-servers/{pid}/stop",
        account_segment(account)?
    );
    post(list, secrets, host_id, &path, &serde_json::json!({})).await
}

/// Give a session on the host a name, which its transcript, the registry and
/// Remote Control all take.
/// What moving a session to another account of the host would do.
pub async fn transfer_plan(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
    to: &str,
) -> AppResult<serde_json::Value> {
    let path = session_path(account, session_id, "transfer")?;
    get(list, secrets, host_id, &path, &[("to", account_segment(to)?)]).await
}

/// Move a session to another account of the host, the plan's questions answered.
pub async fn transfer(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
    request: &serde_json::Value,
) -> AppResult<serde_json::Value> {
    let path = session_path(account, session_id, "transfer")?;
    post(list, secrets, host_id, &path, request).await
}

pub async fn rename_session(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
    name: &str,
) -> AppResult<RenameSessionResult> {
    let path = session_path(account, session_id, "rename")?;
    post(
        list,
        secrets,
        host_id,
        &path,
        &RenameSessionRequest {
            name: name.to_owned(),
        },
    )
    .await
}

/// Stop a session and resume it on the host's current `claude`.
pub async fn restart(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
    trust_folder: bool,
) -> AppResult<LaunchResult> {
    let path = session_path(account, session_id, "restart")?;
    post(
        list,
        secrets,
        host_id,
        &path,
        &ResumeRequest { trust_folder },
    )
    .await
}

/// Archive a session on the host: its transcript moves aside.
pub async fn archive(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
) -> AppResult<ArchiveResult> {
    let path = session_path(account, session_id, "archive")?;
    post(list, secrets, host_id, &path, &serde_json::json!({})).await
}

/// An account's archived sessions on the host.
pub async fn archived(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
) -> AppResult<Vec<ArchivedSession>> {
    let path = format!("/v1/accounts/{}/archived", account_segment(account)?);
    get(list, secrets, host_id, &path, &[]).await
}

/// Put an archived session back on the host.
pub async fn restore(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
    archive: &str,
) -> AppResult<RestoreResult> {
    let plain_archive = archive.ends_with("-archived")
        && archive
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'-' || b.is_ascii_lowercase());
    if !plain_archive {
        return Err(AppError::Validation(format!(
            "{archive:?} isn't an archive"
        )));
    }
    // Checks the account and session id.
    session_path(account, session_id, "archive")?;
    let path = format!(
        "/v1/accounts/{}/archived/{session_id}/{archive}/restore",
        account_segment(account)?
    );
    post(list, secrets, host_id, &path, &serde_json::json!({})).await
}

/// `/v1/accounts/<account>/archived/<session_id>/<archive>`, once all three
/// are checked to be plain.
fn archive_path(account: &str, session_id: &str, archive: &str) -> AppResult<String> {
    let plain_archive = archive.ends_with("-archived")
        && archive
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'-' || b.is_ascii_lowercase());
    if !plain_archive {
        return Err(AppError::Validation(format!(
            "{archive:?} isn't an archive"
        )));
    }
    Ok(format!(
        "/v1/accounts/{}/archived/{}/{archive}",
        account_segment(account)?,
        uuid_segment(session_id)?
    ))
}

/// Delete an archived session on the host for good. Returns what it freed.
pub async fn delete_archive(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    session_id: &str,
    archive: &str,
) -> AppResult<DeleteArchiveResult> {
    let path = archive_path(account, session_id, archive)?;
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client.delete_for(&path).await?;
    remember(list, &host, &answer.address);
    Ok(answer.value)
}

/// Make an account on the host.
pub async fn create_account(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    name: &str,
) -> AppResult<RemoteAccount> {
    let name = name.trim();
    post(
        list,
        secrets,
        host_id,
        "/v1/accounts",
        &CreateAccountRequest {
            name: name.to_owned(),
        },
    )
    .await
}

/// Move an account to the host's trash.
pub async fn delete_account(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
) -> AppResult<DeletedAccount> {
    let path = format!("/v1/accounts/{}", account_segment(account)?);
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client.delete_for(&path).await?;
    remember(list, &host, &answer.address);
    // The profile goes with it.
    list.update(host_id, |host| {
        host.profiles.remove(account);
    })?;
    Ok(answer.value)
}

/// Rename an account on the host, stopping its running sessions first when
/// `stop_running`, and carry its profile's look over to the new name.
pub async fn rename_account(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    new_name: &str,
    stop_running: bool,
) -> AppResult<RemoteAccount> {
    let path = format!("/v1/accounts/{}/rename", account_segment(account)?);
    let renamed: RemoteAccount = post(
        list,
        secrets,
        host_id,
        &path,
        &RenameAccountRequest {
            new_name: new_name.to_owned(),
            stop_running,
        },
    )
    .await?;
    if renamed.name != account {
        list.update(host_id, |host| {
            if let Some(look) = host.profiles.remove(account) {
                host.profiles.insert(renamed.name.clone(), look);
            }
        })?;
    }
    Ok(renamed)
}

/// Give a remote profile its color.
pub fn set_profile_color(
    list: &HostList,
    host_id: &str,
    account: &str,
    color: &str,
) -> AppResult<RemoteHost> {
    account_segment(account)?;
    let hex = color.len() == 7
        && color.starts_with('#')
        && color[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if !hex {
        return Err(AppError::Validation(format!(
            "{color:?} isn't a #rrggbb color"
        )));
    }
    list.update(host_id, |host| {
        host.profiles.insert(
            account.to_owned(),
            hosts::RemoteProfileLook {
                color: color.to_ascii_lowercase(),
            },
        );
    })
}

/// Sign a remote account out, stopping its running sessions first when
/// `stop_running`. With `resume_after_sign_in`, the host resumes them once
/// the profile is signed in again, as whichever account: switching account.
pub async fn logout(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    stop_running: bool,
    resume_after_sign_in: bool,
) -> AppResult<LogoutResult> {
    let path = format!("/v1/accounts/{}/logout", account_segment(account)?);
    post(
        list,
        secrets,
        host_id,
        &path,
        &LogoutRequest {
            stop_running,
            resume_after_sign_in,
        },
    )
    .await
}

/// Where the sign-in page may be. The server checks too; this side checks
/// again before opening anything in the browser.
const SIGN_IN_HOSTS: &[&str] = &[
    "claude.com",
    "claude.ai",
    "platform.claude.com",
    "console.anthropic.com",
];

pub fn sign_in_url_allowed(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    !host.contains('@') && !host.contains(':') && SIGN_IN_HOSTS.contains(&host)
}

/// Start signing an account in on the host. The caller opens its sign-in
/// page, already checked against [`SIGN_IN_HOSTS`].
pub async fn start_login(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
) -> AppResult<LoginStart> {
    let path = format!("/v1/accounts/{}/login", account_segment(account)?);
    let started: LoginStart = post(list, secrets, host_id, &path, &serde_json::json!({})).await?;
    if !sign_in_url_allowed(&started.url) {
        return Err(remote_error(
            "login_failed",
            "The host offered a sign-in link to an unexpected site, so it wasn't opened.",
        ));
    }
    Ok(started)
}

/// How long handing over a sign-in code may take: the host gives claude up to
/// 30s to finish signing in, then up to 15s to confirm it, so the usual 30s
/// would give up while it's still answering.
const SUBMIT_LOGIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Hand the code from the sign-in page to the host.
pub async fn submit_login(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    login_id: &str,
    code: &str,
) -> AppResult<RemoteAccount> {
    let path = format!("/v1/logins/{}/code", login_segment(login_id)?);
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client
        .patient(SUBMIT_LOGIN_TIMEOUT)
        .post(
            &path,
            &LoginCodeRequest {
                code: code.trim().to_owned(),
            },
        )
        .await?;
    remember(list, &host, &answer.address);
    Ok(answer.value)
}

pub async fn cancel_login(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    login_id: &str,
) -> AppResult<()> {
    let path = format!("/v1/logins/{}", login_segment(login_id)?);
    let (_, client) = connect(list, secrets, host_id).await?;
    client.delete(&path).await.map(|_| ())
}

/// What a window the host opened shows now.
pub async fn window_screen(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    window_id: &str,
) -> AppResult<WindowScreen> {
    let path = format!(
        "/v1/accounts/{}/windows/{}/screen",
        account_segment(account)?,
        window_segment(window_id)?
    );
    get(list, secrets, host_id, &path, &[]).await
}

/// A window the host opened, with its colors and `history` lines of
/// scrollback. Only on Claude Manager's server (`-cm.2` and later): an older
/// one answers `not_found`.
pub async fn window_screen_colored(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    window_id: &str,
    history: u32,
) -> AppResult<cm::Screen> {
    let path = format!(
        "/v1/cm/accounts/{}/windows/{}/screen",
        account_segment(account)?,
        window_segment(window_id)?
    );
    let history = history.min(cm::MAX_HISTORY).to_string();
    get(list, secrets, host_id, &path, &[("history", history.as_str())]).await
}

/// How the host is really set up, as its server sees it.
pub async fn security(list: &HostList, secrets: &dyn SecretStore, host_id: &str) -> AppResult<cm::Security> {
    get(list, secrets, host_id, "/v1/cm/security", &[]).await
}

// ---- Sans ssh : ce que le serveur dit lui-même (fork 0.11.0-cm.4) ----

/// The server doesn't have the route: it's older than the fork version
/// that added it (the app then does it over ssh, as before).
pub fn missing_route(err: &AppError) -> bool {
    matches!(err, AppError::Remote { code, message } if code == "not_found" && message.to_ascii_lowercase().contains("no such route"))
}

/// Tokens used over the last `days`, per account (what usage.py says).
pub async fn usage(list: &HostList, secrets: &dyn SecretStore, host_id: &str, days: u32) -> AppResult<crate::usage::UsageReport> {
    let (host, client) = connect(list, secrets, host_id).await?;
    // Reading months of transcripts can take a while.
    let client = client.patient(std::time::Duration::from_secs(120));
    let days = days.clamp(1, 90).to_string();
    let answer = client.get("/v1/cm/usage", &[("days", days.as_str())]).await?;
    remember(list, &host, &answer.address);
    Ok(answer.value)
}

/// Each account's plan limits (what limits.py says).
pub async fn limits(list: &HostList, secrets: &dyn SecretStore, host_id: &str) -> AppResult<serde_json::Value> {
    get(list, secrets, host_id, "/v1/cm/limits", &[]).await
}

/// Disk, memory and load.
pub async fn health(list: &HostList, secrets: &dyn SecretStore, host_id: &str) -> AppResult<crate::usage::Health> {
    get(list, secrets, host_id, "/v1/cm/health", &[]).await
}

/// What Claude does in each session: the hooks' states, and Claude Code's
/// own view per account (`claude agents`).
pub async fn activity(list: &HostList, secrets: &dyn SecretStore, host_id: &str) -> AppResult<serde_json::Value> {
    get(list, secrets, host_id, "/v1/cm/activity", &[]).await
}

/// Each account's model, efforts and activity hooks.
pub async fn claude_settings(list: &HostList, secrets: &dyn SecretStore, host_id: &str) -> AppResult<serde_json::Value> {
    get(list, secrets, host_id, "/v1/cm/claude-settings", &[]).await
}

/// Change the model and efforts (`change` as claude_settings_set takes them).
pub async fn set_claude_settings(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    change: &serde_json::Value,
) -> AppResult<serde_json::Value> {
    put(list, secrets, host_id, "/v1/cm/claude-settings", change).await
}

/// The computers paired with the host.
pub async fn clients(list: &HostList, secrets: &dyn SecretStore, host_id: &str) -> AppResult<Vec<cm::PairedClient>> {
    get(list, secrets, host_id, "/v1/cm/clients", &[]).await
}

/// Unpair another computer from the host.
pub async fn revoke_client(list: &HostList, secrets: &dyn SecretStore, host_id: &str, client_id: &str) -> AppResult<()> {
    let id_ok = !client_id.is_empty()
        && client_id.len() <= 64
        && client_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !id_ok {
        return Err(AppError::Validation(format!("{client_id:?} isn't a client id")));
    }
    let (host, client) = connect(list, secrets, host_id).await?;
    let answer = client.delete(&format!("/v1/cm/clients/{client_id}")).await?;
    remember(list, &host, &answer.address);
    Ok(())
}

/// A one-time code to pair another computer with the host.
pub async fn pairing_code(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    label: Option<String>,
) -> AppResult<cm::PairingCode> {
    post(list, secrets, host_id, "/v1/cm/pairing", &cm::PairingRequest { label }).await
}

/// Type into a window the host opened; answers with what it shows after.
pub async fn window_keys(
    list: &HostList,
    secrets: &dyn SecretStore,
    host_id: &str,
    account: &str,
    window_id: &str,
    keys: Vec<WindowKey>,
) -> AppResult<WindowScreen> {
    let path = format!(
        "/v1/accounts/{}/windows/{}/keys",
        account_segment(account)?,
        window_segment(window_id)?
    );
    post(list, secrets, host_id, &path, &WindowKeysRequest { keys }).await
}

/// The `ssh` arguments that attach to a host's tmux window, for a terminal
/// window on this computer. Built here from checked parts rather than
/// taken from the host: `attach` has to be exactly the server's
/// `tmux [-L <socket>] attach -t <session> \; select-window -t @<n>`, and
/// the host name a plain name, so nothing the host says can add to what
/// runs here.
pub fn terminal_attach_args(host: &RemoteHost, attach: &str) -> AppResult<Vec<String>> {
    let hostname_ok = !host.hostname.is_empty()
        && host.hostname.len() <= 253
        && !host.hostname.starts_with(['-', '.'])
        && host
            .hostname
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.');
    let user_ok = host.ssh_user.as_deref().is_none_or(ssh_user_ok);
    let view = attach_view(attach, &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let Some(view) = view.filter(|_| hostname_ok && user_ok) else {
        return Err(AppError::Validation(
            "That isn't a tmux window to open in a terminal.".into(),
        ));
    };
    let view = format!("{HOME_BIN}{view}");
    // ssh joins the words after the host and hands them to the remote shell,
    // which reads `\;` as tmux's `;`.
    let target = match &host.ssh_user {
        Some(user) => format!("{user}@{}", host.hostname),
        None => host.hostname.clone(),
    };
    Ok(vec!["-t".into(), "--".into(), target, view])
}

/// The command a terminal runs for the server's `attach`, checked as
/// [`terminal_attach_args`] does: the window, in a view of its own.
pub fn terminal_view(host: &RemoteHost, attach: &str) -> AppResult<String> {
    let mut args = terminal_attach_args(host, attach)?;
    Ok(args.pop().unwrap_or_default())
}

/// The same for the app's own terminals: tmux takes the mouse, in this view
/// only. The wheel then goes through the window's history; without it the
/// terminal has arrow keys to send, which Claude Code reads as "the previous
/// prompt". Not in a console of its own: it would lose its text selection.
pub fn app_terminal_view(host: &RemoteHost, attach: &str) -> AppResult<String> {
    Ok(format!("{} \\; set-option mouse on", terminal_view(host, attach)?))
}

/// What a session of the app's views is called: the server's own, then this.
const VIEW: &str = "-cmv";

/// Before a view: tmux from ~/.local/bin first, as the server's service
/// has it. Without sudo, the install script puts tmux there, and a command
/// run over ssh doesn't always have that folder in its PATH (Debian's
/// .bashrc stops early when nobody types).
const HOME_BIN: &str = "PATH=\"$HOME/.local/bin:$PATH\" ";

/// Pure: for exactly the server's `tmux [-L <socket>] attach -t <session> \;
/// select-window -t @<n>`, the command that shows that window in a terminal
/// of its own. Two clients of one tmux session share its current window: two
/// tabs on two windows would both show the one picked last. So each terminal
/// gets a session of its own holding that window only (linked: still the
/// server's too), gone when the terminal closes, and gone when the window
/// closes (its Claude session stopped or restarted): the terminal ends
/// rather than show another window, as a session grouped with the server's
/// did. `sleep 3` holds the session's first window until the session's
/// window comes; when that one is already gone (tmux then skips the rest),
/// it ends the view on its own, rather than leave it blank. `-u`: the terminal
/// takes UTF-8, whatever the locale says (an app opened from the Finder has
/// none, and tmux then puts `_` for every other character). `suffix`
/// (plain) tells the views apart.
fn attach_view(attach: &str, suffix: &str) -> Option<String> {
    fn plain(word: &str) -> bool {
        !word.is_empty()
            && word.len() <= 64
            && word
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    }
    let words: Vec<&str> = attach.split(' ').collect();
    let (tmux, rest) = match words.as_slice() {
        ["tmux", "-L", socket, rest @ ..] if plain(socket) => (format!("tmux -u -L {socket}"), rest),
        ["tmux", rest @ ..] => ("tmux -u".to_owned(), rest),
        _ => return None,
    };
    let ["attach", "-t", session, "\\;", "select-window", "-t", window] = rest else {
        return None;
    };
    let window_ok = window.len() > 1 && window.starts_with('@') && window[1..].bytes().all(|b| b.is_ascii_digit());
    if !plain(session) || !window_ok || !plain(suffix) {
        return None;
    }
    // The server may name one of the views (they share its windows): back
    // to its own session.
    let session = session.rsplit_once(VIEW).map_or(*session, |(base, _)| base);
    let view = format!("{session}{VIEW}{suffix}");
    Some(format!(
        "{tmux} new-session -s {view} -n cmv-wait sleep\\ 3 \\; link-window -s {window} -t {view} \\; kill-window -t {view}:cmv-wait \\; set-option destroy-unattached on"
    ))
}

/// A tmux window id: `@` and digits.
fn window_segment(window_id: &str) -> AppResult<&str> {
    let plain = window_id.len() > 1
        && window_id.len() <= 10
        && window_id.starts_with('@')
        && window_id[1..].bytes().all(|b| b.is_ascii_digit());
    plain
        .then_some(window_id)
        .ok_or_else(|| AppError::Validation(format!("{window_id:?} isn't a tmux window")))
}

fn login_segment(login_id: &str) -> AppResult<&str> {
    let plain = !login_id.is_empty()
        && login_id.len() <= 64
        && login_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    plain
        .then_some(login_id)
        .ok_or_else(|| AppError::Validation("that isn't a sign-in id".into()))
}


#[cfg(test)]
mod tests {
    #[test]
    fn each_terminal_gets_its_own_view_of_the_window() {
        assert_eq!(
            super::attach_view("tmux -L aip attach -t conductor \\; select-window -t @12", "ab12cd34").as_deref(),
            Some("tmux -u -L aip new-session -s conductor-cmvab12cd34 -n cmv-wait sleep\\ 3 \\; link-window -s @12 -t conductor-cmvab12cd34 \\; kill-window -t conductor-cmvab12cd34:cmv-wait \\; set-option destroy-unattached on")
        );
        assert_eq!(
            super::attach_view("tmux attach -t c \\; select-window -t @1", "x").as_deref(),
            Some("tmux -u new-session -s c-cmvx -n cmv-wait sleep\\ 3 \\; link-window -s @1 -t c-cmvx \\; kill-window -t c-cmvx:cmv-wait \\; set-option destroy-unattached on")
        );
    }

    #[test]
    fn a_view_leads_back_to_the_server_session() {
        assert_eq!(
            super::attach_view("tmux attach -t conductor-cmv1234 \\; select-window -t @7", "y").as_deref(),
            Some("tmux -u new-session -s conductor-cmvy -n cmv-wait sleep\\ 3 \\; link-window -s @7 -t conductor-cmvy \\; kill-window -t conductor-cmvy:cmv-wait \\; set-option destroy-unattached on")
        );
    }

    /// The view finds a tmux in ~/.local/bin even when PATH doesn't have it:
    /// run by a real shell, with a tmux there that says what it was given.
    #[cfg(unix)]
    #[test]
    fn a_view_runs_the_tmux_of_the_home_first() {
        let host = super::RemoteHost {
            id: "h".into(),
            label: "vm".into(),
            hostname: "vm".into(),
            addresses: vec!["vm:7443".into()],
            fingerprint: "ab".repeat(32),
            client_id: "c".into(),
            paired_at: "2026-12-22T00:00:00Z".into(),
            last_good_address: None,
            profiles: Default::default(),
            ssh_user: None,
            ssh_key: None,
            ssh_via: Default::default(),
            ssh_host: None,
            tunnel_port: None,
            wsl_distro: None,
            local: false,
            icon: None,
            port_forwards: Vec::new(),
        };
        let view = super::terminal_view(&host, "tmux -L aip attach -t ai \\; select-window -t @3").unwrap();
        assert!(view.starts_with("PATH=\"$HOME/.local/bin:$PATH\" tmux -u -L aip new-session -s ai-cmv"), "{view}");

        let in_app = super::app_terminal_view(&host, "tmux -L aip attach -t ai \\; select-window -t @3").unwrap();
        assert!(in_app.ends_with(" \\; set-option destroy-unattached on \\; set-option mouse on"), "{in_app}");
        assert!(!view.contains("mouse"), "{view}");

        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("tmux"), "#!/bin/sh\nprintf '%s|' \"$@\"\n").unwrap();
        std::fs::set_permissions(bin.join("tmux"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let output = std::process::Command::new("/bin/sh")
            .args(["-c", &view])
            .env("HOME", home.path())
            .env("PATH", "/usr/bin:/bin")
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&output.stdout);
        assert!(said.starts_with("-u|-L|aip|new-session|-s|ai-cmv"), "{said}");
        assert!(said.contains("|;|link-window|-s|@3|"), "tmux's own `;`: {said}");
    }

    #[test]
    fn takes_only_the_server_attach() {
        for bad in [
            "tmux attach -t c \\; kill-server",
            "tmux attach -t c;rm \\; select-window -t @1",
            "tmux -L a;b attach -t c \\; select-window -t @1",
            "tmux attach -t c \\; select-window -t @x",
            "sh -c x",
        ] {
            assert_eq!(super::attach_view(bad, "x"), None, "{bad}");
        }
        assert_eq!(super::attach_view("tmux attach -t c \\; select-window -t @1", "a;b"), None);
    }

    /// Against this PC's paired WSL machines, as the app asks them (`--ignored`).
    #[test]
    #[ignore]
    fn real_wsl_machines_list_their_sessions() {
        let list = super::hosts::HostList::default_list().unwrap();
        // The OS store, not the test's empty one.
        let os = super::secrets::OsStore::default();
        let store: &dyn super::secrets::SecretStore = &os;
        tauri::async_runtime::block_on(async {
            for host in list.load().unwrap().into_iter().filter(|host| host.wsl_distro.is_some()) {
                println!("WSL host {}", host.label);
                match super::accounts(&list, store, &host.id).await {
                    Err(err) => println!("  accounts: ERROR {err:?}"),
                    Ok(accounts) => {
                        for account in accounts {
                            match super::sessions(&list, store, &host.id, &account.name).await {
                                Err(err) => println!("  {}: ERROR {err:?}", account.name),
                                Ok(sessions) => println!(
                                    "  {}: {} sessions, {} running, {} with Remote Control",
                                    account.name,
                                    sessions.len(),
                                    sessions.iter().filter(|session| session.running).count(),
                                    sessions.iter().filter(|session| session.remote_control).count()
                                ),
                            }
                        }
                    }
                }
            }
        });
    }

    #[test]
    fn installs_the_server_version_the_app_knows() {
        let script = include_str!("../../../scripts/install-linux.sh");
        assert!(script.contains(&format!("server_version:-{}}}", super::SERVER_VERSION)));
    }
}
