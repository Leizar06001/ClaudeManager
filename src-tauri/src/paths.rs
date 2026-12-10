use std::path::PathBuf;

use crate::error::{AppError, AppResult};

/// Où l'app garde ses fichiers : `%APPDATA%\ClaudeManager` sous Windows.
pub fn app_data_dir() -> AppResult<PathBuf> {
    dirs::data_dir()
        .map(|dir| dir.join("ClaudeManager"))
        .ok_or_else(|| AppError::NotFound("no data folder for this user".into()))
}
