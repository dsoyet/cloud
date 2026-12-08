use axum::{
    extract::{Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
use serde::Deserialize;
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{sync::Mutex, time::Instant};

pub const ISSUER: &str = "https://dsoleaf.top/auth";
pub const RESOURCE: &str = "https://sha.dsoleaf.top/mcp/cloud";
pub const CLIENT: &str = "cloud-chatgpt";
pub const SCOPE: &str = "cloud115:manage";
pub const METADATA_PATH: &str = "/.well-known/oauth-protected-resource/mcp/cloud";
const CHALLENGE: &str = "Bearer resource_metadata=\"https://sha.dsoleaf.top/.well-known/oauth-protected-resource/mcp/cloud\"";

struct Cache {
    keys: JwkSet,
    fetched: Option<Instant>,
    attempted: Option<Instant>,
}

#[derive(Clone)]
pub struct OAuth {
    http: reqwest::Client,
    keys: Arc<Mutex<Cache>>,
    jwks: String,
}

#[derive(Deserialize)]
struct Claims {
    iat: u64,
    exp: u64,
    sub: String,
    client_id: Option<String>,
    azp: Option<String>,
    preferred_username: String,
    scope: Option<String>,
    scp: Option<Vec<String>>,
}

impl OAuth {
    pub fn new(jwks: String) -> Result<Self, Box<dyn std::error::Error>> {
        let url = reqwest::Url::parse(&jwks)?;
        if url.scheme() != "http"
            || url.host_str() != Some("127.0.0.1")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return Err("expected the local Authelia JWKS HTTP endpoint".into());
        }
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()?;
        Ok(Self {
            http,
            jwks,
            keys: Arc::new(Mutex::new(Cache {
                keys: JwkSet { keys: Vec::new() },
                fetched: None,
                attempted: None,
            })),
        })
    }

    async fn fetch(&self) -> Option<JwkSet> {
        let mut response = self
            .http
            .get(&self.jwks)
            .header(header::HOST, "dsoleaf.top")
            .header("x-forwarded-host", "dsoleaf.top")
            .header("x-forwarded-proto", "https")
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > 65_536 {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).ok()
    }

    async fn key(&self, kid: &str) -> Option<DecodingKey> {
        let mut cache = self.keys.lock().await;
        let fresh = cache
            .fetched
            .is_some_and(|time| time.elapsed() < Duration::from_secs(300));
        if fresh && let Some(key) = cache.keys.find(kid) {
            return DecodingKey::from_jwk(key).ok();
        }
        if cache
            .attempted
            .is_none_or(|time| time.elapsed() >= Duration::from_secs(15))
        {
            cache.attempted = Some(Instant::now());
            if let Some(keys) = self.fetch().await {
                cache.keys = keys;
                cache.fetched = Some(Instant::now());
            }
        }
        if cache
            .fetched
            .is_none_or(|time| time.elapsed() >= Duration::from_secs(300))
        {
            return None;
        }
        DecodingKey::from_jwk(cache.keys.find(kid)?).ok()
    }

    async fn verify(&self, token: &str) -> Option<bool> {
        let header = decode_header(token).ok()?;
        if header.alg != Algorithm::RS256
            || !header.typ.as_deref().is_some_and(|value| {
                value.eq_ignore_ascii_case("at+jwt")
                    || value.eq_ignore_ascii_case("application/at+jwt")
            })
        {
            return None;
        }
        let kid = header.kid.filter(|v| !v.is_empty() && v.len() <= 256)?;
        let key = self.key(&kid).await?;
        let mut rules = Validation::new(Algorithm::RS256);
        rules.set_issuer(&[ISSUER]);
        rules.set_audience(&[RESOURCE]);
        rules.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        rules.validate_nbf = true;
        rules.leeway = 15;
        let claims = decode::<Claims>(token, &key, &rules).ok()?.claims;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
        if claims.exp <= now
            || claims.iat > now + 15
            || claims.iat >= claims.exp
            || claims.sub.is_empty()
            || claims.preferred_username != "share"
        {
            return None;
        }
        let mut clients = [claims.client_id.as_deref(), claims.azp.as_deref()]
            .into_iter()
            .flatten()
            .peekable();
        clients.peek()?;
        if !clients.all(|value| value == CLIENT) {
            return None;
        }
        let mut grants = claims.scope.as_deref().map(|s| {
            s.split_ascii_whitespace()
                .collect::<std::collections::BTreeSet<_>>()
        });
        if let Some(scp) = &claims.scp {
            let additional = scp.iter().map(String::as_str).collect();
            if grants.as_ref().is_some_and(|value| *value != additional) {
                return None;
            }
            grants = Some(additional);
        }
        Some(grants.is_some_and(|scopes| scopes.contains(SCOPE)))
    }
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let (scheme, token) = values.next()?.to_str().ok()?.split_once(' ')?;
    (values.next().is_none()
        && scheme.eq_ignore_ascii_case("bearer")
        && (1..=8192).contains(&token.len())
        && !token.bytes().any(|b| b.is_ascii_whitespace()))
    .then_some(token)
}

pub async fn authorize(State(oauth): State<OAuth>, request: Request, next: Next) -> Response {
    let mut origins = request.headers().get_all(header::ORIGIN).iter();
    if origins
        .next()
        .is_some_and(|origin| origins.next().is_some() || origin != "https://chatgpt.com")
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let result = match bearer(request.headers()) {
        Some(token) => oauth.verify(token).await,
        None => None,
    };
    match result {
        Some(true) => next.run(request).await,
        Some(false) => (StatusCode::FORBIDDEN, [
            (header::WWW_AUTHENTICATE, "Bearer error=\"insufficient_scope\", scope=\"cloud115:manage\", resource_metadata=\"https://sha.dsoleaf.top/.well-known/oauth-protected-resource/mcp/cloud\""),
        ]).into_response(),
        None => (StatusCode::UNAUTHORIZED, [(header::WWW_AUTHENTICATE, CHALLENGE)]).into_response(),
    }
}
