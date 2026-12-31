//! Adapted from remote-control-conductor (MIT, see THIRD_PARTY_NOTICES.md).
//!
//! The remote hosts this computer has paired with, in `remote-hosts.json` in
//! the app data folder. Their tokens are not here: they live in the OS credential store
//! (see [`super::secrets`]).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHost {
    /// Ours, not the server's: a host keeps its id if its addresses change.
    pub id: String,
    /// What the sidebar calls it. The server's host name unless renamed.
    pub label: String,
    pub hostname: String,
    /// `host:port` candidates from the pairing code, best first.
    pub addresses: Vec<String>,
    /// SHA-256 of the server's certificate, lowercase hex: the only
    /// certificate this host is trusted with.
    pub fingerprint: String,
    /// What the server calls this computer, for `remote-control-conductor-server revoke`.
    pub client_id: String,
    pub paired_at: String,
    /// The address that last answered, tried first next time.
    #[serde(default)]
    pub last_good_address: Option<String>,
    /// How this app shows each of the host's accounts as a profile, by
    /// account name. Only the look lives here: the account itself, its
    /// sign-in and sessions, are the host's.
    #[serde(default)]
    pub profiles: std::collections::BTreeMap<String, RemoteProfileLook>,
    /// Who to log in as for "Open in SSH"; ssh's default (this computer's
    /// user name) when `None`.
    #[serde(default)]
    pub ssh_user: Option<String>,
    /// The private key ssh uses for this host; the app's default when `None`.
    #[serde(default)]
    pub ssh_key: Option<String>,
    /// How ssh gets in: with a key, or through Tailscale SSH.
    #[serde(default)]
    pub ssh_via: SshVia,
    /// The address ssh uses, when the host's name doesn't do (`None`: its
    /// name).
    #[serde(default)]
    pub ssh_host: Option<String>,
    /// The server listens on the host itself only: the app goes through an
    /// SSH tunnel to this port there.
    #[serde(default)]
    pub tunnel_port: Option<u16>,
    /// A WSL distribution on this PC: reached on 127.0.0.1, and through
    /// `wsl.exe` where other hosts take ssh.
    #[serde(default)]
    pub wsl_distro: Option<String>,
    /// The computer the app runs on (Linux, macOS): reached on 127.0.0.1, and its
    /// shells, files and commands run right here, as this user: no ssh.
    #[serde(default)]
    pub local: bool,
    /// The icon the app shows for it: a name from the app's own list, one
    /// picked when the host is added (`None` for hosts paired before).
    #[serde(default)]
    pub icon: Option<String>,
    /// Ports of this computer that lead, through ssh, to ports on the host
    /// (see [`crate::port_forward`]).
    #[serde(default)]
    pub port_forwards: Vec<crate::port_forward::PortForward>,
}

/// How ssh gets into a host.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SshVia {
    /// OpenSSH on the host, with a key.
    #[default]
    Key,
    /// Tailscale SSH, to the host's Tailscale address: Tailscale says who
    /// gets in, and in check mode asks to sign in again now and then.
    Tailscale,
}

/// How a remote profile looks in the sidebar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProfileLook {
    /// `#rrggbb`, as local profiles have.
    pub color: String,
}

impl RemoteHost {
    /// Addresses in the order to try them: the one that last worked first.
    pub fn addresses_to_try(&self) -> Vec<String> {
        let mut ordered: Vec<String> = self.last_good_address.iter().cloned().collect();
        ordered.extend(
            self.addresses
                .iter()
                .filter(|address| Some(*address) != self.last_good_address.as_ref())
                .cloned(),
        );
        ordered
    }
}

/// Held across a load, change and save, so two commands can't each drop the
/// other's change.
static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct HostList {
    path: PathBuf,
}

impl HostList {
    pub fn at(path: PathBuf) -> HostList {
        HostList { path }
    }

    /// The app's own list.
    pub fn default_list() -> AppResult<HostList> {
        Ok(HostList::at(
            crate::paths::app_data_dir()?.join("remote-hosts.json"),
        ))
    }

    pub fn load(&self) -> AppResult<Vec<RemoteHost>> {
        match fs::read_to_string(&self.path) {
            Ok(text) if text.trim().is_empty() => Ok(Vec::new()),
            Ok(text) => Ok(serde_json::from_str(&text)?),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(err) => Err(err.into()),
        }
    }

    pub fn find(&self, id: &str) -> AppResult<RemoteHost> {
        self.load()?
            .into_iter()
            .find(|host| host.id == id)
            .ok_or_else(|| AppError::NotFound(format!("remote host {id} not found")))
    }

    pub fn add(&self, host: RemoteHost) -> AppResult<()> {
        let _guard = lock();
        let mut hosts = self.load()?;
        hosts.push(host);
        self.save(&hosts)
    }

    /// Change one host. Returns it as saved.
    pub fn update(&self, id: &str, change: impl FnOnce(&mut RemoteHost)) -> AppResult<RemoteHost> {
        let _guard = lock();
        let mut hosts = self.load()?;
        let host = hosts
            .iter_mut()
            .find(|host| host.id == id)
            .ok_or_else(|| AppError::NotFound(format!("remote host {id} not found")))?;
        change(host);
        let updated = host.clone();
        self.save(&hosts)?;
        Ok(updated)
    }

    pub fn remove(&self, id: &str) -> AppResult<Option<RemoteHost>> {
        let _guard = lock();
        let mut hosts = self.load()?;
        let removed = hosts
            .iter()
            .position(|host| host.id == id)
            .map(|index| hosts.remove(index));
        self.save(&hosts)?;
        Ok(removed)
    }

    fn save(&self, hosts: &[RemoteHost]) -> AppResult<()> {
        atomic_write(&self.path, &serde_json::to_vec_pretty(hosts)?)
    }
}

fn atomic_write(path: &Path, body: &[u8]) -> AppResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::NotFound(format!("path {} has no parent", path.display())))?;
    fs::create_dir_all(parent)?;
    let tmp = parent.join(".remote-hosts.json.tmp");
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(body)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(id: &str) -> RemoteHost {
        RemoteHost {
            id: id.into(),
            label: "xjopa1".into(),
            hostname: "xjopa1".into(),
            addresses: vec!["100.1.2.3:7443".into(), "xjopa1:7443".into()],
            fingerprint: "ab".repeat(32),
            client_id: "c".into(),
            paired_at: "2026-09-22T00:00:00Z".into(),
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
        }
    }

    #[test]
    fn sets_an_icon_by_name_only() {
        let dir = tempfile::tempdir().unwrap();
        let list = HostList::at(dir.path().join("remote-hosts.json"));
        list.add(host("a")).unwrap();
        let set_icon = super::super::set_icon;
        assert_eq!(set_icon(&list, "a", "hard-drive").unwrap().icon.as_deref(), Some("hard-drive"));
        assert_eq!(list.find("a").unwrap().icon.as_deref(), Some("hard-drive"));
        let long = "x".repeat(33);
        for bad in ["", "Server", "../x", "a b", long.as_str()] {
            assert!(set_icon(&list, "a", bad).is_err(), "{bad:?}");
        }
        assert!(set_icon(&list, "nope", "server").is_err());
        assert_eq!(list.find("a").unwrap().icon.as_deref(), Some("hard-drive"));
    }

    #[test]
    fn hosts_saved_before_icons_load_without_one() {
        let mut saved = serde_json::to_value(host("a")).unwrap();
        saved.as_object_mut().unwrap().remove("icon");
        let host: RemoteHost = serde_json::from_value(saved).unwrap();
        assert_eq!(host.icon, None);
    }

    #[test]
    fn adds_updates_and_removes_hosts() {
        let dir = tempfile::tempdir().unwrap();
        let list = HostList::at(dir.path().join("remote-hosts.json"));
        assert!(list.load().unwrap().is_empty());
        list.add(host("a")).unwrap();
        list.add(host("b")).unwrap();
        let renamed = list
            .update("a", |host| host.label = "Linux box".into())
            .unwrap();
        assert_eq!(renamed.label, "Linux box");
        assert_eq!(list.find("a").unwrap().label, "Linux box");
        assert_eq!(list.remove("b").unwrap().map(|h| h.id), Some("b".into()));
        assert_eq!(list.remove("b").unwrap(), None);
        assert_eq!(list.load().unwrap().len(), 1);
        assert!(list.find("b").is_err());
    }

    #[test]
    fn tries_the_address_that_last_worked_first() {
        let mut host = host("a");
        assert_eq!(
            host.addresses_to_try(),
            vec!["100.1.2.3:7443", "xjopa1:7443"]
        );
        host.last_good_address = Some("xjopa1:7443".into());
        assert_eq!(
            host.addresses_to_try(),
            vec!["xjopa1:7443", "100.1.2.3:7443"]
        );
    }

    #[test]
    fn the_default_ssh_user_owns_the_home_folder() {
        use super::super::user_from_home;
        assert_eq!(user_from_home("/home/alex"), Some("alex".into()));
        assert_eq!(user_from_home("/home/alex/"), Some("alex".into()));
        assert_eq!(user_from_home("/root"), Some("root".into()));
        assert_eq!(user_from_home("/"), None);
        assert_eq!(user_from_home("/home/-x"), None);
        assert_eq!(user_from_home("/home/a b"), None);
    }
}
