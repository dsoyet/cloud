use futures_util::{SinkExt, StreamExt};
use prg::{
    client::{Client, ClientConfig, ConnectionStatus},
    config::Config,
    protocol::{Kwargs, Payload, VERSION},
    router,
};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{
    net::TcpListener,
    sync::{Notify, oneshot},
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Message, client::IntoClientRequest},
};

const MOCK: &str = "prg.provider.mock.local.echo";

fn fixture() -> Config {
    toml::from_str(
        r#"
[limits]
concurrent_calls = 2
message_bytes = 4096
call_ms = 1000
handshake_ms = 500
heartbeat_ms = 500

"#,
    )
    .unwrap()
}

fn payload(value: Value) -> Payload {
    (vec![value], Kwargs::new())
}

fn kwargs(value: Value) -> Payload {
    (vec![], value.as_object().unwrap().clone())
}

fn metadata() -> Payload {
    kwargs(json!({
        "provider_id":"mock.local", "instance_id":"first", "provider_type":"mock",
        "display_name":"Fixture", "host_id":"local", "version":"1", "protocol_version":VERSION,
        "capabilities":["echo"]
    }))
}

async fn launch(
    listener: TcpListener,
) -> (String, oneshot::Sender<()>, tokio::task::JoinHandle<()>) {
    let address = format!("ws://{}/ws", listener.local_addr().unwrap());
    let (stop, stopped) = oneshot::channel();
    let task = tokio::spawn(async move {
        router::serve(listener, fixture(), async {
            let _ = stopped.await;
        })
        .await
        .unwrap();
    });
    (address, stop, task)
}

async fn peer(address: &str) -> Client {
    let config = ClientConfig {
        endpoint: address.into(),
        timeout: Duration::from_secs(3),
        ..Default::default()
    };
    Client::connect(config).await.unwrap()
}

#[test]
fn gateway_round_trip() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            timeout(Duration::from_secs(20), scenario()).await.unwrap();
        });
}

async fn scenario() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let bind = listener.local_addr().unwrap();
    let (address, stop, server) = launch(listener).await;
    let mut invalid = address.as_str().into_client_request().unwrap();
    invalid
        .headers_mut()
        .insert("Origin", "https://example.test".parse().unwrap());
    invalid
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", "wamp.2.json".parse().unwrap());
    assert!(
        matches!(connect_async(invalid).await, Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status() == 403)
    );

    let mut extension = address.as_str().into_client_request().unwrap();
    extension.headers_mut().insert(
        "Origin",
        "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
            .parse()
            .unwrap(),
    );
    extension
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", "wamp.2.json".parse().unwrap());
    let (mut socket, _) = connect_async(extension).await.unwrap();
    socket
        .send(Message::Text(r#"[1,"prg",{"roles":{"caller":{}}}]"#.into()))
        .await
        .unwrap();
    let welcome: Value =
        serde_json::from_str(socket.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(welcome[0], 2);
    assert!(welcome[1].as_u64().is_some_and(|session| session > 0));
    socket.close(None).await.unwrap();

    let reader = peer(&address).await;
    let provider = peer(&address).await;
    let observer = peer(&address).await;
    let mut online = reader.subscribe("prg.event.provider.online").await.unwrap();
    let mut offline = reader
        .subscribe("prg.event.provider.offline")
        .await
        .unwrap();
    let mut updated = reader
        .subscribe("prg.event.provider.updated")
        .await
        .unwrap();
    let mut observed = observer
        .subscribe("prg.event.provider.online")
        .await
        .unwrap();
    let mut business = reader
        .subscribe("prg.event.provider.mock.local.changed")
        .await
        .unwrap();

    assert_eq!(
        reader
            .call("prg.system.ping", Default::default())
            .await
            .unwrap(),
        payload(json!({"ok":true}))
    );
    assert_eq!(
        reader
            .call("prg.system.ping", payload(json!(1)))
            .await
            .unwrap_err()
            .uri,
        "wamp.error.invalid_argument"
    );
    assert_eq!(
        reader.call(MOCK, Default::default()).await.unwrap_err().uri,
        "prg.error.provider_offline"
    );
    assert_eq!(
        provider
            .register("prg.system.ping", |args| async { Ok(args) })
            .await
            .unwrap_err()
            .uri,
        "wamp.error.procedure_already_exists"
    );
    assert_eq!(
        provider
            .publish("prg.event.provider.online", Default::default())
            .await
            .unwrap_err()
            .uri,
        "wamp.error.invalid_uri"
    );
    assert_eq!(
        provider
            .register("prg.provider.mock.local.Bad", |args| async { Ok(args) })
            .await
            .unwrap_err()
            .uri,
        "wamp.error.invalid_uri"
    );
    let registration = provider
        .register(MOCK, |args| async { Ok(args) })
        .await
        .unwrap();
    provider
        .call("prg.provider.register", metadata())
        .await
        .unwrap();
    assert_eq!(
        online.events.recv().await.unwrap().0[0]["provider_id"],
        "mock.local"
    );
    assert_eq!(
        observed.events.recv().await.unwrap().0[0]["provider_id"],
        "mock.local"
    );
    assert_eq!(
        observer
            .call("prg.provider.register", metadata())
            .await
            .unwrap_err()
            .uri,
        "prg.error.provider_already_online"
    );
    provider
        .call("prg.provider.register", metadata())
        .await
        .unwrap();
    assert_eq!(
        updated.events.recv().await.unwrap().0[0]["provider_id"],
        "mock.local"
    );
    assert_eq!(
        reader
            .call(
                "prg.provider.describe",
                kwargs(json!({"provider_id":"mock.local"}))
            )
            .await
            .unwrap()
            .0[0]["provider_id"],
        "mock.local"
    );
    assert_eq!(
        observer
            .call("prg.provider.list", Default::default())
            .await
            .unwrap()
            .0[0]["providers"][0]["provider_id"],
        "mock.local"
    );

    let (a, b) = tokio::join!(
        reader.call(MOCK, payload(json!("first"))),
        reader.call(MOCK, payload(json!("second")))
    );
    assert_eq!(a.unwrap(), payload(json!("first")));
    assert_eq!(b.unwrap(), payload(json!("second")));
    provider
        .publish("prg.event.provider.mock.local.changed", payload(json!(1)))
        .await
        .unwrap();
    assert_eq!(business.events.recv().await.unwrap(), payload(json!(1)));
    reader.unsubscribe(business.id).await.unwrap();
    assert!(business.events.recv().await.is_err());
    provider.unregister(registration).await.unwrap();
    assert_eq!(
        reader.call(MOCK, Default::default()).await.unwrap_err().uri,
        "wamp.error.no_such_procedure"
    );

    let started = std::sync::Arc::new(Notify::new());
    let notice = started.clone();
    provider
        .register(MOCK, move |_| {
            let notice = notice.clone();
            async move {
                notice.notify_one();
                sleep(Duration::from_secs(2)).await;
                Ok(Default::default())
            }
        })
        .await
        .unwrap();
    let one = tokio::spawn({
        let reader = reader.clone();
        async move { reader.call(MOCK, Default::default()).await }
    });
    started.notified().await;
    let two = tokio::spawn({
        let reader = reader.clone();
        async move { reader.call(MOCK, Default::default()).await }
    });
    started.notified().await;
    assert_eq!(
        reader.call(MOCK, Default::default()).await.unwrap_err().uri,
        "prg.error.resource_limit"
    );
    assert_eq!(one.await.unwrap().unwrap_err().uri, "prg.error.timeout");
    assert_eq!(two.await.unwrap().unwrap_err().uri, "prg.error.timeout");
    let interrupted = tokio::spawn({
        let reader = reader.clone();
        async move { reader.call(MOCK, Default::default()).await }
    });
    started.notified().await;
    provider.disconnect().await.unwrap();
    assert_eq!(
        interrupted.await.unwrap().unwrap_err().uri,
        "prg.error.outcome_unknown"
    );
    assert_eq!(
        offline.events.recv().await.unwrap().0[0]["provider_id"],
        "mock.local"
    );

    let mut raw = address.as_str().into_client_request().unwrap();
    raw.headers_mut()
        .insert("Sec-WebSocket-Protocol", "wamp.2.json".parse().unwrap());
    let (mut socket, _) = connect_async(raw).await.unwrap();
    socket
        .send(Message::Text("x".repeat(4097).into()))
        .await
        .unwrap();
    assert!(matches!(
        socket.next().await,
        Some(Ok(Message::Close(_))) | Some(Err(_)) | None
    ));

    let again = peer(&address).await;
    again
        .register(MOCK, |args| async { Ok(args) })
        .await
        .unwrap();
    again
        .call("prg.provider.register", metadata())
        .await
        .unwrap();
    assert_eq!(
        online.events.recv().await.unwrap().0[0]["provider_id"],
        "mock.local"
    );
    assert_eq!(
        reader.call(MOCK, payload(json!(7))).await.unwrap(),
        payload(json!(7))
    );
    let mut status = reader.connection_status();
    stop.send(()).unwrap();
    server.await.unwrap();
    status
        .wait_for(|status| *status == ConnectionStatus::Disconnected)
        .await
        .unwrap();
    let (address, stop, server) = launch(TcpListener::bind(bind).await.unwrap()).await;
    let fresh = peer(&address).await;
    assert_eq!(
        fresh
            .call("prg.provider.list", Default::default())
            .await
            .unwrap()
            .0[0]["providers"],
        json!([])
    );
    stop.send(()).unwrap();
    server.await.unwrap();
}
