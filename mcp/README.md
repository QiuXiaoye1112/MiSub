# MiSub MCP Server (`misub-mcp`)

零侵入、开箱即用的本地 MCP Server，通过调用你已部署的 [MiSub](https://github.com/QiuXiaoye1112/MiSub) 后台 API，让 AI Agent 帮你管理机场订阅、手动节点、订阅组（Profile）、节点排查与系统备份。

## 核心特性

- **零侵入部署**：无需改动或重新部署 MiSub 服务端，通过 `POST /api/login` 自动维护 `auth_session` Cookie（遇 `401` 或会话失效自动重登）。
- **增量 Diff 更新**：调用 `POST /api/misubs` 的 `diff` 模式，兼容 Cloudflare KV 与 D1 行级存储（始终同时传递 `subscriptions` 与 `profiles` diff，避免 D1 写入旧版 `main` 行）；删除订阅或手动节点时自动清理订阅组中的悬空引用。
- **上下文友好与脱敏**：默认脱敏订阅链接中的 Token / 路径密钥与节点凭证，流量和到期时间自动格式化，节点列表支持分页与协议/关键词筛选。
- **安全护栏**：禁止通过 MCP 修改管理员密码，不暴露高危重置设置接口。

## 工具列表（18 个）

- **总览与运维**：`misub_overview`、`misub_system_status`、`misub_trigger_cron`、`misub_export_backup`
- **远程订阅管理**：`misub_list_subscriptions`、`misub_add_subscription`、`misub_update_subscription`、`misub_delete_subscription`、`misub_refresh_subscriptions`
- **手动节点管理**：`misub_list_manual_nodes`、`misub_add_manual_nodes`、`misub_delete_manual_nodes`
- **订阅组（Profile）管理**：`misub_list_profiles`、`misub_upsert_profile`、`misub_delete_profile`
- **节点排查与设置**：`misub_inspect_nodes`、`misub_get_settings`、`misub_update_settings`

## 安装（需要 Node.js >= 18）

```bash
git clone https://github.com/QiuXiaoye1112/MiSub.git
cd MiSub/mcp
npm install
npm test
```

## 客户端配置

在你的 Agent 客户端（Antigravity、Cursor、Claude Desktop 等）的 `mcp_config.json` / `mcp.json` 中加入：

```json
{
  "mcpServers": {
    "misub": {
      "command": "node",
      "args": ["/path/to/MiSub/mcp/src/index.js"],
      "env": {
        "MISUB_URL": "https://your-misub-domain.pages.dev",
        "MISUB_PASSWORD": "your-admin-password"
      }
    }
  }
}
```

> 将 `/path/to/MiSub/mcp/src/index.js` 替换为本地实际克隆路径，并填入你自己的 `MISUB_URL` 与 `MISUB_PASSWORD`。

## 常用指令示例

- “帮我看下 MiSub 里有哪些快到期或流量快用完的订阅，顺便刷新一下所有启用订阅的流量。”
- “把这条机场订阅添加到 MiSub，名字叫 XX 机场，排除 `官网|流量|到期` 节点，再放进主力订阅组。”
- “查一下主力订阅组里现在有多少个香港或日本节点，协议分布怎么样？”
- “把当前所有订阅和订阅组导出备份到本地 `misub-backup.json`。”
