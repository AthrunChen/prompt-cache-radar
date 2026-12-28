# Prompt Cache Radar（中文指南）

[English](./README.md) | **简体中文**

[![Glama MCP Server Score](https://glama.ai/mcp/servers/AthrunChen/prompt-cache-radar/badges/score.svg)](https://glama.ai/mcp/servers/AthrunChen/prompt-cache-radar)
[![Official MCP Registry](https://img.shields.io/badge/MCP%20Registry-Active-2563eb)](https://registry.modelcontextprotocol.io/v0.1/servers?search=prompt-cache-radar)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-athrunchen-prompt-cache-radar-3153826f/badge.svg)](https://www.tensorblock.co/mcp/servers/github-athrunchen-prompt-cache-radar-3153826f)

零依赖本地诊断代理、CLI 成本报表生成器与官方 MCP Server，专门透视 **Claude Code、Codex CLI、Cline、Cursor** 在 **Anthropic (`/v1/messages`)** 与 **OpenAI (`/v1/chat/completions`, `/v1/responses`)** 协议下的 Prompt Cache 命中率、定位静默缓存击穿根因，并量化真实省钱金额。

> Node.js 20+ 零 `npm install` 开箱即用，天然适配 [Ainestra Cloud](https://ainestracloud.com/zh-hans/?utm_source=github&utm_medium=oss&utm_campaign=prompt-cache-radar)（单 Key 原生透传 **Claude Opus/Sonnet 5.6、GPT-6.3/6.2、Gemini 4/3.8、DeepSeek V4.1、GLM 5.3、Kimi K3/K2.7-Code、Qwen 3.8 Max、MiniMax M3** 缓存协议；详见[接口文档](https://docs.ainestracloud.com/?utm_source=github&utm_medium=oss&utm_campaign=prompt-cache-radar)与[公开定价](https://ainestracloud.com/zh-hans/pricing/?utm_source=github&utm_medium=oss&utm_campaign=prompt-cache-radar)）。

## 1-Click 离线样本排查体验（无需先录流量）

仓库内置了一份脱敏 4 轮 Coding Agent 样本日志 [`examples/coding-agent-cache-bust-sample.jsonl`](./examples/coding-agent-cache-bust-sample.jsonl)（完整覆盖 `missing_cache_control`、`system_prompt_drift`、`tool_order_changed` 及修复后 `92.5%` 命中恢复）：

```bash
# 立即离线生成 Markdown 缓存体检报告
node bin/prompt-cache-radar.mjs report examples/coding-agent-cache-bust-sample.jsonl --format md

# 启动本地代理透传到 Ainestra Cloud（仅监听 127.0.0.1，Key 与提示词绝不落盘）
node bin/prompt-cache-radar.mjs start \
  --port 8787 \
  --upstream https://api.ainestracloud.com \
  --log ./cache-trace.jsonl
```

## MCP 内置 3 套编程代理缓存体检提示词（`prompts/list`）

已在 **Official MCP Registry** 正式上架（`io.github.AthrunChen/prompt-cache-radar`），支持 MCP `2025-03-26` 的 **3 个只读工具** + **3 套诊断工作流提示词**：

- `audit_coding_agent_cache_trace`：一键排查 JSONL 轨迹的命中率、击穿根因与省钱空间。
- `fix_claude_code_prompt_cache_bust`：针对 Anthropic `/v1/messages` 生成 `cache_control` 断点与确定性工具排序修复方案。
- `model_cache_savings_benchmark`：横向测算 Claude 5.6 / GPT-6.3 / Gemini 4 / DeepSeek V4.1 在 85% 命中下的净省金额。

## 一键粘贴客户端配置（`configs/`）

- Claude Desktop：[`configs/claude-desktop.json`](./configs/claude-desktop.json)
- Cursor：[`configs/cursor-mcp.json`](./configs/cursor-mcp.json)
- Cline：[`configs/cline-mcp.json`](./configs/cline-mcp.json)
- Docker 多架构容器（GHCR `linux/amd64` + `linux/arm64`，只读挂载）：[`configs/docker-ghcr-mcp.json`](./configs/docker-ghcr-mcp.json)

## 离线测试

```bash
npm test
```

## 协议

MIT © 2026 AthrunChen
