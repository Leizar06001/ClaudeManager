//! Keys with a passphrase. The system's ssh-agent holds one unlocked for a
//! while, so the app's ssh gets in without asking.
//!
//! Unlocking happens in a console: `ssh-add` asks the passphrase there, and
//! the app never sees it. The key is locked again (`ssh-add -d`) when the
//! time asked for is up: by the agent itself (`-t`) on macOS and Linux, and
//! by the app, which remembers when. Windows' agent keeps keys, even across
//! restarts, until they are removed, so there the app is what locks them:
//! while it runs, or as soon as it starts again.

use std::collections::BTreeMap;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::ssh::{hidden, key_path_ok, open_console_running};

/// What the agent and a key say about using it without asking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyLock {
    pub path: String,
    /// The key asks a passphrase.
    pub encrypted: bool,
    /// `running`; `stopped`: Windows' OpenSSH Authentication Agent service
    /// doesn't run; `missing`: no agent in this session.
    pub agent: &'static str,
    /// In the agent: ssh uses it without asking.
    pub unlocked: bool,
    /// When the app locks it again, unix seconds, if it unlocked it.
    pub until: Option<i64>,
}

/// What `ssh-add -l` says.
#[derive(Debug, PartialEq, Eq)]
enum Agent {
    /// The fingerprints of the keys it holds.
    Running(Vec<String>),
    Stopped,
    Missing,
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or_default()
}

fn openssh(program: &str) -> Command {
    let mut command = Command::new(program);
    hidden(&mut command).stdin(Stdio::null());
    command
}

fn ran(program: &str, err: std::io::Error) -> AppError {
    AppError::Io(std::io::Error::other(format!("{program}: {err}. Is OpenSSH installed?")))
}

/// Whether the key asks a passphrase: `ssh-keygen -y` with an empty one.
fn encrypted(path: &str) -> AppResult<bool> {
    let output = openssh("ssh-keygen")
        .args(["-y", "-P", "", "-f", path])
        .output()
        .map_err(|err| ran("ssh-keygen", err))?;
    if output.status.success() {
        return Ok(false);
    }
    let said = String::from_utf8_lossy(&output.stderr);
    if said.to_lowercase().contains("passphrase") {
        return Ok(true);
    }
    Err(AppError::Validation(format!("ssh-keygen: {}", said.trim())))
}

/// The key's SHA256 fingerprint, from its `.pub` (or the key itself).
fn fingerprint(path: &str) -> AppResult<String> {
    let public = format!("{path}.pub");
    let file = if Path::new(&public).is_file() { public.as_str() } else { path };
    let output = openssh("ssh-keygen")
        .args(["-l", "-E", "sha256", "-f", file])
        .output()
        .map_err(|err| ran("ssh-keygen", err))?;
    String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .nth(1)
        .filter(|print| print.starts_with("SHA256:"))
        .map(str::to_owned)
        .ok_or_else(|| AppError::Validation(format!("no fingerprint for {path}")))
}

/// Pure: what `ssh-add -l -E sha256` said.
fn agent_said(code: Option<i32>, stdout: &str, stderr: &str) -> Agent {
    let prints: Vec<String> = stdout
        .lines()
        .filter_map(|line| line.split_whitespace().nth(1))
        .filter(|print| print.starts_with("SHA256:"))
        .map(str::to_owned)
        .collect();
    match code {
        Some(0) => Agent::Running(prints),
        // "The agent has no identities."
        Some(1) if !stderr.contains("connect") && !stdout.contains("connect") => Agent::Running(Vec::new()),
        _ if cfg!(windows) => Agent::Stopped,
        _ => Agent::Missing,
    }
}

fn agent() -> AppResult<Agent> {
    let output = openssh("ssh-add")
        .args(["-l", "-E", "sha256"])
        .output()
        .map_err(|err| ran("ssh-add", err))?;
    Ok(agent_said(
        output.status.code(),
        &String::from_utf8_lossy(&output.stdout),
        &String::from_utf8_lossy(&output.stderr),
    ))
}

// ---- When the app locks a key again ----

fn unlocks_file() -> AppResult<std::path::PathBuf> {
    Ok(crate::paths::app_data_dir()?.join("ssh-unlocks.json"))
}

fn unlocks() -> BTreeMap<String, i64> {
    unlocks_file()
        .ok()
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_unlocks(unlocks: &BTreeMap<String, i64>) -> AppResult<()> {
    let file = unlocks_file()?;
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(file, serde_json::to_vec_pretty(unlocks)?)?;
    Ok(())
}

/// Pure: the keys whose time is up.
fn expired(unlocks: &BTreeMap<String, i64>, now: i64) -> Vec<String> {
    unlocks
        .iter()
        .filter(|(_, until)| **until <= now)
        .map(|(path, _)| path.clone())
        .collect()
}

/// Take the keys whose time is up out of the agent. Cheap when none is.
pub fn lock_expired() {
    let mut unlocks = unlocks();
    let due = expired(&unlocks, now());
    if due.is_empty() {
        return;
    }
    for path in due {
        // Gone already (the agent's own `-t`, a restart): nothing to do.
        let _ = remove(&path);
        unlocks.remove(&path);
    }
    let _ = save_unlocks(&unlocks);
}

fn remove(path: &str) -> AppResult<()> {
    let output = openssh("ssh-add")
        .args(["-d", path])
        .output()
        .map_err(|err| ran("ssh-add", err))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "ssh-add: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )))
    }
}

// ---- What the app asks ----

pub fn state(path: &str) -> AppResult<KeyLock> {
    let path = key_path_ok(path)?;
    lock_expired();
    let encrypted = encrypted(path)?;
    let (agent, unlocked) = match agent()? {
        Agent::Running(prints) => ("running", prints.contains(&fingerprint(path)?)),
        Agent::Stopped => ("stopped", false),
        Agent::Missing => ("missing", false),
    };
    let until = if unlocked { unlocks().get(path).copied() } else { None };
    Ok(KeyLock {
        path: path.to_owned(),
        encrypted,
        agent,
        unlocked,
        until,
    })
}

/// Whether ssh would have to ask this key's passphrase: it has one, and the
/// agent doesn't hold it.
pub fn locked(path: &str) -> bool {
    state(path).is_ok_and(|key| key.encrypted && !key.unlocked)
}

/// Open a console where `ssh-add` asks the passphrase, and keeps the key
/// for `minutes`.
pub fn unlock(path: &str, minutes: u32) -> AppResult<()> {
    let path = key_path_ok(path)?;
    let minutes = minutes.clamp(5, 24 * 60);
    let mut words = Vec::new();
    // Windows' agent keeps keys without a time limit: the app takes it out.
    if !cfg!(windows) {
        words.extend(["-t".to_owned(), (minutes * 60).to_string()]);
    }
    words.push(path.to_owned());
    let mut unlocks = unlocks();
    unlocks.insert(path.to_owned(), now() + i64::from(minutes) * 60);
    save_unlocks(&unlocks)?;
    open_console_running("ssh-add", &words)
}

/// Out of the agent now.
pub fn lock(path: &str) -> AppResult<()> {
    let path = key_path_ok(path)?;
    let mut unlocks = unlocks();
    unlocks.remove(path);
    save_unlocks(&unlocks)?;
    remove(path)
}

/// Open a console where `ssh-keygen -p` sets (or changes) the key's passphrase.
pub fn set_passphrase(path: &str) -> AppResult<()> {
    let path = key_path_ok(path)?;
    open_console_running("ssh-keygen", &["-p".to_owned(), "-f".to_owned(), path.to_owned()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_agent_says() {
        let listed = "256 SHA256:Abc/def+1 me@pc (ED25519)\n3072 SHA256:Xyz me@pc (RSA)\n";
        assert_eq!(
            agent_said(Some(0), listed, ""),
            Agent::Running(vec!["SHA256:Abc/def+1".into(), "SHA256:Xyz".into()])
        );
        assert_eq!(agent_said(Some(1), "The agent has no identities.\n", ""), Agent::Running(vec![]));
        let none = if cfg!(windows) { Agent::Stopped } else { Agent::Missing };
        // Windows, the service stopped.
        assert_eq!(agent_said(Some(2), "", "Error connecting to agent: No such file or directory\n"), none);
        // Linux, no SSH_AUTH_SOCK.
        assert_eq!(agent_said(Some(2), "", "Could not open a connection to your authentication agent.\n"), none);
        assert_eq!(agent_said(None, "", ""), none);
    }

    #[test]
    fn knows_whose_time_is_up() {
        let unlocks = BTreeMap::from([("a".to_owned(), 100), ("b".to_owned(), 200)]);
        assert_eq!(expired(&unlocks, 99), Vec::<String>::new());
        assert_eq!(expired(&unlocks, 100), vec!["a".to_owned()]);
        assert_eq!(expired(&unlocks, 500), vec!["a".to_owned(), "b".to_owned()]);
    }
}
