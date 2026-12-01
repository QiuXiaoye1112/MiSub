# 订阅兼容性与验收

## 支持范围

MiSub 只维护小火箭（Shadowrocket）、v2rayN、v2rayNG，以及 FlClash / Mihomo 内核发行版的导出。

| 客户端 | 输出 | 强制选择参数 |
| --- | --- | --- |
| FlClash / Mihomo | Clash YAML | `target=clash` / `target=mihomo` |
| v2rayN | Base64 URI 列表 | `target=v2rayn` |
| v2rayNG | Base64 URI 列表 | `target=v2rayng` |
| 小火箭 | Base64 URI 列表 | `target=shadowrocket` |
| 通用 v2ray URI 导入器 | Base64 URI 列表，采用 N/NG 共同兼容策略 | `target=v2ray` |
| 诊断 | 明文内部节点列表 | `target=nodes` |

客户端通常通过 User-Agent 自动识别。如果订阅经过代理或浏览器下载，请显式指定目标，尤其是 HY2 端口跳跃。`target=nodes` 是诊断接口，可能包含多 peer WireGuard 的内部存储扩展，不应直接当成通用客户端订阅。

sing-box、Surge、Loon、Quantumult X、Egern 等专用导出，以及 HTTP(S) 代理、SSR、HY1、Snell、Naive 的导出保持停用。原有录入分类和存储记录不删除；停用目标返回 HTTP 406。

## HY2 端口跳跃

输入支持原生 URI authority 端口范围、`mport`、Clash `ports`，以及 IPv4 / IPv6。例子中的密码和域名均为测试值：

```text
hysteria2://sample@[2001:db8::1]:30000-50000?sni=cover.example#HY2
```

v2rayN / v2rayNG 要求 authority 中是单一整数端口，MiSub 为其导出：

```text
hysteria2://sample@[2001:db8::1]:30000?sni=cover.example&mport=30000-50000#HY2
```

Mihomo YAML 保留 `port`、`ports` 和显式 `hop-interval`。小火箭和未识别客户端保留原生范围表示，不强制套用 N/NG 的 `mport` 约定。

N/NG 当前 URI 导入器不读取自定义跳跃间隔。MiSub 保留原参数并返回 `ignored-hy2-hop-interval` 提示；这不影响端口范围的传递，也不能代替客户端的间隔设置。

## 已覆盖的转换行为

- URI 的认证和查询参数按组件解码一次，保护 `%`、`@`、`#`、`?`、`+`、中文等密码内容；IPv6 authority 统一加方括号。VMess JSON 内的地址保持裸 IPv6。
- 传统 SS 使用 UTF-8 Base64URL；SS2022 使用明文算法名和百分号编码密钥，支持冒号分隔的多密钥。Mihomo 插件、嵌套选项和 UDP-over-TCP 保留到 YAML 输出。
- VLESS / VMess / Trojan 共用传输参数映射，覆盖 gRPC 服务名、HTTPUpgrade、TCP HTTP 伪装、WS early data、XHTTP extra / 独立下载、TLS / Reality / ALPN、VLESS encryption、VMess cipher。Mihomo 的 HTTPUpgrade 表示为 `network: ws` 加 `ws-opts.v2ray-http-upgrade: true`。
- SOCKS 支持 `socks://`、`socks5://`、无认证、明文和 Base64 认证。Mihomo TLS 输出为 `type: socks5` 与独立 `tls: true`。
- TUIC 保留特殊字符密码和 v4 token；AnyTLS 支持省略端口、尾随 `/`、指纹和会话参数。
- WireGuard 分开输出字符串 `ip` / `ipv6`，保留 `pre-shared-key`、三字节或 Base64 `reserved`、DNS、keepalive。单 peer 可转普通 URI，多 peer 为 Mihomo 保留全部 peer，不降级为第一个 peer。模板不再用字符串拼接修改 YAML。

## 客户端能力边界

验收参照 v2rayN 7.25.6、v2rayNG 2.3.15 的官方 URI 导入源码及 Mihomo v1.19.34。内核支持某功能，并不代表客户端的分享链接导入器也能表达它。

| 场景 | 导出行为 |
| --- | --- |
| v2rayNG 的 AnyTLS / TUIC URI | 当前导入器没有对应 formatter，报告不支持 |
| N/NG 的 SOCKS TLS、SS UOT、无法表达的 SS 插件及选项 | 不移除关键参数伪装成普通可用节点，报告不支持 |
| TUIC v4 → N/NG | 报告不支持；Mihomo 保留 token |
| TUIC v4 → 小火箭 / 通用 URI | 保留 token，提示 `tuic-v4-uri-unverified`；不把缺少真机验证当作已证实不支持 |
| 多 peer WireGuard → 普通 URI 客户端 | 报告不支持，不泄露内部载体为单 peer 链接；Mihomo 完整保留 |
| 独立 gRPC authority → Mihomo | 不覆盖服务名；Mihomo 按自身 SNI 规则工作。原生 URI 导出保留原参数 |

混合订阅保留可表达的节点，响应头 `X-MiSub-Unsupported-Count` 给出省略节点数，`X-MiSub-Warnings` 给出原因代码。全部节点均不可表达时返回 HTTP 406 和说明。`X-Node-Count` 对应最终输出数量。兼容诊断不包含节点密码。

## 缓存、筛选和过期

- 聚合缓存使用生成签名核对来源、订阅组、配置、User-Agent 及 `include` / `exclude` / `rename` / `emoji`。不同请求不会复用对方处理过的节点，现有按订阅清除缓存的接口保持有效。
- 上游保护性缓存保存未执行订阅组处理的源节点；网络失败后仍重新执行当前筛选、重命名和前缀。修改来源地址不会回退到旧地址的节点。
- 合法的空筛选结果可以缓存，不恢复为此前的非空结果。
- 订阅组过期在读取节点缓存之前统一处理，Base64、明文、Clash、模板和列表输出均不能取回旧真实节点。
- `include` 实际生效；保留已有 `exclude` / `keep:` / 优先级过滤语义。显式 `scv=false` 可覆盖节点设置；未指定时保留源节点的证书验证选择。最终 YAML 不会重新补回已关闭的 emoji。
- Base64 和 Clash 输出均携带可用的 `Subscription-Userinfo`；`list=true` 返回合法的 YAML 节点数组。

升级后旧格式缓存会在首次请求时重新生成；可使用 `refresh=1` 主动刷新。源站不可访问时，只复用已写入新缓存格式且来源一致的保护性缓存。

## 验证方式

```sh
npm ci
npm run test:run
npm run build
MIHOMO_BIN=/absolute/path/to/mihomo npm run test:core
```

自动化测试覆盖源 YAML / URI、前后端转换、重复往返、IPv6、特殊密码、多密钥、插件、异常端口、缓存和过期请求，以及客户端能力边界。`test:core` 使用脱敏 fixtures，经实际 MiSub 转换后调用官方 Mihomo `-t` 校验，不连接真实服务器。

这些检查验证参数保真、输出结构和内核配置接受能力。小火箭为闭源客户端，Android / Windows / iOS 真机导入和真实服务器握手仍需在相应客户端验收；自动化配置校验不代表真实线路连通性。

## 规范与源码依据

- [Hysteria 2 URI Scheme](https://v2.hysteria.network/docs/developers/URI-Scheme/)
- [Shadowsocks SIP002](https://shadowsocks.org/doc/sip002.html)
- [AnyTLS URI Scheme](https://github.com/anytls/anytls-go/blob/main/docs/uri_scheme.md)
- [Mihomo 配置文档](https://wiki.metacubex.one/config/proxies/)
- [Mihomo v1.19.34](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.34)
- [v2rayN URI formatters](https://github.com/2dust/v2rayN/tree/22f6be67edf1d32fc944ab18782ff5f676081db0/v2rayN/ServiceLib/Handler/Fmt)
- [v2rayNG URI formatters](https://github.com/2dust/v2rayNG/tree/1379905aa357840ca42adc6faa0aa1f6efc6b85d/V2rayNG/app/src/main/java/com/v2ray/ang/fmt)
