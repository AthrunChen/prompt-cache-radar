import fs from 'node:fs';
import readline from 'node:readline';
import { CacheRadarSession } from './analyzer.mjs';
import { estimateTurnCost } from './pricing.mjs';
import { MCP_PROMPTS, getMcpPrompt } from './prompts.mjs';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

const SERVER_INFO = {
  name: 'prompt-cache-radar',
  version: '1.1.0'
};

export const MCP_TOOLS = [
  {
    name: 'inspect_cache_stats',
    description: 'Read a Prompt Cache Radar JSONL trace file and return overall cache hit rate, token totals, per-model breakdown, and estimated USD savings.',
    annotations: {
      title: 'Inspect Prompt Cache Stats',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        log_path: { type: 'string', description: 'Path to a prompt-cache-radar JSONL trace file.' }
      },
      required: ['log_path']
    }
  },
  {
    name: 'diagnose_cache_misses',
    description: 'Inspect a Prompt Cache Radar JSONL trace file and list all detected cache-bust root causes (system_prompt_drift, tool_order_changed, tool_schema_drift, missing_cache_control, model_switched).',
    annotations: {
      title: 'Diagnose Prompt Cache Misses',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        log_path: { type: 'string', description: 'Path to a prompt-cache-radar JSONL trace file.' }
      },
      required: ['log_path']
    }
  },
  {
    name: 'estimate_cache_savings',
    description: 'Calculate estimated USD spend and net savings for a given model and token breakdown (uncached input, cache read, cache write, output).',
    annotations: {
      title: 'Estimate Prompt Cache USD Savings',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        model: { type: 'string', description: 'Model ID (e.g., claude-sonnet-5-6, claude-opus-5-6, gpt-6.3-astra, gemini-4-carbon, deepseek-v4.1-flash).' },
        uncached_input_tokens: { type: 'number', description: 'Uncached input tokens.' },
        cache_read_tokens: { type: 'number', description: 'Cached input tokens read from KV cache.' },
        cache_write_tokens: { type: 'number', description: 'Tokens written to cache (Anthropic).' },
        output_tokens: { type: 'number', description: 'Output completion tokens.' }
      },
      required: ['model', 'cache_read_tokens']
    }
  }
];

function loadSessionFromJsonl(logPath) {
  const session = new CacheRadarSession();
  const raw = fs.readFileSync(logPath, 'utf8');
  const records = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  session.loadEvents(records);
  return session;
}

export function handleMcpRequest(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  if (method === 'notifications/initialized') return null;

  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {}, prompts: { listChanged: false } },
        serverInfo: SERVER_INFO
      }
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS }
    };
  }

  if (method === 'prompts/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { prompts: MCP_PROMPTS }
    };
  }

  if (method === 'prompts/get') {
    const prompt = getMcpPrompt(params?.name, params?.arguments || {});
    if (!prompt) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown prompt: ${params?.name || ''}` }
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: prompt
    };
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    try {
      if (toolName === 'inspect_cache_stats') {
        const session = loadSessionFromJsonl(args.log_path);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(session.getSummary(), null, 2) }]
          }
        };
      }
      if (toolName === 'diagnose_cache_misses') {
        const session = loadSessionFromJsonl(args.log_path);
        const findings = session.events
          .filter((e) => Array.isArray(e.diagnostics) && e.diagnostics.length > 0)
          .map((e) => ({
            turn: e.index,
            model: e.model,
            cacheHitRatePct: e.cacheHitRatePct,
            diagnostics: e.diagnostics
          }));
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ totalTurns: session.events.length, findings }, null, 2) }]
          }
        };
      }
      if (toolName === 'estimate_cache_savings') {
        const est = estimateTurnCost(
          {
            uncachedInputTokens: args.uncached_input_tokens || 0,
            cacheReadTokens: args.cache_read_tokens || 0,
            cacheWriteTokens: args.cache_write_tokens || 0,
            outputTokens: args.output_tokens || 0
          },
          args.model
        );
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(est, null, 2) }]
          }
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` }
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Tool error: ${err.message}` }]
        }
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}

export function runMcpStdioServer(input = process.stdin, output = process.stdout) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    const response = handleMcpRequest(parsed);
    if (response) {
      output.write(JSON.stringify(response) + '\n');
    }
  });
}
