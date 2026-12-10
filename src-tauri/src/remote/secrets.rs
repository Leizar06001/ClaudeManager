//! Where a remote host's token is kept: the OS credential store (Windows
//! Credential Manager, macOS Keychain, Linux kernel keyring), service
//! `claude-manager.remote-host`, account = the host's id.
//!
//! Inspired by remote-control-conductor (MIT, see THIRD_PARTY_NOTICES.md),
//! which goes through `/usr/bin/security` on macOS.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use crate::error::{AppError, AppResult};

const SERVICE: &str = "claude-manager.remote-host";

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
            Ok(_) | Err(keyring::Error::NoEntry) => return Ok(None),
            Err(error) => return Err(store_error(error)),
        };
        if let Ok(mut cache) = self.cache.lock() {
            cache.insert(host_id.to_owned(), token.clone());
        }
        Ok(Some(token))
    }

    fn set(&self, host_id: &str, token: &str) -> AppResult<()> {
        keyring::Entry::new(SERVICE, host_id)
            .and_then(|entry| entry.set_password(token))
            .map_err(store_error)?;
        if let Ok(mut cache) = self.cache.lock() {
            cache.insert(host_id.to_owned(), token.to_owned());
        }
        Ok(())
    }

    fn delete(&self, host_id: &str) -> AppResult<()> {
        if let Ok(mut cache) = self.cache.lock() {
            cache.remove(host_id);
        }
        match keyring::Entry::new(SERVICE, host_id).and_then(|entry| entry.delete_credential()) {
            // Missing is fine: the goal is that it isn't there.
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(store_error(error)),
        }
    }
}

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
