//! The computer the app runs on as a machine (Linux or macOS): its server
//! listens on 127.0.0.1 only, and what the app does over ssh elsewhere runs
//! right here, as this user: shells, tmux windows, files, scripts. No SSH
//! server needed. The app installs the server on Linux only.

use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};

/// This computer, as the pairing dialog shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    /// Who the app runs as: the server runs as this user too.
    pub user: Option<String>,
    /// Claude Manager's server is installed for this user.
    pub server: bool,
    pub tmux: bool,
    /// The app can install the server here (Linux: its install script).
    pub installable: bool,
}

/// Who the app runs as.
pub fn user() -> Option<String> {
    let name = std::env::var("USER").ok().filter(|name| crate::remote::ssh_user_ok(name)).or_else(|| {
        let output = Command::new("id").arg("-un").stdin(Stdio::null()).output().ok()?;
        let name = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        crate::remote::ssh_user_ok(&name).then_some(name)
    });
    name
}

fn server_bin() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    let bin = PathBuf::from(home).join(".local/bin/remote-control-conductor-server");
    bin.is_file().then_some(bin)
}

fn on_path(name: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(name).is_file()))
}

/// This computer, or `None` when it is neither Linux nor macOS (the server
/// runs on those).
pub fn machine() -> AppResult<Option<Machine>> {
    if !cfg!(any(target_os = "linux", target_os = "macos")) {
        return Ok(None);
    }
    Ok(Some(Machine {
        user: user(),
        server: server_bin().is_some(),
        tmux: on_path("tmux"),
        installable: cfg!(target_os = "linux"),
    }))
}

/// macOS: where tmux, python3 and claude usually are. An app opened from
/// the Finder gets only `/usr/bin:/bin:/usr/sbin:/sbin`, and the shells it
/// starts read no profile.
fn usual_dirs(home: &Path) -> [PathBuf; 4] {
    [home.join(".local/bin"), "/opt/homebrew/bin".into(), "/opt/homebrew/sbin".into(), "/usr/local/bin".into()]
}

/// Pure: `path` with those of `dirs` it lacks, after it: what it has keeps
/// coming first (Apple's ssh before another one).
fn path_with(path: &OsStr, dirs: &[PathBuf]) -> OsString {
    let mut all: Vec<PathBuf> = std::env::split_paths(path).collect();
    for dir in dirs {
        if !all.contains(dir) {
            all.push(dir.clone());
        }
    }
    std::env::join_paths(all).unwrap_or_else(|_| path.to_owned())
}

/// macOS: gives the app's PATH the usual folders, for what it runs here
/// (this computer as a machine: tmux, the scripts). Called first thing,
/// before any thread.
pub fn complete_path() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let Some(home) = std::env::var_os("HOME") else { return };
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::set_var("PATH", path_with(&path, &usual_dirs(Path::new(&home))));
}

fn answers(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(300)).is_ok()
}

/// Pure: the port in the server's `config.toml` (`listen = "127.0.0.1:7443"`).
fn configured_port(config: &str) -> Option<u16> {
    config.lines().find_map(|line| {
        let value = line.trim().strip_prefix("listen")?.trim_start().strip_prefix('=')?.trim().trim_matches('"');
        value.rsplit_once(':')?.1.parse().ok()
    })
}

/// The server installed here, and the port it listens on, if its
/// configuration says.
fn installed() -> Option<Option<u16>> {
    server_bin()?;
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
        .map(|dir| dir.join("remote-control-conductor-server/config.toml"));
    Some(config.and_then(|file| std::fs::read_to_string(file).ok()).as_deref().and_then(configured_port))
}

/// Pure: what the install script is told. A server already here keeps its
/// network mode (the script offers it again) and its port: another app may
/// reach it (Tailscale, a tunnel). A new one listens on 127.0.0.1 only.
fn install_env(installed: Option<Option<u16>>, free: impl FnOnce() -> Option<u16>) -> AppResult<String> {
    Ok(match installed {
        Some(Some(port)) => format!("CM_USER=- CM_LOCAL=1 CM_PORT={port}"),
        Some(None) => "CM_USER=- CM_LOCAL=1".to_owned(),
        None => {
            let port = free().ok_or_else(|| AppError::Validation("no free port from 7443 to 7542".into()))?;
            format!("CM_NETWORK=ssh CM_USER=- CM_LOCAL=1 CM_PORT={port}")
        }
    })
}

/// Open a console that installs the server here, for this user: a new one on
/// 127.0.0.1 only, on `port` when this PC is paired already, else the first
/// free one from 7443 that no WSL machine uses (`taken`); one already here
/// as it is. It asks for sudo, once, for tmux and for the service to run
/// when nobody is logged in.
pub fn install(port: Option<u16>, taken: &[u16]) -> AppResult<()> {
    if !cfg!(target_os = "linux") {
        return Err(AppError::Validation("Le serveur s'installe sur Linux seulement.".into()));
    }
    let env = install_env(installed(), || port.or_else(|| (7443..7543).find(|port| !taken.contains(port) && !answers(*port))))?;
    let script = format!(
        "curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | {env} bash; echo; echo 'Entrée pour fermer'; read -r _"
    );
    crate::ssh::open_console_running("bash", &["-lc".to_owned(), script])
}

/// Have the server here make a pairing code.
pub fn pairing_code() -> AppResult<String> {
    let mut child = Command::new("sh")
        .arg("-s")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(crate::discover::PAIR_SCRIPT)?;
    }
    let output = child.wait_with_output()?;
    let said = String::from_utf8_lossy(&output.stdout);
    if let Some(code) = crate::discover::code_in(&said) {
        return Ok(code);
    }
    if said.contains("cm:no-server") {
        return Err(AppError::NotFound("Pas de serveur Claude Manager sur ce PC : installe-le d'abord.".into()));
    }
    Err(AppError::Remote {
        code: "local".into(),
        message: format!("Pas de code du serveur de ce PC : {}", String::from_utf8_lossy(&output.stderr).trim()),
    })
}

/// A shell here, in the home folder: the user's own. On macOS an app opened
/// from the Finder has no locale: UTF-8 then, as Terminal gives its shells.
#[cfg(target_os = "macos")]
const SHELL: &str = r#"[ -n "${LC_ALL:-}${LC_CTYPE:-}${LANG:-}" ] || export LC_CTYPE=en_US.UTF-8; cd && exec "${SHELL:-/bin/bash}" -l"#;
#[cfg(not(target_os = "macos"))]
const SHELL: &str = r#"cd && exec "${SHELL:-/bin/bash}" -l"#;

/// The program and words for one of the app's terminals: a login shell, or
/// `attach` (a checked tmux attach).
pub fn terminal_command(attach: Option<&str>) -> (String, Vec<String>) {
    let line = attach.unwrap_or(SHELL);
    ("sh".to_owned(), vec!["-c".to_owned(), line.to_owned()])
}

/// The same, for a console of its own (no `"`: see
/// [`crate::ssh::open_console_running`]).
pub fn shell_words() -> Vec<String> {
    vec!["-c".to_owned(), "cd && exec ${SHELL:-/bin/bash} -l".to_owned()]
}

/// `sh -c <remote>`, here.
pub fn command(remote: &str) -> Command {
    let mut command = Command::new("sh");
    command.args(["-c", remote]);
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_port_the_server_listens_on() {
        assert_eq!(configured_port("include_default = true\nlisten = \"127.0.0.1:7444\"\n"), Some(7444));
        assert_eq!(configured_port("listen=\"0.0.0.0:7443\""), Some(7443));
        assert_eq!(configured_port("allow_from = [\"10.0.0.0/8\"]\n"), None);
    }

    #[test]
    fn keeps_a_server_already_here_as_it_is() {
        let never = || -> Option<u16> { panic!("no new port for a server already here") };
        assert_eq!(install_env(Some(Some(7443)), never).unwrap(), "CM_USER=- CM_LOCAL=1 CM_PORT=7443");
        assert_eq!(install_env(Some(None), never).unwrap(), "CM_USER=- CM_LOCAL=1");
        assert_eq!(install_env(None, || Some(7445)).unwrap(), "CM_NETWORK=ssh CM_USER=- CM_LOCAL=1 CM_PORT=7445");
    }

    #[cfg(unix)]
    #[test]
    fn adds_the_usual_folders_after_the_path() {
        let dirs = usual_dirs(Path::new("/Users/alex"));
        let path = path_with(OsStr::new("/usr/bin:/bin:/opt/homebrew/bin"), &dirs);
        assert_eq!(path, OsString::from("/usr/bin:/bin:/opt/homebrew/bin:/Users/alex/.local/bin:/opt/homebrew/sbin:/usr/local/bin"));
        assert_eq!(path_with(&path, &dirs), path);
    }

    #[test]
    fn runs_tmux_windows_and_shells_through_sh() {
        let (program, words) = terminal_command(Some("tmux attach -t x"));
        assert_eq!(program, "sh");
        assert_eq!(words, vec!["-c", "tmux attach -t x"]);
        assert!(terminal_command(None).1[1].contains("SHELL"));
        assert!(!shell_words().iter().any(|word| word.contains('"')));
    }
}
