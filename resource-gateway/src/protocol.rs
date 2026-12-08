use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::Sha256;
use std::fmt;

pub const SUBPROTOCOL: &str = "wamp.2.json";
pub const AUTH_METHOD: &str = "wampcra";
pub const VERSION: u32 = 1;
pub const MAX_ID: u64 = (1 << 53) - 1;

pub type Message = Vec<Value>;
pub type Kwargs = Map<String, Value>;
pub type Payload = (Vec<Value>, Kwargs);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RpcError {
    pub uri: String,
}

impl RpcError {
    pub fn new(uri: impl Into<String>) -> Self {
        Self { uri: uri.into() }
    }
}

impl fmt::Display for RpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.uri.fmt(f)
    }
}

impl std::error::Error for RpcError {}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Provider {
    pub provider_id: String,
    pub instance_id: String,
    pub provider_type: String,
    pub display_name: String,
    pub host_id: String,
    pub version: String,
    pub protocol_version: u32,
    pub capabilities: Vec<String>,
}

impl Provider {
    pub fn valid(&self) -> bool {
        valid_uri(&self.provider_id)
            && valid_uri(&self.provider_type)
            && valid_uri(&self.host_id)
            && valid_uri(&self.instance_id)
            && !self.display_name.trim().is_empty()
            && self.display_name.len() <= 120
            && !self.version.is_empty()
            && self.version.len() <= 64
            && self.protocol_version == VERSION
            && self.capabilities.len() <= 32
            && self.capabilities.iter().all(|cap| valid_uri(cap))
    }
}

pub fn valid_uri(uri: &str) -> bool {
    !uri.is_empty()
        && uri.len() <= 200
        && uri.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == b'_')
        })
}

pub fn string(message: &[Value], index: usize) -> Option<&str> {
    message.get(index)?.as_str()
}

pub fn id(message: &[Value], index: usize) -> Option<u64> {
    message
        .get(index)?
        .as_u64()
        .filter(|id| (1..=MAX_ID).contains(id))
}

pub fn payload(message: &[Value], offset: usize) -> Option<Payload> {
    if !(offset..=offset + 2).contains(&message.len()) {
        return None;
    }
    let args = match message.get(offset) {
        Some(args) => args.as_array()?.clone(),
        None => Vec::new(),
    };
    let kwargs = match message.get(offset + 1) {
        Some(kwargs) => kwargs.as_object()?.clone(),
        None => Kwargs::new(),
    };
    Some((args, kwargs))
}

pub fn extend_payload(message: &mut Message, (args, kwargs): Payload) {
    if !args.is_empty() || !kwargs.is_empty() {
        message.push(args.into());
    }
    if !kwargs.is_empty() {
        message.push(kwargs.into());
    }
}

pub fn frame(value: Value) -> Message {
    match value {
        Value::Array(values) => values,
        _ => unreachable!("WAMP frames are arrays"),
    }
}

pub fn nonce() -> Result<String, getrandom::Error> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes)?;
    Ok(STANDARD.encode(bytes))
}

fn mac(secret: &str, challenge: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key");
    mac.update(challenge.as_bytes());
    mac
}

pub fn sign(secret: &str, challenge: &str) -> String {
    STANDARD.encode(mac(secret, challenge).finalize().into_bytes())
}

pub fn verify(secret: &str, challenge: &str, signature: &str) -> bool {
    signature.len() == 44
        && STANDARD
            .decode(signature)
            .is_ok_and(|bytes| mac(secret, challenge).verify_slice(&bytes).is_ok())
}
