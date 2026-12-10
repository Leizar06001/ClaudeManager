//! The model and effort Claude Code starts with, per account: the keys
//! `/model` and `/effort` write in the account's `settings.json`, read and
//! changed over ssh.

use crate::error::{AppError, AppResult};
use crate::usage::word_ok;

const SCRIPT: &str = include_str!("claude_settings.py");

pub fn script() -> &'static [u8] {
    SCRIPT.as_bytes()
}

const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// A model id or alias as Claude Code takes it: `claude-opus-5-5`,
/// `claude-fable-5-2[1m]`, `sonnet`.
fn model_ok(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 80
        && !model.starts_with('-')
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'[' | b']'))
}

/// Every word in single quotes: `[` and `]` mean something to the shell.
/// The words were checked, none has a quote.
fn quote(word: &str) -> String {
    format!("'{word}'")
}

fn account_words(accounts: &[(String, String)]) -> AppResult<Vec<String>> {
    accounts
        .iter()
        .map(|(name, dir)| {
            if !word_ok(name) || !word_ok(dir) || name.contains('/') {
                return Err(AppError::Validation(format!("unexpected account {name:?} at {dir:?}")));
            }
            Ok(quote(&format!("{name}={dir}")))
        })
        .collect()
}

pub fn get_command(accounts: &[(String, String)]) -> AppResult<String> {
    let mut words = vec!["python3".to_owned(), "-".to_owned(), "get".to_owned()];
    words.extend(account_words(accounts)?);
    Ok(words.join(" "))
}

/// `model`, `effort`: `None` removes the key (Claude Code's default).
/// `effort_models`: the model ids the effort is set for.
pub fn set_command(
    model: Option<&str>,
    effort: Option<&str>,
    effort_models: &[String],
    accounts: &[(String, String)],
) -> AppResult<String> {
    if let Some(model) = model.filter(|model| !model_ok(model)) {
        return Err(AppError::Validation(format!("{model:?} isn't a model")));
    }
    if let Some(effort) = effort.filter(|effort| !EFFORTS.contains(effort)) {
        return Err(AppError::Validation(format!("{effort:?} isn't an effort level")));
    }
    if let Some(id) = effort_models.iter().find(|id| !model_ok(id)) {
        return Err(AppError::Validation(format!("{id:?} isn't a model")));
    }
    let mut words = vec![
        "python3".to_owned(),
        "-".to_owned(),
        "set".to_owned(),
        quote(model.unwrap_or("-")),
        quote(effort.unwrap_or("-")),
        // An empty list still has to be one word.
        quote(&effort_models.join(",")),
    ];
    words.extend(account_words(accounts)?);
    Ok(words.join(" "))
}

/// Adds (or removes) Claude Manager's activity hooks in the accounts.
pub fn hooks_command(enabled: bool, accounts: &[(String, String)]) -> AppResult<String> {
    let mut words = vec![
        "python3".to_owned(),
        "-".to_owned(),
        "hooks".to_owned(),
        (if enabled { "on" } else { "off" }).to_owned(),
    ];
    words.extend(account_words(accounts)?);
    Ok(words.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accounts() -> Vec<(String, String)> {
        vec![("default".into(), "/home/alex/.claude".into())]
    }

    #[test]
    fn quotes_models_with_brackets() {
        let command = set_command(
            Some("claude-fable-5-2[1m]"),
            Some("xhigh"),
            &["claude-fable-5-2".into()],
            &accounts(),
        )
        .unwrap();
        assert_eq!(
            command,
            "python3 - set 'claude-fable-5-2[1m]' 'xhigh' 'claude-fable-5-2' 'default=/home/alex/.claude'"
        );
        assert_eq!(
            set_command(None, None, &[], &accounts()).unwrap(),
            "python3 - set '-' '-' '' 'default=/home/alex/.claude'"
        );
        assert_eq!(get_command(&accounts()).unwrap(), "python3 - get 'default=/home/alex/.claude'");
        assert_eq!(hooks_command(true, &accounts()).unwrap(), "python3 - hooks on 'default=/home/alex/.claude'");
    }

    #[test]
    fn refuses_what_isnt_a_model_or_an_effort() {
        assert!(set_command(Some("opus'; rm -rf ~"), None, &[], &accounts()).is_err());
        assert!(set_command(Some("-x"), None, &[], &accounts()).is_err());
        assert!(set_command(None, Some("turbo"), &[], &accounts()).is_err());
        assert!(set_command(None, Some("high"), &["a b".into()], &accounts()).is_err());
    }
}
