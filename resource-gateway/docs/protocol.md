# PRG 协议

生产 PRG 端点为 `ws://192.168.64.1:18765/ws`，本机构建默认监听回环。Realm 为 `prg`，子协议为 `wamp.2.json`。客户端发送 HELLO，Gateway 校验 Realm 和消息参数后建立匿名会话并回复 WELCOME。支持 ABORT、GOODBYE、REGISTER、UNREGISTER、CALL、INVOCATION、YIELD、SUBSCRIBE、UNSUBSCRIBE、PUBLISH 与相应的确认、EVENT 和 ERROR。客户端用 WAMP JSON 数组传递位置参数及关键字参数。支持精确 URI、单次调用结果和实时订阅。参见 [WAMP Basic Profile](https://wamp-proto.org/wamp_bp_latest_ietf.html)。

Gateway 内置方法以一个 WAMP positional result 返回 JSON 对象。普通动态方法保留 WAMP positional 和 keyword 参数，SDK 可同时承担全部四种客户端角色。

| 接口                  | kwargs              | 返回                                                    |
| --------------------- | ------------------- | ------------------------------------------------------- |
| prg.system.ping       | 空                  | ok                                                      |
| prg.system.info       | 空                  | version、protocol_version、uptime_seconds、capabilities |
| prg.provider.register | Provider 完整元数据 | online                                                  |
| prg.provider.list     | 空                  | providers 数组                                          |
| prg.provider.describe | provider_id         | 在线 Provider 元数据                                    |
| prg.provider.status   | provider_id         | provider_id、online                                     |

Provider 元数据包含 provider_id、instance_id、provider_type、display_name、host_id、version、protocol_version（当前 1）和 capabilities。先注册动态方法，再提交元数据。连接结束后重新登记。生命周期主题为 prg.event.provider.online、prg.event.provider.offline、prg.event.provider.updated。业务主题为 prg.event.provider.<provider_id>.<event>。已订阅相应主题的会话可接收事件。断线后重新订阅和调用 prg.provider.list 获取快照。事件无持久化或重放。

Cloud115 前缀为 prg.provider.<provider_id>，功能通过 Provider 的 capabilities 发布。status 的 login_state 可能为 authenticated、not_authenticated 或 unknown。已知会话状态最多缓存 30 秒，账号接口能读取目录即视为登录，HTTP 401 表示未认证，上游其他失败显示 unknown。

Provider 每次受服务调度的上游请求先调用 `prg.system.api.reserve`。返回的 `retry_ms` 为 0 才可发出请求。明确风控由 Provider 通过 `prg.system.api.pause` 通知 Router，全局暂停 60 秒。

resource.list 接受 resource_id（默认 folder:0）、offset（默认 0）、limit（默认 50，范围 1–100）。响应字段为 resources、offset、limit、total 和 next_offset。每条资源有 resource_id（folder: 或 file: 命名），name、type（folder 或 file）、size（字节数）和 modified_at（UTC RFC 3339）。上游缺少尺寸或时间时返回 null。

WAMP 标准错误用于非法参数、非法 URI、重复注册及无方法。应用错误包含 prg.error.provider_offline、prg.error.provider_already_online、prg.error.timeout、prg.error.resource_limit、prg.error.rate_limited、prg.error.provider_operation_failed、prg.error.connection_lost 和 prg.error.outcome_unknown。已分派的调用在 Provider 或传输断开时，调用方只能确定响应未到达。超时停止等待，未协商远程取消，已经启动的业务可能继续执行。
