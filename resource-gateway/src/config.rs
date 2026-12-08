use crate::protocol::valid_uri;
use serde::Deserialize;
use std::{net::SocketAddr, path::PathBuf};

pub const MAX_MESSAGE_BYTES: usize = 1536 * 1024;
pub const TEXT_CALL_MS: u64 = 40_000;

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
            message_bytes: MAX_MESSAGE_BYTES,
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
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub realm: String,
    pub limits: Limits,
}

pub const BIND: SocketAddr =
    SocketAddr::new(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST), 18765);

impl Default for Config {
    fn default() -> Self {
        Self {
            realm: "prg".into(),
            limits: Limits::default(),
        }
    }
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

impl Config {
    pub fn validate(&self) -> Result<(), &'static str> {
        let l = &self.limits;
        if !valid_uri(&self.realm)
            || !(1..=1024).contains(&l.connections)
            || !(1024..=MAX_MESSAGE_BYTES).contains(&l.message_bytes)
            || !(1..=1024).contains(&l.concurrent_calls)
            || !(2..=256).contains(&l.queue)
            || !(250..=120_000).contains(&l.call_ms)
            || !(250..=60_000).contains(&l.handshake_ms)
            || !(500..=10_000).contains(&l.heartbeat_ms)
            || !(1..=256).contains(&l.session_resources)
        {
            return Err("invalid gateway realm or resource limits");
        }
        Ok(())
    }
}
