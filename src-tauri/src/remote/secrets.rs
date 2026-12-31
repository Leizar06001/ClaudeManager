//! Where a remote host's token is kept: the OS credential store (Windows
//! Credential Manager, macOS Keychain, Linux Secret Service: GNOME Keyring or
//! KWallet), service `claude-manager.remote-host`, account = the host's id.
//!
//! Linux: up to 0.5.3 the tokens went to the kernel keyring, which a reboot
//! empties. One still there is moved to the Secret Service when read; the
//! kernel keyring is only used when there's no Secret Service at all.
//!
//! Inspired by remote-control-conductor (MIT, see THIRD_PARTY_NOTICES.md),
//! which goes through `/usr/bin/security` on macOS.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use crate::error::{AppError, AppResult};

pub const SERVICE: &str = "claude-manager.remote-host";

pub trait SecretStore: Send + Sync {
    fn get(&self, host_id: &str) -> AppResult<Option<String>>;
    fn set(&self, host_id: &str, token: &str) -> AppResult<()>;
    fn delete(&self, host_id: &str) -> AppResult<()>;
}

/// The store the app uses: the OS store, or memory under test.
pub fn store() -> &'static dyn SecretStore {
    static STORE: OnceLock<Box<dyn SecretStore>> = OnceLock::new();
    STORE
        .get_or_init(|| {
            if cfg!(test) {
                Box::new(MemoryStore::default())
            } else {
                Box::new(OsStore::default())
            }
        })
        .as_ref()
}

fn store_error(error: keyring::Error) -> AppError {
    AppError::Io(std::io::Error::other(format!(
        "credential store: {error}"
    )))
}

/// Tokens read once are kept in memory, so listing a host's sessions every
/// few seconds doesn't hit the credential store every time.
#[derive(Default)]
pub struct OsStore {
    cache: Mutex<HashMap<String, String>>,
}

impl SecretStore for OsStore {
    fn get(&self, host_id: &str) -> AppResult<Option<String>> {
        if let Some(token) = self
            .cache
            .lock()
            .ok()
            .and_then(|cache| cache.get(host_id).cloned())
        {
            return Ok(Some(token));
        }
        let entry = keyring::Entry::new(SERVICE, host_id).map_err(store_error)?;
        let token = match entry.get_password() {
            Ok(token) if !token.is_empty() => token,
            Ok(_) | Err(keyring::Error::NoEntry) => match kernel_get(host_id) {
                // Kept there by an older version: moved to the store that lasts.
                Some(token) => {
                    if entry.set_password(&token).is_ok() {
                        kernel_delete(host_id);
                    }
                    token
                }
                None => return Ok(None),
            },
            // No Secret Service: the kernel keyring, if it has it.
            Err(error) => kernel_get(host_id).ok_or_else(|| store_error(error))?,
        };
        if let Ok(mut cache) = self.cache.lock() {
            cache.insert(host_id.to_owned(), token.clone());
        }
        Ok(Some(token))
    }

    fn set(&self, host_id: &str, token: &str) -> AppResult<()> {
        if let Err(error) = keyring::Entry::new(SERVICE, host_id).and_then(|entry| entry.set_password(token)) {
            // No Secret Service: the kernel keyring, until the next reboot, is better than nothing.
            if !kernel_set(host_id, token) {
                return Err(store_error(error));
            }
        }
        if let Ok(mut cache) = self.cache.lock() {
            cache.insert(host_id.to_owned(), token.to_owned());
        }
        Ok(())
    }

    fn delete(&self, host_id: &str) -> AppResult<()> {
        if let Ok(mut cache) = self.cache.lock() {
            cache.remove(host_id);
        }
        kernel_delete(host_id);
        match keyring::Entry::new(SERVICE, host_id).and_then(|entry| entry.delete_credential()) {
            // Missing is fine: the goal is that it isn't there.
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(store_error(error)),
        }
    }
}

/// The token in the Linux kernel keyring (where 0.5.3 and before kept it).
#[cfg(target_os = "linux")]
fn kernel_entry(host_id: &str) -> Option<keyring::Entry> {
    let credential = keyring::keyutils::KeyutilsCredential::new_with_target(None, SERVICE, host_id).ok()?;
    Some(keyring::Entry::new_with_credential(Box::new(credential)))
}

#[cfg(target_os = "linux")]
fn kernel_get(host_id: &str) -> Option<String> {
    kernel_entry(host_id)?.get_password().ok().filter(|token| !token.is_empty())
}

#[cfg(target_os = "linux")]
fn kernel_set(host_id: &str, token: &str) -> bool {
    kernel_entry(host_id).is_some_and(|entry| entry.set_password(token).is_ok())
}

#[cfg(target_os = "linux")]
fn kernel_delete(host_id: &str) {
    if let Some(entry) = kernel_entry(host_id) {
        let _ = entry.delete_credential();
    }
}

#[cfg(not(target_os = "linux"))]
fn kernel_get(_: &str) -> Option<String> {
    None
}

#[cfg(not(target_os = "linux"))]
fn kernel_set(_: &str, _: &str) -> bool {
    false
}

#[cfg(not(target_os = "linux"))]
fn kernel_delete(_: &str) {}

#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, host_id: &str) -> AppResult<Option<String>> {
        Ok(self.0.lock().ok().and_then(|map| map.get(host_id).cloned()))
    }

    fn set(&self, host_id: &str, token: &str) -> AppResult<()> {
        if let Ok(mut map) = self.0.lock() {
            map.insert(host_id.to_owned(), token.to_owned());
        }
        Ok(())
    }

    fn delete(&self, host_id: &str) -> AppResult<()> {
        if let Ok(mut map) = self.0.lock() {
            map.remove(host_id);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Against this computer's real store (`--ignored`): a token kept by an
    /// older version in the kernel keyring moves to the Secret Service.
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore]
    fn moves_old_tokens_to_the_secret_service() {
        let id = format!("cm-test-{}", std::process::id());
        assert!(kernel_set(&id, "old-token"));
        let store = OsStore::default();
        assert_eq!(store.get(&id).unwrap().as_deref(), Some("old-token"));
        assert_eq!(kernel_get(&id), None);
        // Read again from the Secret Service itself, not the cache.
        assert_eq!(OsStore::default().get(&id).unwrap().as_deref(), Some("old-token"));
        store.delete(&id).unwrap();
        assert_eq!(OsStore::default().get(&id).unwrap(), None);
    }
}
