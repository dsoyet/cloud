use prg_mcp::{Gateway, PrgMcp};
use rmcp::{ServiceExt, transport::stdio_pipes};
use std::{process::ExitCode, time::Duration};

fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .init();
    let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    else {
        tracing::warn!("MCP runtime initialization failed");
        return ExitCode::FAILURE;
    };
    let status = runtime.block_on(run());
    // On Windows the SDK may have a blocking stdin read when Ctrl+C arrives.
    runtime.shutdown_timeout(Duration::from_secs(1));
    status
}

async fn run() -> ExitCode {
    let gateway = Gateway::from_env();
    let server = PrgMcp::new(gateway.clone());
    let service = match server.serve(stdio_pipes()).await {
        Ok(service) => service,
        Err(_) => {
            tracing::warn!("MCP initialization failed");
            return ExitCode::FAILURE;
        }
    };
    let outcome = tokio::select! {
        result = service.waiting() => {
            if result.is_err() {
                tracing::warn!("MCP stdio transport ended with an error");
            }
            result.is_ok()
        }
        _ = tokio::signal::ctrl_c() => true,
    };
    gateway.disconnect().await;
    if outcome {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
