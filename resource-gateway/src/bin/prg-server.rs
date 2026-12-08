use clap::Parser;
use prg::{
    config::{Config, config_path},
    router,
};
use std::{io, path::PathBuf};
use tokio::net::TcpListener;

#[derive(Parser)]
struct Options {
    #[arg(long, env = "PRG_CONFIG")]
    config: Option<PathBuf>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .init();
    let path = Options::parse()
        .config
        .or_else(config_path)
        .ok_or_else(|| io::Error::other("configuration path unavailable"))?;
    let config: Config = toml::from_str(&std::fs::read_to_string(path)?).map_err(|error| {
        io::Error::other(format!(
            "invalid gateway TOML at byte range {:?}",
            error.span()
        ))
    })?;
    let listener = TcpListener::bind(config.bind).await?;
    tracing::info!(address = %listener.local_addr()?, realm = %config.realm, "gateway listening");
    router::serve(listener, config, async {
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
    })
    .await?;
    Ok(())
}
