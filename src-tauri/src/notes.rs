//! The notes of the terminals page: one file each in the app's folder,
//! written whole (to a side file, then renamed) so a crash never leaves half a note.

use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;

use crate::error::{AppError, AppResult};
use crate::paths;

fn path(id: &str) -> AppResult<PathBuf> {
    if id.is_empty() || id.len() > 40 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::Validation(format!("bad note id {id:?}")));
    }
    Ok(paths::app_data_dir()?.join("notes").join(format!("{id}.md")))
}

/// The note's text; empty when it was never written.
pub fn read(id: &str) -> AppResult<String> {
    match fs::read_to_string(path(id)?) {
        Ok(text) => Ok(text),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(error.into()),
    }
}

pub fn write(id: &str, text: &str) -> AppResult<()> {
    let path = path(id)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let side = path.with_extension("md.tmp");
    fs::write(&side, text)?;
    fs::rename(&side, &path)?;
    Ok(())
}

pub fn delete(id: &str) -> AppResult<()> {
    match fs::remove_file(path(id)?) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_stay_in_the_notes_folder() {
        assert!(path("n1abc").is_ok());
        for bad in ["", "../x", "a/b", "a.b", "a b"] {
            assert!(path(bad).is_err(), "{bad}");
        }
    }
}
