//! SSH tunnels to hosts whose server listens on the host itself only (the
//! install script's "SSH only" mode). The app opens `ssh -L` from a free
//! port on this computer to the server's port on the host, then talks to
//! the server through it, with the same pinned certificate. One tunnel per
//! host, opened when first needed and again if ssh stopped; all of them
//! close with the app.

use std::collections::HashMap;
use std::io::BufRead;
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};
use crate::remote::hosts::RemoteHost;

struct Tunnel {
    child: Child,
    local_port: u16,
}

fn tunnels() -> &'static Mutex<HashMap<String, Tunnel>> {
    static TUNNELS: OnceLock<Mutex<HashMap<String, Tunnel>>> = OnceLock::new();
    TUNNELS.get_or_init(Default::default)
}

/// How long ssh gets to open the tunnel (Tailscale SSH's check aside).
const OPEN_WAIT: Duration = Duration::from_secs(15);

/// A port on this computer nobody listens on.
fn free_port() -> AppResult<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port())
}

fn answers(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(300)).is_ok()
}

/// The address on this computer that reaches the server on `host`: its
/// tunnel's, opened if need be.
pub fn address(host: &RemoteHost, remote_port: u16) -> AppResult<String> {
    if let Some(port) = running(&host.id) {
        return Ok(format!("127.0.0.1:{port}"));
    }
    // Opened without holding the lock: other hosts' tunnels don't wait on
    // this one (which may wait minutes on Tailscale SSH's check).
    let mut opened = open(host, remote_port)?;
    let mut tunnels = tunnels().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(other) = tunnels.get_mut(&host.id) {
        // Another request opened one meanwhile: that one, and ours closes.
        if matches!(other.child.try_wait(), Ok(None)) {
            let _ = opened.child.kill();
            let _ = opened.child.wait();
            return Ok(format!("127.0.0.1:{}", other.local_port));
        }
    }
    let address = format!("127.0.0.1:{}", opened.local_port);
    tunnels.insert(host.id.clone(), opened);
    Ok(address)
}

/// The local port of the host's tunnel, if it runs.
pub fn running(host_id: &str) -> Option<u16> {
    let mut tunnels = tunnels().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let tunnel = tunnels.get_mut(host_id)?;
    if matches!(tunnel.child.try_wait(), Ok(None)) {
        return Some(tunnel.local_port);
    }
    tunnels.remove(host_id);
    None
}

fn open(host: &RemoteHost, remote_port: u16) -> AppResult<Tunnel> {
    let settings = crate::settings::load()?;
    let local_port = free_port()?;
    let mut command = Command::new("ssh");
    command
        .args([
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
        ])
        .arg(format!("127.0.0.1:{local_port}:127.0.0.1:{remote_port}"))
        .args(crate::ssh::login_words(host, host.ssh_user.as_deref(), &settings)?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = crate::ssh::hidden(&mut command)
        .spawn()
        .map_err(|err| AppError::Io(std::io::Error::other(format!("ssh: {err}. Is OpenSSH installed?"))))?;
    // What ssh says: kept for errors, and Tailscale SSH's check passed on.
    let said = Arc::new(Mutex::new(String::new()));
    let asked = Arc::new(std::sync::atomic::AtomicBool::new(false));
    if let Some(stderr) = child.stderr.take() {
        let (said, asked, host) = (said.clone(), asked.clone(), host.clone());
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(stderr).lines().map_while(Result::ok) {
                if let Some(url) = crate::ssh::check_url(&line) {
                    asked.store(true, std::sync::atomic::Ordering::Relaxed);
                    crate::ssh::events::check(&host, &url);
                }
                let mut said = said.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                if said.len() < 4000 {
                    said.push_str(&line);
                    said.push('\n');
                }
            }
        });
    }
    let started = Instant::now();
    loop {
        if answers(local_port) {
            if asked.load(std::sync::atomic::Ordering::Relaxed) {
                crate::ssh::events::check_done(host);
            }
            return Ok(Tunnel { child, local_port });
        }
        if let Ok(Some(_)) = child.try_wait() {
            std::thread::sleep(Duration::from_millis(100));
            let said = said.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).trim().to_owned();
            return Err(failed(host, &said));
        }
        // Waiting on Tailscale SSH's check: as long as ssh does.
        let wait = if asked.load(std::sync::atomic::Ordering::Relaxed) { crate::ssh::CHECK_WAIT } else { OPEN_WAIT };
        if started.elapsed() > wait {
            let _ = child.kill();
            let said = said.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).trim().to_owned();
            return Err(failed(host, &said));
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn failed(host: &RemoteHost, said: &str) -> AppError {
    let why = match crate::ssh::access(false, said) {
        crate::ssh::SshAccess::AsksPassword | crate::ssh::SshAccess::KeyRefused => {
            "la machine refuse la clé : installe-la (page de la machine, Accès SSH)".to_owned()
        }
        crate::ssh::SshAccess::HostKeyChanged => "la clé SSH de la machine a changé".to_owned(),
        crate::ssh::SshAccess::Unreachable(said) => said,
        _ => "ssh s'est arrêté".to_owned(),
    };
    AppError::Remote {
        code: "offline".into(),
        message: format!("Tunnel SSH vers {} impossible : {why}", host.label),
    }
}

/// Close the host's tunnel, if open (the host was removed, or no longer
/// goes through one).
pub fn close(host_id: &str) {
    let mut tunnels = tunnels().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(mut tunnel) = tunnels.remove(host_id) {
        let _ = tunnel.child.kill();
        let _ = tunnel.child.wait();
    }
}

/// Close them all: the app quits.
pub fn close_all() {
    let mut tunnels = tunnels().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for (_, mut tunnel) in tunnels.drain() {
        let _ = tunnel.child.kill();
        let _ = tunnel.child.wait();
    }
}

/// Pure: the server's port on the host, from the addresses a pairing code
/// gave (the port of the first one), else the default.
pub fn remote_port(addresses: &[String]) -> u16 {
    addresses
        .iter()
        .find_map(|address| address.rsplit_once(':').and_then(|(_, port)| port.parse().ok()))
        .unwrap_or(7443)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_port_from_the_code() {
        assert_eq!(remote_port(&["atelier:7500".into(), "100.1.2.3:7443".into()]), 7500);
        assert_eq!(remote_port(&["[fd7a:115c:a1e0::1]:7444".into()]), 7444);
        assert_eq!(remote_port(&[]), 7443);
        assert_eq!(remote_port(&["atelier".into()]), 7443);
    }

    #[test]
    fn finds_a_free_port() {
        let port = free_port().unwrap();
        assert!(port > 0);
        assert!(!answers(port));
    }
}
