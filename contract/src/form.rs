//! Pure logic (no host calls) so it is unit-testable on the native target.

use alloc::{format, string::String, vec::Vec};
use serde::{Deserialize, Serialize};

/// Profile fields a form may reference. Anything else is refused before the
/// request reaches the host, so a malicious mapping cannot probe the profile.
pub const ALLOWED_FIELDS: &[&str] = &[
    "first_name",
    "last_name",
    "country_of_residence",
    "address",
    "email_address",
    "phone_number",
    "role",
    "date_of_birth",
    "gender",
    "verified_contacts.email.value",
];

pub const MAX_FIELDS: usize = 40;
pub const MAX_TEXT: usize = 2000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FieldMap {
    /// Google Forms input name, e.g. `entry.1234567890`.
    pub entry: String,
    /// Profile field to resolve in the enclave (mutually exclusive with `text`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    /// Non-PII free answer drafted by the agent and approved by the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MapFormReq {
    pub form_id: String,
    pub fields: Vec<FieldMap>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Override {
    pub entry: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubmitReq {
    pub form_id: String,
    #[serde(default)]
    pub overrides: Vec<Override>,
}

pub fn validate_form_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= 120
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok { Ok(()) } else { Err(format!("invalid form_id: {id}")) }
}

fn validate_entry(e: &str) -> Result<(), String> {
    let digits = e.strip_prefix("entry.").unwrap_or("");
    let ok = !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit() || b == b'_')
        && digits.len() <= 24;
    if ok { Ok(()) } else { Err(format!("invalid entry name: {e}")) }
}

pub fn validate_map(req: &MapFormReq) -> Result<(), String> {
    validate_form_id(&req.form_id)?;
    if req.fields.is_empty() || req.fields.len() > MAX_FIELDS {
        return Err(format!("fields must be 1..={MAX_FIELDS}"));
    }
    for f in &req.fields {
        validate_entry(&f.entry)?;
        match (&f.profile, &f.text) {
            (Some(p), None) => {
                if !ALLOWED_FIELDS.contains(&p.as_str()) {
                    return Err(format!("profile field not allowed: {p}"));
                }
            }
            (None, Some(t)) => {
                if t.len() > MAX_TEXT {
                    return Err(format!("text too long for {}", f.entry));
                }
                if t.contains("{{") {
                    return Err(format!("markers are not allowed in free text ({})", f.entry));
                }
            }
            _ => return Err(format!("{}: set exactly one of profile / text", f.entry)),
        }
    }
    Ok(())
}

/// application/x-www-form-urlencoded escaping for the non-PII parts.
pub fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Build the formResponse body. Profile answers become `{{profile.<field>}}`
/// markers, which the host replaces inside the enclave just before sending.
pub fn build_body(fields: &[FieldMap], overrides: &[Override]) -> Result<String, String> {
    let mut parts: Vec<String> = Vec::new();
    for f in fields {
        let value = if let Some(o) = overrides.iter().find(|o| o.entry == f.entry) {
            if o.text.contains("{{") || o.text.len() > MAX_TEXT {
                return Err(format!("bad override for {}", f.entry));
            }
            urlencode(&o.text)
        } else if let Some(p) = &f.profile {
            format!("{{{{profile.{p}}}}}")
        } else {
            urlencode(f.text.as_deref().unwrap_or(""))
        };
        parts.push(format!("{}={}", f.entry, value));
    }
    Ok(parts.join("&"))
}

pub fn form_url(form_id: &str) -> String {
    format!("https://docs.google.com/forms/d/e/{form_id}/formResponse")
}

/// Relay endpoint (Apps Script web app, `relay/Code.gs`) baked in at build
/// time: `FORMVAULT_RELAY_URL=https://script.google.com/macros/s/.../exec`.
/// When set, `submit-form` sends JSON to the relay instead of form-urlencoded
/// to Google, because http-with-placeholders parses the resolved body as JSON.
pub const RELAY_URL: Option<&str> = option_env!("FORMVAULT_RELAY_URL");

/// JSON body for the relay. Profile answers stay `{{profile.<field>}}` markers
/// inside JSON strings, so the host resolves (and escapes) them in the enclave.
pub fn build_json_body(form_id: &str, fields: &[FieldMap], overrides: &[Override]) -> Result<String, String> {
    validate_form_id(form_id)?;
    let mut answers = serde_json::Map::new();
    for f in fields {
        let value = if let Some(o) = overrides.iter().find(|o| o.entry == f.entry) {
            if o.text.contains("{{") || o.text.len() > MAX_TEXT {
                return Err(format!("bad override for {}", f.entry));
            }
            o.text.clone()
        } else if let Some(p) = &f.profile {
            format!("{{{{profile.{p}}}}}")
        } else {
            String::from(f.text.as_deref().unwrap_or(""))
        };
        answers.insert(f.entry.clone(), serde_json::Value::String(value));
    }
    let body = serde_json::json!({ "form_id": form_id, "answers": answers });
    serde_json::to_string(&body).map_err(|e| e.to_string())
}

/// Reads the relay's `{"ok": true, ...}` reply.
pub fn relay_ok(payload: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(payload)
        .ok()
        .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::ToString;
    use alloc::vec;

    fn sample() -> MapFormReq {
        MapFormReq {
            form_id: "1FAIpQLSc_demo-Form".to_string(),
            fields: vec![
                FieldMap { entry: "entry.111".into(), profile: Some("first_name".into()), text: None },
                FieldMap { entry: "entry.222".into(), profile: Some("verified_contacts.email.value".into()), text: None },
                FieldMap { entry: "entry.333".into(), profile: None, text: Some("Yes, 2 people & a dog".into()) },
            ],
        }
    }

    #[test]
    fn valid_map_passes() {
        assert!(validate_map(&sample()).is_ok());
    }

    #[test]
    fn unknown_field_refused() {
        let mut r = sample();
        r.fields[0].profile = Some("ssn".into());
        assert!(validate_map(&r).is_err());
    }

    #[test]
    fn marker_in_text_refused() {
        let mut r = sample();
        r.fields[2].text = Some("{{profile.ssn}}".into());
        assert!(validate_map(&r).is_err());
    }

    #[test]
    fn bad_entry_refused() {
        let mut r = sample();
        r.fields[0].entry = "entry.1&x=y".into();
        assert!(validate_map(&r).is_err());
    }

    #[test]
    fn body_has_markers_and_encoded_text() {
        let r = sample();
        let body = build_body(&r.fields, &[]).unwrap();
        assert_eq!(
            body,
            "entry.111={{profile.first_name}}&entry.222={{profile.verified_contacts.email.value}}&entry.333=Yes%2C+2+people+%26+a+dog"
        );
    }

    #[test]
    fn override_replaces_text() {
        let r = sample();
        let o = vec![Override { entry: "entry.333".into(), text: "No".into() }];
        let body = build_body(&r.fields, &o).unwrap();
        assert!(body.ends_with("entry.333=No"));
    }

    #[test]
    fn form_id_checked() {
        assert!(validate_form_id("abc/../x").is_err());
        assert_eq!(form_url("abc"), "https://docs.google.com/forms/d/e/abc/formResponse");
    }

    #[test]
    fn json_body_keeps_markers_and_escapes_text() {
        let r = sample();
        let o = vec![Override { entry: "entry.333".into(), text: "say \"hi\"".into() }];
        let body = build_json_body(&r.form_id, &r.fields, &o).unwrap();
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["form_id"], "1FAIpQLSc_demo-Form");
        assert_eq!(v["answers"]["entry.111"], "{{profile.first_name}}");
        assert_eq!(v["answers"]["entry.222"], "{{profile.verified_contacts.email.value}}");
        assert_eq!(v["answers"]["entry.333"], "say \"hi\"");
        assert!(build_json_body("bad/id", &r.fields, &[]).is_err());
    }

    #[test]
    fn relay_reply_read() {
        assert!(relay_ok(br#"{"ok":true,"status":200,"message":"google 200"}"#));
        assert!(!relay_ok(br#"{"ok":false,"status":502}"#));
        assert!(!relay_ok(b"<html>"));
    }
}
