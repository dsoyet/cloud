use crate::protocol::valid_uri;
use serde::Deserialize;
use std::{collections::HashMap, env, net::SocketAddr, path::PathBuf};

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Limits {
    pub connections: usize,
    pub message_bytes: usize,
    pub concurrent_calls: usize,
    pub queue: usize,
    pub call_ms: u64,
    pub handshake_ms: u64,
    pub heartbeat_ms: u64,
    pub session_resources: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            connections: 32,
            message_bytes: 256 * 1024,
            concurrent_calls: 32,
            queue: 64,
            call_ms: 12_000,
            handshake_ms: 5_000,
            heartbeat_ms: 10_000,
            session_resources: 64,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    #[serde(default = "default_bind")]
    pub bind: SocketAddr,
    #[serde(default = "default_realm")]
    pub realm: String,
    #[serde(default)]
    pub limits: Limits,
    pub clients: HashMap<String, Identity>,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Identity {
    pub secret_env: String,
    pub connect: bool,
    pub origin: Option<String>,
    pub native: bool,
    pub provider_id: Option<String>,
    pub call: Vec<String>,
    pub register: Vec<String>,
    pub publish: Vec<String>,
    pub subscribe: Vec<String>,
    pub see: Vec<String>,
}

fn default_bind() -> SocketAddr {
    ([127, 0, 0, 1], 18765).into()
}

fn default_realm() -> String {
    "prg".into()
}

pub fn config_path() -> Option<PathBuf> {
    let dirs = directories::BaseDirs::new()?;
    Some(
        dirs.config_dir()
            .join("PersonalResourceGateway")
            .join("gateway.toml"),
    )
}

pub fn valid_origin(origin: &str) -> bool {
    origin
        .strip_prefix("chrome-extension://")
        .is_some_and(|id| id.len() == 32 && id.bytes().all(|byte| (b'a'..=b'p').contains(&byte)))
}

pub fn allows(grants: &[String], uri: &str) -> bool {
    grants.iter().any(|grant| {
        uri == grant
            || grant
                .strip_suffix(".*")
                .is_some_and(|namespace| inside(uri, namespace))
    })
}

pub fn inside(uri: &str, namespace: &str) -> bool {
    uri.strip_prefix(namespace)
        .is_some_and(|suffix| suffix.starts_with('.'))
}

impl Identity {
    pub fn accepts(&self, origin: Option<&str>) -> bool {
        self.connect
            && match origin {
                Some(origin) => self.origin.as_deref() == Some(origin),
                None => self.native,
            }
    }

    pub fn sees(&self, provider: &str) -> bool {
        self.provider_id.as_deref() == Some(provider) || allows(&self.see, provider)
    }
}

impl Config {
    pub fn load_secrets(&self) -> Result<HashMap<String, String>, String> {
        let l = &self.limits;
        if self.bind.ip().to_string() != "127.0.0.1"
            || !valid_uri(&self.realm)
            || !(1..=1024).contains(&l.connections)
            || !(1024..=1_048_576).contains(&l.message_bytes)
            || !(1..=1024).contains(&l.concurrent_calls)
            || !(2..=256).contains(&l.queue)
            || !(250..=120_000).contains(&l.call_ms)
            || !(250..=60_000).contains(&l.handshake_ms)
            || !(500..=10_000).contains(&l.heartbeat_ms)
            || !(1..=256).contains(&l.session_resources)
            || self.clients.is_empty()
        {
            return Err("invalid gateway configuration or non-loopback bind".into());
        }
        let mut secrets = HashMap::new();
        let mut providers: Vec<&str> = Vec::new();
        for (name, identity) in &self.clients {
            let rules = [
                &identity.call,
                &identity.register,
                &identity.publish,
                &identity.subscribe,
                &identity.see,
            ];
            if !valid_uri(name)
                || identity
                    .origin
                    .as_deref()
                    .is_some_and(|origin| !valid_origin(origin))
                || (identity.connect && !(identity.origin.is_some() ^ identity.native))
                || (identity.provider_id.is_none()
                    && (!identity.register.is_empty() || !identity.publish.is_empty()))
                || rules
                    .iter()
                    .flat_map(|rules| rules.iter())
                    .any(|rule| !valid_uri(rule.strip_suffix(".*").unwrap_or(rule)))
            {
                return Err("invalid identity or URI grants".into());
            }
            if let Some(provider) = identity.provider_id.as_deref() {
                if !valid_uri(provider)
                    || providers.iter().any(|seen| {
                        provider == *seen || inside(provider, seen) || inside(seen, provider)
                    })
                {
                    return Err("invalid or overlapping provider identity".into());
                }
                providers.push(provider);
            }
            if identity.connect {
                let secret = env::var(&identity.secret_env)
                    .ok()
                    .filter(|secret| {
                        (32..=256).contains(&secret.len())
                            && secret.bytes().all(|b| b.is_ascii_graphic())
                    })
                    .ok_or_else(|| {
                        format!("missing or invalid secret environment variable for {name}")
                    })?;
                if secrets.values().any(|previous| previous == &secret) {
                    return Err("each client must use a unique secret".into());
                }
                secrets.insert(name.clone(), secret);
            }
        }
        Ok(secrets)
    }
}
