//! Token usage, read from Claude Code's transcripts on a host over ssh (the
//! server doesn't report it). Needs ssh to get in with a key, and python3
//! on the host.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::error::{AppError, AppResult};

/// The script run on the host: reads, never writes.
const SCRIPT: &str = include_str!("usage.py");
/// Asks Anthropic for the plan limits, from the host, with each account's
/// sign-in; prints only percentages and reset times.
const LIMITS_SCRIPT: &str = include_str!("limits.py");
/// Plain POSIX sh: disk, memory, load.
const HEALTH_SCRIPT: &str = include_str!("health.sh");

/// The script's output, as is: rows of `[hour, model, input, output,
/// cacheWrite, cacheRead, replies]` and `[id, cwd, last, input, output,
/// cacheWrite, cacheRead, replies]`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageReport {
    pub accounts: BTreeMap<String, AccountUsage>,
    #[serde(default)]
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountUsage {
    pub hours: Vec<(String, String, u64, u64, u64, u64, u64)>,
    pub sessions: Vec<(String, Option<String>, String, u64, u64, u64, u64, u64)>,
}

/// Account names and config folders, as plain words for the remote shell.
pub(crate) fn word_ok(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 200
        && !word.starts_with('-')
        && word
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/'))
}

/// The remote command: `python3 - <days> name=dir ...`.
pub fn command(days: u32, accounts: &[(String, String)]) -> AppResult<String> {
    let mut words = vec!["python3".to_owned(), "-".to_owned(), days.clamp(1, 90).to_string()];
    for (name, dir) in accounts {
        if !word_ok(name) || !word_ok(dir) || name.contains('/') {
            return Err(AppError::Validation(format!("unexpected account {name:?} at {dir:?}")));
        }
        words.push(format!("{name}={dir}"));
    }
    Ok(words.join(" "))
}

/// The remote command for the limits: `python3 - name=dir ...`.
pub fn limits_command(accounts: &[(String, String)]) -> AppResult<String> {
    // Same checks as the usage command, without the days.
    let full = command(1, accounts)?;
    Ok(full.replacen("python3 - 1", "python3 -", 1))
}

pub fn limits_script() -> &'static [u8] {
    LIMITS_SCRIPT.as_bytes()
}

pub fn health_script() -> &'static [u8] {
    HEALTH_SCRIPT.as_bytes()
}

/// What `health.sh` says about the host.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub disk_total: u64,
    pub disk_free: u64,
    pub mem_total: u64,
    pub mem_available: u64,
    pub load1: f64,
    pub load5: f64,
    pub cpus: u32,
    pub uptime_seconds: u64,
}

/// Pure: `key value` lines from `health.sh`.
pub fn parse_health(text: &str) -> AppResult<Health> {
    let mut health = Health::default();
    for line in text.lines() {
        let mut words = line.split_whitespace();
        let (Some(key), Some(value)) = (words.next(), words.next()) else { continue };
        let int = || value.parse::<u64>().unwrap_or(0);
        match key {
            "disk_total" => health.disk_total = int() * 1024,
            "disk_free" => health.disk_free = int() * 1024,
            "mem_total" => health.mem_total = int() * 1024,
            "mem_available" => health.mem_available = int() * 1024,
            "load1" => health.load1 = value.parse().unwrap_or(0.0),
            "load5" => health.load5 = value.parse().unwrap_or(0.0),
            "cpus" => health.cpus = value.parse().unwrap_or(0),
            "uptime" => health.uptime_seconds = value.split('.').next().unwrap_or("0").parse().unwrap_or(0),
            _ => {}
        }
    }
    if health.disk_total == 0 && health.mem_total == 0 {
        return Err(AppError::Validation("the host said nothing about itself".into()));
    }
    Ok(health)
}

pub fn script() -> &'static [u8] {
    SCRIPT.as_bytes()
}

pub fn parse(stdout: &[u8]) -> AppResult<UsageReport> {
    serde_json::from_slice(stdout).map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_takes_plain_words_only() {
        let ok = command(30, &[("default".into(), "/home/alex/.claude".into())]).unwrap();
        assert_eq!(ok, "python3 - 30 default=/home/alex/.claude");
        assert!(command(30, &[("x".into(), "/home/a b".into())]).is_err());
        assert!(command(30, &[("x;rm".into(), "/h".into())]).is_err());
        assert!(command(30, &[("a/b".into(), "/h".into())]).is_err());
    }

    #[test]
    fn reads_health() {
        let health = parse_health("disk_total 100\ndisk_free 40\nmem_total 2000\nmem_available 500\nload1 0.52\nload5 1.10\ncpus 8\nuptime 3600.42\n").unwrap();
        assert_eq!(health.disk_free, 40 * 1024);
        assert_eq!(health.cpus, 8);
        assert_eq!(health.uptime_seconds, 3600);
        assert!((health.load5 - 1.1).abs() < 1e-9);
        assert!(parse_health("").is_err());
        assert_eq!(limits_command(&[("a".into(), "/h/.c".into())]).unwrap(), "python3 - a=/h/.c");
    }

    #[test]
    fn reads_the_script_output() {
        let report = parse(br#"{"accounts":{"default":{"hours":[["2026-12-10T15","claude-opus-5-5",10,5,100,1000,1]],"sessions":[["abc","/home/h/p","2026-12-10T15:44:03.000Z",11,7,100,1000,2]]}},"errors":[]}"#).unwrap();
        assert_eq!(report.accounts["default"].hours[0].3, 5);
        assert_eq!(report.accounts["default"].sessions[0].1.as_deref(), Some("/home/h/p"));
    }
}
