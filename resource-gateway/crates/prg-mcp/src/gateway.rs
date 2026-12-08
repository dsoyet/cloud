use prg::{
    protocol::{Kwargs, RpcError},
    router,
};
use rmcp::ErrorData;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{env, sync::Arc, time::Duration};
use tokio::sync::Semaphore;

#[derive(Clone, Copy)]
pub struct Failure {
    pub code: &'static str,
    pub message: &'static str,
}

impl Failure {
    fn from_rpc(error: RpcError) -> Self {
        match error.uri.as_str() {
            "prg.error.provider_offline" => Self {
                code: "provider_unavailable",
                message: "The Provider did not respond. Start its app and enable PRG. For Cloud115, start the 115 browser.",
            },
            "prg.error.outcome_unknown" => Self {
                code: "outcome_unknown",
                message: "The change could not be confirmed. Check the directory and any Cloud115 backup or staged file before retrying.",
            },
            "prg.error.text_too_large" => TEXT_TOO_LARGE,
            "prg.error.file_conflict" => Self {
                code: "file_conflict",
                message: "The directory contains the same filename, or the original changed while the operation was running.",
            },
            "prg.error.invalid_utf8" => Self {
                code: "invalid_utf8",
                message: "The file does not contain valid UTF-8 text.",
            },
            "prg.error.directory_scan_limit" => Self {
                code: "directory_scan_limit",
                message: "Cloud115 could not check the entire directory for name conflicts. Use a smaller directory.",
            },
            "prg.error.not_authenticated" => Self {
                code: "not_authenticated",
                message: "Sign in to 115 in the connected browser.",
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
pub const TEXT_TOO_LARGE: Failure = Failure {
    code: "text_too_large",
    message: "A text file must be at most 1 MiB (1,048,576 UTF-8 bytes).",
};

pub fn invalid(message: &'static str) -> Failure {
    Failure {
        code: "invalid_argument",
        message,
    }
}

#[derive(Clone)]
pub struct Gateway {
    router: Arc<router::Gateway>,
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
    pub fn new(router: Arc<router::Gateway>) -> Self {
        Self {
            router,
            slots: Arc::new(Semaphore::new(setting("PRG_MCP_CONCURRENCY", 8, 1, 16))),
            timeout: Duration::from_millis(
                setting("PRG_MCP_TIMEOUT_MS", 20_000, 500, 30_000) as u64
            ),
            max_items: setting("PRG_MCP_MAX_ITEMS", 500, 1, 500),
            max_bytes: setting("PRG_MCP_MAX_RESPONSE_BYTES", 64 * 1024, 1024, 128 * 1024),
        }
    }

    pub fn connected(&self) -> bool {
        true
    }

    pub async fn call<T: DeserializeOwned>(
        &self,
        procedure: &str,
        kwargs: Kwargs,
    ) -> Result<T, Failure> {
        let _slot = self.slots.try_acquire().map_err(|_| BUSY)?;
        let (args, kwargs) = self
            .router
            .call(procedure, (Vec::new(), kwargs))
            .await
            .map_err(Failure::from_rpc)?;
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
