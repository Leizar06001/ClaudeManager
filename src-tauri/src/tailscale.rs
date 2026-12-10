//! Tailscale's API, to set the tailnet's access rules from the app: the
//! policy file (read, checked, written only if nobody changed it since) and
//! device tags. With an API access token the user makes for the occasion,
//! passed to each call and never stored.

use std::time::Duration;

use reqwest::header::{ACCEPT, ETAG, IF_MATCH};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

const API: &str = "https://api.tailscale.com/api/v2";

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        // The token must go to Tailscale and nowhere else.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|err| remote("offline", err.to_string()))
}

fn remote(code: &str, message: impl Into<String>) -> AppError {
    AppError::Remote {
        code: code.to_owned(),
        message: message.into(),
    }
}

/// A token is one line of plain characters: nothing that could break a header.
fn check_token(token: &str) -> AppResult<&str> {
    let token = token.trim();
    if token.is_empty() || token.len() > 200 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(AppError::Validation(
            "Ce jeton n'a pas la forme d'un jeton d'API Tailscale (tskey-api-…).".into(),
        ));
    }
    Ok(token)
}

/// The error Tailscale answered, in words.
async fn failure(response: reqwest::Response) -> AppError {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let said = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|value| value.get("message").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or(body);
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => remote(
            "unauthorized",
            "Tailscale refuse ce jeton : expiré, révoqué, ou sans droit d'administration ?",
        ),
        StatusCode::PRECONDITION_FAILED => remote(
            "conflict",
            "La politique de Tailscale a changé entre-temps : prépare à nouveau, pour voir la version actuelle.",
        ),
        _ => remote("tailscale", format!("Tailscale a répondu {status} : {said}")),
    }
}

async fn send(request: reqwest::RequestBuilder) -> AppResult<reqwest::Response> {
    let response = request
        .send()
        .await
        .map_err(|err| remote("offline", format!("Tailscale injoignable : {err}")))?;
    if response.status().is_success() {
        Ok(response)
    } else {
        Err(failure(response).await)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// What `/device/{id}` takes.
    pub id: String,
    /// The full name, `atelier.tail1234.ts.net`.
    pub name: String,
    pub hostname: String,
    pub addresses: Vec<String>,
    pub tags: Vec<String>,
    pub user: String,
    pub os: String,
}

/// Tailscale's device as its API gives it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiDevice {
    #[serde(default)]
    id: String,
    #[serde(default)]
    node_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    hostname: String,
    #[serde(default)]
    addresses: Vec<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    user: String,
    #[serde(default)]
    os: String,
}

fn devices_from(value: Value) -> AppResult<Vec<Device>> {
    #[derive(Deserialize)]
    struct List {
        devices: Vec<ApiDevice>,
    }
    let list: List = serde_json::from_value(value)?;
    Ok(list
        .devices
        .into_iter()
        .map(|d| Device {
            id: if d.node_id.is_empty() { d.id } else { d.node_id },
            name: d.name,
            hostname: d.hostname,
            addresses: d.addresses,
            tags: d.tags,
            user: d.user,
            os: d.os,
        })
        .collect())
}

/// What the app needs to prepare a change.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tailnet {
    /// The policy as JSON: what gets changed.
    pub policy: Value,
    /// The policy as written, comments included: what gets backed up.
    pub hujson: String,
    /// Its version: a write only goes through if it's still this one.
    pub etag: String,
    pub devices: Vec<Device>,
    /// This computer's name, to find it among the devices.
    pub this_computer: String,
}

pub async fn tailnet(token: &str) -> AppResult<Tailnet> {
    let token = check_token(token)?;
    let http = client()?;
    let acl = format!("{API}/tailnet/-/acl");
    let written = send(http.get(&acl).bearer_auth(token).header(ACCEPT, "application/hujson")).await?;
    let etag = written
        .headers()
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let hujson = written.text().await.map_err(|err| remote("tailscale", err.to_string()))?;
    let policy: Value = send(http.get(&acl).bearer_auth(token).header(ACCEPT, "application/json"))
        .await?
        .json()
        .await
        .map_err(|err| remote("tailscale", err.to_string()))?;
    let devices = devices_from(
        send(http.get(format!("{API}/tailnet/-/devices")).bearer_auth(token))
            .await?
            .json()
            .await
            .map_err(|err| remote("tailscale", err.to_string()))?,
    )?;
    Ok(Tailnet {
        policy,
        hujson,
        etag,
        devices,
        this_computer: hostname::get()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
    })
}

/// Tailscale's own check of a policy: `None` when it's fine.
pub async fn validate(token: &str, policy: &Value) -> AppResult<Option<String>> {
    let token = check_token(token)?;
    let response = client()?
        .post(format!("{API}/tailnet/-/acl/validate"))
        .bearer_auth(token)
        .json(policy)
        .send()
        .await
        .map_err(|err| remote("offline", format!("Tailscale injoignable : {err}")))?;
    if response.status() == StatusCode::UNAUTHORIZED || response.status() == StatusCode::FORBIDDEN {
        return Err(failure(response).await);
    }
    let ok = response.status().is_success();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    Ok(problem(ok, &body))
}

/// What a validation answer says is wrong, if anything.
fn problem(ok: bool, body: &Value) -> Option<String> {
    let message = body.get("message").and_then(Value::as_str).unwrap_or_default();
    let details: Vec<String> = body
        .get("data")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .flat_map(|item| {
                    item.get("errors")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                })
                .collect()
        })
        .unwrap_or_default();
    if ok && message.is_empty() && details.is_empty() {
        return None;
    }
    let mut text = if message.is_empty() { "Tailscale refuse cette politique.".to_owned() } else { message.to_owned() };
    for detail in details {
        text.push_str("\n- ");
        text.push_str(&detail);
    }
    Some(text)
}

/// Writes the policy, only if it's still the version `etag` names.
pub async fn set_policy(token: &str, policy: &Value, etag: &str) -> AppResult<()> {
    let token = check_token(token)?;
    let mut request = client()?
        .post(format!("{API}/tailnet/-/acl"))
        .bearer_auth(token)
        .json(policy);
    if !etag.is_empty() {
        request = request.header(IF_MATCH, etag);
    }
    send(request).await.map(|_| ())
}

/// Sets a device's tags (all of them: the ones it keeps too).
pub async fn set_tags(token: &str, device_id: &str, tags: &[String]) -> AppResult<()> {
    let token = check_token(token)?;
    if device_id.is_empty() || !device_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(AppError::Validation(format!("Identifiant d'appareil Tailscale inattendu : {device_id}")));
    }
    if tags.iter().any(|tag| !tag.starts_with("tag:") || !tag[4..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')) {
        return Err(AppError::Validation("Un tag Tailscale s'écrit tag:nom (lettres, chiffres, -).".into()));
    }
    send(
        client()?
            .post(format!("{API}/device/{device_id}/tags"))
            .bearer_auth(token)
            .json(&serde_json::json!({ "tags": tags })),
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_plain_tokens() {
        assert_eq!(check_token(" jeton-de-test-ABC123 \n").unwrap(), "jeton-de-test-ABC123");
        assert!(check_token("").is_err());
        assert!(check_token("tskey\r\nX-Evil: 1").is_err());
        assert!(check_token("a b").is_err());
    }

    #[test]
    fn reads_devices_with_their_node_ids() {
        let devices = devices_from(serde_json::json!({"devices": [
            {"id": "123", "nodeId": "nAbC123CNTRL", "name": "atelier.tail1234.ts.net", "hostname": "atelier",
             "addresses": ["100.101.102.103", "fd7a:115c:a1e0::1"], "tags": ["tag:server"], "user": "alex@example.com", "os": "linux"},
            {"id": "456", "name": "pc.tail1234.ts.net", "hostname": "PC", "addresses": []}
        ]}))
        .unwrap();
        assert_eq!(devices[0].id, "nAbC123CNTRL");
        assert_eq!(devices[0].tags, vec!["tag:server"]);
        assert_eq!(devices[1].id, "456");
        assert!(devices[1].tags.is_empty());
    }

    #[test]
    fn says_what_tailscale_finds_wrong() {
        assert_eq!(problem(true, &serde_json::json!({})), None);
        assert_eq!(problem(true, &Value::Null), None);
        let said = problem(
            false,
            &serde_json::json!({"message": "test(s) failed", "data": [{"user": "a@b", "errors": ["a@b cannot reach tag:x:22"]}]}),
        )
        .unwrap();
        assert_eq!(said, "test(s) failed\n- a@b cannot reach tag:x:22");
        assert_eq!(problem(false, &Value::Null).unwrap(), "Tailscale refuse cette politique.");
    }

    #[test]
    fn refuses_odd_device_ids_and_tags() {
        let run = tauri::async_runtime::block_on;
        let plain = vec!["server".to_owned()];
        let spaced = vec!["tag:a b".to_owned()];
        assert!(run(set_tags("jeton-de-test", "../acl", &[])).is_err());
        assert!(run(set_tags("jeton-de-test", "n123", &plain)).is_err());
        assert!(run(set_tags("jeton-de-test", "n123", &spaced)).is_err());
    }
}
