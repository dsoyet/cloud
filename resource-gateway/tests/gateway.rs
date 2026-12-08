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

const MOCK_SECRET: &str = "fixture-mock-one-abcdefghijklmnopqrstuvwxyz";
const READ_SECRET: &str = "fixture-reader-two-abcdefghijklmnopqrstuvwxyz";
const HIDDEN_SECRET: &str = "fixture-hidden-three-abcdefghijklmnopqrstuvwxyz";
const MOCK: &str = "prg.provider.mock.local.echo";

fn fixture() -> Config {
    toml::from_str(
        r#"
bind = "127.0.0.1:0"
[limits]
concurrent_calls = 2
message_bytes = 4096
call_ms = 1000
handshake_ms = 500
heartbeat_ms = 500

[clients.mock]
connect = true
native = true
secret_env = "PRG_TEST_MOCK"
provider_id = "mock.local"
call = ["prg.system.ping", "prg.provider.register"]
register = ["prg.provider.mock.local.*"]
publish = ["prg.event.provider.mock.local.*"]

[clients.reader]
connect = true
native = true
secret_env = "PRG_TEST_READER"
see = ["mock.local"]
call = ["prg.system.*", "prg.provider.*"]
subscribe = ["prg.event.provider.*"]

[clients.hidden]
connect = true
native = true
secret_env = "PRG_TEST_HIDDEN"
call = ["prg.provider.list", "prg.provider.register", "prg.provider.describe"]
subscribe = ["prg.event.provider.online"]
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

async fn peer(address: &str, authid: &str, secret: &str) -> Client {
    let mut config = ClientConfig::local(authid, secret);
    config.endpoint = address.into();
    config.timeout = Duration::from_secs(3);
    Client::connect(config).await.unwrap()
}

#[test]
fn gateway_round_trip() {
    // These environment variables are written once before this integration test starts async work.
    unsafe {
        std::env::set_var("PRG_TEST_MOCK", MOCK_SECRET);
        std::env::set_var("PRG_TEST_READER", READ_SECRET);
        std::env::set_var("PRG_TEST_HIDDEN", HIDDEN_SECRET);
    }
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

    let mut wrong = ClientConfig::local("reader", MOCK_SECRET);
    wrong.endpoint = address.clone();
    let Err(error) = Client::connect(wrong).await else {
        panic!("bad credentials accepted")
    };
    assert_eq!(error.uri, "wamp.error.authentication_failed");
    let reader = peer(&address, "reader", READ_SECRET).await;
    let provider = peer(&address, "mock", MOCK_SECRET).await;
    let hidden = peer(&address, "hidden", HIDDEN_SECRET).await;
    let mut online = reader.subscribe("prg.event.provider.online").await.unwrap();
    let mut offline = reader
        .subscribe("prg.event.provider.offline")
        .await
        .unwrap();
    let mut updated = reader
        .subscribe("prg.event.provider.updated")
        .await
        .unwrap();
    let mut invisible = hidden.subscribe("prg.event.provider.online").await.unwrap();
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
        reader
            .register(MOCK, |args| async { Ok(args) })
            .await
            .unwrap_err()
            .uri,
        "wamp.error.not_authorized"
    );
    assert_eq!(
        hidden
            .call("prg.provider.register", metadata())
            .await
            .unwrap_err()
            .uri,
        "wamp.error.not_authorized"
    );
    assert_eq!(
        hidden.call(MOCK, Default::default()).await.unwrap_err().uri,
        "wamp.error.not_authorized"
    );
    assert_eq!(
        provider
            .register("prg.provider.other.echo", |args| async { Ok(args) })
            .await
            .unwrap_err()
            .uri,
        "wamp.error.not_authorized"
    );
    assert_eq!(
        provider
            .publish("prg.event.provider.online", Default::default())
            .await
            .unwrap_err()
            .uri,
        "wamp.error.not_authorized"
    );
    assert_eq!(
        provider
            .register("prg.provider.mock.local.Bad", |args| async { Ok(args) })
            .await
            .unwrap_err()
            .uri,
        "wamp.error.invalid_uri"
    );
    let mut wrong_provider = metadata();
    wrong_provider
        .1
        .insert("provider_id".into(), json!("other.local"));
    assert_eq!(
        provider
            .call("prg.provider.register", wrong_provider)
            .await
            .unwrap_err()
            .uri,
        "wamp.error.not_authorized"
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
    assert!(
        timeout(Duration::from_millis(100), invisible.events.recv())
            .await
            .is_err()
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
        hidden
            .call("prg.provider.list", Default::default())
            .await
            .unwrap()
            .0[0]["providers"],
        json!([])
    );
    assert_eq!(
        hidden
            .call(
                "prg.provider.describe",
                kwargs(json!({"provider_id":"mock.local"}))
            )
            .await
            .unwrap_err()
            .uri,
        "wamp.error.not_authorized"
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

    let again = peer(&address, "mock", MOCK_SECRET).await;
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
    let fresh = peer(&address, "reader", READ_SECRET).await;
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
