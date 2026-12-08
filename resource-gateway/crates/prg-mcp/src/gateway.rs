use prg::{
    client::{Client, ClientConfig, ConnectionStatus},
    protocol::{Kwargs, RpcError},
};
use rmcp::ErrorData;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{env, sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, Semaphore},
    time::{self, Instant},
};

#[derive(Clone, Copy)]
pub struct Failure {
    pub code: &'static str,
    pub message: &'static str,
}

impl Failure {
    fn from_rpc(error: RpcError) -> Self {
        match error.uri.as_str() {
            "wamp.error.authentication_failed" => Self {
                code: "authentication_failed",
                message: "PRG rejected the MCP Consumer identity or credential.",
            },
            "wamp.error.not_authorized" => Self {
                code: "permission_denied",
                message: "This MCP Consumer is not permitted to access that method or Provider.",
            },
            "prg.error.provider_offline" | "prg.error.outcome_unknown" => Self {
                code: "provider_unavailable",
                message: "The Provider did not respond. Start its app and enable PRG. For Cloud115, start the 115 browser.",
            },
            "wamp.error.no_such_procedure" => Self {
                code: "unsupported",
                message: "The Provider does not support this operation.",
            },
            "wamp.error.invalid_argument" | "wamp.error.invalid_uri" => Self {
                code: "invalid_argument",
                message: "The Provider rejected the parameters.",
            },
            "prg.error.timeout" => DEADLINE,
            "prg.error.resource_limit" | "prg.error.rate_limited" => BUSY,
            "prg.error.provider_operation_failed" => Self {
                code: "provider_error",
                message: "The Provider could not read the resource. Check its login state and upstream connection.",
            },
            "prg.error.connection_lost" => OFFLINE,
            _ => Self {
                code: "provider_error",
                message: "The RPC failed.",
            },
        }
    }

    pub fn data(self) -> Value {
        json!({"code": self.code, "message": self.message})
    }
}

impl From<Failure> for ErrorData {
    fn from(value: Failure) -> Self {
        ErrorData::new(
            if value.code == "invalid_argument" {
                rmcp::model::ErrorCode::INVALID_PARAMS
            } else {
                rmcp::model::ErrorCode(-32000)
            },
            value.message,
            Some(value.data()),
        )
    }
}

pub const OFFLINE: Failure = Failure {
    code: "gateway_unavailable",
    message: "PRG Gateway is unavailable. Start the Gateway and retry.",
};
pub const DEADLINE: Failure = Failure {
    code: "timeout",
    message: "The PRG request timed out. Retry explicitly or use a smaller page.",
};
pub const BUSY: Failure = Failure {
    code: "resource_limit",
    message: "PRG is busy or rate limited. Retry later.",
};
pub const BAD_RESPONSE: Failure = Failure {
    code: "invalid_response",
    message: "PRG returned an invalid response.",
};
pub const TOO_LARGE: Failure = Failure {
    code: "response_too_large",
    message: "The result exceeds the response budget. Request a smaller page.",
};

pub fn invalid(message: &'static str) -> Failure {
    Failure {
        code: "invalid_argument",
        message,
    }
}

struct Connection {
    client: Option<Client>,
    retry: Option<(Instant, Failure)>,
}

#[derive(Clone)]
pub struct Gateway {
    config: Arc<Option<ClientConfig>>,
    connection: Arc<Mutex<Connection>>,
    slots: Arc<Semaphore>,
    pub timeout: Duration,
    pub max_items: usize,
    pub max_bytes: usize,
}

fn setting(name: &str, default: usize, min: usize, max: usize) -> usize {
    env::var(name)
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|value| (min..=max).contains(value))
        .unwrap_or(default)
}

impl Gateway {
    pub fn from_env() -> Self {
        let config = env::var("PRG_MCP_SECRET")
            .ok()
            .filter(|secret| {
                (32..=256).contains(&secret.len())
                    && secret.bytes().all(|byte| byte.is_ascii_graphic())
            })
            .map(|secret| {
                let mut config = ClientConfig::local(
                    env::var("PRG_MCP_AUTH_ID").unwrap_or_else(|_| "mcp.chatgpt".into()),
                    secret,
                );
                config.endpoint = env::var("PRG_ENDPOINT").unwrap_or(config.endpoint);
                config.realm = env::var("PRG_REALM").unwrap_or(config.realm);
                config.timeout = Duration::from_secs(35);
                config
            });
        Self {
            config: Arc::new(config),
            connection: Arc::new(Mutex::new(Connection {
                client: None,
                retry: None,
            })),
            slots: Arc::new(Semaphore::new(setting("PRG_MCP_CONCURRENCY", 8, 1, 16))),
            timeout: Duration::from_millis(
                setting("PRG_MCP_TIMEOUT_MS", 20_000, 500, 30_000) as u64
            ),
            max_items: setting("PRG_MCP_MAX_ITEMS", 500, 1, 500),
            max_bytes: setting("PRG_MCP_MAX_RESPONSE_BYTES", 64 * 1024, 1024, 128 * 1024),
        }
    }

    pub async fn disconnect(&self) {
        let client = self.connection.lock().await.client.take();
        if let Some(client) = client {
            let _ = time::timeout(Duration::from_secs(2), client.disconnect()).await;
        }
    }

    pub fn connected(&self) -> bool {
        self.connection.try_lock().is_ok_and(|state| {
            state.client.as_ref().is_some_and(|client| {
                *client.connection_status().borrow() == ConnectionStatus::Connected
            })
        })
    }

    async fn connect(&self) -> Result<Client, Failure> {
        let spec = self.config.as_ref().as_ref().ok_or(Failure {
            code: "configuration_missing",
            message: "Configure PRG_MCP_SECRET for a dedicated Consumer.",
        })?;
        let mut state = self.connection.lock().await;
        if let Some(client) = &state.client
            && *client.connection_status().borrow() == ConnectionStatus::Connected
        {
            return Ok(client.clone());
        }
        state.client = None;
        if let Some((until, failure)) = state.retry
            && Instant::now() < until
        {
            return Err(failure);
        }

        let config = ClientConfig {
            endpoint: spec.endpoint.clone(),
            realm: spec.realm.clone(),
            authid: spec.authid.clone(),
            secret: spec.secret.clone(),
            timeout: spec.timeout,
            message_bytes: spec.message_bytes,
            queue: spec.queue,
        };
        match time::timeout(Duration::from_secs(2), Client::connect(config)).await {
            Ok(Ok(client)) => {
                state.client = Some(client.clone());
                state.retry = None;
                Ok(client)
            }
            outcome => {
                let error = match outcome {
                    Ok(Err(error)) => Failure::from_rpc(error),
                    Err(_) => OFFLINE,
                    Ok(Ok(_)) => unreachable!(),
                };
                state.retry = Some((Instant::now() + Duration::from_millis(500), error));
                Err(error)
            }
        }
    }

    pub async fn call<T: DeserializeOwned>(
        &self,
        procedure: &str,
        kwargs: Kwargs,
    ) -> Result<T, Failure> {
        let _slot = self.slots.try_acquire().map_err(|_| BUSY)?;
        let client = self.connect().await?;
        let result = client.call(procedure, (Vec::new(), kwargs)).await;
        let (args, kwargs) = match result {
            Ok(result) => result,
            Err(error) => {
                if matches!(
                    error.uri.as_str(),
                    "prg.error.connection_lost" | "prg.error.outcome_unknown"
                ) && *client.connection_status().borrow() == ConnectionStatus::Disconnected
                {
                    return Err(OFFLINE);
                }
                return Err(Failure::from_rpc(error));
            }
        };
        if args.len() != 1 || !kwargs.is_empty() {
            return Err(BAD_RESPONSE);
        }
        serde_json::from_value(args.into_iter().next().ok_or(BAD_RESPONSE)?)
            .map_err(|_| BAD_RESPONSE)
    }

    pub fn budget<T: serde::Serialize>(&self, value: T) -> Result<T, Failure> {
        let length = serde_json::to_vec(&value).map_err(|_| BAD_RESPONSE)?.len();
        if length > self.max_bytes {
            return Err(TOO_LARGE);
        }
        Ok(value)
    }
}
