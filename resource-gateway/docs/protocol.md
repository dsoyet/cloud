# PRG 协议

默认端点 ws://127.0.0.1:18765/ws、Realm prg、子协议 wamp.2.json。文本消息为标准 WAMP JSON 数组，参数使用 WAMP Arguments 和 ArgumentsKw。支持 HELLO、CHALLENGE、AUTHENTICATE、WELCOME、ABORT、GOODBYE、REGISTER/UNREGISTER、CALL、INVOCATION/YIELD、SUBSCRIBE/UNSUBSCRIBE、PUBLISH 与对应确认、EVENT、ERROR。支持 exact URI、单次调用结果、实时订阅。握手与身份使用 WAMP-CRA。参考 [Basic Profile](https://wamp-proto.org/wamp_bp_latest_ietf.html) 和 [Advanced Profile](https://wamp-proto.org/wamp_ap_latest_ietf.html)。

Gateway 内置方法以一个 WAMP positional result 返回 JSON 对象。普通动态方法保留 WAMP positional 和 keyword 参数，SDK 可同时承担全部四种客户端角色。

| 接口                  | kwargs              | 返回                                                    |
| --------------------- | ------------------- | ------------------------------------------------------- |
| prg.system.ping       | 空                  | ok                                                      |
| prg.system.info       | 空                  | version、protocol_version、uptime_seconds、capabilities |
| prg.provider.register | Provider 完整元数据 | online                                                  |
| prg.provider.list     | 空                  | providers 数组                                          |
| prg.provider.describe | provider_id         | 在线 Provider 元数据                                    |
| prg.provider.status   | provider_id         | provider_id、online                                     |

Provider 元数据包含 provider_id、instance_id、provider_type、display_name、host_id、version、protocol_version（当前 1）和 capabilities。先注册动态方法，再提交元数据。连接结束后重新登记。生命周期主题为 prg.event.provider.online、prg.event.provider.offline、prg.event.provider.updated。业务主题为 prg.event.provider.<provider_id>.<event>。事件按权限过滤。断线后重新订阅和调用 prg.provider.list 获取快照。事件无持久化或重放。

Cloud115 前缀为 prg.provider.<provider_id>，提供 ping、status 和 resource.list。status 的 login_state 可能为 authenticated、not_authenticated 或 unknown。已知会话状态最多缓存 30 秒，账号接口能读取目录即视为登录，HTTP 401 表示未认证，上游其他失败显示 unknown。

resource.list 接受 resource_id（默认 folder:0）、offset（默认 0）、limit（默认 50，范围 1–100）。响应字段为 resources、offset、limit、total 和 next_offset。每条资源有 resource_id（folder: 或 file: 命名），name、type（folder 或 file）、size（字节数）和 modified_at（UTC RFC 3339）。上游缺少尺寸或时间时返回 null。

WAMP 标准错误用于认证失败、未授权、参数错误、URI 错误及无方法。应用错误包含 prg.error.provider_offline、prg.error.timeout、prg.error.resource_limit、prg.error.rate_limited、prg.error.provider_operation_failed、prg.error.connection_lost 和 prg.error.outcome_unknown。已分派的调用在 Provider 或传输断开时，调用方只能确定响应未到达。超时停止等待，未协商远程取消，已经启动的业务可能继续执行。
