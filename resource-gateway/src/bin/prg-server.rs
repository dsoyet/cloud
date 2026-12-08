use clap::Parser;
use prg::{
    config::{BIND, Config, config_path},
    router,
};
use std::{io, path::PathBuf};
use tokio::net::TcpListener;

#[derive(Parser)]
struct Options {
    #[arg(long, env = "PRG_CONFIG")]
    config: Option<PathBuf>,
    #[arg(long, default_value = "info")]
    log_level: tracing::level_filters::LevelFilter,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = Options::parse();
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_max_level(options.log_level)
        .init();
    let explicit = options.config;
    let path = explicit.clone().or_else(config_path);
    let config: Config = match path {
        Some(path) => match std::fs::read_to_string(&path) {
            Ok(source) => toml::from_str(&source).map_err(|error| {
                io::Error::other(format!(
                    "invalid gateway TOML at {} with byte range {:?}",
                    path.display(),
                    error.span()
                ))
            })?,
            Err(error) if error.kind() == io::ErrorKind::NotFound && explicit.is_none() => {
                Config::default()
            }
            Err(error) => {
                return Err(
                    io::Error::other(format!("cannot read {}: {error}", path.display())).into(),
                );
            }
        },
        None => Config::default(),
    };
    config.validate().map_err(io::Error::other)?;
    let listener = TcpListener::bind(BIND).await?;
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
