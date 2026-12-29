//! SSH from this computer to the hosts, through the system's OpenSSH: which
//! keys there are, making one, putting one on a host (asking its password
//! once, in a console), checking that it gets in without a password, and
//! opening a console attached to a tmux window.
//!
//! Every word written on a command line here is checked first (user names,
//! host names, key files, public keys), so nothing a host says can add to
//! what runs on this computer.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::remote::hosts::{RemoteHost, SshVia};
use crate::settings::Settings;

/// A key pair in `~/.ssh`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    /// The private key, what `ssh -i` takes.
    pub path: String,
    /// `ssh-ed25519`, `ssh-rsa`, …
    pub kind: String,
    pub comment: String,
}

/// Whether ssh gets into a host without asking anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "status", content = "detail")]
pub enum SshAccess {
    /// In with a key, no password.
    Ready,
    /// The host would take a password: the key isn't installed there.
    AsksPassword,
    /// The host takes keys only, and none of ours.
    KeyRefused,
    /// The key has a passphrase and the agent doesn't hold it: unlock it.
    KeyLocked,
    /// The host's key changed since last time: maybe reinstalled, maybe not
    /// the same machine.
    HostKeyChanged,
    /// Not reachable; what ssh said.
    Unreachable(String),
}

fn ssh_dir() -> AppResult<PathBuf> {
    dirs::home_dir()
        .map(|home| home.join(".ssh"))
        .ok_or_else(|| AppError::NotFound("no home folder".into()))
}

/// Pure: a public key line, as `(kind, base64, comment)`, when it is one.
fn parse_public_key(line: &str) -> Option<(String, String, String)> {
    let mut words = line.split_whitespace();
    let kind = words.next()?;
    let data = words.next()?;
    let comment = words.collect::<Vec<_>>().join(" ");
    let kind_ok = matches!(
        kind,
        "ssh-ed25519"
            | "ssh-rsa"
            | "ecdsa-sha2-nistp256"
            | "ecdsa-sha2-nistp384"
            | "ecdsa-sha2-nistp521"
            | "sk-ssh-ed25519@openssh.com"
            | "sk-ecdsa-sha2-nistp256@openssh.com"
    );
    let data_ok = data.len() > 40
        && data
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=');
    (kind_ok && data_ok).then(|| (kind.to_owned(), data.to_owned(), comment))
}

/// The key pairs in `~/.ssh`: a `.pub` with its private key beside it.
pub fn list_keys() -> AppResult<Vec<SshKey>> {
    let dir = ssh_dir()?;
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut keys: Vec<SshKey> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "pub"))
        .filter_map(|public| {
            let private = public.with_extension("");
            let text = std::fs::read_to_string(&public).ok()?;
            let (kind, _, comment) = parse_public_key(text.lines().next()?)?;
            private.is_file().then(|| SshKey {
                path: private.to_string_lossy().into_owned(),
                kind,
                comment,
            })
        })
        .collect();
    // The usual default first.
    keys.sort_by_key(|key| (!key.path.ends_with("id_ed25519"), key.path.clone()));
    Ok(keys)
}

/// A key file path that is safe to write, quoted, on a cmd line, and exists.
pub(crate) fn key_path_ok(path: &str) -> AppResult<&str> {
    let plain = !path.is_empty()
        && path.len() < 260
        && !path.chars().any(|c| matches!(c, '"' | '\'' | '%' | '!' | '^' | '&' | '|' | '<' | '>') || c.is_control());
    if !plain || !Path::new(path).is_file() {
        return Err(AppError::Validation(format!("{path} isn't a key file")));
    }
    Ok(path)
}

/// Make an ed25519 key with no passphrase in `~/.ssh` (`id_ed25519`, or
/// `id_ed25519_claude_manager` when that one is taken).
pub fn generate_key() -> AppResult<SshKey> {
    let dir = ssh_dir()?;
    std::fs::create_dir_all(&dir)?;
    let path = ["id_ed25519", "id_ed25519_claude_manager"]
        .iter()
        .map(|name| dir.join(name))
        .find(|path| !path.exists())
        .ok_or_else(|| AppError::Validation("~/.ssh already has both id_ed25519 keys".into()))?;
    let computer = hostname::get()
        .ok()
        .and_then(|name| name.into_string().ok())
        .unwrap_or_else(|| "pc".into());
    let output = hidden(Command::new("ssh-keygen").args(["-q", "-t", "ed25519", "-N", "", "-C"]))
        .arg(format!("claude-manager@{computer}"))
        .arg("-f")
        .arg(&path)
        .stdin(Stdio::null())
        .output()
        .map_err(|err| AppError::Io(std::io::Error::other(format!("ssh-keygen: {err}. Is OpenSSH installed?"))))?;
    if !output.status.success() {
        return Err(AppError::Io(std::io::Error::other(format!(
            "ssh-keygen: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))));
    }
    list_keys()?
        .into_iter()
        .find(|key| Path::new(&key.path) == path)
        .ok_or_else(|| AppError::NotFound("the new key".into()))
}

/// The host part of `host:port`, `[v6]:port` or a bare host.
fn host_part(address: &str) -> &str {
    if let Some(rest) = address.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    match address.rsplit_once(':') {
        Some((host, port)) if !host.contains(':') && port.bytes().all(|b| b.is_ascii_digit()) => host,
        _ => address,
    }
}

/// Pure: the host's address on the tailnet, where Tailscale SSH answers:
/// its 100.x address, else its MagicDNS name, else its fd7a:115c:a1e0:: one.
pub fn tailscale_address(addresses: &[String]) -> Option<String> {
    let hosts: Vec<&str> = addresses.iter().map(|address| host_part(address)).collect();
    let v4 = hosts.iter().find(|host| {
        host.parse::<std::net::Ipv4Addr>()
            .is_ok_and(|ip| ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]))
    });
    let name = hosts.iter().find(|host| host.to_ascii_lowercase().ends_with(".ts.net"));
    let v6 = hosts.iter().find(|host| {
        host.parse::<std::net::Ipv6Addr>()
            .is_ok_and(|ip| ip.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0])
    });
    v4.or(name).or(v6).map(|host| (*host).to_owned())
}

/// `user@host`, checked. Through Tailscale SSH, the host's tailnet address.
fn target(host: &RemoteHost, user: Option<&str>) -> AppResult<String> {
    let name = match host.ssh_via {
        SshVia::Key => host.ssh_host.clone().unwrap_or_else(|| host.hostname.clone()),
        SshVia::Tailscale => tailscale_address(&host.addresses).ok_or_else(|| {
            AppError::Validation(
                "pas d'adresse Tailscale pour cette machine : appaire-la par son adresse Tailscale".into(),
            )
        })?,
    };
    if !ssh_host_ok(&name) {
        return Err(AppError::Validation(format!("{name:?} isn't a host name")));
    }
    match user {
        Some(user) if crate::remote::ssh_user_ok(user) => Ok(format!("{user}@{name}")),
        Some(user) => Err(AppError::Validation(format!("{user:?} isn't a user name"))),
        None => Ok(name),
    }
}

/// The key to use for `host`: its own, else the app's default, else ssh's.
/// None through Tailscale SSH, which takes no key.
fn key_for(host: &RemoteHost, settings: &Settings) -> AppResult<Option<String>> {
    if host.ssh_via == SshVia::Tailscale || host.wsl_distro.is_some() || host.local {
        return Ok(None);
    }
    host.ssh_key
        .clone()
        .or_else(|| settings.default_ssh_key.clone())
        .map(|path| key_path_ok(&path).map(str::to_owned))
        .transpose()
}

/// The options every ssh here starts with.
fn base_options(key: Option<&str>, settings: &Settings) -> Vec<String> {
    let mut options = Vec::new();
    if settings.ssh_accept_new_host_keys {
        options.extend(["-o".into(), "StrictHostKeyChecking=accept-new".into()]);
    }
    if let Some(key) = key {
        options.extend(["-i".into(), key.into(), "-o".into(), "IdentitiesOnly=yes".into()]);
    }
    options
}

/// For a terminal the user types in: ssh checks the connection every 15 s,
/// so a network that drops idle connections keeps it, and a dead one ends
/// it after 45 s instead of hanging (the app's terminal then reconnects).
fn keepalive() -> [String; 4] {
    ["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"].map(str::to_owned)
}

/// Without a console window of its own (Windows).
pub(crate) fn hidden(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// What ssh needs to log into the host: its options and `-- user@host`.
pub fn login_words(host: &RemoteHost, user: Option<&str>, settings: &Settings) -> AppResult<Vec<String>> {
    let key = key_for(host, settings)?;
    let mut words = base_options(key.as_deref(), settings);
    words.extend(["--".to_owned(), target(host, user)?]);
    Ok(words)
}

/// Pure: an address ssh can be given, as a host name or an IP.
pub fn ssh_host_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 253
        && !name.starts_with(['-', '.'])
        && (name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            || name.parse::<std::net::Ipv6Addr>().is_ok())
}

/// Try to get in without asking anything (`BatchMode`).
pub fn probe(host: &RemoteHost, user: Option<&str>, settings: &Settings) -> AppResult<SshAccess> {
    // WSL: `wsl.exe`, this computer: right here; nothing to log into.
    if host.wsl_distro.is_some() || host.local {
        return Ok(SshAccess::Ready);
    }
    let key = key_for(host, settings)?;
    if key.as_deref().is_some_and(crate::ssh_agent::locked) {
        return Ok(SshAccess::KeyLocked);
    }
    let mut command = Command::new("ssh");
    command
        .args(["-o", "BatchMode=yes", "-o", "ConnectTimeout=6"])
        .args(base_options(key.as_deref(), settings))
        .args(["--", &target(host, user)?, "true"]);
    let output = run_watched(host, &mut command, &[])?;
    Ok(access(output.status.success(), &String::from_utf8_lossy(&output.stderr)))
}

/// Run `remote` on the host without asking anything, `input` on its stdin.
pub fn run_batch(
    host: &RemoteHost,
    user: Option<&str>,
    settings: &Settings,
    remote: &str,
    input: &[u8],
) -> AppResult<std::process::Output> {
    if let Some(distro) = &host.wsl_distro {
        let mut command = crate::wsl::command(distro, user, &["sh", "-c", remote])?;
        return run_watched(host, &mut command, input);
    }
    if host.local {
        return run_watched(host, &mut crate::local::command(remote), input);
    }
    crate::ssh_agent::lock_expired();
    let key = key_for(host, settings)?;
    let mut command = Command::new("ssh");
    command
        .args(["-o", "BatchMode=yes", "-o", "ConnectTimeout=8"])
        .args(base_options(key.as_deref(), settings))
        .args(["--", &target(host, user)?, remote]);
    run_watched(host, &mut command, input)
}

/// How long Tailscale may wait for the user to sign in again before ssh is
/// given up on.
pub const CHECK_WAIT: std::time::Duration = std::time::Duration::from_secs(9 * 60);

/// Run ssh with `input` on its stdin, watching what it says: when Tailscale
/// SSH asks to sign in again (check mode), the app is told, with the page
/// to open, and ssh waits for it (at most [`CHECK_WAIT`]).
fn run_watched(host: &RemoteHost, command: &mut Command, input: &[u8]) -> AppResult<std::process::Output> {
    use std::io::{BufRead, Read, Write};
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = hidden(command)
        .spawn()
        .map_err(|err| AppError::Io(std::io::Error::other(format!("ssh: {err}. Is OpenSSH installed?"))))?;
    let mut stdin = child.stdin.take();
    let mut stdout = child.stdout.take().expect("piped");
    let stderr = child.stderr.take().expect("piped");
    let asked = std::sync::atomic::AtomicBool::new(false);
    let result = std::thread::scope(|scope| {
        let input_done = scope.spawn(move || {
            if let Some(stdin) = stdin.as_mut() {
                let _ = stdin.write_all(input);
            }
            drop(stdin);
        });
        let out = scope.spawn(move || {
            let mut bytes = Vec::new();
            let _ = stdout.read_to_end(&mut bytes);
            bytes
        });
        let asked = &asked;
        let err = scope.spawn(move || {
            let mut said = Vec::new();
            let mut reader = std::io::BufReader::new(stderr);
            let mut line = Vec::new();
            while reader.read_until(b'\n', &mut line).unwrap_or(0) > 0 {
                if let Some(url) = check_url(&String::from_utf8_lossy(&line)) {
                    asked.store(true, std::sync::atomic::Ordering::Relaxed);
                    events::check(host, &url);
                }
                said.append(&mut line);
            }
            said
        });
        let mut asked_at = None;
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if asked.load(std::sync::atomic::Ordering::Relaxed) {
                let since = *asked_at.get_or_insert_with(std::time::Instant::now);
                if since.elapsed() > CHECK_WAIT {
                    let _ = child.kill();
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        let _ = input_done.join();
        let stdout = out.join().unwrap_or_default();
        let stderr = err.join().unwrap_or_default();
        Ok::<_, AppError>(std::process::Output { status, stdout, stderr })
    });
    if asked.load(std::sync::atomic::Ordering::Relaxed) {
        events::check_done(host);
    }
    result
}

/// Pure: the page Tailscale SSH asks to open, in a line ssh printed: "To
/// authenticate, visit: https://login.tailscale.com/a/…".
pub fn check_url(line: &str) -> Option<String> {
    let (_, rest) = line.split_once("visit:")?;
    let url = rest.split_whitespace().next()?;
    url_ok(url).then(|| url.to_owned())
}

/// A Tailscale sign-in page, and nothing else.
pub fn url_ok(url: &str) -> bool {
    url.strip_prefix("https://login.tailscale.com/a/").is_some_and(|rest| {
        !rest.is_empty() && rest.len() < 200 && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}

/// What the app's window is told while ssh runs.
pub mod events {
    use std::sync::OnceLock;

    use serde::Serialize;
    use tauri::Emitter;

    use crate::remote::hosts::RemoteHost;

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

    pub fn set_app(app: tauri::AppHandle) {
        let _ = APP.set(app);
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Check<'a> {
        host_id: &'a str,
        label: &'a str,
        url: Option<&'a str>,
    }

    /// Tailscale asks to sign in again before letting ssh into `host`.
    pub fn check(host: &RemoteHost, url: &str) {
        if let Some(app) = APP.get() {
            let _ = app.emit("ssh-check", Check { host_id: &host.id, label: &host.label, url: Some(url) });
        }
    }

    /// Done waiting, signed in or not.
    pub fn check_done(host: &RemoteHost) {
        if let Some(app) = APP.get() {
            let _ = app.emit("ssh-check", Check { host_id: &host.id, label: &host.label, url: None });
        }
    }
}

/// Whether the host's key has a passphrase the agent doesn't hold.
pub fn key_locked(host: &RemoteHost, settings: &Settings) -> bool {
    key_for(host, settings)
        .ok()
        .flatten()
        .is_some_and(|key| crate::ssh_agent::locked(&key))
}

/// Pure: what a `BatchMode` attempt says about getting in.
pub fn access(success: bool, stderr: &str) -> SshAccess {
    if success {
        return SshAccess::Ready;
    }
    if stderr.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        return SshAccess::HostKeyChanged;
    }
    if let Some(methods) = stderr
        .split("Permission denied (")
        .nth(1)
        .and_then(|rest| rest.split(')').next())
    {
        let asks = methods
            .split(',')
            .any(|method| method == "password" || method == "keyboard-interactive");
        return if asks { SshAccess::AsksPassword } else { SshAccess::KeyRefused };
    }
    let said = stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("ssh failed")
        .to_owned();
    SshAccess::Unreachable(said)
}

/// The shell command, run on the host, that adds `public` to
/// `~/.ssh/authorized_keys` unless it's there already.
fn install_command(public_key_line: &str) -> AppResult<String> {
    let (kind, data, comment) = parse_public_key(public_key_line)
        .ok_or_else(|| AppError::Validation("that isn't a public key".into()))?;
    // Only plain characters in the comment: it goes between single quotes,
    // inside double quotes on a cmd line.
    let comment: String = comment
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '@' | '.' | '_' | '-'))
        .collect();
    let line = if comment.is_empty() { format!("{kind} {data}") } else { format!("{kind} {data} {comment}") };
    Ok(format!(
        "umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && \
         (grep -qF '{data}' ~/.ssh/authorized_keys || echo '{line}' >> ~/.ssh/authorized_keys) && \
         echo && echo 'Cle installee : la prochaine connexion ne demandera plus le mot de passe.'"
    ))
}

/// Open a console that puts the key on the host: ssh asks the host's
/// password there, once.
pub fn install_key(host: &RemoteHost, user: Option<&str>, settings: &Settings) -> AppResult<()> {
    let key = match key_for(host, settings)? {
        Some(key) => key,
        None => list_keys()?
            .into_iter()
            .next()
            .map(|key| key.path)
            .ok_or_else(|| AppError::NotFound("no SSH key on this computer: create one first".into()))?,
    };
    let public = std::fs::read_to_string(format!("{key}.pub"))?;
    let remote = install_command(public.lines().next().unwrap_or_default())?;
    let mut words = Vec::new();
    if settings.ssh_accept_new_host_keys {
        words.extend(["-o".to_owned(), "StrictHostKeyChecking=accept-new".to_owned()]);
    }
    words.extend(["--".to_owned(), target(host, user)?]);
    open_console(&words, &remote)
}

/// Open a console attached to a tmux window on the host. `attach` was
/// checked by [`crate::remote::terminal_attach_args`].
pub fn open_attach(host: &RemoteHost, user: Option<&str>, attach: &str, settings: &Settings) -> AppResult<()> {
    open_running(host, user, attach, settings)
}

/// The program and words that give a terminal on the host: a shell, or
/// `attach` (a checked tmux attach) run there. For the app's own terminals.
pub fn terminal_command(
    host: &RemoteHost,
    user: Option<&str>,
    attach: Option<&str>,
    settings: &Settings,
) -> AppResult<(String, Vec<String>)> {
    if let Some(distro) = &host.wsl_distro {
        let mut words = wsl_words(distro, user)?;
        match attach {
            Some(attach) => words.extend(["--exec".to_owned(), "sh".to_owned(), "-c".to_owned(), attach.to_owned()]),
            None => words.extend(["--cd".to_owned(), "~".to_owned()]),
        }
        return Ok(("wsl.exe".to_owned(), words));
    }
    if host.local {
        return Ok(crate::local::terminal_command(attach));
    }
    let key = key_for(host, settings)?;
    let mut words = vec!["-t".to_owned()];
    words.extend(keepalive());
    words.extend(base_options(key.as_deref(), settings));
    words.extend(["--".to_owned(), target(host, user)?]);
    if let Some(attach) = attach {
        words.push(attach.to_owned());
    }
    Ok(("ssh".to_owned(), words))
}

/// A console running `line` on the host, with a terminal (it may ask
/// questions): over ssh, or through `wsl.exe` for WSL.
pub fn open_running(host: &RemoteHost, user: Option<&str>, line: &str, settings: &Settings) -> AppResult<()> {
    if let Some(distro) = &host.wsl_distro {
        let mut words = wsl_words(distro, user)?;
        words.extend(["--exec".to_owned(), "sh".to_owned(), "-c".to_owned(), line.to_owned()]);
        return open_console_running("wsl.exe", &words);
    }
    if host.local {
        return open_console_running("sh", &["-c".to_owned(), line.to_owned()]);
    }
    let key = key_for(host, settings)?;
    let mut words = vec!["-t".to_owned()];
    words.extend(keepalive());
    words.extend(base_options(key.as_deref(), settings));
    words.extend(["--".to_owned(), target(host, user)?]);
    open_console(&words, line)
}

/// Open a console with a shell on the host: plain ssh, no Claude.
pub fn open_shell(host: &RemoteHost, user: Option<&str>, settings: &Settings) -> AppResult<()> {
    if let Some(distro) = &host.wsl_distro {
        let mut words = wsl_words(distro, user)?;
        words.extend(["--cd".to_owned(), "~".to_owned()]);
        return open_console_running("wsl.exe", &words);
    }
    if host.local {
        return open_console_running("sh", &crate::local::shell_words());
    }
    let mut words = keepalive().to_vec();
    words.extend(login_words(host, user, settings)?);
    open_console_running("ssh", &words)
}

/// `-d <distro> [-u <user>]`, checked.
fn wsl_words(distro: &str, user: Option<&str>) -> AppResult<Vec<String>> {
    if !crate::wsl::distro_ok(distro) || user.is_some_and(|user| !crate::remote::ssh_user_ok(user)) {
        return Err(AppError::Validation(format!("unexpected WSL distribution {distro:?} or user")));
    }
    let mut words = vec!["-d".to_owned(), distro.to_owned()];
    if let Some(user) = user {
        words.extend(["-u".to_owned(), user.to_owned()]);
    }
    Ok(words)
}

/// `ssh <words> "<remote>"` in a new console that stays open on what ssh
/// said when it fails.
fn open_console(words: &[String], remote: &str) -> AppResult<()> {
    let mut all = words.to_vec();
    all.push(remote.to_owned());
    open_console_running("ssh", &all)
}

/// `<program> <words>` (one of OpenSSH's) in a new console that stays open
/// on what it said when it fails.
pub(crate) fn open_console_running(program: &str, words: &[String]) -> AppResult<()> {
    if words.iter().any(|word| word.contains('"')) {
        return Err(AppError::Validation("unexpected quote in a command".into()));
    }
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        // Each word is plain (checked above); a key path may have spaces,
        // so every word is quoted.
        let quoted: Vec<String> = words.iter().map(|word| format!("\"{word}\"")).collect();
        let line = format!("/c {program} {} || pause", quoted.join(" "));
        let mut command = Command::new("cmd");
        command.raw_arg(line).creation_flags(CREATE_NEW_CONSOLE);
        command
    };
    #[cfg(windows)]
    return command
        .spawn()
        .map(|_| ())
        .map_err(|err| AppError::Io(std::io::Error::other(format!("could not start {program} ({err}). Is OpenSSH installed?"))));
    #[cfg(not(windows))]
    {
        let line = shell_line(program, words);
        // Keep the window open on what ssh said when it fails.
        let script = format!("{line} || {{ echo; echo 'Entrée pour fermer'; read -r _; }}");
        open_terminal_running(&script)
    }
}

/// `program 'word' …`, each word quoted for a POSIX shell.
#[cfg_attr(windows, allow(dead_code))]
fn shell_line(program: &str, words: &[String]) -> String {
    let quote = |word: &str| format!("'{}'", word.replace('\'', "'\\''"));
    let mut line = String::from(program);
    for word in words.iter().map(String::as_str) {
        line.push(' ');
        line.push_str(&quote(word));
    }
    line
}

/// macOS: a new Terminal window running `script`.
#[cfg(target_os = "macos")]
fn open_terminal_running(script: &str) -> AppResult<()> {
    let escaped = script.replace('\\', "\\\\").replace('"', "\\\"");
    Command::new("osascript")
        .args(["-e", &format!("tell application \"Terminal\" to do script \"{escaped}\""), "-e", "tell application \"Terminal\" to activate"])
        .spawn()
        .map(|_| ())
        .map_err(|err| AppError::Io(std::io::Error::other(format!("could not open Terminal ({err})"))))
}

/// Linux and others: the first terminal emulator found, running `script`.
#[cfg(all(unix, not(target_os = "macos")))]
fn open_terminal_running(script: &str) -> AppResult<()> {
    let on_path = |name: &str| {
        std::env::var_os("PATH")
            .map(|path| std::env::split_paths(&path).any(|dir| dir.join(name).is_file()))
            .unwrap_or(false)
    };
    // (program, what goes before the command)
    let known: [(&str, &[&str]); 10] = [
        ("x-terminal-emulator", &["-e"]),
        ("gnome-terminal", &["--"]),
        ("konsole", &["-e"]),
        ("xfce4-terminal", &["-x"]),
        ("kitty", &[]),
        ("alacritty", &["-e"]),
        ("wezterm", &["start", "--"]),
        ("foot", &[]),
        ("tilix", &["-e"]),
        ("xterm", &["-e"]),
    ];
    let preferred = std::env::var("TERMINAL").ok().filter(|name| on_path(name));
    let (program, before): (String, &[&str]) = match preferred {
        Some(name) => (name, &["-e"]),
        None => known
            .iter()
            .find(|(name, _)| on_path(name))
            .map(|(name, before)| ((*name).to_owned(), *before))
            .ok_or_else(|| AppError::NotFound("no terminal emulator (gnome-terminal, konsole, xterm…)".into()))?,
    };
    Command::new(program)
        .args(before)
        .args(["sh", "-c", script])
        .spawn()
        .map(|_| ())
        .map_err(|err| AppError::Io(std::io::Error::other(format!("could not open a terminal ({err})"))))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGl3ZWJ5ZXF1aXRlcGxhaW5rZXlmb3J0ZXN0aW5n claude-manager@PC";

    #[test]
    fn reads_public_keys_and_nothing_else() {
        let (kind, data, comment) = parse_public_key(KEY).unwrap();
        assert_eq!(kind, "ssh-ed25519");
        assert!(data.starts_with("AAAA"));
        assert_eq!(comment, "claude-manager@PC");
        assert!(parse_public_key("ssh-ed25519 'injected'; rm -rf ~").is_none());
        assert!(parse_public_key("not-a-key AAAAC3NzaC1lZDI1NTE5AAAAIGl3ZWJ5ZXF1aXRlcGxhaW5rZXlmb3J0ZXN0aW5n").is_none());
    }

    #[test]
    fn the_install_command_keeps_quotes_out_of_the_comment() {
        let command = install_command(&format!("{KEY}' ; echo \"pwned")).unwrap();
        assert!(!command.contains('"'));
        // The quote and the spaces from the comment are gone: the key stays
        // one quoted word for the remote shell.
        assert!(command.contains(
            "echo 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGl3ZWJ5ZXF1aXRlcGxhaW5rZXlmb3J0ZXN0aW5n claude-manager@PCechopwned' >>"
        ));
        assert!(command.contains("grep -qF 'AAAAC3"));
    }

    #[test]
    fn quotes_every_word_for_the_shell() {
        let line = shell_line("ssh", &["-t".into(), "--".into(), "me@h".into(), "echo 'a' && b".into()]);
        assert_eq!(line, "ssh '-t' '--' 'me@h' 'echo '\\''a'\\'' && b'");
    }

    #[test]
    fn finds_the_tailnet_address() {
        let list = |items: &[&str]| items.iter().map(|item| (*item).to_owned()).collect::<Vec<_>>();
        assert_eq!(
            tailscale_address(&list(&["192.168.1.5:7443", "100.101.102.103:7443", "atelier:7443"])).as_deref(),
            Some("100.101.102.103")
        );
        assert_eq!(
            tailscale_address(&list(&["atelier.tail1234.ts.net:7443", "[fd7a:115c:a1e0::1]:7443"])).as_deref(),
            Some("atelier.tail1234.ts.net")
        );
        assert_eq!(tailscale_address(&list(&["[fd7a:115c:a1e0::1]:7443"])).as_deref(), Some("fd7a:115c:a1e0::1"));
        // 100.0.0.1 is outside Tailscale's 100.64.0.0/10.
        assert_eq!(tailscale_address(&list(&["100.0.0.1:7443", "192.168.1.5:7443"])), None);
    }

    #[test]
    fn reads_the_page_tailscale_asks_to_open() {
        assert_eq!(
            check_url("# To authenticate, visit: https://login.tailscale.com/a/l1d2e3f4a5b6\r\n").as_deref(),
            Some("https://login.tailscale.com/a/l1d2e3f4a5b6")
        );
        assert_eq!(check_url("# Tailscale SSH requires an additional check."), None);
        assert_eq!(check_url("visit: https://evil.example/a/x"), None);
        assert_eq!(check_url("visit: https://login.tailscale.com/a/x?y=\"z\""), None);
    }

    #[test]
    fn the_app_terminal_keeps_its_connection_alive() {
        let host: RemoteHost = serde_json::from_value(serde_json::json!({
            "id": "h",
            "label": "h",
            "hostname": "atelier",
            "addresses": ["100.1.2.3:7443"],
            "fingerprint": "ab".repeat(32),
            "clientId": "c",
            "pairedAt": "2026-12-01T00:00:00Z",
        }))
        .unwrap();
        let (program, words) = terminal_command(&host, Some("alex"), Some("tmux attach -t x"), &Settings::default()).unwrap();
        assert_eq!(program, "ssh");
        assert!(words.windows(2).any(|pair| pair == ["-o", "ServerAliveInterval=15"]));
        assert!(words.windows(2).any(|pair| pair == ["-o", "ServerAliveCountMax=3"]));
        // The options come before the host, the command after it.
        assert_eq!(&words[words.len() - 3..], ["--", "alex@atelier", "tmux attach -t x"]);
    }

    #[test]
    fn tells_a_password_from_a_refused_key() {
        assert_eq!(access(true, ""), SshAccess::Ready);
        assert_eq!(
            access(false, "alex@h: Permission denied (publickey,password)."),
            SshAccess::AsksPassword
        );
        assert_eq!(access(false, "alex@h: Permission denied (publickey)."), SshAccess::KeyRefused);
        assert_eq!(
            access(false, "ssh: Could not resolve hostname h: No such host is known.\n"),
            SshAccess::Unreachable("ssh: Could not resolve hostname h: No such host is known.".into())
        );
    }
}
