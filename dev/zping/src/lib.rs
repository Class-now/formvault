#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
extern crate alloc;

wit_bindgen::generate!({ world: "ping", path: "wit", generate_all });

#[cfg(target_arch = "wasm32")]
mod wasm {
    use crate::exports::z::ping::contracts::{GenericInput, Guest};
    use crate::host::interfaces::kv_store;
    use crate::host::tenant::tenant_context;
    use alloc::{format, string::String, vec::Vec};

    pub struct Component;

    impl Guest for Component {
        fn ping(_req: GenericInput) -> Result<Vec<u8>, String> {
            Ok(b"{\"pong\":true}".to_vec())
        }
        fn kv(_req: GenericInput) -> Result<Vec<u8>, String> {
            let m = format!("z:{}:stats", hex::encode(tenant_context::tenant_did()));
            let v = kv_store::get(&m, b"users")?;
            Ok(format!("{{\"map\":\"{}\",\"found\":{}}}", m, v.is_some()).into_bytes())
        }
    }
}

#[cfg(target_arch = "wasm32")]
use wasm::Component;
#[cfg(target_arch = "wasm32")]
export!(Component);
