use prg::{
    client::{Client, ClientConfig},
    config::Config,
    protocol::{Kwargs, RpcError},
    router,
};
use prg_mcp::{Gateway, PrgMcp};
use rmcp::ServiceExt;
use serde_json::{Value, json};
use std::{net::SocketAddr, time::Duration};
use tokio::{
    io::{
        AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf, WriteHalf,
        duplex, split,
    },
    net::TcpListener,
    sync::oneshot,
    time::{sleep, timeout},
};

const MCP_KEY: &str = "mcp-fixture-not-a-credential-0123456789";
const MOCK_KEY: &str = "mock-fixture-not-a-credential-9876543210";
const PROVIDER: &str = "test.mock";

struct Stdio {
    task: tokio::task::JoinHandle<()>,
    input: WriteHalf<DuplexStream>,
    output: Lines<BufReader<ReadHalf<DuplexStream>>>,
    id: u32,
}

impl Stdio {
    fn launch() -> Self {
        let gateway = Gateway::from_env();
        let (server, client) = duplex(32_768);
        let (output, input) = split(client);
        let task = tokio::spawn(async move {
            PrgMcp::new(gateway.clone())
                .serve(split(server))
                .await
                .unwrap()
                .waiting()
                .await
                .unwrap();
            gateway.disconnect().await;
        });
        Self {
            task,
            input,
            output: BufReader::new(output).lines(),
            id: 0,
        }
    }

    async fn write(&mut self, message: Value) {
        self.input
            .write_all(format!("{message}\n").as_bytes())
            .await
            .unwrap();
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        eprintln!(
            "request {method} {}",
            params.get("name").and_then(Value::as_str).unwrap_or("")
        );
        self.id += 1;
        self.write(json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params}))
            .await;
        loop {
            let line = timeout(Duration::from_secs(4), self.output.next_line())
                .await
                .expect("MCP response deadline")
                .unwrap()
                .unwrap();
            let frame: Value =
                serde_json::from_str(&line).expect("stdout must contain only MCP messages");
            assert_eq!(frame["jsonrpc"], "2.0");
            if frame["id"] == self.id {
                return frame;
            }
            assert!(
                frame
                    .get("method")
                    .and_then(Value::as_str)
                    .is_some_and(|name| name.starts_with("notifications/"))
            );
        }
    }

    async fn tool(&mut self, name: &str, arguments: Value) -> Value {
        self.request("tools/call", json!({"name":name, "arguments":arguments}))
            .await
    }

    async fn finish(mut self) {
        eprintln!("closing MCP stdin");
        self.input.shutdown().await.unwrap();
        while let Some(line) = timeout(Duration::from_secs(4), self.output.next_line())
            .await
            .unwrap()
            .unwrap()
        {
            assert!(
                serde_json::from_str::<Value>(&line).is_ok(),
                "non-MCP output before EOF"
            );
        }
        self.task.await.unwrap();
    }
}

fn fixture() -> Config {
    toml::from_str(r#"
bind = "127.0.0.1:0"
[limits]
call_ms = 350
[clients."mcp.chatgpt"]
native = true
connect = true
secret_env = "PRG_FIX_MCP"
see = ["test.mock", "test.restricted"]
call = ["prg.system.info", "prg.provider.list", "prg.provider.status", "prg.provider.test.mock.status", "prg.provider.test.mock.resource.list"]

[clients.mock]
native = true
connect = true
secret_env = "PRG_FIX_MOCK"
provider_id = "test.mock"
register = ["prg.provider.test.mock.*"]
call = ["prg.provider.register"]
"#).unwrap()
}

async fn start(listener: TcpListener) -> (oneshot::Sender<()>, tokio::task::JoinHandle<()>) {
    let (stop, wait) = oneshot::channel();
    let task = tokio::spawn(async move {
        router::serve(listener, fixture(), async {
            let _ = wait.await;
        })
        .await
        .unwrap();
    });
    (stop, task)
}

fn value(reply: &Value) -> &Value {
    assert!(reply.get("error").is_none(), "{reply}");
    let result = &reply["result"]["structuredContent"];
    assert!(result.is_object(), "{reply}");
    result
}

fn error(reply: &Value) -> &str {
    reply["error"]["data"]["code"]
        .as_str()
        .unwrap_or_else(|| panic!("expected structured error: {reply}"))
}

#[test]
fn stdio_with_independent_mock_provider() {
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let bind = socket.local_addr().unwrap();
    drop(socket);
    // This test is alone in its integration-test process; write configuration before the runtime.
    unsafe {
        std::env::set_var("PRG_FIX_MCP", MCP_KEY);
        std::env::set_var("PRG_FIX_MOCK", MOCK_KEY);
        std::env::set_var("PRG_ENDPOINT", format!("ws://{bind}/ws"));
        std::env::set_var("PRG_REALM", "prg");
        std::env::set_var("PRG_MCP_AUTH_ID", "mcp.chatgpt");
        std::env::set_var("PRG_MCP_SECRET", MCP_KEY);
        std::env::set_var("PRG_MCP_MAX_RESPONSE_BYTES", "1024");
        std::env::set_var("PRG_MCP_TIMEOUT_MS", "2000");
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            timeout(Duration::from_secs(25), test_scenario(bind))
                .await
                .unwrap();
        });
}

async fn test_scenario(bind: SocketAddr) {
    let endpoint = format!("ws://{bind}/ws");
    let mut mcp = Stdio::launch();
    let init = mcp
        .request(
            "initialize",
            json!({
                "protocolVersion":"2025-11-25", "capabilities":{},
                "clientInfo":{"name":"prg-test","version":"1"}
            }),
        )
        .await;
    assert_eq!(init["result"]["serverInfo"]["name"], "prg-mcp");
    assert!(
        init["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("untrusted")
    );
    assert!(init["result"]["protocolVersion"].as_str().is_some());
    mcp.write(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
        .await;
    let found = mcp.request("tools/list", json!({})).await;
    let tools = found["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 4);
    for tool in tools {
        assert_eq!(tool["annotations"]["readOnlyHint"], true);
        assert_eq!(tool["annotations"]["destructiveHint"], false);
        assert_eq!(tool["inputSchema"]["type"], "object");
        assert_eq!(tool["outputSchema"]["type"], "object");
    }
    let directory_tool = tools
        .iter()
        .find(|tool| tool["name"] == "list_directory")
        .unwrap();
    assert_eq!(
        directory_tool["inputSchema"]["required"],
        json!(["provider_id"])
    );
    assert_eq!(directory_tool["inputSchema"]["additionalProperties"], false);

    let down = mcp.tool("get_gateway_status", json!({})).await;
    assert_eq!(value(&down)["connected"], false);
    assert_eq!(value(&down)["error"]["code"], "gateway_unavailable");
    assert_eq!(
        error(&mcp.tool("list_providers", json!({})).await),
        "gateway_unavailable"
    );

    let (stop, task) = start(TcpListener::bind(bind).await.unwrap()).await;
    sleep(Duration::from_millis(550)).await;
    assert_eq!(
        value(&mcp.tool("get_gateway_status", json!({})).await)["protocol_version"],
        1
    );
    assert_eq!(
        value(
            &mcp.tool("get_provider_status", json!({"provider_id":PROVIDER}))
                .await
        )["online"],
        false
    );
    assert_eq!(
        error(
            &mcp.tool("list_directory", json!({"provider_id":PROVIDER}))
                .await
        ),
        "provider_offline"
    );
    assert_eq!(
        error(
            &mcp.tool("list_directory", json!({"provider_id":"test.restricted"}))
                .await
        ),
        "permission_denied"
    );
    assert_eq!(
        error(
            &mcp.tool("list_directory", json!({"provider_id":"test / bogus"}))
                .await
        ),
        "invalid_argument"
    );
    assert_eq!(
        error(
            &mcp.tool(
                "list_directory",
                json!({"provider_id":PROVIDER,"directory_id":"https://invalid.example"})
            )
            .await
        ),
        "invalid_argument"
    );
    assert_eq!(
        error(
            &mcp.tool(
                "list_directory",
                json!({"provider_id":PROVIDER,"limit":501})
            )
            .await
        ),
        "invalid_argument"
    );

    let mut config = ClientConfig::local("mock", MOCK_KEY);
    config.endpoint = endpoint.clone();
    let provider = Client::connect(config).await.unwrap();
    provider.register("prg.provider.test.mock.status", |_| async {
        Ok((vec![json!({"online":true,"version":"1","capabilities":["resource.list"],"private_url":"https://private.test"})],Kwargs::new()))
    }).await.unwrap();
    provider.register("prg.provider.test.mock.resource.list", |(_, input)| async move {
        let offset = input["offset"].as_u64().unwrap() as usize;
        let limit = input["limit"].as_u64().unwrap() as usize;
        assert!(limit <= 100);
        let directory = input.get("resource_id").and_then(Value::as_str).unwrap_or("root");
        if directory == "slow" {
            sleep(Duration::from_secs(2)).await;
        }
        if !["root", "large", "slow", "folder:sample"].contains(&directory) {
            return Err(RpcError::new("wamp.error.invalid_argument"));
        }
        let total = if directory == "large" { 140 } else { 3 };
        let end = (offset + limit).min(total);
        let items = (offset..end).map(|n| json!({
            "resource_id":format!("file:{n}"),"name":"mock".repeat(if directory == "large" {20} else {1}),"type":"file",
            "size":12+n,"modified_at":"2026-12-08T00:00:00Z","download_url":"https://private.test/blocked","token":"fixture-not-a-credential"
        })).collect::<Vec<_>>();
        Ok((vec![json!({"offset":offset,"resources":items,"next_offset":(end < total).then_some(end),"cookie":"fixture"})],Kwargs::new()))
    }).await.unwrap();
    provider.call("prg.provider.register", (vec![], json!({
        "provider_id":PROVIDER,"instance_id":"mock","provider_type":"mock","display_name":"Independent Provider",
        "host_id":"local","version":"1","protocol_version":1,"capabilities":["resource.list"]
    }).as_object().unwrap().clone())).await.unwrap();
    let listed = mcp.tool("list_providers", json!({})).await;
    assert_eq!(value(&listed)["providers"][0]["provider_id"], PROVIDER);
    let online = mcp
        .tool("get_provider_status", json!({"provider_id":PROVIDER}))
        .await;
    assert_eq!(value(&online)["online"], true);
    assert!(!online.to_string().contains("private.test"));

    let first = mcp
        .tool("list_directory", json!({"provider_id":PROVIDER,"limit":2}))
        .await;
    assert_eq!(value(&first)["items"].as_array().unwrap().len(), 2);
    assert_eq!(value(&first)["has_more"], true);
    let cursor = value(&first)["next_cursor"].clone();
    for forbidden in ["download_url", "private.test", "credential", "cookie"] {
        assert!(!first.to_string().contains(forbidden));
    }
    let second = mcp
        .tool(
            "list_directory",
            json!({"provider_id":PROVIDER,"limit":2,"cursor":cursor}),
        )
        .await;
    assert_eq!(value(&second)["items"][0]["resource_id"], "file:2");
    assert_eq!(value(&second)["has_more"], false);
    assert_eq!(
        error(
            &mcp.tool(
                "list_directory",
                json!({"provider_id":PROVIDER,"directory_id":"folder:sample","cursor":cursor})
            )
            .await
        ),
        "invalid_argument"
    );
    assert_eq!(
        error(
            &mcp.tool(
                "list_directory",
                json!({"provider_id":PROVIDER,"directory_id":"missing"})
            )
            .await
        ),
        "invalid_argument"
    );
    assert_eq!(
        error(
            &mcp.tool(
                "list_directory",
                json!({"provider_id":PROVIDER,"directory_id":"large","limit":140})
            )
            .await
        ),
        "response_too_large"
    );
    assert_eq!(
        error(
            &mcp.tool(
                "list_directory",
                json!({"provider_id":PROVIDER,"directory_id":"slow"})
            )
            .await
        ),
        "timeout"
    );

    stop.send(()).unwrap();
    task.await.unwrap();
    assert_eq!(
        value(&mcp.tool("get_gateway_status", json!({})).await)["connected"],
        false
    );
    let (stop, task) = start(TcpListener::bind(bind).await.unwrap()).await;
    sleep(Duration::from_millis(550)).await;
    assert_eq!(
        value(&mcp.tool("get_gateway_status", json!({})).await)["connected"],
        true
    );
    assert_eq!(
        value(
            &mcp.tool("get_provider_status", json!({"provider_id":PROVIDER}))
                .await
        )["online"],
        false
    );
    mcp.finish().await;
    stop.send(()).unwrap();
    task.await.unwrap();
}
