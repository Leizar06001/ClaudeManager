//! Adapted from remote-control-conductor (MIT, see THIRD_PARTY_NOTICES.md).

use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("{0}")]
    Io(#[from] std::io::Error),

    #[error("{0}")]
    Json(#[from] serde_json::Error),

    #[error("{0}")]
    Validation(String),

    #[error("{0}")]
    NotFound(String),

    /// Une machine a refusé ou n'a pas répondu. `code` vient du serveur
    /// (`unauthorized`, `not_found`, …) ou du client (`offline`,
    /// `cert_mismatch`) ; `message` est une phrase lisible.
    #[error("{message}")]
    Remote { code: String, message: String },
}

pub type AppResult<T> = Result<T, AppError>;

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let kind = match self {
            AppError::Io(_) => "Io",
            AppError::Json(_) => "Json",
            AppError::Validation(_) => "Validation",
            AppError::NotFound(_) => "NotFound",
            AppError::Remote { .. } => "Remote",
        };
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("kind", kind)?;
        map.serialize_entry("message", &self.to_string())?;
        if let AppError::Remote { code, .. } = self {
            map.serialize_entry("code", code)?;
        }
        map.end()
    }
}
