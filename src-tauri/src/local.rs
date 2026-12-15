//! The computer the app runs on as a machine (Linux): its server listens on
//! 127.0.0.1 only, and what the app does over ssh elsewhere runs right here,
//! as this user: shells, tmux windows, files, scripts. No SSH server needed.

use std::io::Write;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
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

/// This computer, or `None` when it isn't Linux (the server runs on Linux).
pub fn machine() -> AppResult<Option<Machine>> {
    if !cfg!(target_os = "linux") {
        return Ok(None);
    }
    Ok(Some(Machine { user: user(), server: server_bin().is_some(), tmux: on_path("tmux") }))
}

fn answers(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(300)).is_ok()
}

/// Open a console that installs the server here, for this user, on
/// 127.0.0.1 only: on `port` when it has one already, else the first free
/// one from 7443 that no WSL machine uses (`taken`). It asks for sudo, once,
/// for tmux and for the service to run when nobody is logged in.
pub fn install(port: Option<u16>, taken: &[u16]) -> AppResult<()> {
    if !cfg!(target_os = "linux") {
        return Err(AppError::Validation("Le serveur s'installe sur Linux seulement.".into()));
    }
    let port = match port {
        Some(port) => port,
        None => (7443..7543)
            .find(|port| !taken.contains(port) && !answers(*port))
            .ok_or_else(|| AppError::Validation("no free port from 7443 to 7542".into()))?,
    };
    let script = format!(
        "curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | CM_NETWORK=ssh CM_USER=- CM_LOCAL=1 CM_PORT={port} bash; echo; echo 'Entrée pour fermer'; read -r _"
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

/// A shell here, in the home folder: the user's own.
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
    fn runs_tmux_windows_and_shells_through_sh() {
        let (program, words) = terminal_command(Some("tmux attach -t x"));
        assert_eq!(program, "sh");
        assert_eq!(words, vec!["-c", "tmux attach -t x"]);
        assert!(terminal_command(None).1[1].contains("SHELL"));
        assert!(!shell_words().iter().any(|word| word.contains('"')));
    }
}
