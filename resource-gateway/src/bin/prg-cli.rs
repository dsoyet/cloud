use clap::{Parser, Subcommand};
use prg::{
    client::{Client, ClientConfig},
    protocol::Kwargs,
};
use serde_json::{Value, json};
use std::{env, time::Duration};

#[derive(Parser)]
struct Options {
    #[arg(long, env = "PRG_ENDPOINT", default_value = "ws://127.0.0.1:18765/ws")]
    endpoint: String,
    #[arg(long, env = "PRG_REALM", default_value = "prg")]
    realm: String,
    #[arg(long, env = "PRG_AUTH_ID")]
    auth_id: String,
    #[arg(long, default_value_t = 15_000)]
    timeout_ms: u64,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Ping,
    Info,
    Provider {
        #[command(subcommand)]
        command: ProviderCommand,
    },
    Call {
        procedure: String,
        #[arg(long, default_value = "{}")]
        kwargs: String,
    },
    Subscribe {
        topic: String,
    },
}

#[derive(Subcommand)]
enum ProviderCommand {
    List,
    Describe { provider_id: String },
    Status { provider_id: String },
}

#[tokio::main]
async fn main() {
    if let Err(error) = run(Options::parse()).await {
        eprintln!("{}", json!({"error": error.to_string()}));
        std::process::exit(1);
    }
}

async fn run(opts: Options) -> Result<(), Box<dyn std::error::Error>> {
    let secret = env::var("PRG_SECRET").map_err(|_| "PRG_SECRET is required")?;
    let mut config = ClientConfig::local(opts.auth_id, secret);
    config.endpoint = opts.endpoint;
    config.realm = opts.realm;
    config.timeout = Duration::from_millis(opts.timeout_ms);
    let client = Client::connect(config).await?;
    let (procedure, kwargs) = match opts.command {
        Command::Ping => ("prg.system.ping".into(), Kwargs::new()),
        Command::Info => ("prg.system.info".into(), Kwargs::new()),
        Command::Provider {
            command: ProviderCommand::List,
        } => ("prg.provider.list".into(), Kwargs::new()),
        Command::Provider {
            command: ProviderCommand::Describe { provider_id },
        } => (
            "prg.provider.describe".into(),
            Kwargs::from_iter([("provider_id".into(), provider_id.into())]),
        ),
        Command::Provider {
            command: ProviderCommand::Status { provider_id },
        } => (
            "prg.provider.status".into(),
            Kwargs::from_iter([("provider_id".into(), provider_id.into())]),
        ),
        Command::Call { procedure, kwargs } => (
            procedure,
            serde_json::from_str::<Kwargs>(&kwargs).map_err(|_| "kwargs must be a JSON object")?,
        ),
        Command::Subscribe { topic } => {
            let mut sub = client.subscribe(&topic).await?;
            loop {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => break,
                    event = sub.events.recv() => {
                        let (args, kwargs) = event?;
                        println!("{}", json!({"args":args,"kwargs":kwargs}));
                    }
                }
            }
            client.disconnect().await?;
            return Ok(());
        }
    };
    let (args, kwargs) = client.call(&procedure, (Vec::new(), kwargs)).await?;
    let result = match &args[..] {
        [single] if kwargs.is_empty() => single.clone(),
        [] if kwargs.is_empty() => Value::Null,
        _ => json!({"args":args,"kwargs":kwargs}),
    };
    println!("{result}");
    client.disconnect().await?;
    Ok(())
}
