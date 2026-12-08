use crate::{
    config::{Config, valid_origin},
    protocol::{
        self, Message as Frame, Payload, Provider, RpcError, SUBPROTOCOL, extend_payload, frame,
        id, payload, string, valid_uri,
    },
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{Semaphore, mpsc, watch},
    task::JoinSet,
    time,
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
        http::{StatusCode, header},
        protocol::WebSocketConfig,
    },
};

const INVALID: &str = "wamp.error.invalid_argument";
const OFFLINE: &str = "prg.error.provider_offline";
const CLOSED: &str = "prg.error.connection_lost";
const UNKNOWN: &str = "prg.error.outcome_unknown";
const BUSY: &str = "prg.error.resource_limit";
const TIMEOUT: &str = "prg.error.timeout";

struct Session {
    output: mpsc::Sender<Frame>,
    close: watch::Sender<bool>,
    resources: usize,
    connected_at: u64,
    last_input: Instant,
}

impl Session {
    fn new(output: mpsc::Sender<Frame>, close: watch::Sender<bool>) -> Self {
        Self {
            output,
            close,
            resources: 0,
            connected_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            last_input: Instant::now(),
        }
    }
}

struct Registration {
    owner: u64,
    id: u64,
}

struct Subscription {
    owner: u64,
    topic: String,
}

struct Call {
    caller: u64,
    request: u64,
    callee: u64,
    deadline: Instant,
    mutation: bool,
}

struct State {
    config: Config,
    started: Instant,
    next: u64,
    sessions: HashMap<u64, Session>,
    registrations: HashMap<String, Registration>,
    subscriptions: HashMap<u64, Subscription>,
    providers: HashMap<String, (u64, Provider)>,
    calls: HashMap<u64, Call>,
    caller_requests: HashSet<(u64, u64)>,
    next_api: Instant,
    api_paused: Instant,
    api_gap: Duration,
    api_grants: u64,
    api_blocks: u64,
}

impl State {
    fn new(config: Config, requests_per_second: u32) -> Self {
        Self {
            config,
            started: Instant::now(),
            next: 0,
            sessions: HashMap::new(),
            registrations: HashMap::new(),
            subscriptions: HashMap::new(),
            providers: HashMap::new(),
            calls: HashMap::new(),
            caller_requests: HashSet::new(),
            next_api: Instant::now(),
            api_paused: Instant::now(),
            api_gap: Duration::from_millis(1000_u64.div_ceil(requests_per_second.into())),
            api_grants: 0,
            api_blocks: 0,
        }
    }

    fn allocate(&mut self) -> u64 {
        self.next = self
            .next
            .checked_add(1)
            .filter(|id| *id <= protocol::MAX_ID)
            .expect("WAMP ID space exhausted");
        self.next
    }

    fn send(&self, target: u64, value: Value) -> bool {
        self.deliver(target, frame(value))
    }

    fn deliver(&self, target: u64, message: Frame) -> bool {
        let Some(session) = self.sessions.get(&target) else {
            return false;
        };
        if session.output.try_send(message).is_err() {
            let _ = session.close.send(true);
            return false;
        }
        true
    }

    fn error(&self, target: u64, kind: u64, request: u64, error: &str) {
        self.send(target, json!([8, kind, request, {}, error]));
    }

    fn finish(&mut self, invocation: u64) -> Option<Call> {
        let call = self.calls.remove(&invocation)?;
        self.caller_requests.remove(&(call.caller, call.request));
        Some(call)
    }

    fn expire(&mut self) {
        let now = Instant::now();
        let expired: Vec<_> = self
            .calls
            .iter()
            .filter_map(|(&id, call)| (call.deadline <= now).then_some(id))
            .collect();
        for id in expired {
            if let Some(call) = self.finish(id) {
                self.error(call.caller, 48, call.request, TIMEOUT);
            }
        }
    }

    fn remove(&mut self, session: u64) {
        self.sessions.remove(&session);
        self.registrations.retain(|_, reg| reg.owner != session);
        self.subscriptions.retain(|_, sub| sub.owner != session);
        let outstanding: Vec<_> = self
            .calls
            .iter()
            .filter_map(|(&id, call)| {
                (call.callee == session || call.caller == session).then_some(id)
            })
            .collect();
        for id in outstanding {
            if let Some(call) = self.finish(id)
                && call.caller != session
            {
                self.error(call.caller, 48, call.request, UNKNOWN);
            }
        }
        let providers: Vec<_> = self
            .providers
            .iter()
            .filter(|(_, (owner, _))| *owner == session)
            .map(|(name, _)| name.clone())
            .collect();
        for name in providers {
            self.providers.remove(&name);
            self.lifecycle("offline", json!({"provider_id": name}));
        }
    }

    fn lifecycle(&mut self, event: &str, value: Value) {
        let publication = self.allocate();
        self.broadcast(
            &format!("prg.event.provider.{event}"),
            publication,
            (vec![value], Default::default()),
        );
    }

    fn broadcast(&self, topic: &str, publication: u64, args: protocol::Payload) {
        for (&sub_id, sub) in &self.subscriptions {
            if sub.topic == topic {
                let mut event = frame(json!([36, sub_id, publication, {}]));
                extend_payload(&mut event, args.clone());
                self.deliver(sub.owner, event);
            }
        }
    }

    fn builtin(
        &mut self,
        owner: u64,
        uri: &str,
        (args, kwargs): protocol::Payload,
    ) -> Option<Result<Value, &'static str>> {
        let empty = args.is_empty() && kwargs.is_empty();
        Some(match uri {
            "prg.system.ping" if empty => Ok(json!({"ok":true})),
            "prg.system.info" if empty => Ok(json!({
                "version": env!("CARGO_PKG_VERSION"), "protocol_version": protocol::VERSION,
                "uptime_seconds": self.started.elapsed().as_secs(),
                "capabilities": ["dealer","broker","wamp.2.json","api.rate.v1"],
                "pending_calls": self.calls.len(),
                "online_providers": self.providers.len(),
                "upstream_permits": self.api_grants,
                "upstream_cooldowns": self.api_blocks
            })),
            "prg.system.api.reserve" | "prg.system.api.pause" if empty => {
                if !self
                    .providers
                    .values()
                    .any(|(session, _)| *session == owner)
                {
                    return Some(Err(INVALID));
                }
                let now = Instant::now();
                if uri.ends_with(".pause") {
                    self.api_paused = self.api_paused.max(now + Duration::from_secs(60));
                    self.api_blocks += 1;
                    Ok(json!({"ok": true}))
                } else if self.api_paused > now {
                    Err("prg.error.rate_limited")
                } else if self.next_api > now {
                    let wait = self.next_api - now;
                    Ok(json!({"retry_ms": wait.as_millis().max(1)}))
                } else {
                    self.next_api = now + self.api_gap;
                    self.api_grants += 1;
                    Ok(json!({"retry_ms": 0}))
                }
            }
            "prg.provider.register" if args.is_empty() => (|| {
                let provider: Provider =
                    serde_json::from_value(kwargs.into()).map_err(|_| INVALID)?;
                if !provider.valid() {
                    return Err(INVALID);
                }
                let name = provider.provider_id.clone();
                let event = match self.providers.get(&name) {
                    Some((previous, _)) if *previous != owner => {
                        return Err("prg.error.provider_already_online");
                    }
                    Some(_) => "updated",
                    None => {
                        let session = self.sessions.get_mut(&owner).expect("owner present");
                        if session.resources >= self.config.limits.session_resources {
                            return Err(BUSY);
                        }
                        session.resources += 1;
                        "online"
                    }
                };
                let body = json!({"provider_id": name, "provider": provider});
                self.providers.insert(name, (owner, provider));
                self.lifecycle(event, body);
                Ok(json!({"online": true}))
            })(),
            "prg.provider.list" if empty => {
                let mut providers: Vec<_> = self.providers.values().map(|(_, p)| p).collect();
                providers.sort_unstable_by(|a, b| a.provider_id.cmp(&b.provider_id));
                Ok(json!({"providers": providers}))
            }
            "prg.provider.describe" | "prg.provider.status"
                if args.is_empty() && kwargs.len() == 1 =>
            {
                (|| {
                    let name = kwargs
                        .get("provider_id")
                        .and_then(Value::as_str)
                        .filter(|name| valid_uri(name))
                        .ok_or(INVALID)?;
                    if uri.ends_with(".status") {
                        let session = self
                            .providers
                            .get(name)
                            .and_then(|(id, _)| self.sessions.get(id));
                        Ok(json!({
                            "provider_id": name, "online": session.is_some(),
                            "connected_at_unix": session.map(|peer| peer.connected_at),
                            "last_message_age_seconds": session.map(|peer| peer.last_input.elapsed().as_secs()),
                        }))
                    } else {
                        self.providers
                            .get(name)
                            .map(|(_, provider)| json!(provider))
                            .ok_or(OFFLINE)
                    }
                })()
            }
            "prg.system.ping"
            | "prg.system.info"
            | "prg.system.api.reserve"
            | "prg.system.api.pause"
            | "prg.provider.register"
            | "prg.provider.list"
            | "prg.provider.describe"
            | "prg.provider.status" => Err(INVALID),
            _ => return None,
        })
    }

    fn call(&mut self, owner: u64, request: u64, uri: &str, args: protocol::Payload) {
        if self.caller_requests.contains(&(owner, request)) {
            self.error(owner, 48, request, INVALID);
            return;
        }
        if let Some(result) = self.builtin(owner, uri, args.clone()) {
            match result {
                Ok(value) => {
                    self.send(owner, json!([50, request, {}, [value]]));
                }
                Err(error) => self.error(owner, 48, request, error),
            }
            return;
        }
        let Some(registration) = self.registrations.get(uri) else {
            let known_online = uri.strip_prefix("prg.provider.").map(|method| {
                self.providers.keys().any(|name| {
                    method
                        .strip_prefix(name)
                        .is_some_and(|suffix| suffix.starts_with('.'))
                })
            });
            let error = if known_online == Some(false) {
                OFFLINE
            } else {
                "wamp.error.no_such_procedure"
            };
            self.error(owner, 48, request, error);
            return;
        };
        if self.calls.len() >= self.config.limits.concurrent_calls {
            self.error(owner, 48, request, BUSY);
            return;
        }
        let mutation = is_drive_mutation(uri);
        if mutation && self.calls.values().any(|call| call.mutation) {
            self.error(owner, 48, request, BUSY);
            return;
        }
        let (callee, reg_id) = (registration.owner, registration.id);
        let invocation = self.allocate();
        let mut message = frame(json!([68, invocation, reg_id, {}]));
        extend_payload(&mut message, args);
        if self.deliver(callee, message) {
            self.caller_requests.insert((owner, request));
            self.calls.insert(
                invocation,
                Call {
                    caller: owner,
                    request,
                    callee,
                    deadline: Instant::now() + Duration::from_millis(call_ms(&self.config, uri)),
                    mutation,
                },
            );
        } else {
            self.error(owner, 48, request, CLOSED);
        }
    }

    fn handle(&mut self, owner: u64, message: &Frame) -> bool {
        let Some(kind) = message.first().and_then(Value::as_u64) else {
            return false;
        };
        if kind == 6 {
            if message.len() != 3
                || message[1].as_object().is_none()
                || string(message, 2).is_none_or(|uri| !valid_uri(uri))
            {
                return false;
            }
            self.send(owner, json!([6, {}, "wamp.close.goodbye_and_out"]));
            let _ = self.sessions[&owner].close.send(true);
            return true;
        }
        if kind == 8 || kind == 70 {
            let offset = if kind == 8 { 2 } else { 1 };
            let Some(invocation) = id(message, offset) else {
                return false;
            };
            if kind == 8 && message.get(1).and_then(Value::as_u64) != Some(68) {
                return false;
            }
            let Some(args) = payload(message, if kind == 8 { 5 } else { 3 }) else {
                return false;
            };
            if message.get(offset + 1).and_then(Value::as_object).is_none() {
                return false;
            }
            let error = if kind == 8 {
                let Some(uri) = string(message, 4).filter(|uri| valid_uri(uri)) else {
                    return false;
                };
                Some(uri)
            } else {
                None
            };
            if let Some(call) = self.calls.get(&invocation) {
                if call.callee != owner {
                    return false;
                }
                let call = self.finish(invocation).expect("call present");
                if call.deadline <= Instant::now() {
                    self.error(call.caller, 48, call.request, TIMEOUT);
                } else if let Some(error) = error {
                    self.error(call.caller, 48, call.request, error);
                } else {
                    let mut answer = frame(json!([50, call.request, {}]));
                    extend_payload(&mut answer, args);
                    self.deliver(call.caller, answer);
                }
            }
            return true;
        }
        let Some(request) = id(message, 1) else {
            return false;
        };
        if kind == 66 || kind == 34 {
            let Some(resource) = id(message, 2).filter(|_| message.len() == 3) else {
                self.error(owner, kind, request, INVALID);
                return true;
            };
            let removed = if kind == 66 {
                let before = self.registrations.len();
                self.registrations
                    .retain(|_, reg| reg.id != resource || reg.owner != owner);
                before != self.registrations.len()
            } else if self
                .subscriptions
                .get(&resource)
                .is_some_and(|sub| sub.owner == owner)
            {
                self.subscriptions.remove(&resource);
                true
            } else {
                false
            };
            if removed {
                self.sessions
                    .get_mut(&owner)
                    .expect("owner present")
                    .resources -= 1;
                self.send(owner, json!([kind + 1, request]));
            } else {
                self.error(
                    owner,
                    kind,
                    request,
                    if kind == 66 {
                        "wamp.error.no_such_registration"
                    } else {
                        "wamp.error.no_such_subscription"
                    },
                );
            }
            return true;
        }
        let Some(uri) = string(message, 3).filter(|uri| valid_uri(uri) && uri.starts_with("prg."))
        else {
            self.error(owner, kind, request, "wamp.error.invalid_uri");
            return true;
        };
        let Some(options) = message.get(2).and_then(Value::as_object) else {
            return false;
        };
        if options
            .iter()
            .any(|(key, value)| !(kind == 16 && key == "acknowledge" && value.is_boolean()))
        {
            self.error(owner, kind, request, "wamp.error.option_not_allowed");
            return true;
        }
        // Internal URIs are reserved to prevent collisions with built-in behavior.
        if kind == 64 && is_builtin(uri) {
            self.error(owner, kind, request, "wamp.error.procedure_already_exists");
            return true;
        }
        if kind == 16
            && matches!(
                uri,
                "prg.event.provider.online"
                    | "prg.event.provider.offline"
                    | "prg.event.provider.updated"
            )
        {
            self.error(owner, kind, request, "wamp.error.invalid_uri");
            return true;
        }
        match kind {
            48 | 16 => {
                let Some(args) = payload(message, 4) else {
                    self.error(owner, kind, request, INVALID);
                    return true;
                };
                if kind == 48 {
                    self.call(owner, request, uri, args);
                } else {
                    let publication = self.allocate();
                    if options.get("acknowledge").and_then(Value::as_bool) == Some(true) {
                        self.send(owner, json!([17, request, publication]));
                    }
                    self.broadcast(uri, publication, args);
                }
            }
            64 | 32 => {
                if message.len() != 4 {
                    self.error(owner, kind, request, INVALID);
                    return true;
                }
                if kind == 32 {
                    if let Some((&existing, _)) = self
                        .subscriptions
                        .iter()
                        .find(|(_, sub)| sub.owner == owner && sub.topic == uri)
                    {
                        self.send(owner, json!([33, request, existing]));
                        return true;
                    }
                } else if self.registrations.contains_key(uri) {
                    self.error(owner, kind, request, "wamp.error.procedure_already_exists");
                    return true;
                }
                if self.sessions[&owner].resources >= self.config.limits.session_resources {
                    self.error(owner, kind, request, BUSY);
                    return true;
                }
                let resource = self.allocate();
                if kind == 64 {
                    self.registrations.insert(
                        uri.into(),
                        Registration {
                            owner,
                            id: resource,
                        },
                    );
                } else {
                    self.subscriptions.insert(
                        resource,
                        Subscription {
                            owner,
                            topic: uri.into(),
                        },
                    );
                }
                self.sessions
                    .get_mut(&owner)
                    .expect("owner present")
                    .resources += 1;
                self.send(owner, json!([kind + 1, request, resource]));
            }
            _ => unreachable!(),
        }
        true
    }
}

fn is_builtin(uri: &str) -> bool {
    matches!(
        uri,
        "prg.system.ping"
            | "prg.system.info"
            | "prg.system.api.reserve"
            | "prg.system.api.pause"
            | "prg.provider.register"
            | "prg.provider.list"
            | "prg.provider.describe"
            | "prg.provider.status"
    )
}

fn is_drive_mutation(uri: &str) -> bool {
    if !uri.starts_with("prg.provider.") {
        return false;
    }
    let Some((base, action)) = uri.rsplit_once('.') else {
        return false;
    };
    let Some((_, group)) = base.rsplit_once('.') else {
        return false;
    };
    matches!(
        (group, action),
        ("directory", "create")
            | ("file", "move" | "copy" | "rename" | "trash" | "star")
            | ("recycle", "restore")
            | ("label", "set")
            | ("offline", "add" | "remove")
            | ("share", "create" | "cancel")
            | ("text", "write" | "update")
    )
}

fn call_ms(config: &Config, uri: &str) -> u64 {
    if uri.starts_with("prg.provider.")
        && uri.rsplit_once('.').is_some_and(|(base, action)| {
            base.ends_with(".text") && matches!(action, "write" | "read" | "update")
        })
    {
        crate::config::TEXT_CALL_MS
    } else {
        config.limits.call_ms
    }
}

pub struct Gateway {
    config: Config,
    state: Mutex<State>,
}

impl Gateway {
    pub fn new(config: Config, requests_per_second: u32) -> io::Result<Arc<Self>> {
        config.validate().map_err(io::Error::other)?;
        if !(1..=19).contains(&requests_per_second) {
            return Err(io::Error::other("API rate must be between 1 and 19"));
        }
        Ok(Arc::new(Self {
            state: Mutex::new(State::new(config.clone(), requests_per_second)),
            config,
        }))
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("router state poisoned")
    }

    /// Dispatch through the same dealer as WebSocket clients, without a second transport.
    pub async fn call(&self, uri: &str, args: Payload) -> Result<Payload, RpcError> {
        let (output, mut messages) = mpsc::channel(2);
        let (close, _closing) = watch::channel(false);
        let session = {
            let mut state = self.state();
            let session = state.allocate();
            state.sessions.insert(session, Session::new(output, close));
            state.call(session, 1, uri, args);
            session
        };
        let _session = InternalSession {
            gateway: self,
            session,
        };
        let deadline = Duration::from_millis(call_ms(&self.config, uri) + 200);
        let reply = time::timeout(deadline, messages.recv())
            .await
            .map_err(|_| RpcError::new(TIMEOUT))?
            .ok_or_else(|| RpcError::new(CLOSED))?;
        match id(&reply, 0) {
            Some(50) => payload(&reply, 3).ok_or_else(|| RpcError::new(INVALID)),
            Some(8) => Err(RpcError::new(string(&reply, 4).unwrap_or(INVALID))),
            _ => Err(RpcError::new(INVALID)),
        }
    }
}

struct InternalSession<'a> {
    gateway: &'a Gateway,
    session: u64,
}

impl Drop for InternalSession<'_> {
    fn drop(&mut self) {
        self.gateway.state().remove(self.session);
    }
}

pub async fn serve(
    listener: TcpListener,
    config: Config,
    shutdown: impl Future<Output = ()>,
) -> io::Result<()> {
    if listener.local_addr()?.ip() != Ipv4Addr::LOCALHOST {
        return Err(io::Error::other("listener must bind 127.0.0.1"));
    }
    serve_browser(listener, Gateway::new(config, 10)?, &[], shutdown).await
}

/// Only the explicitly configured WireGuard peers may enter the private listener.
pub async fn serve_browser(
    listener: TcpListener,
    gateway: Arc<Gateway>,
    peers: &[IpAddr],
    shutdown: impl Future<Output = ()>,
) -> io::Result<()> {
    let address = listener.local_addr()?;
    let private = !address.ip().is_loopback();
    if (private && (!private_address(address) || peers.is_empty()))
        || peers
            .iter()
            .any(|peer| !private_address(SocketAddr::new(*peer, 0)))
    {
        return Err(io::Error::other(
            "PRG listener requires a private IPv4 address and private peers",
        ));
    }
    let slots = Arc::new(Semaphore::new(gateway.config.limits.connections));
    let (stop, _) = watch::channel(false);
    let mut tasks = JoinSet::new();
    let mut expire = time::interval(Duration::from_millis(100));
    tokio::pin!(shutdown);
    let result = loop {
        tokio::select! {
            _ = &mut shutdown => break Ok(()),
            _ = expire.tick() => gateway.state().expire(),
            Some(result) = tasks.join_next(), if !tasks.is_empty() => {
                if result.is_err() { tracing::warn!("gateway connection task stopped unexpectedly"); }
            }
            accepted = listener.accept() => {
                let (stream, peer) = match accepted {
                    Ok(value) => value,
                    Err(error) => break Err(error),
                };
                if private && !peers.contains(&peer.ip()) { continue; }
                let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
                let (gate, stopping) = (gateway.clone(), stop.subscribe());
                tasks.spawn(async move {
                    let _slot = slot;
                    connection(stream, gate, stopping, private).await;
                });
            }
        }
    };
    let _ = stop.send(true);
    drop(listener);
    if time::timeout(Duration::from_secs(2), async {
        while tasks.join_next().await.is_some() {}
    })
    .await
    .is_err()
    {
        tasks.shutdown().await;
    }
    result
}

fn private_address(address: SocketAddr) -> bool {
    matches!(address.ip(), IpAddr::V4(ip) if ip.is_private())
}

fn refuse(status: StatusCode) -> ErrorResponse {
    let mut response = ErrorResponse::new(None);
    *response.status_mut() = status;
    response
}

async fn connection(
    stream: TcpStream,
    gate: Arc<Gateway>,
    mut stopping: watch::Receiver<bool>,
    require_origin: bool,
) {
    let limits = &gate.config.limits;
    let ws_config = WebSocketConfig::default()
        .max_message_size(Some(limits.message_bytes))
        .max_frame_size(Some(limits.message_bytes))
        .write_buffer_size(0)
        .max_write_buffer_size(limits.message_bytes * 2);
    let handshake = async {
        let socket = accept_hdr_async_with_config(
            stream,
            |request: &Request, mut response: Response| {
                if request.uri().path_and_query().map(|path| path.as_str()) != Some("/ws") {
                    return Err(refuse(StatusCode::NOT_FOUND));
                }
                let mut origins = request.headers().get_all(header::ORIGIN).iter();
                if origins.next().map_or(require_origin, |value| {
                    origins.next().is_some() || !value.to_str().is_ok_and(valid_origin)
                }) {
                    return Err(refuse(StatusCode::FORBIDDEN));
                }
                if !request
                    .headers()
                    .get_all(header::SEC_WEBSOCKET_PROTOCOL)
                    .iter()
                    .any(|value| {
                        value.to_str().is_ok_and(|value| {
                            value.split(',').any(|part| part.trim() == SUBPROTOCOL)
                        })
                    })
                {
                    return Err(refuse(StatusCode::BAD_REQUEST));
                }
                response.headers_mut().insert(
                    header::SEC_WEBSOCKET_PROTOCOL,
                    header::HeaderValue::from_static(SUBPROTOCOL),
                );
                Ok(response)
            },
            Some(ws_config),
        )
        .await
        .ok()?;
        join(socket, &gate).await
    };
    let joined = tokio::select! {
        value = time::timeout(Duration::from_millis(limits.handshake_ms), handshake) => value.ok().flatten(),
        _ = stopping.changed() => None,
    };
    let Some((mut socket, session)) = joined else {
        return;
    };
    let (output, mut messages) = mpsc::channel(limits.queue);
    let (close, mut closing) = watch::channel(false);
    gate.state()
        .sessions
        .insert(session, Session::new(output, close));
    let interval = Duration::from_millis(limits.heartbeat_ms);
    let mut tick = time::interval_at(time::Instant::now() + interval, interval);
    let mut last_input = Instant::now();
    let mut expected_pong = None;
    let mut ping_id = 0u64;
    loop {
        let outgoing = tokio::select! {
            biased;
            _ = stopping.changed() => Some(Message::Text(json!([6, {}, "wamp.close.system_shutdown"]).to_string().into())),
            _ = closing.changed() => {
                while let Ok(value) = messages.try_recv() {
                    if value.first().and_then(Value::as_u64) == Some(6) {
                        let _ = time::timeout(interval, send(&mut socket, value)).await;
                        break;
                    }
                }
                break;
            }
            incoming = socket.next() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    let Ok(value) = serde_json::from_str::<Frame>(&text) else { break };
                    last_input = Instant::now();
                    let mut state = gate.state();
                    state.sessions.get_mut(&session).expect("connected session").last_input = last_input;
                    if !state.handle(session, &value) { break; }
                    None
                }
                Some(Ok(Message::Pong(bytes))) => {
                    if expected_pong.as_ref().is_some_and(|value| value == &bytes) {
                        expected_pong = None;
                        last_input = Instant::now();
                        gate.state().sessions.get_mut(&session).expect("connected session").last_input = last_input;
                    }
                    None
                }
                Some(Ok(Message::Ping(_))) => {
                    if !matches!(time::timeout(interval, socket.flush()).await, Ok(Ok(()))) { break; }
                    None
                }
                _ => break,
            },
            next = messages.recv() => match next {
                Some(value) => {
                    let text = serde_json::to_string(&value).expect("JSON serialization");
                    if text.len() > limits.message_bytes { break; }
                    Some(Message::Text(text.into()))
                }
                None => break,
            },
            _ = tick.tick() => {
                if last_input.elapsed() >= interval * 3 || expected_pong.is_some() { break; }
                ping_id = ping_id.wrapping_add(1);
                let bytes = ping_id.to_be_bytes().to_vec().into();
                expected_pong = Some(bytes);
                Some(Message::Ping(expected_pong.clone().expect("ping present")))
            }
        };
        if let Some(message) = outgoing
            && (!matches!(
                time::timeout(interval, socket.send(message)).await,
                Ok(Ok(()))
            ) || *stopping.borrow())
        {
            break;
        }
    }
    gate.state().remove(session);
    let _ = time::timeout(Duration::from_millis(250), socket.close(None)).await;
}

async fn send(socket: &mut WebSocketStream<TcpStream>, value: Frame) -> bool {
    socket
        .send(Message::Text(
            serde_json::to_string(&value)
                .expect("JSON serialization")
                .into(),
        ))
        .await
        .is_ok()
}

async fn read(socket: &mut WebSocketStream<TcpStream>) -> Option<Frame> {
    while let Some(Ok(message)) = socket.next().await {
        match message {
            Message::Text(text) => return serde_json::from_str(&text).ok(),
            Message::Ping(_) => socket.flush().await.ok()?,
            Message::Pong(_) => {}
            _ => return None,
        }
    }
    None
}

async fn join(
    mut socket: WebSocketStream<TcpStream>,
    gate: &Gateway,
) -> Option<(WebSocketStream<TcpStream>, u64)> {
    let hello = read(&mut socket).await?;
    if hello.len() != 3
        || hello.first().and_then(Value::as_u64) != Some(1)
        || hello[2].as_object().is_none()
    {
        return None;
    }
    if string(&hello, 1) != Some(gate.config.realm.as_str()) {
        send(
            &mut socket,
            frame(json!([3, {}, "wamp.error.no_such_realm"])),
        )
        .await;
        return None;
    }
    let session = gate.state().allocate();
    if !send(
        &mut socket,
        frame(json!([2, session, {"roles":{"dealer":{},"broker":{}}}])),
    )
    .await
    {
        return None;
    }
    Some((socket, session))
}
