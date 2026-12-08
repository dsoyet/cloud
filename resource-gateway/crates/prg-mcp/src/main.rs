mod oauth;

use axum::{Json, Router, middleware, routing::get};
use oauth::{CLIENT, ISSUER, METADATA_PATH, OAuth, RESOURCE, SCOPE};
use prg::{config::Config, router};
use prg_mcp::{Gateway, PrgMcp};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use serde_json::json;
use std::{
    env,
    net::{IpAddr, SocketAddr},
    sync::Arc,
};
use tokio::{net::TcpListener, sync::watch};
use tower_http::limit::RequestBodyLimitLayer;
use tracing_subscriber::{Layer, filter::Targets, prelude::*};

// JSON can use six bytes per UTF-8 byte for escaped control characters.
const MCP_BODY_BYTES: usize = 6 * 1024 * 1024 + 4096;

fn setting(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.into())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::fmt::layer()
                .with_ansi(false)
                .with_writer(std::io::stderr)
                .with_filter(
                    Targets::new()
                        .with_default(tracing::Level::INFO)
                        .with_target("rmcp", tracing::Level::WARN),
                ),
        )
        .init();
    let prg_bind: SocketAddr = setting("CLOUD_PRG_BIND", "127.0.0.1:18765").parse()?;
    let http_bind: SocketAddr = setting("CLOUD_HTTP_BIND", "127.0.0.1:18868").parse()?;
    if http_bind.ip() != std::net::Ipv4Addr::LOCALHOST {
        return Err("MCP HTTP must bind IPv4 loopback behind Caddy".into());
    }
    let peers: Vec<IpAddr> = setting("CLOUD_PRG_PEERS", "")
        .split(',')
        .filter(|peer| !peer.is_empty())
        .map(|peer| peer.trim().parse())
        .collect::<Result<_, _>>()?;
    let rate = setting("CLOUD_API_RPS", "10").parse()?;
    let router = router::Gateway::new(Config::default(), rate)?;
    let http = TcpListener::bind(http_bind).await?;
    let prg = TcpListener::bind(prg_bind).await?;
    let oauth = OAuth::new(setting(
        "CLOUD_JWKS_URL",
        "http://127.0.0.1:9091/auth/jwks.json",
    ))?;
    let gateway = Gateway::new(router.clone());
    let mut config = StreamableHttpServerConfig::default();
    config.legacy_session_mode = false;
    config.json_response = true;
    config.max_request_body_bytes = MCP_BODY_BYTES;
    let handler: StreamableHttpService<PrgMcp, LocalSessionManager> = StreamableHttpService::new(
        move || Ok(PrgMcp::new(gateway.clone())),
        Arc::new(LocalSessionManager::default()),
        config,
    );
    let mcp = Router::new()
        .route_service("/mcp", handler)
        .layer(RequestBodyLimitLayer::new(MCP_BODY_BYTES))
        .layer(middleware::from_fn_with_state(oauth, oauth::authorize));
    let web = Router::new()
        .route("/healthz", get(|| async { Json(json!({"ok":true})) }))
        .route(
            METADATA_PATH,
            get(|| async {
                Json(json!({
                    "resource": RESOURCE,
                    "authorization_servers": [ISSUER],
                    "scopes_supported": [SCOPE, "offline_access"],
                    "bearer_methods_supported": ["header"],
                }))
            }),
        )
        .merge(mcp);
    tracing::info!(http = %http.local_addr()?, prg = %prg.local_addr()?, rate, oauth_client = CLIENT, "cloud-server ready");
    let (stop, mut browser_stop) = watch::channel(false);
    let mut http_stop = stop.subscribe();
    tokio::spawn(async move {
        shutdown().await;
        let _ = stop.send(true);
    });
    tokio::try_join!(
        async {
            axum::serve(http, web)
                .with_graceful_shutdown(async move {
                    let _ = http_stop.wait_for(|stop| *stop).await;
                })
                .await
        },
        router::serve_browser(prg, router, &peers, async move {
            let _ = browser_stop.wait_for(|stop| *stop).await;
        }),
    )?;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = terminate.recv() => {},
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
