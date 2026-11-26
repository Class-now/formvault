//! z-formvault v0.1.0 — FormVault TEE contract.
//!
//! - `map-form`:    stores (per calling user) which Google Forms entry maps to
//!                  which profile field, or to an approved free-text answer.
//! - `submit-form`: POSTs the form via `http-with-placeholders`; the host
//!                  resolves `{{profile.<field>}}` inside the enclave, so the
//!                  agent, the bot server and this WASM never hold the PII.
//! - `stats`:       aggregate counters for the public usage dashboard.
//!
//! KV maps (created by the tenant SDK before first use, see app/bot/setup.ts):
//!   z:<tid>:forms  key = <user-did-hex>/<form_id>  value = JSON Vec<FieldMap>
//!   z:<tid>:stats  keys = "submissions", "mappings", "user/<user-did-hex>"
#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]

extern crate alloc;

pub const CONTRACT_VERSION: &str = env!("CARGO_PKG_VERSION");

wit_bindgen::generate!({
    world: "formvault",
    path: "wit",
    additional_derives: [serde::Deserialize, serde::Serialize],
    generate_all,
});

pub mod form;

#[cfg(target_arch = "wasm32")]
mod wasm {
    use crate::exports::z::formvault::contracts::{GenericInput, Guest};
    use crate::form::{self, FieldMap, MapFormReq, SubmitReq};
    use crate::host::interfaces::{http_with_placeholders as hwp, kv_store, logging};
    use crate::host::tenant::tenant_context;
    use alloc::{format, string::String, string::ToString, vec::Vec};

    pub struct Component;

    fn map(name: &str) -> String {
        format!("z:{}:{}", hex::encode(tenant_context::tenant_did()), name)
    }

    fn user_hex() -> Result<String, String> {
        tenant_context::calling_user_did()
            .map(|d| hex::encode(d))
            .ok_or_else(|| "no calling user (invoke through a user session)".to_string())
    }

    fn bump(key: &str) -> Result<u64, String> {
        let m = map("stats");
        let cur = kv_store::get(&m, key.as_bytes())?
            .and_then(|v| String::from_utf8(v).ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        kv_store::put(&m, key.as_bytes(), format!("{}", cur + 1).as_bytes())?;
        Ok(cur + 1)
    }

    fn read_counter(key: &str) -> u64 {
        kv_store::get(&map("stats"), key.as_bytes())
            .ok()
            .flatten()
            .and_then(|v| String::from_utf8(v).ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    }

    fn note_user(u: &str) -> Result<(), String> {
        let m = map("stats");
        let k = format!("user/{u}");
        if kv_store::get(&m, k.as_bytes())?.is_none() {
            kv_store::put(&m, k.as_bytes(), b"1")?;
            bump("users")?;
        }
        Ok(())
    }

    fn http_err(e: hwp::HttpError) -> String {
        match e {
            hwp::HttpError::EgressDenied(h) => format!("egress denied for host {h} (grant docs.google.com to this agent)"),
            hwp::HttpError::PlaceholderDenied(m) => format!("placeholder not permitted: {m}"),
            hwp::HttpError::PlaceholderUnknown(f) => format!("your T3N profile is missing: {f}"),
            hwp::HttpError::PlaceholderNoUserContext => "no user context bound".to_string(),
            hwp::HttpError::UpstreamError(r) => format!("upstream: {r}"),
        }
    }

    impl Guest for Component {
        fn map_form(req: GenericInput) -> Result<Vec<u8>, String> {
            let input = req.input.ok_or("map-form: missing input")?;
            let r: MapFormReq = serde_json::from_slice(&input).map_err(|e| format!("map-form: bad input: {e}"))?;
            form::validate_map(&r)?;
            let u = user_hex()?;
            let key = format!("{u}/{}", r.form_id);
            let val = serde_json::to_vec(&r.fields).map_err(|e| e.to_string())?;
            kv_store::put(&map("forms"), key.as_bytes(), &val)?;
            bump("mappings")?;
            note_user(&u)?;
            let _ = logging::info(&format!("map-form saved {} fields", r.fields.len()));
            serde_json::to_vec(&serde_json::json!({ "form_id": r.form_id, "saved": r.fields.len() }))
                .map_err(|e| e.to_string())
        }

        fn submit_form(req: GenericInput) -> Result<Vec<u8>, String> {
            let input = req.input.ok_or("submit-form: missing input")?;
            let r: SubmitReq = serde_json::from_slice(&input).map_err(|e| format!("submit-form: bad input: {e}"))?;
            form::validate_form_id(&r.form_id)?;
            let u = user_hex()?;
            let key = format!("{u}/{}", r.form_id);
            let raw = kv_store::get(&map("forms"), key.as_bytes())?
                .ok_or("no mapping for this form — call map-form first")?;
            let fields: Vec<FieldMap> = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
            // With FORMVAULT_RELAY_URL baked in, send JSON to the relay (the host
            // parses resolved bodies as JSON); otherwise post to Google directly.
            let (url, ctype, body) = match form::RELAY_URL {
                Some(relay) => (relay.to_string(), "application/json", form::build_json_body(&r.form_id, &fields, &r.overrides)?),
                None => (form::form_url(&r.form_id), "application/x-www-form-urlencoded", form::build_body(&fields, &r.overrides)?),
            };
            let resp = hwp::call(&hwp::Request {
                method: hwp::Verb::Post,
                url,
                headers: Some(alloc::vec![("Content-Type".to_string(), ctype.to_string())]),
                payload: Some(body.into_bytes()),
            })
            .map_err(http_err)?;
            // The relay always answers 200 (Apps Script cannot set a status) and puts
            // the verdict in `ok`; reqwest follows its 302. A bare 302 means doPost ran.
            let accepted = match form::RELAY_URL {
                Some(_) => resp.code == 302 || (resp.code == 200 && form::relay_ok(&resp.payload)),
                None => resp.code == 200,
            };
            if accepted {
                bump("submissions")?;
                note_user(&u)?;
            }
            let _ = logging::info(&format!("submit-form HTTP {}", resp.code));
            serde_json::to_vec(&serde_json::json!({ "form_id": r.form_id, "status": resp.code, "accepted": accepted }))
                .map_err(|e| e.to_string())
        }

        fn stats(_req: GenericInput) -> Result<Vec<u8>, String> {
            serde_json::to_vec(&serde_json::json!({
                "submissions": read_counter("submissions"),
                "mappings": read_counter("mappings"),
                "users": read_counter("users"),
                "version": crate::CONTRACT_VERSION,
            }))
            .map_err(|e| e.to_string())
        }
    }

}

#[cfg(target_arch = "wasm32")]
use wasm::Component;
#[cfg(target_arch = "wasm32")]
export!(Component);
