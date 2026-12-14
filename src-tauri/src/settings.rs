//! The app's own settings, in `settings.json` in the app data folder.

use std::fs;

use serde::{Deserialize, Serialize};

use crate::error::AppResult;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// `system`, `light` or `dark`.
    pub theme: String,
    /// How often session lists refresh, in seconds.
    pub refresh_seconds: u32,
    /// Look for a new release at start and every few hours.
    pub auto_update: bool,
    /// The key ssh uses for hosts that don't name their own; ssh's default
    /// when `None`.
    pub default_ssh_key: Option<String>,
    /// Trust a host's key the first time ssh sees it, rather than asking
    /// (it still refuses one that changed).
    pub ssh_accept_new_host_keys: bool,
    /// What a click on a session does: `window`, `ssh` (the app's
    /// terminal), `external` (the computer's own) or `none`.
    pub session_click: String,
    /// Where a session's terminal button opens it: `app` or `external`.
    pub terminal_open: String,
    /// The terminal button goes to the app's tab already on the session,
    /// rather than opening another.
    pub terminal_reuse: bool,
    /// System notifications when a session asks something, stops, or
    /// loses Remote Control.
    pub notify: bool,
    /// Folders to start a session in with one click.
    pub favorites: Vec<Favorite>,
    /// The model new accounts start with (`None`: Claude Code's default).
    pub default_model: Option<String>,
    /// The effort new accounts start with (`None`: Claude Code's default).
    pub default_effort: Option<String>,
    /// claude.ai/code windows, each with its own sign-in.
    pub claude_web: Vec<ClaudeWeb>,
}

/// A claude.ai/code window of the app, for one Claude account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeWeb {
    pub id: String,
    pub name: String,
    /// The account's e-mail when the window was opened from its page: an
    /// account's page finds its window by it.
    #[serde(default)]
    pub email: Option<String>,
    /// Its color in the sidebar and on its tab (#rrggbb), when chosen.
    #[serde(default)]
    pub color: Option<String>,
}

/// A folder on a host, to start a session in for an account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Favorite {
    pub id: String,
    pub name: String,
    pub host_id: String,
    pub account: String,
    pub cwd: String,
    #[serde(default)]
    pub trust_folder: bool,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings {
            theme: "system".into(),
            refresh_seconds: 5,
            auto_update: true,
            default_ssh_key: None,
            ssh_accept_new_host_keys: true,
            session_click: "window".into(),
            terminal_open: "app".into(),
            terminal_reuse: true,
            notify: true,
            favorites: Vec::new(),
            default_model: None,
            default_effort: None,
            claude_web: Vec::new(),
        }
    }
}

fn file() -> AppResult<std::path::PathBuf> {
    Ok(crate::paths::app_data_dir()?.join("settings.json"))
}

pub fn load() -> AppResult<Settings> {
    match fs::read_to_string(file()?) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or_default()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(err) => Err(err.into()),
    }
}

pub fn save(settings: &Settings) -> AppResult<Settings> {
    let mut settings = settings.clone();
    settings.refresh_seconds = settings.refresh_seconds.clamp(2, 300);
    if !matches!(settings.theme.as_str(), "system" | "light" | "dark") {
        settings.theme = "system".into();
    }
    if !matches!(settings.session_click.as_str(), "window" | "ssh" | "external" | "none") {
        settings.session_click = "window".into();
    }
    if !matches!(settings.terminal_open.as_str(), "app" | "external") {
        settings.terminal_open = "app".into();
    }
    if settings.default_ssh_key.as_deref().is_some_and(|key| key.trim().is_empty()) {
        settings.default_ssh_key = None;
    }
    let path = file()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(&settings)?)?;
    fs::rename(&tmp, &path)?;
    Ok(settings)
}
