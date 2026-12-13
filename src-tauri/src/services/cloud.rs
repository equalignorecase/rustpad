use crate::errors::{AppError, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::NamedTempFile;

pub const DEFAULT_AUTH_URL: &str =
    "https://ep-delicate-paper-bimep3on.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth";
pub const DEFAULT_SYNC_URL: &str =
    "https://br-holy-cell-bibst24u-sync.compute.c-5.ap-southeast-1.aws.neon.tech";
const AUTH_ORIGIN: &str = "http://localhost:1420";
const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSession {
    pub user_id: String,
    pub email: String,
    pub name: String,
    pub session_cookie: String,
    pub jwt: String,
    #[serde(default)]
    pub settings_revision: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    pub signed_in: bool,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub name: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudDocument {
    pub id: String,
    pub title: String,
    pub content: String,
    pub language: String,
    pub encoding: String,
    pub line_ending: String,
    pub bom: bool,
    pub revision: i64,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSaveResult {
    pub conflict: bool,
    pub document: CloudDocument,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSettingsSync {
    pub settings: Option<serde_json::Value>,
    pub revision: i64,
    pub updated_at: Option<String>,
    pub pulled: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSaveRequest {
    pub id: String,
    pub title: String,
    pub content: String,
    pub language: String,
    pub encoding: String,
    pub line_ending: String,
    pub bom: bool,
    pub expected_revision: Option<i64>,
}

fn auth_base_url() -> String {
    std::env::var("RUSTPAD_AUTH_URL")
        .ok()
        .filter(|v| v.starts_with("https://"))
        .unwrap_or_else(|| DEFAULT_AUTH_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn sync_base_url() -> String {
    std::env::var("RUSTPAD_SYNC_URL")
        .ok()
        .filter(|v| v.starts_with("https://"))
        .unwrap_or_else(|| DEFAULT_SYNC_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn http_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .http_status_as_error(false)
        .build()
        .into()
}

pub fn session_path(config_path: &Path) -> PathBuf {
    config_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("cloud_session.json")
}

pub fn load_session(path: &Path) -> Option<StoredSession> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() > 64 * 1024 {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

pub fn save_session(path: &Path, session: &StoredSession) -> Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| AppError::new("cloud", "Session folder is unavailable."))?;
    fs::create_dir_all(dir)?;
    let bytes = serde_json::to_vec_pretty(session)
        .map_err(|_| AppError::new("cloud", "Could not encode cloud session."))?;
    let mut temp = NamedTempFile::new_in(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = temp
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600));
    }
    temp.write_all(&bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|err| {
        AppError::new(
            "cloud",
            format!("Could not store cloud session: {}", err.error),
        )
    })?;
    Ok(())
}

pub fn clear_session(path: &Path) -> Result<()> {
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    Ok(())
}

pub fn status(path: &Path) -> CloudStatus {
    match load_session(path) {
        Some(s) => CloudStatus {
            signed_in: true,
            user_id: Some(s.user_id),
            email: Some(s.email),
            name: Some(s.name),
        },
        None => CloudStatus {
            signed_in: false,
            user_id: None,
            email: None,
            name: None,
        },
    }
}

fn extract_cookie_header(headers: &ureq::http::HeaderMap) -> String {
    let mut pairs = Vec::new();
    for val in headers.get_all("set-cookie") {
        if let Ok(raw) = val.to_str()
            && let Some(pair) = raw.split(';').next()
        {
            let trimmed = pair.trim();
            if !trimmed.is_empty() {
                pairs.push(trimmed.to_string());
            }
        }
    }
    pairs.join("; ")
}

fn parse_error_message(body: &str, fallback: &str) -> String {
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body)
        && let Some(msg) = val
            .get("message")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
    {
        return msg.to_string();
    }
    fallback.to_string()
}

fn fetch_jwt(agent: &ureq::Agent, auth_url: &str, cookie: &str) -> Result<String> {
    let mut resp = agent
        .get(&format!("{auth_url}/token"))
        .header("Origin", AUTH_ORIGIN)
        .header("Cookie", cookie)
        .call()
        .map_err(|_| AppError::new("network", "Could not reach Neon Auth."))?;
    let status = resp.status().as_u16();
    let body = resp
        .body_mut()
        .with_config()
        .limit(64 * 1024)
        .read_to_string()
        .unwrap_or_default();
    if status != 200 {
        return Err(AppError::new(
            "unauthorized",
            parse_error_message(&body, "Session expired. Please sign in again."),
        ));
    }
    let json: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::new("auth", "Unexpected token response."))?;
    json.get("token")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| AppError::new("auth", "Neon Auth did not return a session token."))
}

fn authenticate(
    path: &Path,
    endpoint: &str,
    payload: serde_json::Value,
    fallback_err: &str,
) -> Result<CloudStatus> {
    let agent = http_agent();
    let auth_url = auth_base_url();
    let payload_bytes = serde_json::to_vec(&payload)
        .map_err(|_| AppError::new("auth", "Could not encode authentication payload."))?;
    let mut resp = agent
        .post(&format!("{auth_url}/{endpoint}"))
        .header("Origin", AUTH_ORIGIN)
        .header("Content-Type", "application/json")
        .send(&payload_bytes)
        .map_err(|_| {
            AppError::new(
                "network",
                "Could not reach Neon Auth. Check your internet connection.",
            )
        })?;
    let status_code = resp.status().as_u16();
    let cookie = extract_cookie_header(resp.headers());
    let body = resp
        .body_mut()
        .with_config()
        .limit(64 * 1024)
        .read_to_string()
        .unwrap_or_default();

    if status_code >= 400 {
        return Err(AppError::new(
            "auth",
            parse_error_message(&body, fallback_err),
        ));
    }

    let parsed: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::new("auth", "Unexpected authentication response."))?;
    let user = parsed
        .get("user")
        .ok_or_else(|| AppError::new("auth", "Missing user profile in response."))?;
    let user_id = user
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::new("auth", "Missing user id."))?
        .to_string();
    let email = user
        .get("email")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let name = user
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(&email)
        .to_string();

    if cookie.is_empty() {
        return Err(AppError::new(
            "auth",
            "Authentication session cookie was missing.",
        ));
    }

    let jwt = fetch_jwt(&agent, &auth_url, &cookie)?;
    let stored = StoredSession {
        user_id: user_id.clone(),
        email: email.clone(),
        name: name.clone(),
        session_cookie: cookie,
        jwt,
        settings_revision: None,
    };
    save_session(path, &stored)?;
    Ok(CloudStatus {
        signed_in: true,
        user_id: Some(user_id),
        email: Some(email),
        name: Some(name),
    })
}

pub fn sign_up(path: &Path, email: &str, password: &str, name: &str) -> Result<CloudStatus> {
    let email = email.trim();
    if email.is_empty() || password.len() < 8 {
        return Err(AppError::new(
            "validation",
            "Enter a valid email and a password of at least 8 characters.",
        ));
    }
    let display_name = if name.trim().is_empty() {
        email.split('@').next().unwrap_or("RustPad User")
    } else {
        name.trim()
    };
    authenticate(
        path,
        "sign-up/email",
        serde_json::json!({
            "email": email,
            "password": password,
            "name": display_name,
        }),
        "Could not create account.",
    )
}

pub fn sign_in(path: &Path, email: &str, password: &str) -> Result<CloudStatus> {
    let email = email.trim();
    if email.is_empty() || password.is_empty() {
        return Err(AppError::new(
            "validation",
            "Enter your email and password.",
        ));
    }
    authenticate(
        path,
        "sign-in/email",
        serde_json::json!({
            "email": email,
            "password": password,
        }),
        "Invalid email or password.",
    )
}

fn authed_request(
    path: &Path,
    method: &str,
    route: &str,
    body_json: Option<serde_json::Value>,
) -> Result<(u16, String)> {
    let mut session = load_session(path)
        .ok_or_else(|| AppError::new("unauthorized", "Sign in to use Cloud Sync."))?;
    let agent = http_agent();
    let url = format!("{}{route}", sync_base_url());

    for attempt in 0..2 {
        let auth_header = format!("Bearer {}", session.jwt);
        let resp_res = match method {
            "GET" => agent.get(&url).header("Authorization", &auth_header).call(),
            "DELETE" => agent
                .delete(&url)
                .header("Authorization", &auth_header)
                .call(),
            "PUT" => {
                let bytes =
                    serde_json::to_vec(&body_json.clone().unwrap_or(serde_json::Value::Null))
                        .map_err(|_| AppError::new("cloud", "Could not encode request payload."))?;
                agent
                    .put(&url)
                    .header("Authorization", &auth_header)
                    .header("Content-Type", "application/json")
                    .send(&bytes)
            }
            _ => unreachable!(),
        };

        let mut resp = resp_res.map_err(|_| {
            AppError::new(
                "network",
                "Could not reach RustPad Cloud Sync. You can keep editing offline.",
            )
        })?;
        let status = resp.status().as_u16();
        let text = resp
            .body_mut()
            .with_config()
            .limit(MAX_RESPONSE_BYTES)
            .read_to_string()
            .unwrap_or_default();

        if status == 401 && attempt == 0 {
            let new_jwt = fetch_jwt(&agent, &auth_base_url(), &session.session_cookie)?;
            session.jwt = new_jwt;
            save_session(path, &session)?;
            continue;
        }
        return Ok((status, text));
    }

    Err(AppError::new(
        "unauthorized",
        "Session expired. Please sign in again.",
    ))
}

pub fn list_documents(path: &Path) -> Result<Vec<CloudDocument>> {
    let (status, body) = authed_request(path, "GET", "/documents", None)?;
    if status != 200 {
        return Err(AppError::new(
            "cloud",
            parse_error_message(&body, "Could not load cloud notes."),
        ));
    }
    #[derive(Deserialize)]
    struct ListResp {
        documents: Vec<CloudDocument>,
    }
    let parsed: ListResp = serde_json::from_str(&body)
        .map_err(|_| AppError::new("cloud", "Unexpected cloud notes response."))?;
    Ok(parsed.documents)
}

pub fn save_document(path: &Path, req: CloudSaveRequest) -> Result<CloudSaveResult> {
    let route = format!("/documents/{}", req.id);
    let payload = serde_json::json!({
        "title": req.title,
        "content": req.content,
        "language": req.language,
        "encoding": req.encoding,
        "lineEnding": req.line_ending,
        "bom": req.bom,
        "expectedRevision": req.expected_revision,
    });
    let (status, body) = authed_request(path, "PUT", &route, Some(payload))?;
    #[derive(Deserialize)]
    struct SaveResp {
        document: CloudDocument,
    }
    if status == 200 || status == 201 {
        let parsed: SaveResp = serde_json::from_str(&body)
            .map_err(|_| AppError::new("cloud", "Unexpected save response."))?;
        return Ok(CloudSaveResult {
            conflict: false,
            document: parsed.document,
        });
    }
    if status == 409 {
        let parsed: SaveResp = serde_json::from_str(&body)
            .map_err(|_| AppError::new("conflict", "Cloud note was modified on another device."))?;
        return Ok(CloudSaveResult {
            conflict: true,
            document: parsed.document,
        });
    }
    Err(AppError::new(
        "cloud",
        parse_error_message(&body, "Could not save cloud note."),
    ))
}

pub fn delete_document(path: &Path, id: &str) -> Result<()> {
    let route = format!("/documents/{id}");
    let (status, body) = authed_request(path, "DELETE", &route, None)?;
    if status == 200 || status == 404 {
        return Ok(());
    }
    Err(AppError::new(
        "cloud",
        parse_error_message(&body, "Could not delete cloud note."),
    ))
}

pub fn sync_settings(
    path: &Path,
    local_settings: serde_json::Value,
    push: bool,
) -> Result<CloudSettingsSync> {
    let mut session = load_session(path)
        .ok_or_else(|| AppError::new("unauthorized", "Sign in to sync settings."))?;

    if !push {
        let (status, body) = authed_request(path, "GET", "/settings", None)?;
        if status != 200 {
            return Err(AppError::new(
                "cloud",
                parse_error_message(&body, "Could not load cloud settings."),
            ));
        }
        let val: serde_json::Value = serde_json::from_str(&body)
            .map_err(|_| AppError::new("cloud", "Unexpected settings response."))?;
        let revision = val.get("revision").and_then(|v| v.as_i64()).unwrap_or(0);
        let updated_at = val
            .get("updatedAt")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let remote = val.get("settings").filter(|v| v.is_object()).cloned();
        if remote.is_some() {
            session.settings_revision = Some(revision);
            let _ = save_session(path, &session);
            return Ok(CloudSettingsSync {
                settings: remote,
                revision,
                updated_at,
                pulled: true,
            });
        }
    }

    let (status, body) = authed_request(
        path,
        "PUT",
        "/settings",
        Some(serde_json::json!({
            "settings": local_settings,
            "expectedRevision": session.settings_revision,
        })),
    )?;
    if status == 200 || status == 409 {
        let val: serde_json::Value = serde_json::from_str(&body)
            .map_err(|_| AppError::new("cloud", "Unexpected settings response."))?;
        let revision = val.get("revision").and_then(|v| v.as_i64()).unwrap_or(1);
        let updated_at = val
            .get("updatedAt")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let remote = val.get("settings").filter(|v| v.is_object()).cloned();
        session.settings_revision = Some(revision);
        let _ = save_session(path, &session);
        return Ok(CloudSettingsSync {
            settings: remote,
            revision,
            updated_at,
            pulled: status == 409,
        });
    }

    Err(AppError::new(
        "cloud",
        parse_error_message(&body, "Could not sync settings."),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn extract_cookie_header_strips_attributes() {
        let mut headers = ureq::http::HeaderMap::new();
        headers.append(
            "set-cookie",
            "__Secure-neon-auth.session_token=abc123; Path=/; HttpOnly; Secure"
                .parse()
                .unwrap(),
        );
        headers.append("set-cookie", "other=xyz; SameSite=Lax".parse().unwrap());
        assert_eq!(
            extract_cookie_header(&headers),
            "__Secure-neon-auth.session_token=abc123; other=xyz"
        );
    }

    #[test]
    fn session_store_roundtrip_and_clear() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("cloud_session.json");
        assert!(!status(&path).signed_in);

        let sample = StoredSession {
            user_id: "u1".into(),
            email: "dev@example.com".into(),
            name: "Dev".into(),
            session_cookie: "tok=1".into(),
            jwt: "jwt-token".into(),
            settings_revision: Some(2),
        };
        save_session(&path, &sample).unwrap();
        let st = status(&path);
        assert!(st.signed_in);
        assert_eq!(st.email.as_deref(), Some("dev@example.com"));

        clear_session(&path).unwrap();
        assert!(!status(&path).signed_in);
    }
}
