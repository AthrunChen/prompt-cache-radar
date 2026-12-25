#!/usr/bin/env node
import fs from 'node:fs';
import { CacheRadarSession, fingerprintRequest } from '../src/analyzer.mjs';
import { createRadarProxyServer } from '../src/proxy.mjs';
import { runMcpStdioServer } from '../src/mcp.mjs';

const VERSION = '1.1.0';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function printHelp() {
  console.log(`prompt-cache-radar v${VERSION}
Zero-dependency local diagnostic proxy & MCP server for Anthropic/OpenAI prompt caching.

USAGE
  prompt-cache-radar start [--port 8787] [--host 127.0.0.1] [--upstream https://api.ainestracloud.com] [--log trace.jsonl]
  prompt-cache-radar report <trace.jsonl> [--format md|json]
  prompt-cache-radar mcp
  prompt-cache-radar demo

EXAMPLES
  # Proxy Claude Code / Codex / Cline through local radar -> Ainestra Cloud
  prompt-cache-radar start --port 8787 --upstream https://api.ainestracloud.com --log session.jsonl

  # Inspect live session stats while running
  curl http://127.0.0.1:8787/_radar/stats

  # Render a Markdown scorecard from a saved session trace
  prompt-cache-radar report session.jsonl --format md
`);
}

function runDemo() {
  const session = new CacheRadarSession();
  const baseTools = [
    { name: 'read_file', input_schema: { type: 'object' } },
    { name: 'run_tests', input_schema: { type: 'object' } }
  ];

  session.recordTurn({
    pathname: '/v1/messages',
    latencyMs: 640,
    fingerprint: fingerprintRequest('/v1/messages', {
      model: 'claude-sonnet-5-6',
      system: [{ type: 'text', text: 'You are a senior engineer.', cache_control: { type: 'ephemeral' } }],
      tools: baseTools,
      messages: [{ role: 'user', content: 'Inspect auth middleware' }]
    }),
    usage: { model: 'claude-sonnet-5-6', uncachedInputTokens: 1200, cacheWriteTokens: 18000, cacheReadTokens: 0, outputTokens: 320 }
  });

  session.recordTurn({
    pathname: '/v1/messages',
    latencyMs: 410,
    fingerprint: fingerprintRequest('/v1/messages', {
      model: 'claude-sonnet-5-6',
      system: [{ type: 'text', text: 'You are a senior engineer.', cache_control: { type: 'ephemeral' } }],
      tools: baseTools,
      messages: [
        { role: 'user', content: 'Inspect auth middleware' },
        { role: 'assistant', content: 'Done.' },
        { role: 'user', content: 'Add unit tests' }
      ]
    }),
    usage: { model: 'claude-sonnet-5-6', uncachedInputTokens: 450, cacheWriteTokens: 0, cacheReadTokens: 19200, outputTokens: 510 }
  });

  session.recordTurn({
    pathname: '/v1/messages',
    latencyMs: 790,
    fingerprint: fingerprintRequest('/v1/messages', {
      model: 'claude-sonnet-5-6',
      system: [{ type: 'text', text: 'You are a senior engineer. Now=2026-12-25T00:15Z', cache_control: { type: 'ephemeral' } }],
      tools: [...baseTools].reverse(),
      messages: [{ role: 'user', content: 'Fix lint error' }]
    }),
    usage: { model: 'claude-sonnet-5-6', uncachedInputTokens: 19800, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 210 }
  });

  console.log(session.formatMarkdownReport());
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0] || 'help';

if (args.version || cmd === '--version' || cmd === '-v') {
  console.log(VERSION);
  process.exit(0);
}

if (cmd === 'help' || args.help || cmd === '--help') {
  printHelp();
  process.exit(0);
}

if (cmd === 'demo') {
  runDemo();
  process.exit(0);
}

if (cmd === 'mcp') {
  runMcpStdioServer();
} else if (cmd === 'report') {
  const filePath = args._[1];
  if (!filePath || !fs.existsSync(filePath)) {
    console.error('Error: provide an existing JSONL trace file path.');
    process.exit(1);
  }
  const session = new CacheRadarSession();
  const records = fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  session.loadEvents(records);

  if (args.format === 'json') {
    console.log(JSON.stringify(session.getSummary(), null, 2));
  } else {
    console.log(session.formatMarkdownReport());
  }
} else if (cmd === 'start') {
  const port = Number(args.port || 8787);
  const host = String(args.host || '127.0.0.1');
  const upstream = String(args.upstream || process.env.PROMPT_CACHE_RADAR_UPSTREAM || 'https://api.ainestracloud.com');
  const logFile = args.log ? String(args.log) : null;

  const { server } = createRadarProxyServer({
    upstream,
    logFile,
    onTurn: (turn) => {
      const alerts = turn.diagnostics.map((d) => d.code).join(',') || 'ok';
      console.log(
        `[#${turn.index}] ${turn.protocol} ${turn.model} status=${turn.statusCode} hit=${turn.cacheHitRatePct}% read=${turn.usage.cacheReadTokens} write=${turn.usage.cacheWriteTokens} saved=$${turn.cost.netSavingsUsd.toFixed(5)} diag=${alerts}`
      );
    }
  });

  server.listen(port, host, () => {
    console.log(`Prompt Cache Radar v${VERSION} listening on http://${host}:${port}`);
    console.log(`Forwarding to upstream: ${upstream}`);
    console.log(`Local stats:  http://${host}:${port}/_radar/stats`);
    console.log(`Local report: http://${host}:${port}/_radar/report`);
    if (logFile) console.log(`Trace log:    ${logFile}`);
  });
} else {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}
