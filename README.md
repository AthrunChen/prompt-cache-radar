# Prompt Cache Radar

**English** | [简体中文](./README.zh-CN.md)

[![Glama MCP Server Score](https://glama.ai/mcp/servers/AthrunChen/prompt-cache-radar/badges/score.svg)](https://glama.ai/mcp/servers/AthrunChen/prompt-cache-radar)
[![Official MCP Registry](https://img.shields.io/badge/MCP%20Registry-Active-2563eb)](https://registry.modelcontextprotocol.io/v0.1/servers?search=prompt-cache-radar)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-athrunchen-prompt-cache-radar-3153826f/badge.svg)](https://www.tensorblock.co/mcp/servers/github-athrunchen-prompt-cache-radar-3153826f)


Zero-dependency local diagnostic proxy, CLI scorecard generator, and MCP server that inspects **Anthropic** (`/v1/messages`) and **OpenAI** (`/v1/chat/completions`, `/v1/responses`) prompt-cache hit rates, pinpoints prefix-drift cache busts, and estimates token savings for coding agents (**Claude Code**, **Codex CLI**, **Cline**, **Cursor**).

> Works out of the box with **zero `npm install`** on Node.js 20+ and pairs seamlessly with [Ainestra Cloud](https://ainestracloud.com/?utm_source=github&utm_medium=oss&utm_campaign=prompt-cache-radar) (single API key for **Claude Opus/Sonnet 5.6**, **GPT-6.3/6.2**, **Gemini 4/3.8**, **DeepSeek V4.1**, **GLM 5.3**, **Kimi K3/K2.7-Code**, **Qwen 3.8 Max**, and **MiniMax M3** — see [API docs](https://docs.ainestracloud.com/?utm_source=github&utm_medium=oss&utm_campaign=prompt-cache-radar)).

## Why Prompt Cache Radar?

Silent prompt-cache misses can multiply coding-agent API bills by 5×–10× without throwing an error. Prompt Cache Radar sits on `127.0.0.1`, streams SSE responses untouched, and flags the exact structural cause whenever your prefix cache breaks:

| Diagnostic Code | What It Catches |
| --- | --- |
| `missing_cache_control` | Anthropic request ≥ 1,024 input tokens with `0` `cache_control` breakpoints |
| `system_prompt_drift` | System prompt hash changed between consecutive turns (e.g., injected timestamps) |
| `tool_order_changed` | Tool definitions are identical, but array order shifted (busting KV prefix) |
| `tool_schema_drift` | Tool schemas mutated mid-session |
| `model_switched` | Model changed mid-session, resetting model-scoped prefix cache |

- **Privacy-first**: `Authorization` and `x-api-key` headers are forwarded in memory only and **never** written to logs, stats, or MCP outputs. Prompt content is hashed locally via SHA-256 and never persisted.

## Quick Start (No npm Registry Required)

Run directly from GitHub with Node.js 20+:

```bash
# Instant offline demo scorecard
npx -y github:AthrunChen/prompt-cache-radar demo

# Start local diagnostic proxy forwarding to Ainestra Cloud (or any OpenAI/Anthropic gateway)
npx -y github:AthrunChen/prompt-cache-radar start \
  --port 8787 \
  --upstream https://api.ainestracloud.com \
  --log ./cache-trace.jsonl
```

Or clone and run with zero installs:

```bash
git clone https://github.com/AthrunChen/prompt-cache-radar.git
cd prompt-cache-radar
node bin/prompt-cache-radar.mjs start --port 8787 --upstream https://api.ainestracloud.com
```

### Point Your Coding Agent at the Local Proxy

**Claude Code** (Anthropic `/v1/messages` lane):

```bash
export ANTHROPIC_BASE_URL="http://127.0.0.1:8787"
export ANTHROPIC_AUTH_TOKEN="<YOUR_API_KEY>"
claude
```

**Codex CLI / OpenAI SDK** (OpenAI `/v1/chat/completions` & `/v1/responses` lane):

```bash
export OPENAI_BASE_URL="http://127.0.0.1:8787/v1"
export OPENAI_API_KEY="<YOUR_API_KEY>"
```

### Inspect Live Stats & Generate Scorecards

```bash
# Live JSON summary & recent turns
curl -s http://127.0.0.1:8787/_radar/stats

# Live Markdown report
curl -s http://127.0.0.1:8787/_radar/report

# Offline scorecard from a recorded trace
npx -y github:AthrunChen/prompt-cache-radar report ./cache-trace.jsonl --format md
```

## 1-Click Sample Trace Walkthrough (`examples/`)

Inspect the bundled 4-turn sanitized trace [`examples/coding-agent-cache-bust-sample.jsonl`](./examples/coding-agent-cache-bust-sample.jsonl) (demonstrating `missing_cache_control`, `system_prompt_drift`, `tool_order_changed`, and 92.5% cache recovery across `claude-sonnet-5-6` & `gpt-6.3-astra`) with zero live keys:

```bash
node bin/prompt-cache-radar.mjs report examples/coding-agent-cache-bust-sample.jsonl --format md
```

> Verify live multi-protocol cache passthrough with a single key on [Ainestra Cloud](https://ainestracloud.com/?utm_source=github&utm_medium=oss&utm_campaign=prompt-cache-radar) · [Public Pricing](https://ainestracloud.com/pricing/?utm_source=github&utm_medium=oss&utm_campaign=prompt-cache-radar)

## Built-in MCP Server (Official MCP Registry & `.mcpb` Bundle)

Published on the **Official MCP Registry** as `io.github.AthrunChen/prompt-cache-radar` ([registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io/v0.1/servers?search=prompt-cache-radar)) with a one-click SHA-256 verified `.mcpb` Desktop Extension bundle on [GitHub Releases](https://github.com/AthrunChen/prompt-cache-radar/releases/latest).

Exposes **3 annotated read-only tools** (`inspect_cache_stats`, `diagnose_cache_misses`, `estimate_cache_savings`) and **3 MCP Audit Prompts** (`prompts/list` & `prompts/get` on MCP `2025-03-26`):
- `audit_coding_agent_cache_trace` — Full 3-step hit-rate, root-cause & USD recovery audit on any JSONL trace
- `fix_claude_code_prompt_cache_bust` — Remediation guide for Anthropic `/v1/messages` `cache_control` & tool-order busts
- `model_cache_savings_benchmark` — Side-by-side cache savings table across Claude 5.6, GPT-6.3, Gemini 4 & DeepSeek V4.1

Copy-paste client configs are bundled in [`configs/`](./configs/):
- [`configs/claude-desktop.json`](./configs/claude-desktop.json)
- [`configs/cursor-mcp.json`](./configs/cursor-mcp.json)
- [`configs/cline-mcp.json`](./configs/cline-mcp.json)
- [`configs/docker-ghcr-mcp.json`](./configs/docker-ghcr-mcp.json)

```json
{
  "mcpServers": {
    "prompt-cache-radar": {
      "command": "npx",
      "args": ["-y", "github:AthrunChen/prompt-cache-radar", "mcp"]
    }
  }
}
```


### Docker (GHCR)

Run the published multi-arch (`linux/amd64`, `linux/arm64`) OCI container image directly:

```bash
docker run --rm -i ghcr.io/athrunchen/prompt-cache-radar:latest
```

## Testing

```bash
npm test
```

All tests use Node's built-in `node:test` runner with a local mock upstream server — zero external dependencies or live API keys required.

## Related Open-Source Tools

- [multi-agent-gateway-starter](https://github.com/AthrunChen/multi-agent-gateway-starter) — Polyglot Python/TS starter kit & CLI for OpenAI Agents SDK, LangGraph, Pydantic AI, Vercel AI SDK & Anthropic SDK
- [toonflow-media-bridge](https://github.com/AthrunChen/toonflow-media-bridge) — Unified Text/Image/Video bridge & MCP server for Toonflow AI short-drama workflows
- [agent-eval-matrix](https://github.com/AthrunChen/agent-eval-matrix) — Multi-model LLM eval harness with 4 deterministic graders and best-value cost-savings routing
- [llm-gateway-smoke](https://github.com/AthrunChen/llm-gateway-smoke) — Multi-protocol conformance, SSE TTFT & failover smoke verifier with JUnit XML CI reports
- [mcp-tool-token-budget](https://github.com/AthrunChen/mcp-tool-token-budget) — CLI & MCP server auditing MCP tool schemas for context-window token bloat and CI budgets
- [hyperframes-ai-assets](https://github.com/AthrunChen/hyperframes-ai-assets) — Declarative AI visual asset generator, lockfile cache & MCP server for HyperFrames / HTML video compositions
- [coding-agent-env-setup](https://github.com/AthrunChen/coding-agent-env-setup) — One-command config doctor for Claude Code, Codex, Cline, and OpenCode
- [ai-model-price-bench](https://github.com/AthrunChen/ai-model-price-bench) — Real-time LLM pricing & latency benchmarking CLI
- [ainestra-multimodal-mcp](https://github.com/AthrunChen/ainestra-multimodal-mcp) — MCP server for unified image, video, music, and 3D generation
- [ainestra-cli](https://github.com/AthrunChen/ainestra-cli) — Terminal CLI for multi-vendor LLM chat and multimodal workflows
- [storyboard-asset-kit](https://github.com/AthrunChen/storyboard-asset-kit) — Multimodal storyboard-to-video asset pipeline CLI
## License

MIT © 2026 AthrunChen
