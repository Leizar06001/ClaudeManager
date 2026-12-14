//! claude.ai/code in a tab of the app, one per Claude account: each keeps its
//! own sign-in (its own browser data), so the Remote Control sessions of every
//! account are a click away, also on machines without the server.
//!
//! claude.ai refuses to show in a frame: the page is a webview of its own,
//! laid by the app over the tab's place in the main window (and hidden when
//! the tab is). It gets none of the app's commands: the capabilities name
//! only the main webview.

use std::path::PathBuf;

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::settings::{self, ClaudeWeb, Settings};

const HOME: &str = "https://claude.ai/code";

/// An id the app made (a UUID): it names a folder and a webview.
fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn label(id: &str) -> String {
    format!("claude-web-{id}")
}

/// Where the page keeps its sign-in and cookies on Linux (elsewhere, the
/// browser's own profile, named by `profile_id`).
fn data_dir(id: &str) -> AppResult<PathBuf> {
    Ok(crate::paths::app_data_dir()?.join("claude-web").join(id))
}

/// The page's browser profile on Windows and macOS (macOS 14 or later:
/// before, the pages share one sign-in).
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn profile_id(id: &str) -> [u8; 16] {
    uuid::Uuid::parse_str(id).map(|uuid| uuid.into_bytes()).unwrap_or_else(|_| {
        let mut bytes = [0u8; 16];
        for (i, b) in id.bytes().enumerate() {
            bytes[i % 16] ^= b;
        }
        bytes
    })
}

fn find(settings: &Settings, id: &str) -> AppResult<ClaudeWeb> {
    settings
        .claude_web
        .iter()
        .find(|profile| profile.id == id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("no claude.ai tab {id:?}")))
}

fn name_ok(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::Validation("give it a name (80 characters at most)".into()));
    }
    Ok(name.to_owned())
}

fn failed(err: tauri::Error) -> AppError {
    AppError::Io(std::io::Error::other(err.to_string()))
}

/// A place in the main window, in CSS pixels.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Place {
    fn ok(self) -> Place {
        let fix = |v: f64| if v.is_finite() { v.max(0.0) } else { 0.0 };
        Place { x: fix(self.x), y: fix(self.y), width: fix(self.width).max(1.0), height: fix(self.height).max(1.0) }
    }
}

fn webview(app: &AppHandle, id: &str) -> Option<Webview> {
    app.get_webview(&label(id))
}

/// Makes the page in the main window, at `place`.
fn build(app: &AppHandle, profile: &ClaudeWeb, place: Place) -> AppResult<Webview> {
    let main = app
        .get_window("main")
        .ok_or_else(|| AppError::NotFound("no main window".into()))?;
    let opener = app.clone();
    let url = HOME.parse().map_err(|_| AppError::Validation("bad claude.ai address".into()))?;
    let builder = WebviewBuilder::new(label(&profile.id), WebviewUrl::External(url))
        // Links that open a new tab go to the computer's browser.
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            }
            tauri::webview::NewWindowResponse::Deny
        });
    #[cfg(target_os = "linux")]
    let builder = builder.data_directory(data_dir(&profile.id)?);
    #[cfg(not(target_os = "linux"))]
    let builder = builder.profile_identifier(profile_id(&profile.id));
    main.add_child(builder, LogicalPosition::new(place.x, place.y), LogicalSize::new(place.width, place.height))
        .map_err(failed)
}

/// Shows the page at `place`, making it the first time.
pub fn place(app: &AppHandle, id: &str, place: Place) -> AppResult<()> {
    let place = place.ok();
    match webview(app, id) {
        Some(page) => {
            page.set_bounds(tauri::Rect {
                position: LogicalPosition::new(place.x, place.y).into(),
                size: LogicalSize::new(place.width, place.height).into(),
            })
            .map_err(failed)?;
            page.show().map_err(failed)
        }
        None => build(app, &find(&settings::load()?, id)?, place).map(|_| ()),
    }
}

/// Out of sight (its tab or page is): it stays signed in and where it was.
pub fn hide(app: &AppHandle, id: &str) -> AppResult<()> {
    match webview(app, id) {
        Some(page) => page.hide().map_err(failed),
        None => Ok(()),
    }
}

/// The tab is closed: the page goes (the sign-in stays).
pub fn close(app: &AppHandle, id: &str) -> AppResult<()> {
    match webview(app, id) {
        Some(page) => page.close().map_err(failed),
        None => Ok(()),
    }
}

/// Back to claude.ai/code, or the same page again.
pub fn go(app: &AppHandle, id: &str, home: bool) -> AppResult<()> {
    let page = webview(app, id).ok_or_else(|| AppError::NotFound(format!("no claude.ai tab {id:?}")))?;
    if home {
        page.navigate(HOME.parse().map_err(|_| AppError::Validation("bad claude.ai address".into()))?)
            .map_err(failed)
    } else {
        page.reload().map_err(failed)
    }
}

/// The page's address, for the computer's browser.
pub fn url(app: &AppHandle, id: &str) -> AppResult<String> {
    match webview(app, id) {
        Some(page) => page.url().map(|url| url.to_string()).map_err(failed),
        None => Ok(HOME.into()),
    }
}

/// A new account: `name` is what the app shows, `email` the account it is
/// for, when known (opened from an account's page).
pub fn add(name: &str, email: Option<&str>) -> AppResult<(Settings, ClaudeWeb)> {
    let mut settings = settings::load()?;
    let profile = ClaudeWeb {
        id: uuid::Uuid::new_v4().to_string(),
        name: name_ok(name)?,
        email: email.map(str::trim).filter(|email| !email.is_empty()).map(str::to_owned),
    };
    settings.claude_web.push(profile.clone());
    Ok((settings::save(&settings)?, profile))
}

pub fn rename(id: &str, name: &str) -> AppResult<Settings> {
    let name = name_ok(name)?;
    let mut settings = settings::load()?;
    let profile = settings
        .claude_web
        .iter_mut()
        .find(|profile| profile.id == id)
        .ok_or_else(|| AppError::NotFound(format!("no claude.ai tab {id:?}")))?;
    profile.name = name;
    settings::save(&settings)
}

/// Forgets the account and its sign-in.
pub fn remove(app: &AppHandle, id: &str) -> AppResult<Settings> {
    if !id_ok(id) {
        return Err(AppError::Validation(format!("{id:?} isn't a claude.ai tab")));
    }
    let mut settings = settings::load()?;
    let profile = find(&settings, id)?;
    // The page clears its own data (the only way on macOS), then goes.
    let page = match webview(app, id) {
        Some(page) => Some(page),
        None if cfg!(target_os = "linux") => None,
        None => build(app, &profile, Place { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }).ok().inspect(|page| {
            let _ = page.hide();
        }),
    };
    if let Some(page) = page {
        let _ = page.clear_all_browsing_data();
        let _ = page.close();
    }
    settings.claude_web.retain(|profile| profile.id != id);
    let saved = settings::save(&settings)?;
    // Linux: the browser lets go of its folder a moment after the page goes.
    let dir = data_dir(id)?;
    std::thread::spawn(move || {
        for _ in 0..10 {
            if !dir.exists() || std::fs::remove_dir_all(&dir).is_ok() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    });
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_app_ids_only() {
        assert!(id_ok("3f2c9a1e-8b7d-4c6e-9f00-1234567890ab"));
        assert!(!id_ok(""));
        assert!(!id_ok("../secrets"));
        assert!(!id_ok("a/b"));
    }

    #[test]
    fn a_uuid_is_its_own_profile() {
        let id = "3f2c9a1e-8b7d-4c6e-9f00-1234567890ab";
        assert_eq!(profile_id(id), uuid::Uuid::parse_str(id).unwrap().into_bytes());
        assert_ne!(profile_id("a"), profile_id("b"));
    }

    #[test]
    fn wants_a_name() {
        assert!(name_ok("  ").is_err());
        assert_eq!(name_ok(" Perso ").unwrap(), "Perso");
    }

    #[test]
    fn keeps_places_sane() {
        let place = Place { x: -3.0, y: f64::NAN, width: 0.0, height: 200.0 }.ok();
        assert_eq!((place.x, place.y, place.width, place.height), (0.0, 0.0, 1.0, 200.0));
    }
}
