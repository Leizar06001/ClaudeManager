//! macOS: the app's keychain items stay readable from one version to the next.
//!
//! The app has no Apple signature: the keychain knows it by the fingerprint
//! of its binary, which every version changes, and asks for the Mac's
//! password again ("Toujours autoriser" holds for that version only; opening
//! an item to every app isn't enough either, its partition list still names
//! the fingerprint). But an app reads what it created without a question, and
//! may delete an item it can't read. So the version that leaves hands its
//! items over (a file only this user reads), and the one that starts creates
//! them again as its own, same values, then deletes the file. Installed by
//! hand, with nothing handed over, it asks once.
//!
//! The items: the tokens of the machines (`remote::secrets`) and the key
//! WebKit locks the claude.ai pages' own keys with. WebKit finds that one by
//! its account alone.

use std::collections::HashMap;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use security_framework::item::{ItemAddOptions, ItemAddValue, ItemClass, ItemSearchOptions, Limit, Location, Reference, SearchResult};
use security_framework::os::macos::keychain::SecKeychain;

use crate::error::AppResult;

const NOT_FOUND: i32 = -25300;

struct Item {
    service: Option<&'static str>,
    account: String,
    label: Option<&'static str>,
    comment: Option<&'static str>,
}

enum Read {
    Value(Vec<u8>),
    Missing,
    Refused,
}

impl Item {
    /// Its name in the handed over file.
    fn key(&self) -> String {
        format!("{}/{}", self.service.unwrap_or_default(), self.account)
    }

    fn search(&self) -> ItemSearchOptions {
        let mut search = ItemSearchOptions::new();
        search.class(ItemClass::generic_password()).account(&self.account);
        if let Some(service) = self.service {
            search.service(service);
        }
        search
    }

    fn read(&self) -> Read {
        match self.search().load_data(true).limit(Limit::Max(1)).search() {
            Ok(found) => match found.into_iter().next() {
                Some(SearchResult::Data(value)) => Read::Value(value),
                _ => Read::Missing,
            },
            Err(error) if error.code() == NOT_FOUND => Read::Missing,
            Err(_) => Read::Refused,
        }
    }

    /// Without the system's question: refused where it would ask.
    fn read_quietly(&self) -> Read {
        match SecKeychain::disable_user_interaction() {
            Ok(_quiet) => self.read(),
            Err(_) => Read::Refused,
        }
    }

    /// Created again by this version, which then reads it freely.
    fn own(&self, value: &[u8]) -> bool {
        // Through its reference: `SecItemDelete` (the search's `delete`)
        // refuses an item another version created. Still there, adding fails.
        if let Ok(found) = self.search().load_refs(true).limit(Limit::Max(1)).search() {
            for result in found {
                if let SearchResult::Ref(Reference::KeychainItem(item)) = result {
                    item.delete();
                }
            }
        }
        let mut add = ItemAddOptions::new(ItemAddValue::Data {
            class: ItemClass::generic_password(),
            data: core_foundation::data::CFData::from_buffer(value),
        });
        add.set_account_name(&self.account).set_location(Location::DefaultFileKeychain);
        if let Some(service) = self.service {
            add.set_service(service);
        }
        if let Some(label) = self.label {
            add.set_label(label);
        }
        if let Some(comment) = self.comment {
            add.set_comment(comment);
        }
        add.add().is_ok()
    }
}

fn items() -> Vec<Item> {
    let hosts = crate::remote::hosts::HostList::default_list().and_then(|list| list.load()).unwrap_or_default();
    let mut items = vec![Item {
        service: None,
        account: "com.apple.WebKit.WebCrypto.master+app.claude-manager".into(),
        label: Some("Claude Manager WebCrypto Master Key"),
        comment: Some("Used to encrypt WebCrypto keys in persistent storage, such as IndexedDB"),
    }];
    items.extend(hosts.into_iter().map(|host| Item {
        service: Some(crate::remote::secrets::SERVICE),
        account: host.id,
        label: None,
        comment: None,
    }));
    items
}

fn file() -> AppResult<PathBuf> {
    Ok(crate::paths::app_data_dir()?.join("keychain-handover.json"))
}

type Values = HashMap<String, Vec<u8>>;

fn save(path: &Path, values: &Values) -> AppResult<()> {
    let _ = std::fs::remove_file(path);
    if values.is_empty() {
        return Ok(());
    }
    // A new file, so that its rights are these from the start.
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    file.write_all(&serde_json::to_vec(values).map_err(std::io::Error::other)?)?;
    Ok(())
}

fn hand_over_items(items: &[Item], path: &Path) -> AppResult<()> {
    let values = items
        .iter()
        .filter_map(|item| match item.read_quietly() {
            Read::Value(value) => Some((item.key(), value)),
            _ => None,
        })
        .collect();
    save(path, &values)
}

/// `ask`: the system may ask for the password for what wasn't handed over.
fn take_over_items(items: &[Item], path: &Path, ask: bool) {
    let handed: Values = std::fs::read(path).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
    let mut lost = Values::new();
    for item in items {
        let known = handed.get(&item.key()).cloned();
        let value = match item.read_quietly() {
            Read::Value(_) => continue,
            Read::Missing => known,
            Read::Refused => known.or_else(|| match ask.then(|| item.read()) {
                Some(Read::Value(value)) => Some(value),
                _ => None,
            }),
        };
        if let Some(value) = value {
            if !item.own(&value) {
                lost.insert(item.key(), value);
            }
        }
    }
    // What couldn't be created again waits for the next start.
    let _ = save(path, &lost);
}

/// Before an update installs.
pub fn hand_over() {
    if !cfg!(debug_assertions) {
        let _ = file().and_then(|path| hand_over_items(&items(), &path));
    }
}

/// The update didn't install: nothing stays in the file.
pub fn forget_handover() {
    if let Ok(path) = file() {
        let _ = std::fs::remove_file(path);
    }
}

/// At start, before any page or request needs an item. Not in a development
/// build: it would take the installed app's items.
pub fn take_over() {
    if !cfg!(debug_assertions) {
        if let Ok(path) = file() {
            take_over_items(&items(), &path, true);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One step of an update on the real keychain, on a throwaway item. Run
    /// (`--ignored`) from copies of the test binary signed apart, each one
    /// a "version": CM_STEP = create, refused, hand, take, read, delete.
    #[test]
    #[ignore]
    fn update_step() {
        let path = PathBuf::from(std::env::var("CM_FILE").unwrap());
        let items = [None, Some("claude-manager.test")].map(|service| Item {
            service,
            account: "claude-manager-keychain-test".into(),
            label: Some("Claude Manager test"),
            comment: None,
        });
        let item = &items[usize::from(std::env::var("CM_SERVICE").is_ok())];
        let one = std::slice::from_ref(item);
        match std::env::var("CM_STEP").unwrap().as_str() {
            "create" => assert!(item.own(b"value")),
            "refused" => assert!(matches!(item.read_quietly(), Read::Refused)),
            "hand" => {
                hand_over_items(one, &path).unwrap();
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
            }
            "take" => {
                take_over_items(one, &path, false);
                assert!(!path.exists());
            }
            "read" => assert!(matches!(item.read_quietly(), Read::Value(value) if value == b"value")),
            "delete" => item.search().delete().unwrap(),
            step => panic!("{step}"),
        }
    }
}
