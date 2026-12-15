//! Port forwards to the hosts: a port on this computer (127.0.0.1) that
//! leads, through `ssh -L`, to a port as the host sees it (a site that runs
//! there, opened here). Opened like the server's tunnel ([`crate::tunnel`]):
//! the system's OpenSSH, one ssh per forward. Saved with their host
//! (`remote-hosts.json`); started by the user, or with the app when ticked
//! "au démarrage"; stopped by the user, with their host, and all of them
//! when the app quits.
//!
//! Every word given to ssh is checked first, and no shell runs it.

use std::collections::HashMap;
use std::io::BufRead;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::remote::hosts::{HostList, RemoteHost};
use crate::ssh::SshAccess;

/// A forward, as saved with its host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortForward {
    pub id: String,
    /// The port on this computer, on 127.0.0.1.
    pub local_port: u16,
    /// Where it leads, as the host sees it: `localhost` unless told.
    pub remote_host: String,
    pub remote_port: u16,
    /// Started when the app starts.
    #[serde(default)]
    pub auto_start: bool,
}

/// How a forward runs now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Stopped,
    Starting,
    Running,
    Error,
}

/// A forward and how it runs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardState {
    #[serde(flatten)]
    pub forward: PortForward,
    pub state: State,
    /// Why it stopped (`Error`), or what goes wrong while it runs.
    pub message: Option<String>,
}

/// One forward's ssh.
struct Running {
    child: Child,
    /// Its port answers here: ssh got in.
    ready: bool,
    /// What ssh said, for errors.
    said: Arc<Mutex<String>>,
    /// When ssh last said nothing answered on the host's side.
    refused: Arc<Mutex<Option<Instant>>>,
}

/// Its ssh ends with it, however it goes (stopped, replaced, the app
/// quits): no ssh is ever left running unseen.
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

enum Entry {
    Running(Running),
    /// Stopped on its own, or never started: why.
    Failed(String),
}

/// Whether the entry is an ssh that still runs.
fn runs(entry: Option<&mut Entry>) -> bool {
    match entry {
        Some(Entry::Running(running)) => matches!(running.child.try_wait(), Ok(None)),
        _ => false,
    }
}

type Key = (String, String);

/// By host id and forward id.
fn entries() -> MutexGuard<'static, HashMap<Key, Entry>> {
    static ENTRIES: OnceLock<Mutex<HashMap<Key, Entry>>> = OnceLock::new();
    lock(ENTRIES.get_or_init(Default::default))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The app quits: no ssh starts any more (one would outlive it).
static QUITTING: AtomicBool = AtomicBool::new(false);

/// How long ssh gets to open the forward (Tailscale SSH's check aside).
const OPEN_WAIT: Duration = Duration::from_secs(20);

/// How long "nothing answers there" shows after ssh said it.
const REFUSED_SHOWS: Duration = Duration::from_secs(30);

const LOCAL_NOTE: &str = "Les ports de ce PC répondent déjà sur localhost : pas besoin de redirection.";
const WSL_NOTE: &str = "Les ports de WSL répondent déjà sur localhost : pas besoin de redirection.";

/// A port, from what the window sent: 1 to 65535.
pub fn port(value: u32) -> AppResult<u16> {
    u16::try_from(value)
        .ok()
        .filter(|port| *port != 0)
        .ok_or_else(|| AppError::Validation(format!("{value} n'est pas un port (de 1 à 65535)")))
}

/// Where a forward leads, as the host sees it: `localhost` when blank, else
/// a host name or an IP (`[::1]` as `::1`). Nothing ssh could read as an
/// option, no spaces, nothing a shell would make something of.
pub fn target_host(name: Option<&str>) -> AppResult<String> {
    let name = name.map(str::trim).unwrap_or_default();
    if name.is_empty() {
        return Ok("localhost".to_owned());
    }
    let bare = name
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(name);
    if !crate::ssh::ssh_host_ok(bare) {
        return Err(AppError::Validation(format!(
            "{name:?} n'est ni un nom de machine ni une adresse IP"
        )));
    }
    Ok(bare.to_owned())
}

/// Pure: what `-L` takes: this computer's end, then the host's.
fn forward_spec(local_port: u16, remote_host: &str, remote_port: u16) -> String {
    let remote = if remote_host.contains(':') {
        format!("[{remote_host}]")
    } else {
        remote_host.to_owned()
    };
    format!("127.0.0.1:{local_port}:{remote}:{remote_port}")
}

/// Pure: ssh's words for a forward, then `login` (the options and
/// `-- user@host` of [`crate::ssh::login_words`]): no command, the forward
/// only; ssh gives up when it can't have the port here, and when the host
/// stops answering. The same as the server's tunnel.
fn ssh_words(spec: String, login: Vec<String>) -> Vec<String> {
    let mut words: Vec<String> = [
        "-N",
        "-o",
        "BatchMode=yes",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ConnectTimeout=8",
        "-L",
    ]
    .iter()
    .map(|word| (*word).to_owned())
    .collect();
    words.push(spec);
    words.extend(login);
    words
}

/// Whether nobody listens on the port here: on 127.0.0.1, nor on ::1, where
/// a browser may look for `localhost` first.
fn port_free(port: u16) -> bool {
    let v4 = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok();
    let v6_taken = matches!(
        TcpListener::bind((Ipv6Addr::LOCALHOST, port)),
        Err(err) if err.kind() == std::io::ErrorKind::AddrInUse
    );
    v4 && !v6_taken
}

/// A port here nobody listens on, as the system picks it.
fn any_free_port() -> AppResult<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port())
}

fn answers(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(300)).is_ok()
}

/// Pure: the port here for a forward to `wanted`: the same, else the next
/// free one (from `wanted + 8000` below 1024, ports only an administrator
/// may open: 80 → 8080), leaving out those other forwards keep.
fn pick_local_port(wanted: u16, kept: &[u16], free: impl Fn(u16) -> bool) -> Option<u16> {
    let usable = |port: u16| !kept.contains(&port) && free(port);
    if usable(wanted) {
        return Some(wanted);
    }
    let from = if wanted < 1024 { wanted + 8000 } else { wanted.saturating_add(1) };
    (from..=u16::MAX).take(200).find(|port| usable(*port))
}

/// Pure: ssh says nothing answered on the host's side (a connection came
/// in here, the host refused it there).
fn nothing_there(line: &str) -> bool {
    line.contains("open failed") || (line.contains("connect_to ") && line.contains("failed"))
}

/// Pure: a line of ssh's worth keeping to say why it stopped: not a host
/// key added on first contact, nor Tailscale's check notes (`# …`).
fn says_why(line: &str) -> bool {
    let line = line.trim();
    !line.is_empty() && !line.starts_with('#') && !line.starts_with("Warning: Permanently added")
}

fn nothing_answers(forward: &PortForward) -> String {
    let host = if forward.remote_host.contains(':') {
        format!("[{}]", forward.remote_host)
    } else {
        forward.remote_host.clone()
    };
    format!("rien ne répond sur {host}:{} côté machine", forward.remote_port)
}

/// The port here can't be had: a saved forward can't change its port.
fn taken(local_port: u16) -> String {
    format!(
        "le port {local_port} de ce PC est pris (ou réservé) : retire la redirection et ajoute-la sur un autre port"
    )
}

/// Pure: why ssh stopped, from what it said; `ready`: after it got in.
fn ended(said: &str, ready: bool, local_port: u16) -> String {
    if said.contains("cannot listen to port")
        || said.contains("Address already in use")
        || said.contains("Could not request local forwarding")
    {
        return taken(local_port);
    }
    let why = match crate::ssh::access(false, said) {
        SshAccess::AsksPassword | SshAccess::KeyRefused => {
            "la machine refuse la clé : installe-la (Accès SSH, plus haut)".to_owned()
        }
        SshAccess::HostKeyChanged => "la clé SSH de la machine a changé".to_owned(),
        SshAccess::Unreachable(said) if said != "ssh failed" => said,
        _ => "ssh s'est arrêté".to_owned(),
    };
    if ready {
        format!("connexion coupée : {why}")
    } else {
        why
    }
}

fn find<'a>(host: &'a RemoteHost, forward_id: &str) -> AppResult<&'a PortForward> {
    host.port_forwards
        .iter()
        .find(|forward| forward.id == forward_id)
        .ok_or_else(|| AppError::NotFound("cette redirection n'existe plus".into()))
}

/// Save a new forward for the host (not started). The port here: the one
/// asked for, else picked ([`pick_local_port`]).
pub fn add(
    list: &HostList,
    host_id: &str,
    remote_port: u32,
    remote_host: Option<&str>,
    local_port: Option<u32>,
    auto_start: bool,
) -> AppResult<PortForward> {
    add_with(list, host_id, remote_port, remote_host, local_port, auto_start, port_free)
}

fn add_with(
    list: &HostList,
    host_id: &str,
    remote_port: u32,
    remote_host: Option<&str>,
    local_port: Option<u32>,
    auto_start: bool,
    free: impl Fn(u16) -> bool,
) -> AppResult<PortForward> {
    let remote_port = port(remote_port)?;
    let remote_host = target_host(remote_host)?;
    let hosts = list.load()?;
    let host = hosts
        .iter()
        .find(|host| host.id == host_id)
        .ok_or_else(|| AppError::NotFound(format!("remote host {host_id} not found")))?;
    if host.local {
        return Err(AppError::Validation(LOCAL_NOTE.into()));
    }
    if host.wsl_distro.is_some() {
        return Err(AppError::Validation(WSL_NOTE.into()));
    }
    let local_port = match local_port {
        // Asked for: refused now if taken, rather than saved and failing.
        Some(local) => {
            let local = port(local)?;
            if !free(local) {
                return Err(AppError::Validation(format!(
                    "le port {local} de ce PC est pris (ou réservé) : choisis-en un autre, ou laisse vide"
                )));
            }
            local
        }
        None => {
            let kept: Vec<u16> = hosts
                .iter()
                .flat_map(|host| host.port_forwards.iter().map(|forward| forward.local_port))
                .collect();
            match pick_local_port(remote_port, &kept, free) {
                Some(local) => local,
                None => any_free_port()?,
            }
        }
    };
    let same = |forward: &PortForward| {
        forward.local_port == local_port && forward.remote_host == remote_host && forward.remote_port == remote_port
    };
    if host.port_forwards.iter().any(same) {
        return Err(AppError::Validation("cette redirection existe déjà".into()));
    }
    let forward = PortForward {
        id: uuid::Uuid::new_v4().to_string(),
        local_port,
        remote_host,
        remote_port,
        auto_start,
    };
    let saved = forward.clone();
    list.update(host_id, move |host| host.port_forwards.push(saved))?;
    Ok(forward)
}

/// Stop the forward and forget it.
pub fn remove(list: &HostList, host_id: &str, forward_id: &str) -> AppResult<()> {
    stop(host_id, forward_id);
    list.update(host_id, |host| host.port_forwards.retain(|forward| forward.id != forward_id))?;
    Ok(())
}

/// Start the forward with the app, or not.
pub fn set_auto_start(list: &HostList, host_id: &str, forward_id: &str, auto_start: bool) -> AppResult<PortForward> {
    let host = list.update(host_id, |host| {
        if let Some(forward) = host.port_forwards.iter_mut().find(|forward| forward.id == forward_id) {
            forward.auto_start = auto_start;
        }
    })?;
    find(&host, forward_id).cloned()
}

/// The host's forwards and how each runs now.
pub fn states(host: &RemoteHost) -> Vec<ForwardState> {
    let mut entries = entries();
    host.port_forwards
        .iter()
        .map(|forward| {
            let key = (host.id.clone(), forward.id.clone());
            let (state, message) = match entries.get_mut(&key) {
                None => (State::Stopped, None),
                Some(Entry::Failed(why)) => (State::Error, Some(why.clone())),
                Some(Entry::Running(running)) => match running.child.try_wait() {
                    Ok(None) if running.ready => {
                        let refused = lock(&running.refused).is_some_and(|at| at.elapsed() < REFUSED_SHOWS);
                        (State::Running, refused.then(|| nothing_answers(forward)))
                    }
                    Ok(None) => (State::Starting, None),
                    _ => {
                        let why = ended(&lock(&running.said), running.ready, forward.local_port);
                        entries.insert(key, Entry::Failed(why.clone()));
                        (State::Error, Some(why))
                    }
                },
            };
            ForwardState {
                forward: forward.clone(),
                state,
                message,
            }
        })
        .collect()
}

/// What the ssh being started says while it starts.
struct Watch {
    /// Its ssh, as the system knows it: a later start's is another.
    pid: u32,
    /// Tailscale SSH asked to sign in again.
    asked: Arc<AtomicBool>,
}

/// Start the host's forward, logged in as `user` (ssh's default when
/// `None`), and wait until its port answers here, or it failed: then why,
/// kept for its state too. Running already: nothing to do.
pub fn start(host: &RemoteHost, user: Option<&str>, forward_id: &str) -> AppResult<()> {
    let forward = find(host, forward_id)?.clone();
    let key = (host.id.clone(), forward.id.clone());
    match spawn(host, user, &forward, &key) {
        Ok(Some(watch)) => wait_open(host, &forward, &key, &watch),
        Ok(None) => Ok(()),
        Err(err) => {
            // Shown on its line; a forward that runs keeps running.
            let mut entries = entries();
            if !runs(entries.get_mut(&key)) {
                entries.insert(key, Entry::Failed(err.to_string()));
            }
            Err(err)
        }
    }
}

/// Start ssh for the forward, unless it runs already (`None`).
fn spawn(host: &RemoteHost, user: Option<&str>, forward: &PortForward, key: &Key) -> AppResult<Option<Watch>> {
    if host.local {
        return Err(AppError::Validation(LOCAL_NOTE.into()));
    }
    if host.wsl_distro.is_some() {
        return Err(AppError::Validation(WSL_NOTE.into()));
    }
    let settings = crate::settings::load()?;
    if crate::ssh::key_locked(host, &settings) {
        return Err(AppError::Validation(
            "la clé SSH est verrouillée : déverrouille-la (Accès SSH, plus haut)".into(),
        ));
    }
    // Checked again: the file may have been changed by hand.
    let remote_host = target_host(Some(&forward.remote_host))?;
    if forward.local_port == 0 || forward.remote_port == 0 {
        return Err(AppError::Validation("port 0".into()));
    }
    let spec = forward_spec(forward.local_port, &remote_host, forward.remote_port);
    let words = ssh_words(spec, crate::ssh::login_words(host, user, &settings)?);

    let mut entries = entries();
    if QUITTING.load(Ordering::SeqCst) {
        return Err(AppError::Validation("l'app se ferme".into()));
    }
    if runs(entries.get_mut(key)) {
        return Ok(None);
    }
    if !port_free(forward.local_port) {
        return Err(AppError::Validation(taken(forward.local_port)));
    }
    let mut command = Command::new("ssh");
    command
        .args(&words)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = crate::ssh::hidden(&mut command)
        .spawn()
        .map_err(|err| AppError::Io(std::io::Error::other(format!("ssh: {err}. OpenSSH est-il installé ?"))))?;
    let said = Arc::new(Mutex::new(String::new()));
    let refused = Arc::new(Mutex::new(None));
    let asked = Arc::new(AtomicBool::new(false));
    if let Some(stderr) = child.stderr.take() {
        let (said, refused, asked, host) = (said.clone(), refused.clone(), asked.clone(), host.clone());
        // Read until ssh ends, so it never waits on a full pipe.
        std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(stderr);
            let mut bytes = Vec::new();
            while reader.read_until(b'\n', &mut bytes).unwrap_or(0) > 0 {
                let line = String::from_utf8_lossy(&bytes).trim_end().to_owned();
                bytes.clear();
                if let Some(url) = crate::ssh::check_url(&line) {
                    asked.store(true, Ordering::Relaxed);
                    crate::ssh::events::check(&host, &url);
                }
                if nothing_there(&line) {
                    *lock(&refused) = Some(Instant::now());
                    continue;
                }
                if !says_why(&line) {
                    continue;
                }
                let mut said = lock(&said);
                if said.len() < 4000 {
                    said.push_str(&line);
                    said.push('\n');
                }
            }
        });
    }
    let pid = child.id();
    entries.insert(
        key.clone(),
        Entry::Running(Running {
            child,
            ready: false,
            said,
            refused,
        }),
    );
    Ok(Some(Watch { pid, asked }))
}

/// Wait until the forward's port answers here (ssh got in), ssh stopped, or
/// too long. Stopped by the user meanwhile: fine.
fn wait_open(host: &RemoteHost, forward: &PortForward, key: &Key, watch: &Watch) -> AppResult<()> {
    let started = Instant::now();
    let result = loop {
        std::thread::sleep(Duration::from_millis(150));
        let answers = answers(forward.local_port);
        let mut held = entries();
        let running = match held.get_mut(key) {
            Some(Entry::Running(running)) if running.child.id() == watch.pid => running,
            // Stopped meanwhile, or started again: not this wait's.
            _ => break Ok(()),
        };
        let exited = !matches!(running.child.try_wait(), Ok(None));
        if !exited && answers {
            running.ready = true;
            break Ok(());
        }
        // Waiting on Tailscale SSH's check: as long as ssh does.
        let wait = if watch.asked.load(Ordering::Relaxed) { crate::ssh::CHECK_WAIT } else { OPEN_WAIT };
        if !exited && started.elapsed() <= wait {
            continue;
        }
        if !exited {
            let _ = running.child.kill();
            let _ = running.child.wait();
        }
        drop(held);
        // ssh's last words.
        std::thread::sleep(Duration::from_millis(100));
        let mut held = entries();
        let running = match held.get_mut(key) {
            Some(Entry::Running(running)) if running.child.id() == watch.pid => running,
            _ => break Ok(()),
        };
        let said = lock(&running.said).trim().to_owned();
        let why = if exited || !said.is_empty() {
            ended(&said, false, forward.local_port)
        } else {
            "la machine ne répond pas (délai dépassé)".to_owned()
        };
        held.insert(key.clone(), Entry::Failed(why.clone()));
        break Err(AppError::Remote {
            code: "offline".into(),
            message: why,
        });
    };
    if watch.asked.load(Ordering::Relaxed) {
        crate::ssh::events::check_done(host);
    }
    result
}

/// Stop the forward, if it runs; forget why it failed, if it did.
pub fn stop(host_id: &str, forward_id: &str) {
    let removed = entries().remove(&(host_id.to_owned(), forward_id.to_owned()));
    end(removed.into_iter());
}

/// Stop the host's forwards (the host was removed).
pub fn stop_host(host_id: &str) {
    let removed: Vec<Entry> = {
        let mut entries = entries();
        let keys: Vec<Key> = entries.keys().filter(|(host, _)| host == host_id).cloned().collect();
        keys.iter().filter_map(|key| entries.remove(key)).collect()
    };
    end(removed.into_iter());
}

/// Stop them all: the app quits.
pub fn stop_all() {
    // Set before the lock: a start that takes it after sees it.
    QUITTING.store(true, Ordering::SeqCst);
    let removed: Vec<Entry> = entries().drain().map(|(_, entry)| entry).collect();
    end(removed.into_iter());
}

/// Out of the lock: each ssh is killed and waited on as it drops
/// ([`Running`]'s `Drop`).
fn end(removed: impl Iterator<Item = Entry>) {
    removed.for_each(drop);
}

/// The forwards to start with the app: ticked "au démarrage", on hosts
/// reached over ssh.
pub fn at_launch(list: &HostList) -> Vec<(RemoteHost, String)> {
    list.load()
        .unwrap_or_default()
        .into_iter()
        .filter(|host| host.wsl_distro.is_none() && !host.local)
        .flat_map(|host| {
            host.port_forwards
                .iter()
                .filter(|forward| forward.auto_start)
                .map(|forward| (host.clone(), forward.id.clone()))
                .collect::<Vec<_>>()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(id: &str) -> RemoteHost {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "label": id,
            "hostname": id,
            "addresses": ["100.1.2.3:7443"],
            "fingerprint": "ab".repeat(32),
            "clientId": "c",
            "pairedAt": "2026-12-01T00:00:00Z",
        }))
        .unwrap()
    }

    fn list_with(hosts: &[RemoteHost]) -> (tempfile::TempDir, HostList) {
        let dir = tempfile::tempdir().unwrap();
        let list = HostList::at(dir.path().join("remote-hosts.json"));
        for host in hosts {
            list.add(host.clone()).unwrap();
        }
        (dir, list)
    }

    #[test]
    fn takes_ports_from_1_to_65535() {
        assert_eq!(port(1).unwrap(), 1);
        assert_eq!(port(65535).unwrap(), 65535);
        assert!(port(0).is_err());
        assert!(port(65536).is_err());
        assert!(port(u32::MAX).is_err());
    }

    #[test]
    fn takes_plain_host_names_only() {
        assert_eq!(target_host(None).unwrap(), "localhost");
        assert_eq!(target_host(Some("  ")).unwrap(), "localhost");
        assert_eq!(target_host(Some("127.0.0.1")).unwrap(), "127.0.0.1");
        assert_eq!(target_host(Some(" db.internal ")).unwrap(), "db.internal");
        assert_eq!(target_host(Some("[::1]")).unwrap(), "::1");
        assert_eq!(target_host(Some("fd7a:115c:a1e0::1")).unwrap(), "fd7a:115c:a1e0::1");
        for bad in ["-oProxyCommand=x", "a b", "a;rm -rf ~", "$(id)", "`id`", "a|b", ".hidden", "a'b", "a\"b", "x\ny", "[-x]"] {
            assert!(target_host(Some(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn builds_the_forward() {
        assert_eq!(forward_spec(8080, "localhost", 80), "127.0.0.1:8080:localhost:80");
        assert_eq!(forward_spec(3000, "::1", 3000), "127.0.0.1:3000:[::1]:3000");
        let words = ssh_words(
            forward_spec(3000, "localhost", 3000),
            vec!["-i".into(), "key".into(), "--".into(), "me@vps".into()],
        );
        assert_eq!(words.first().map(String::as_str), Some("-N"));
        assert!(words.contains(&"ExitOnForwardFailure=yes".to_owned()));
        assert!(words.contains(&"BatchMode=yes".to_owned()));
        let at = |word: &str| words.iter().position(|each| each == word).unwrap();
        assert_eq!(words[at("-L") + 1], "127.0.0.1:3000:localhost:3000");
        // The forward comes before `--`; the host is the last word, and no
        // command follows it.
        assert!(at("-L") < at("--"));
        assert_eq!(words.last().map(String::as_str), Some("me@vps"));
    }

    #[test]
    fn picks_the_same_port_or_the_next_free_one() {
        let all_free = |_: u16| true;
        assert_eq!(pick_local_port(3000, &[], all_free), Some(3000));
        assert_eq!(pick_local_port(3000, &[3000, 3001], all_free), Some(3002));
        assert_eq!(pick_local_port(3000, &[], |port| port != 3000), Some(3001));
        // 80: only an administrator may open it here.
        assert_eq!(pick_local_port(80, &[], |port| port >= 1024), Some(8080));
        assert_eq!(pick_local_port(80, &[], all_free), Some(80));
        assert_eq!(pick_local_port(65535, &[], |_| false), None);
        assert_eq!(pick_local_port(65535, &[65535], all_free), None);
    }

    #[test]
    fn says_why_ssh_stopped() {
        let taken = "bind [127.0.0.1]:3000: Address already in use\r\n\
                     channel_setup_fwd_listener_tcpip: cannot listen to port: 3000\r\n\
                     Could not request local forwarding.\r\n";
        assert!(ended(taken, false, 3000).contains("port 3000 de ce PC est pris"));
        assert!(ended("me@vps: Permission denied (publickey).", false, 3000).contains("refuse la clé"));
        assert_eq!(
            ended("ssh: connect to host vps port 22: Connection timed out\n", false, 1),
            "ssh: connect to host vps port 22: Connection timed out"
        );
        assert_eq!(ended("", false, 1), "ssh s'est arrêté");
        assert!(ended("Timeout, server vps not responding.", true, 1).starts_with("connexion coupée : "));
    }

    #[test]
    fn hears_when_nothing_answers_on_the_host() {
        assert!(nothing_there("channel 2: open failed: connect failed: Connection refused"));
        assert!(nothing_there("connect_to localhost port 3000: failed."));
        assert!(!nothing_there("Warning: Permanently added 'vps' (ED25519) to the list of known hosts."));
        let forward = |remote_host: &str| PortForward {
            id: "f".into(),
            local_port: 3000,
            remote_host: remote_host.into(),
            remote_port: 3000,
            auto_start: false,
        };
        assert_eq!(nothing_answers(&forward("localhost")), "rien ne répond sur localhost:3000 côté machine");
        assert_eq!(nothing_answers(&forward("::1")), "rien ne répond sur [::1]:3000 côté machine");
    }

    #[test]
    fn keeps_only_what_says_why_ssh_stopped() {
        assert!(says_why("ssh: connect to host vps port 22: Connection timed out"));
        assert!(!says_why("Warning: Permanently added 'vps' (ED25519) to the list of known hosts."));
        assert!(!says_why("# Tailscale SSH requires an additional check."));
        assert!(!says_why("  "));
    }

    #[test]
    fn hosts_saved_before_forwards_load_without_any() {
        let host = host("a");
        assert!(host.port_forwards.is_empty());
        let forward: PortForward = serde_json::from_value(serde_json::json!({
            "id": "f", "localPort": 3000, "remoteHost": "localhost", "remotePort": 3000,
        }))
        .unwrap();
        assert!(!forward.auto_start);
    }

    #[test]
    fn adds_changes_and_removes_forwards() {
        let (_dir, list) = list_with(&[host("a"), host("b")]);
        let all_free = |_: u16| true;
        let first = add_with(&list, "a", 3000, None, None, false, all_free).unwrap();
        assert_eq!((first.local_port, first.remote_host.as_str(), first.remote_port), (3000, "localhost", 3000));
        // Port 3000 here is kept by the first one, even on another host.
        let second = add_with(&list, "b", 3000, Some("127.0.0.1"), None, true, all_free).unwrap();
        assert_eq!(second.local_port, 3001);
        // Asked for: taken as is.
        let third = add_with(&list, "a", 5432, Some("db"), Some(15432), false, all_free).unwrap();
        assert_eq!(third.local_port, 15432);
        assert!(add_with(&list, "a", 5432, Some("db"), Some(15432), false, all_free).is_err());
        assert!(add_with(&list, "a", 0, None, None, false, all_free).is_err());
        assert!(add_with(&list, "a", 80, Some("-oProxyCommand=x"), None, false, all_free).is_err());
        assert!(add_with(&list, "a", 80, None, Some(70000), false, all_free).is_err());
        // A port here asked for and taken: refused, not saved to fail.
        let taken = add_with(&list, "a", 8000, None, Some(8000), false, |port| port != 8000);
        assert!(taken.unwrap_err().to_string().contains("le port 8000 de ce PC est pris"));
        assert!(add_with(&list, "nope", 80, None, None, false, all_free).is_err());
        assert_eq!(list.find("a").unwrap().port_forwards.len(), 2);

        assert!(set_auto_start(&list, "a", &first.id, true).unwrap().auto_start);
        assert!(set_auto_start(&list, "a", "nope", true).is_err());
        let mut launch: Vec<String> = at_launch(&list).into_iter().map(|(host, id)| format!("{}/{id}", host.id)).collect();
        launch.sort();
        let mut expected = vec![format!("a/{}", first.id), format!("b/{}", second.id)];
        expected.sort();
        assert_eq!(launch, expected);

        remove(&list, "a", &first.id).unwrap();
        let left: Vec<String> = list.find("a").unwrap().port_forwards.into_iter().map(|forward| forward.id).collect();
        assert_eq!(left, vec![third.id]);
    }

    #[test]
    fn wsl_hosts_need_no_forward() {
        let mut wsl = host("w");
        wsl.wsl_distro = Some("Ubuntu".into());
        wsl.port_forwards.push(PortForward {
            id: "f".into(),
            local_port: 3000,
            remote_host: "localhost".into(),
            remote_port: 3000,
            auto_start: true,
        });
        let (_dir, list) = list_with(&[wsl.clone()]);
        assert!(add_with(&list, "w", 3000, None, None, false, |_| true).is_err());
        assert!(at_launch(&list).is_empty());
        assert!(start(&wsl, None, "f").is_err());
        assert_eq!(states(&wsl)[0].state, State::Error);
        stop("w", "f");
        assert_eq!(states(&wsl)[0].state, State::Stopped);
    }

    #[test]
    fn a_stopped_forward_shows_as_stopped() {
        let mut host = host("s");
        host.port_forwards.push(PortForward {
            id: "f".into(),
            local_port: 3000,
            remote_host: "localhost".into(),
            remote_port: 3000,
            auto_start: false,
        });
        let now = states(&host);
        assert_eq!(now.len(), 1);
        assert_eq!(now[0].state, State::Stopped);
        assert_eq!(now[0].message, None);
        let json = serde_json::to_value(&now[0]).unwrap();
        assert_eq!(json["localPort"], 3000);
        assert_eq!(json["state"], "stopped");
        assert!(start(&host, None, "nope").is_err());
    }
}
