use crate::protocol::{
    self, AUTH_METHOD, Message as Frame, Payload, RpcError, SUBPROTOCOL, extend_payload, frame, id,
    payload, string,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    net::TcpStream,
    sync::{broadcast, mpsc, oneshot, watch},
    task::JoinSet,
    time,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async_with_config,
    tungstenite::{Message, client::IntoClientRequest, http::header, protocol::WebSocketConfig},
};

const CLOSED: &str = "prg.error.connection_lost";
const UNKNOWN: &str = "prg.error.outcome_unknown";
const LIMIT: &str = "prg.error.resource_limit";
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
type Reply = Result<Frame, RpcError>;
type Handler = Arc<
    dyn Fn(Payload) -> Pin<Box<dyn Future<Output = Result<Payload, RpcError>> + Send>>
        + Send
        + Sync,
>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConnectionStatus {
    Connected,
    Disconnected,
}

pub struct ClientConfig {
    pub endpoint: String,
    pub realm: String,
    pub authid: String,
    pub secret: String,
    pub timeout: Duration,
    pub message_bytes: usize,
    pub queue: usize,
}

impl ClientConfig {
    pub fn local(authid: impl Into<String>, secret: impl Into<String>) -> Self {
        Self {
            endpoint: "ws://127.0.0.1:18765/ws".into(),
            realm: "prg".into(),
            authid: authid.into(),
            secret: secret.into(),
            timeout: Duration::from_secs(15),
            message_bytes: 256 * 1024,
            queue: 64,
        }
    }
}

#[derive(Clone)]
pub struct Client {
    requests: mpsc::Sender<Command>,
    status: watch::Receiver<ConnectionStatus>,
    stop: watch::Sender<bool>,
    next: Arc<AtomicU64>,
    timeout: Duration,
    pub session_id: u64,
}

pub struct Subscription {
    pub id: u64,
    pub events: broadcast::Receiver<Payload>,
}

enum Effect {
    None,
    Register(Handler),
    Unregister(u64),
    Subscribe(broadcast::Sender<Payload>),
    Unsubscribe(u64),
}

struct Request {
    id: u64,
    message: Frame,
    effect: Effect,
    reply: oneshot::Sender<Reply>,
}

enum Command {
    Request(Request),
}

impl Client {
    pub async fn connect(config: ClientConfig) -> Result<Self, RpcError> {
        if !(2..=256).contains(&config.queue)
            || !(1024..=1_048_576).contains(&config.message_bytes)
            || !protocol::valid_uri(&config.realm)
            || !protocol::valid_uri(&config.authid)
            || !valid_endpoint(&config.endpoint)
            || config.timeout.is_zero()
        {
            return Err(RpcError::new("wamp.error.invalid_argument"));
        }
        let (socket, session_id) = time::timeout(config.timeout, authenticate(&config))
            .await
            .map_err(|_| RpcError::new("prg.error.timeout"))??;
        let (requests, input) = mpsc::channel(config.queue);
        let (output, status) = watch::channel(ConnectionStatus::Connected);
        let (stop, stopping) = watch::channel(false);
        tokio::spawn(run(
            socket,
            input,
            output,
            stopping,
            config.queue,
            config.message_bytes,
        ));
        Ok(Self {
            requests,
            status,
            stop,
            next: Arc::new(AtomicU64::new(1)),
            timeout: config.timeout,
            session_id,
        })
    }

    pub fn connection_status(&self) -> watch::Receiver<ConnectionStatus> {
        self.status.clone()
    }

    pub async fn disconnect(&self) -> Result<(), RpcError> {
        let mut status = self.status.clone();
        let _ = self.stop.send(true);
        time::timeout(
            self.timeout,
            status.wait_for(|status| *status == ConnectionStatus::Disconnected),
        )
        .await
        .map_err(|_| RpcError::new("prg.error.timeout"))?
        .map_err(|_| RpcError::new(CLOSED))?;
        Ok(())
    }

    pub async fn call(&self, procedure: &str, args: Payload) -> Result<Payload, RpcError> {
        let answer = self
            .request(frame(json!([48, 0, {}, procedure])), args, Effect::None)
            .await?;
        payload(&answer, 3).ok_or_else(|| RpcError::new("wamp.error.protocol_violation"))
    }

    pub async fn register<F, Fut>(&self, procedure: &str, handler: F) -> Result<u64, RpcError>
    where
        F: Fn(Payload) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Payload, RpcError>> + Send + 'static,
    {
        let answer = self
            .request(
                frame(json!([64, 0, {}, procedure])),
                Default::default(),
                Effect::Register(Arc::new(move |args| Box::pin(handler(args)))),
            )
            .await?;
        resource_id(&answer)
    }

    pub async fn unregister(&self, registration: u64) -> Result<(), RpcError> {
        self.request(
            frame(json!([66, 0, registration])),
            Default::default(),
            Effect::Unregister(registration),
        )
        .await?;
        Ok(())
    }

    pub async fn subscribe(&self, topic: &str) -> Result<Subscription, RpcError> {
        let (sender, events) = broadcast::channel(32);
        let answer = self
            .request(
                frame(json!([32, 0, {}, topic])),
                Default::default(),
                Effect::Subscribe(sender),
            )
            .await?;
        Ok(Subscription {
            id: resource_id(&answer)?,
            events,
        })
    }

    pub async fn unsubscribe(&self, subscription: u64) -> Result<(), RpcError> {
        self.request(
            frame(json!([34, 0, subscription])),
            Default::default(),
            Effect::Unsubscribe(subscription),
        )
        .await?;
        Ok(())
    }

    pub async fn publish(&self, topic: &str, args: Payload) -> Result<u64, RpcError> {
        let answer = self
            .request(
                frame(json!([16, 0, {"acknowledge":true}, topic])),
                args,
                Effect::None,
            )
            .await?;
        resource_id(&answer)
    }

    async fn request(&self, mut message: Frame, args: Payload, effect: Effect) -> Reply {
        let next = self.next.fetch_add(1, Ordering::Relaxed);
        if next > protocol::MAX_ID {
            return Err(RpcError::new(LIMIT));
        }
        message[1] = json!(next);
        extend_payload(&mut message, args);
        let (reply, answer) = oneshot::channel();
        self.requests
            .try_send(Command::Request(Request {
                id: next,
                message,
                effect,
                reply,
            }))
            .map_err(|error| {
                RpcError::new(match error {
                    mpsc::error::TrySendError::Full(_) => LIMIT,
                    mpsc::error::TrySendError::Closed(_) => CLOSED,
                })
            })?;
        time::timeout(self.timeout, answer)
            .await
            .map_err(|_| RpcError::new(UNKNOWN))?
            .map_err(|_| RpcError::new(CLOSED))?
    }
}

fn resource_id(answer: &[Value]) -> Result<u64, RpcError> {
    id(answer, 2).ok_or_else(|| RpcError::new("wamp.error.protocol_violation"))
}

fn valid_endpoint(endpoint: &str) -> bool {
    endpoint
        .strip_prefix("ws://127.0.0.1:")
        .and_then(|end| end.strip_suffix("/ws"))
        .and_then(|port| port.parse::<u16>().ok())
        .is_some_and(|port| port > 0)
}

async fn write(socket: &mut Socket, frame: Frame, limit: usize) -> Result<(), RpcError> {
    let text = serde_json::to_string(&frame).expect("JSON serialization");
    if text.len() > limit {
        return Err(RpcError::new(LIMIT));
    }
    time::timeout(
        Duration::from_secs(3),
        socket.send(Message::Text(text.into())),
    )
    .await
    .map_err(|_| RpcError::new(CLOSED))?
    .map_err(|_| RpcError::new(CLOSED))
}

async fn read(socket: &mut Socket) -> Reply {
    loop {
        match socket.next().await {
            Some(Ok(Message::Text(text))) => {
                return serde_json::from_str::<Frame>(&text)
                    .map_err(|_| RpcError::new("wamp.error.protocol_violation"));
            }
            Some(Ok(Message::Ping(_))) => {
                socket.flush().await.map_err(|_| RpcError::new(CLOSED))?
            }
            Some(Ok(Message::Pong(_))) => {}
            _ => return Err(RpcError::new(CLOSED)),
        }
    }
}

async fn authenticate(config: &ClientConfig) -> Result<(Socket, u64), RpcError> {
    let mut request = config
        .endpoint
        .as_str()
        .into_client_request()
        .map_err(|_| RpcError::new("wamp.error.invalid_argument"))?;
    request.headers_mut().insert(
        header::SEC_WEBSOCKET_PROTOCOL,
        header::HeaderValue::from_static(SUBPROTOCOL),
    );
    let (mut socket, _) = connect_async_with_config(
        request,
        Some(
            WebSocketConfig::default()
                .max_message_size(Some(config.message_bytes))
                .max_frame_size(Some(config.message_bytes))
                .write_buffer_size(0)
                .max_write_buffer_size(config.message_bytes * 2),
        ),
        true,
    )
    .await
    .map_err(|_| RpcError::new(CLOSED))?;
    write(
        &mut socket,
        frame(json!([1,config.realm,{
            "roles": {"caller":{},"callee":{},"publisher":{},"subscriber":{}},
            "authid":config.authid, "authmethods":[AUTH_METHOD]
        }])),
        config.message_bytes,
    )
    .await?;
    let challenge = read(&mut socket).await?;
    let failure = || RpcError::new("wamp.error.authentication_failed");
    if challenge.first().and_then(Value::as_u64) != Some(4)
        || string(&challenge, 1) != Some(AUTH_METHOD)
    {
        return Err(failure());
    }
    let challenge = challenge
        .get(2)
        .and_then(|extra| extra.get("challenge"))
        .and_then(Value::as_str)
        .ok_or_else(failure)?;
    let claims: Value = serde_json::from_str(challenge).map_err(|_| failure())?;
    if claims.get("authid").and_then(Value::as_str) != Some(config.authid.as_str()) {
        return Err(failure());
    }
    write(
        &mut socket,
        frame(json!([5, protocol::sign(&config.secret, challenge), {}])),
        config.message_bytes,
    )
    .await?;
    let welcome = read(&mut socket).await?;
    if welcome.first().and_then(Value::as_u64) != Some(2)
        || welcome
            .get(2)
            .and_then(|details| details.get("authid"))
            .and_then(Value::as_str)
            != Some(config.authid.as_str())
    {
        return Err(failure());
    }
    Ok((socket, id(&welcome, 1).ok_or_else(failure)?))
}

async fn run(
    mut socket: Socket,
    mut input: mpsc::Receiver<Command>,
    status: watch::Sender<ConnectionStatus>,
    mut stopping: watch::Receiver<bool>,
    capacity: usize,
    limit: usize,
) {
    let mut pending = HashMap::<u64, Request>::new();
    let mut handlers = HashMap::<u64, Handler>::new();
    let mut subscriptions = HashMap::<u64, Vec<broadcast::Sender<Payload>>>::new();
    let mut invocations = JoinSet::<(u64, Result<Payload, RpcError>)>::new();
    let mut last_input = time::Instant::now();
    let mut tick = time::interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            _ = stopping.changed() => {
                let _ = write(&mut socket, frame(json!([6,{},"wamp.close.normal"])), limit).await;
                let _ = time::timeout(Duration::from_secs(1), read(&mut socket)).await;
                break;
            }
            incoming = socket.next() => {
                last_input = time::Instant::now();
                let answer = match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(answer) = serde_json::from_str::<Frame>(&text) else { break };
                        answer
                    }
                    Some(Ok(Message::Ping(_))) => {
                        if !matches!(time::timeout(Duration::from_secs(3), socket.flush()).await, Ok(Ok(()))) { break; }
                        continue;
                    }
                    Some(Ok(Message::Pong(_))) => continue,
                    _ => break,
                };
                match answer.first().and_then(Value::as_u64) {
                    Some(6) => {
                        let _ = write(&mut socket, frame(json!([6,{},"wamp.close.goodbye_and_out"])),limit).await;
                        break;
                    }
                    Some(68) => {
                        let Some(invocation) = id(&answer,1) else { break };
                        let Some(handler) = id(&answer,2).and_then(|id| handlers.get(&id)).cloned() else { break };
                        let Some(args) = payload(&answer,4) else { break };
                        if invocations.len() >= capacity {
                            if write(&mut socket, frame(json!([8,68,invocation,{},LIMIT])),limit).await.is_err() { break; }
                        } else {
                            invocations.spawn(async move { (invocation, handler(args).await) });
                        }
                    }
                    Some(36) => {
                        if let (Some(subscribers), Some(args)) = (id(&answer,1).and_then(|id| subscriptions.get_mut(&id)),payload(&answer,4)) {
                            subscribers.retain(|subscriber| subscriber.send(args.clone()).is_ok());
                        }
                    }
                    Some(kind @ (8|17|33|35|50|65|67)) => {
                        let offset = if kind == 8 {2} else {1};
                        let Some(id) = id(&answer,offset) else { break };
                        if let Some(request) = pending.remove(&id) {
                            let original = request.message[0].as_u64().expect("request code");
                            let result = if kind == 8 {
                                if answer.get(1).and_then(Value::as_u64) != Some(original) { break; }
                                Err(RpcError::new(string(&answer,4).unwrap_or("wamp.error.protocol_violation")))
                            } else {
                                let expected = if original == 48 {50} else {original + 1};
                                if kind != expected { break; }
                                match request.effect {
                                    Effect::Register(handler) => { if let Ok(id) = resource_id(&answer) { handlers.insert(id, handler); } }
                                    Effect::Unregister(id) => { handlers.remove(&id); }
                                    Effect::Subscribe(sender) => {
                                        if let Ok(id) = resource_id(&answer) {
                                            let subscribers = subscriptions.entry(id).or_default();
                                            subscribers.retain(|s| s.receiver_count() > 0);
                                            if subscribers.len() >= capacity {
                                                let _ = request.reply.send(Err(RpcError::new(LIMIT)));
                                                continue;
                                            }
                                            subscribers.push(sender);
                                        }
                                    }
                                    Effect::Unsubscribe(id) => { subscriptions.remove(&id); }
                                    Effect::None => {}
                                }
                                Ok(answer)
                            };
                            let _ = request.reply.send(result);
                        }
                    }
                    _ => break,
                }
            }
            command = input.recv() => {
                let Some(Command::Request(request)) = command else { break };
                if request.reply.is_closed() { continue; }
                if pending.len() >= capacity {
                    let _ = request.reply.send(Err(RpcError::new(LIMIT)));
                    continue;
                }
                if let Err(error) = write(&mut socket, request.message.clone(),limit).await {
                    let exhausted = error.uri == LIMIT;
                    let _ = request.reply.send(Err(if exhausted { error } else { RpcError::new(UNKNOWN) }));
                    if !exhausted { break; }
                    continue;
                }
                pending.insert(request.id, request);
            }
            Some(result) = invocations.join_next(), if !invocations.is_empty() => {
                let Ok((invocation,result)) = result else { break };
                let answer = match result {
                    Ok(args) => {
                        let mut answer = frame(json!([70,invocation,{}]));
                        extend_payload(&mut answer,args);
                        answer
                    }
                    Err(error) => frame(json!([8,68,invocation,{},error.uri])),
                };
                if let Err(error) = write(&mut socket, answer,limit).await
                    && (error.uri != LIMIT || write(&mut socket,frame(json!([8,68,invocation,{},LIMIT])),limit).await.is_err()) {
                    break;
                }
            }
            _ = tick.tick() => {
                pending.retain(|_, request| !request.reply.is_closed());
                if last_input.elapsed() >= Duration::from_secs(35) { break; }
            }
        }
    }
    let _ = status.send(ConnectionStatus::Disconnected);
    for request in pending.into_values() {
        let _ = request.reply.send(Err(RpcError::new(UNKNOWN)));
    }
}
