//! The machines of the user's tailnet, as this computer's Tailscale sees
//! them (no token needed), and which of them run a Claude Manager server.
//! The pairing code of one can be fetched over ssh, rather than copied from
//! its terminal.

use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::remote::hosts::RemoteHost;
use crate::settings::Settings;

/// A device of the tailnet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub name: String,
    /// MagicDNS name, without the trailing dot.
    pub dns_name: String,
    pub addresses: Vec<String>,
    pub os: String,
    pub online: bool,
    pub tags: Vec<String>,
    /// Something answers on the server's port.
    pub server: bool,
}

/// Where the tailscale CLI is: on the PATH, or where its installer puts it.
fn tailscale_cli() -> Option<PathBuf> {
    let name = if cfg!(windows) { "tailscale.exe" } else { "tailscale" };
    let on_path = std::env::var_os("PATH")
        .and_then(|path| std::env::split_paths(&path).map(|dir| dir.join(name)).find(|file| file.is_file()));
    let known: &[&str] = if cfg!(windows) {
        &[r"C:\Program Files\Tailscale\tailscale.exe"]
    } else if cfg!(target_os = "macos") {
        &["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"]
    } else {
        &["/usr/bin/tailscale", "/usr/local/bin/tailscale"]
    };
    on_path.or_else(|| known.iter().map(PathBuf::from).find(|file| file.is_file()))
}

/// Pure: the peers in `tailscale status --json`.
fn peers_from(status: &serde_json::Value) -> Vec<Peer> {
    let text = |value: &serde_json::Value, key: &str| value.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_owned();
    let list = |value: &serde_json::Value, key: &str| -> Vec<String> {
        value
            .get(key)
            .and_then(|v| v.as_array())
            .map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_owned)).collect())
            .unwrap_or_default()
    };
    let mut peers: Vec<Peer> = status
        .get("Peer")
        .and_then(|peers| peers.as_object())
        .map(|peers| {
            peers
                .values()
                .map(|peer| Peer {
                    name: text(peer, "HostName"),
                    dns_name: text(peer, "DNSName").trim_end_matches('.').to_owned(),
                    addresses: list(peer, "TailscaleIPs"),
                    os: text(peer, "OS"),
                    online: peer.get("Online").and_then(|v| v.as_bool()).unwrap_or(false),
                    tags: list(peer, "Tags"),
                    server: false,
                })
                .collect()
        })
        .unwrap_or_default();
    peers.sort_by(|a, b| b.online.cmp(&a.online).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    peers
}

/// The tailnet's devices, and for those online, whether a server answers
/// on `port`.
pub fn peers(port: u16) -> AppResult<Vec<Peer>> {
    let cli = tailscale_cli().ok_or_else(|| AppError::NotFound("Tailscale n'est pas installé sur ce PC.".into()))?;
    let mut command = Command::new(cli);
    command.args(["status", "--json"]).stdin(Stdio::null());
    let output = crate::ssh::hidden(&mut command).output()?;
    if !output.status.success() {
        return Err(AppError::Remote {
            code: "tailscale".into(),
            message: format!("tailscale status : {}", String::from_utf8_lossy(&output.stderr).trim()),
        });
    }
    let status: serde_json::Value = serde_json::from_slice(&output.stdout)?;
    let mut peers = peers_from(&status);
    std::thread::scope(|scope| {
        for peer in peers.iter_mut().filter(|peer| peer.online) {
            scope.spawn(move || {
                peer.server = peer.addresses.iter().filter_map(|ip| ip.parse().ok()).any(|ip| {
                    TcpStream::connect_timeout(&SocketAddr::new(ip, port), Duration::from_millis(1500)).is_ok()
                });
            });
        }
    });
    Ok(peers)
}

/// The script, run over ssh, that has the server make a pairing code.
pub(crate) const PAIR_SCRIPT: &[u8] = br#"bin="$HOME/.local/bin/remote-control-conductor-server"
[ -x "$bin" ] || bin=$(command -v remote-control-conductor-server) || { echo "cm:no-server"; exit 0; }
"$bin" pair
"#;

/// Pure: the code in what `pair` printed.
pub(crate) fn code_in(said: &str) -> Option<String> {
    said.lines()
        .map(str::trim)
        .find(|line| line.starts_with("aip1.") && !line.contains(char::is_whitespace))
        .map(str::to_owned)
}

/// Log into `host` as `user` (ssh's default when `None`) and have its
/// server make a pairing code.
pub fn pairing_code(user: Option<&str>, host: &str, settings: &Settings) -> AppResult<String> {
    let host = host.trim();
    if !crate::ssh::ssh_host_ok(host) {
        return Err(AppError::Validation(format!("{host:?} isn't a host name or an IP address")));
    }
    let target = RemoteHost {
        id: format!("discover-{host}"),
        label: host.to_owned(),
        hostname: host.to_owned(),
        addresses: Vec::new(),
        fingerprint: String::new(),
        client_id: String::new(),
        paired_at: String::new(),
        last_good_address: None,
        profiles: Default::default(),
        ssh_user: user.map(str::to_owned),
        ssh_key: None,
        ssh_via: Default::default(),
        ssh_host: None,
        tunnel_port: None,
        wsl_distro: None,
        local: false,
        icon: None,
        port_forwards: Vec::new(),
    };
    let output = crate::ssh::run_batch(&target, user, settings, "sh -s", PAIR_SCRIPT)?;
    let said = String::from_utf8_lossy(&output.stdout);
    if let Some(code) = code_in(&said) {
        return Ok(code);
    }
    if said.contains("cm:no-server") {
        return Err(AppError::NotFound(
            "Pas de serveur Claude Manager pour cet utilisateur : lance la commande d'installation sur la machine, ou indique l'utilisateur qui le fait tourner.".into(),
        ));
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let why = match crate::ssh::access(output.status.success(), &stderr) {
        crate::ssh::SshAccess::AsksPassword | crate::ssh::SshAccess::KeyRefused => {
            "la machine refuse la clé SSH de ce PC".to_owned()
        }
        crate::ssh::SshAccess::Unreachable(said) => said,
        _ => stderr.trim().lines().last().unwrap_or("pas de code").to_owned(),
    };
    Err(AppError::Remote {
        code: "ssh".into(),
        message: format!("Impossible d'obtenir le code par SSH : {why}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_tailnet() {
        let status = serde_json::json!({
            "Self": { "HostName": "PC", "OS": "windows" },
            "Peer": {
                "nodekey:1": { "HostName": "vps", "DNSName": "vps.tail1234.ts.net.", "TailscaleIPs": ["100.80.1.2", "fd7a:115c:a1e0::2"], "OS": "linux", "Online": false },
                "nodekey:2": { "HostName": "atelier", "DNSName": "atelier.tail1234.ts.net.", "TailscaleIPs": ["100.101.102.103"], "OS": "linux", "Online": true, "Tags": ["tag:claude-host"] },
                "nodekey:3": { "HostName": "Phone", "OS": "android", "Online": true }
            }
        });
        let peers = peers_from(&status);
        let names: Vec<&str> = peers.iter().map(|peer| peer.name.as_str()).collect();
        assert_eq!(names, ["atelier", "Phone", "vps"], "online first, then by name");
        assert_eq!(peers[0].dns_name, "atelier.tail1234.ts.net");
        assert_eq!(peers[0].tags, ["tag:claude-host"]);
        assert_eq!(peers[2].addresses.len(), 2);
        assert!(peers[1].tags.is_empty() && peers[1].addresses.is_empty());
        assert!(peers_from(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn finds_the_code_in_what_pair_says() {
        let said = "In Claude Code on your Mac, run /remote-control-cli-servers pair and paste this.\nIt works once, for the next 10 minutes.\n\naip1.eyJ2IjoxfQ.c2VjcmV0\n\nAddresses:   100.1.2.3:7443\nCertificate: AB:CD\n";
        assert_eq!(code_in(said).as_deref(), Some("aip1.eyJ2IjoxfQ.c2VjcmV0"));
        assert_eq!(code_in("cm:no-server\n"), None);
    }
}
