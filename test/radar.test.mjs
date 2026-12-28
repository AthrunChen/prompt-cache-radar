import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CacheRadarSession,
  extractUsageFromJson,
  extractUsageFromSse,
  fingerprintRequest
} from '../src/analyzer.mjs';
import { estimateTurnCost } from '../src/pricing.mjs';
import { createRadarProxyServer } from '../src/proxy.mjs';
import { handleMcpRequest } from '../src/mcp.mjs';

test('extractUsageFromJson parses Anthropic, OpenAI Chat, and OpenAI Responses', () => {
  const anth = extractUsageFromJson('anthropic', {
    model: 'claude-fable-5',
    usage: { input_tokens: 400, cache_read_input_tokens: 9600, cache_creation_input_tokens: 0, output_tokens: 150 }
  });
  assert.deepEqual(anth, {
    model: 'claude-fable-5',
    uncachedInputTokens: 400,
    cacheReadTokens: 9600,
    cacheWriteTokens: 0,
    outputTokens: 150
  });

  const oaiChat = extractUsageFromJson('openai-chat', {
    model: 'deepseek-v4-pro',
    usage: {
      prompt_tokens: 5000,
      completion_tokens: 200,
      prompt_tokens_details: { cached_tokens: 4000 }
    }
  });
  assert.deepEqual(oaiChat, {
    model: 'deepseek-v4-pro',
    uncachedInputTokens: 1000,
    cacheReadTokens: 4000,
    cacheWriteTokens: 0,
    outputTokens: 200
  });

  const oaiResp = extractUsageFromJson('openai-responses', {
    model: 'gpt-5.6-sol',
    usage: {
      input_tokens: 2500,
      output_tokens: 100,
      input_tokens_details: { cached_tokens: 2000 }
    }
  });
  assert.deepEqual(oaiResp, {
    model: 'gpt-5.6-sol',
    uncachedInputTokens: 500,
    cacheReadTokens: 2000,
    cacheWriteTokens: 0,
    outputTokens: 100
  });
});

test('extractUsageFromSse parses Anthropic message_start+message_delta and OpenAI SSE streams', () => {
  const anthropicSse = [
    'event: message_start',
    'data: {"type":"message_start","message":{"model":"claude-fable-5","usage":{"input_tokens":300,"cache_read_input_tokens":12000,"cache_creation_input_tokens":0,"output_tokens":1}}}',
    '',
    'event: message_delta',
    'data: {"type":"message_delta","usage":{"output_tokens":245}}',
    ''
  ].join('\n');

  const parsedAnth = extractUsageFromSse('anthropic', anthropicSse);
  assert.deepEqual(parsedAnth, {
    model: 'claude-fable-5',
    uncachedInputTokens: 300,
    cacheReadTokens: 12000,
    cacheWriteTokens: 0,
    outputTokens: 245
  });

  const responsesSse = [
    'event: response.completed',
    'data: {"type":"response.completed","response":{"model":"gpt-5.6-sol","usage":{"input_tokens":4000,"output_tokens":80,"input_tokens_details":{"cached_tokens":3600}}}}',
    ''
  ].join('\n');

  const parsedResp = extractUsageFromSse('openai-responses', responsesSse);
  assert.deepEqual(parsedResp, {
    model: 'gpt-5.6-sol',
    uncachedInputTokens: 400,
    cacheReadTokens: 3600,
    cacheWriteTokens: 0,
    outputTokens: 80
  });
});

test('CacheRadarSession diagnoses missing_cache_control, system_prompt_drift, tool_order_changed, and model_switched', () => {
  const session = new CacheRadarSession();
  const tools = [
    { name: 'read_file', input_schema: { type: 'object' } },
    { name: 'grep', input_schema: { type: 'object' } }
  ];

  const t1 = session.recordTurn({
    pathname: '/v1/messages',
    fingerprint: fingerprintRequest('/v1/messages', {
      model: 'claude-fable-5',
      system: [{ type: 'text', text: 'Base instructions' }],
      tools,
      messages: [{ role: 'user', content: 'Hello' }]
    }),
    usage: { model: 'claude-fable-5', uncachedInputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50 }
  });
  assert.ok(t1.diagnostics.some((d) => d.code === 'missing_cache_control'));

  const t2 = session.recordTurn({
    pathname: '/v1/messages',
    fingerprint: fingerprintRequest('/v1/messages', {
      model: 'claude-opus-4-8',
      system: [{ type: 'text', text: 'Base instructions + live timestamp', cache_control: { type: 'ephemeral' } }],
      tools: [...tools].reverse(),
      messages: [{ role: 'user', content: 'Next' }]
    }),
    usage: { model: 'claude-opus-4-8', uncachedInputTokens: 2500, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 60 }
  });
  const codes = t2.diagnostics.map((d) => d.code);
  assert.ok(codes.includes('model_switched'));
  assert.ok(codes.includes('system_prompt_drift'));
  assert.ok(codes.includes('tool_order_changed'));
});

test('estimateTurnCost computes positive savings on high cache read hits across frontier models', () => {
  const est = estimateTurnCost(
    { uncachedInputTokens: 1000, cacheReadTokens: 99_000, cacheWriteTokens: 0, outputTokens: 500 },
    'claude-sonnet-5-6'
  );
  assert.equal(est.rateModel, 'claude-sonnet-5-6');
  assert.ok(est.netSavingsUsd > 0.25, `expected savings > $0.25, got ${est.netSavingsUsd}`);
  assert.ok(est.actualUsd < est.baselineUsd);

  for (const modelId of ['claude-opus-5-6', 'gpt-6.3-astra', 'gemini-4-carbon', 'deepseek-v4.1-flash', 'glm-5.3-flash', 'qwen-3.8-max', 'minimax-m3']) {
    const r = estimateTurnCost({ uncachedInputTokens: 1000, cacheReadTokens: 50_000, cacheWriteTokens: 0, outputTokens: 200 }, modelId);
    assert.equal(r.rateModel, modelId);
    assert.ok(r.netSavingsUsd > 0);
  }
});

test('end-to-end proxy forwards SSE + JSON, records stats, and never leaks auth secrets to logs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-test-'));
  const logFile = path.join(tmpDir, 'trace.jsonl');
  const seenAuth = [];

  const upstream = http.createServer((req, res) => {
    seenAuth.push(req.headers.authorization || req.headers['x-api-key'] || '');
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"id":"c1","model":"deepseek-v4-pro","choices":[{"delta":{"content":"PONG"}}]}\n\n');
      res.write('data: {"id":"c1","model":"deepseek-v4-pro","choices":[],"usage":{"prompt_tokens":2000,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":1600}}}\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  const { server: proxy } = createRadarProxyServer({
    upstream: `http://127.0.0.1:${upstreamPort}`,
    logFile
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const proxyPort = proxy.address().port;

  try {
    const sentinelKey = 'Bearer sk-never-persist-sentinel-12345';
    const res = await fetch(`http://127.0.0.1:${proxyPort}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: sentinelKey
      },
      body: JSON.stringify({
        model: 'deepseek-v4-pro',
        stream: true,
        messages: [
          { role: 'system', content: 'Static system prompt' },
          { role: 'user', content: 'Say PONG' }
        ]
      })
    });
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.ok(bodyText.includes('PONG'));
    assert.equal(seenAuth[0], sentinelKey);

    const statsRes = await fetch(`http://127.0.0.1:${proxyPort}/_radar/stats`);
    const statsJson = await statsRes.json();
    assert.equal(statsJson.summary.turns, 1);
    assert.equal(statsJson.summary.overallHitRatePct, 80);
    assert.ok(!JSON.stringify(statsJson).includes('sk-never-persist-sentinel-12345'));

    const persistedLog = fs.readFileSync(logFile, 'utf8');
    assert.ok(!persistedLog.includes('sk-never-persist-sentinel-12345'));
    assert.ok(persistedLog.includes('"cacheReadTokens":1600'));

    const healthRes = await fetch(`http://127.0.0.1:${proxyPort}/_radar/health`);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.turns, 1);

    // Verify MCP tools against the recorded JSONL log
    const initResp = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    assert.equal(initResp.result.serverInfo.name, 'prompt-cache-radar');
    assert.equal(initResp.result.protocolVersion, '2025-03-26');
    const listResp = handleMcpRequest({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
    assert.equal(listResp.result.tools.length, 3);
    for (const tool of listResp.result.tools) {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.inputSchema.additionalProperties, false);
    }
    const srv = JSON.parse(fs.readFileSync(path.resolve('server.json'), 'utf8'));
    assert.equal(srv.name, 'io.github.AthrunChen/prompt-cache-radar');
    assert.equal(srv.packages[0].registryType, 'mcpb');
    assert.match(srv.packages[0].fileSha256, /^[a-f0-9]{64}$/);

    const statsTool = handleMcpRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'inspect_cache_stats', arguments: { log_path: logFile } }
    });
    const mcpSummary = JSON.parse(statsTool.result.content[0].text);
    assert.equal(mcpSummary.overallHitRatePct, 80);

    const savingsTool = handleMcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'estimate_cache_savings',
        arguments: { model: 'deepseek-v4-pro', uncached_input_tokens: 400, cache_read_tokens: 1600, output_tokens: 50 }
      }
    });
    const mcpSavings = JSON.parse(savingsTool.result.content[0].text);
    assert.ok(mcpSavings.netSavingsUsd > 0);
  } finally {
    proxy.close();
    upstream.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP prompts/list & prompts/get expose 3 coding-agent cache audit prompts', () => {
  const initResp = handleMcpRequest({ jsonrpc: '2.0', id: 20, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.deepEqual(initResp.result.capabilities.prompts, { listChanged: false });

  const listResp = handleMcpRequest({ jsonrpc: '2.0', id: 21, method: 'prompts/list' });
  assert.equal(listResp.result.prompts.length, 3);
  assert.deepEqual(
    listResp.result.prompts.map((p) => p.name),
    ['audit_coding_agent_cache_trace', 'fix_claude_code_prompt_cache_bust', 'model_cache_savings_benchmark']
  );

  const got = handleMcpRequest({
    jsonrpc: '2.0',
    id: 22,
    method: 'prompts/get',
    params: {
      name: 'audit_coding_agent_cache_trace',
      arguments: {
        log_path: './examples/coding-agent-cache-bust-sample.jsonl',
        target_hit_rate_pct: '90'
      }
    }
  });
  assert.equal(got.result.messages.length, 1);
  assert.match(got.result.messages[0].content.text, /90%/);
  assert.match(got.result.messages[0].content.text, /utm_campaign=prompt-cache-radar/);

  const unknown = handleMcpRequest({
    jsonrpc: '2.0',
    id: 23,
    method: 'prompts/get',
    params: { name: 'nonexistent_prompt' }
  });
  assert.equal(unknown.error.code, -32602);
});

test('bundled sample JSONL trace and MCP client configs validate cleanly offline', () => {
  for (const cfg of ['claude-desktop.json', 'cursor-mcp.json', 'cline-mcp.json', 'docker-ghcr-mcp.json']) {
    const parsed = JSON.parse(fs.readFileSync(path.resolve('configs', cfg), 'utf8'));
    assert.ok(parsed.mcpServers['prompt-cache-radar'], `${cfg} missing prompt-cache-radar entry`);
  }

  const samplePath = path.resolve('examples/coding-agent-cache-bust-sample.jsonl');
  const statsRes = handleMcpRequest({
    jsonrpc: '2.0',
    id: 30,
    method: 'tools/call',
    params: { name: 'inspect_cache_stats', arguments: { log_path: samplePath } }
  });
  const summary = JSON.parse(statsRes.result.content[0].text);
  assert.equal(summary.turns, 4);
  assert.ok(summary.netSavingsUsd > 0.09);

  const diagRes = handleMcpRequest({
    jsonrpc: '2.0',
    id: 31,
    method: 'tools/call',
    params: { name: 'diagnose_cache_misses', arguments: { log_path: samplePath } }
  });
  const diag = JSON.parse(diagRes.result.content[0].text);
  assert.equal(diag.totalTurns, 4);
  assert.equal(diag.findings.length, 2);
});
