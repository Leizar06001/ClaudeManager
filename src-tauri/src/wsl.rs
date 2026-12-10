//! This PC's WSL distributions as machines (Windows only). The server runs
//! inside one, reached on 127.0.0.1 (WSL forwards localhost), and what the
//! app does over ssh elsewhere goes through `wsl.exe` here: no SSH server
//! needed in WSL.

use std::collections::HashSet;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::error::{AppError, AppResult};

/// A WSL distribution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Distro {
    pub name: String,
    pub running: bool,
    /// 1 or 2: the server needs WSL 2.
    pub version: u8,
    pub default: bool,
    /// Claude Manager's server is installed (checked only when the
    /// distribution runs: checking would start it).
    pub server: Option<bool>,
    /// The user it is installed for: the default one, or a dedicated one.
    pub server_user: Option<String>,
}

/// A name `wsl.exe -d` takes.
pub fn distro_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// `wsl.exe` speaks UTF-16 when not told otherwise.
fn decode(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(&[0xff, 0xfe]).unwrap_or(bytes);
    let looks_utf16 = bytes.len() >= 2 && bytes.iter().skip(1).step_by(2).take(16).all(|b| *b == 0);
    if looks_utf16 {
        let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        String::from_utf16_lossy(&units).trim_start_matches('\u{feff}').to_owned()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Pure: the distributions in `wsl.exe -l -v` (Docker Desktop's left out).
fn distros_from(listed: &str) -> Vec<Distro> {
    listed
        .lines()
        .skip(1)
        .filter_map(|line| {
            let default = line.trim_start().starts_with('*');
            let words: Vec<&str> = line.trim_start_matches([' ', '*']).split_whitespace().collect();
            let [name, state, version] = words[..] else { return None };
            (distro_ok(name) && !name.starts_with("docker-desktop")).then(|| Distro {
                name: name.to_owned(),
                running: state.eq_ignore_ascii_case("Running"),
                version: version.parse().unwrap_or(0),
                default,
                server: None,
                server_user: None,
            })
        })
        .collect()
}

/// `wsl.exe -d <distro> [-u <user>] --exec <args>`, without a window.
pub fn command(distro: &str, user: Option<&str>, args: &[&str]) -> AppResult<Command> {
    if !distro_ok(distro) {
        return Err(AppError::Validation(format!("{distro:?} isn't a WSL distribution")));
    }
    let mut command = Command::new("wsl.exe");
    command.args(["-d", distro]);
    if let Some(user) = user {
        if !crate::remote::ssh_user_ok(user) {
            return Err(AppError::Validation(format!("{user:?} isn't a user name")));
        }
        command.args(["-u", user]);
    }
    command.arg("--exec").args(args);
    crate::ssh::hidden(&mut command);
    Ok(command)
}

/// Who has the server installed: the default user first, then the others.
const FIND_SERVER: &str = r#"for home in "$HOME" /home/* /root; do bin="$home/.local/bin/remote-control-conductor-server"; [ -x "$bin" ] && exec stat -c %U "$bin"; done; exit 3"#;

pub fn distros() -> AppResult<Vec<Distro>> {
    if !cfg!(windows) {
        return Ok(Vec::new());
    }
    let mut list = Command::new("wsl.exe");
    list.args(["-l", "-v"]).stdin(Stdio::null());
    let output = match crate::ssh::hidden(&mut list).output() {
        Ok(output) if output.status.success() => output,
        // No WSL on this PC.
        _ => return Ok(Vec::new()),
    };
    let mut distros = distros_from(&decode(&output.stdout));
    for distro in distros.iter_mut().filter(|distro| distro.running && distro.version == 2) {
        let found = command(&distro.name, None, &["sh", "-c", FIND_SERVER])?
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output();
        let Ok(found) = found else { continue };
        let user = String::from_utf8_lossy(&found.stdout).trim().to_owned();
        distro.server = Some(found.status.success());
        distro.server_user = (found.status.success() && crate::remote::ssh_user_ok(&user)).then_some(user);
    }
    Ok(distros)
}

/// Open a console that installs the server in the distribution, listening
/// on the distribution itself only (WSL forwards localhost to Windows).
pub fn install(distro: &str) -> AppResult<()> {
    if !distro_ok(distro) {
        return Err(AppError::Validation(format!("{distro:?} isn't a WSL distribution")));
    }
    let script = "curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | CM_NETWORK=ssh CM_WSL=1 bash";
    let words: Vec<String> = ["-d", distro, "--exec", "bash", "-lc", script].iter().map(|word| (*word).to_owned()).collect();
    crate::ssh::open_console_running("wsl.exe", &words)
}

/// Have the server in the distribution make a pairing code.
pub fn pairing_code(distro: &str, user: Option<&str>) -> AppResult<String> {
    use std::io::Write;
    let mut child = command(distro, user, &["sh", "-s"])?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| AppError::Io(std::io::Error::other(format!("wsl.exe: {err}"))))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(crate::discover::PAIR_SCRIPT)?;
    }
    let output = child.wait_with_output()?;
    let said = String::from_utf8_lossy(&output.stdout);
    if let Some(code) = crate::discover::code_in(&said) {
        return Ok(code);
    }
    if said.contains("cm:no-server") {
        return Err(AppError::NotFound(format!(
            "Pas de serveur Claude Manager dans {distro} : installe-le d'abord."
        )));
    }
    Err(AppError::Remote {
        code: "wsl".into(),
        message: format!("Pas de code de {distro} : {}", decode(&output.stderr).trim()),
    })
}

fn answers(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(300)).is_ok()
}

/// Make sure the distribution runs, so its server answers on `port`: WSL
/// stops a distribution nothing uses. A process that sleeps in it keeps it
/// up, also after the app quits, like a server should be (until Windows
/// restarts or `wsl --shutdown`).
pub fn wake(distro: &str, port: u16) -> AppResult<()> {
    if answers(port) {
        return Ok(());
    }
    static WOKEN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let first = WOKEN
        .get_or_init(Default::default)
        .lock()
        .map(|mut woken| woken.insert(distro.to_owned()))
        .unwrap_or(true);
    if first {
        command(distro, None, &["sleep", "infinity"])?
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| AppError::Io(std::io::Error::other(format!("wsl.exe: {err}"))))?;
    }
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(20) {
        if answers(port) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err(AppError::Remote {
        code: "offline".into(),
        message: format!("{distro} (WSL) est démarrée, mais son serveur ne répond pas sur 127.0.0.1:{port}."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_distributions() {
        let listed = "  NAME              STATE           VERSION\r\n* Ubuntu-22.04      Running         2\r\n  docker-desktop    Stopped         2\r\n  Debian            Stopped         1\r\n";
        let distros = distros_from(listed);
        assert_eq!(distros.len(), 2);
        assert_eq!(
            distros[0],
            Distro {
                name: "Ubuntu-22.04".into(),
                running: true,
                version: 2,
                default: true,
                server: None,
                server_user: None
            }
        );
        assert!(!distros[1].running && distros[1].version == 1 && !distros[1].default);
    }

    #[test]
    fn reads_what_wsl_exe_prints() {
        let utf16: Vec<u8> = "\u{feff}  NAME  STATE  VERSION\r\n"
            .encode_utf16()
            .flat_map(|unit| unit.to_le_bytes())
            .collect();
        assert_eq!(decode(&utf16), "  NAME  STATE  VERSION\r\n");
        assert_eq!(decode(b"plain"), "plain");
    }

    #[test]
    fn takes_plain_distribution_names() {
        assert!(distro_ok("Ubuntu-22.04"));
        assert!(!distro_ok("-u root"));
        assert!(!distro_ok("a b"));
        assert!(!distro_ok(""));
    }
}
