import crypto from 'node:crypto';
import { estimateTurnCost } from './pricing.mjs';

function sha256Short(value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return crypto.createHash('sha256').update(serialized).digest('hex').slice(0, 12);
}

/**
 * Detect API wire format from request path and payload structure.
 */
export function detectProtocol(pathname = '', reqBody = null) {
  const p = String(pathname || '').toLowerCase();
  if (p.includes('/messages')) return 'anthropic';
  if (p.includes('/responses')) return 'openai-responses';
  if (p.includes('/chat/completions')) return 'openai-chat';
  if (reqBody && typeof reqBody === 'object') {
    if (Array.isArray(reqBody.input) || typeof reqBody.instructions === 'string') {
      return 'openai-responses';
    }
    if (reqBody.anthropic_version || Array.isArray(reqBody.system)) {
      return 'anthropic';
    }
  }
  return 'openai-chat';
}

/**
 * Count Anthropic explicit cache_control breakpoints across system, tools, and messages.
 */
export function countCacheControlBreakpoints(reqBody) {
  if (!reqBody || typeof reqBody !== 'object') return 0;
  let count = 0;

  if (Array.isArray(reqBody.system)) {
    for (const block of reqBody.system) {
      if (block && typeof block === 'object' && block.cache_control) count++;
    }
  }
  if (Array.isArray(reqBody.tools)) {
    for (const tool of reqBody.tools) {
      if (tool && typeof tool === 'object' && tool.cache_control) count++;
    }
  }
  if (Array.isArray(reqBody.messages)) {
    for (const msg of reqBody.messages) {
      if (msg && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && typeof block === 'object' && block.cache_control) count++;
        }
      }
    }
  }
  return count;
}

/**
 * Extract privacy-safe structural fingerprints from a request body without retaining prompt text.
 */
export function fingerprintRequest(pathname, reqBody) {
  const protocol = detectProtocol(pathname, reqBody);
  const body = reqBody && typeof reqBody === 'object' ? reqBody : {};

  let systemSource = '';
  if (protocol === 'anthropic') {
    systemSource = body.system ?? '';
  } else if (protocol === 'openai-responses') {
    systemSource = body.instructions ?? '';
  } else if (Array.isArray(body.messages)) {
    const sysMsgs = body.messages.filter((m) => m && (m.role === 'system' || m.role === 'developer'));
    systemSource = sysMsgs;
  }

  const tools = Array.isArray(body.tools) ? body.tools : [];
  const toolNames = tools.map((t) => {
    if (!t || typeof t !== 'object') return '';
    if (typeof t.name === 'string') return t.name;
    if (t.function && typeof t.function.name === 'string') return t.function.name;
    return String(t.type || '');
  });

  // Order-sensitive hash vs sorted set hash lets us distinguish reordering from schema edits
  const toolsOrderedHash = tools.length > 0 ? sha256Short(tools) : null;
  const toolsSortedHash =
    tools.length > 0
      ? sha256Short(
          [...tools].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
        )
      : null;

  const messageCount = Array.isArray(body.messages)
    ? body.messages.length
    : Array.isArray(body.input)
      ? body.input.length
      : 0;

  return {
    protocol,
    model: typeof body.model === 'string' ? body.model : 'unknown',
    stream: Boolean(body.stream),
    messageCount,
    toolCount: tools.length,
    toolNames,
    systemHash: systemSource ? sha256Short(systemSource) : null,
    toolsOrderedHash,
    toolsSortedHash,
    cacheBreakpoints: countCacheControlBreakpoints(body),
    promptCacheKey: typeof body.prompt_cache_key === 'string' ? sha256Short(body.prompt_cache_key) : null
  };
}

/**
 * Normalize token usage from a JSON response body (Anthropic, OpenAI Chat, OpenAI Responses).
 */
export function extractUsageFromJson(protocol, payload) {
  if (!payload || typeof payload !== 'object') return null;

  // Anthropic Messages response
  if (protocol === 'anthropic' || (payload.usage && ('cache_read_input_tokens' in payload.usage || 'cache_creation_input_tokens' in payload.usage))) {
    const u = payload.usage || {};
    const uncachedInputTokens = Number(u.input_tokens || 0);
    const cacheReadTokens = Number(u.cache_read_input_tokens || 0);
    const cacheWriteTokens = Number(u.cache_creation_input_tokens || 0);
    const outputTokens = Number(u.output_tokens || 0);
    if (uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0) return null;
    return {
      model: payload.model || null,
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens
    };
  }

  // OpenAI Responses response
  const respObj = payload.response && typeof payload.response === 'object' ? payload.response : payload;
  if (respObj.usage && ('input_tokens' in respObj.usage || 'input_tokens_details' in respObj.usage)) {
    const u = respObj.usage;
    const totalInput = Number(u.input_tokens || 0);
    const cacheReadTokens = Number(u.input_tokens_details?.cached_tokens || 0);
    const uncachedInputTokens = Math.max(0, totalInput - cacheReadTokens);
    const outputTokens = Number(u.output_tokens || 0);
    if (totalInput + outputTokens === 0) return null;
    return {
      model: respObj.model || payload.model || null,
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens: 0,
      outputTokens
    };
  }

  // OpenAI Chat Completions response
  if (payload.usage && ('prompt_tokens' in payload.usage || 'prompt_tokens_details' in payload.usage)) {
    const u = payload.usage;
    const totalInput = Number(u.prompt_tokens || 0);
    const cacheReadTokens = Number(
      u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0
    );
    const uncachedInputTokens = Math.max(0, totalInput - cacheReadTokens);
    const outputTokens = Number(u.completion_tokens || 0);
    if (totalInput + outputTokens === 0) return null;
    return {
      model: payload.model || null,
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens: 0,
      outputTokens
    };
  }

  return null;
}

/**
 * Parse accumulated SSE stream text into normalized usage across Anthropic & OpenAI protocols.
 */
export function extractUsageFromSse(protocol, sseText) {
  const lines = String(sseText || '').split(/\r?\n/);
  let model = null;
  let uncachedInputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let found = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') continue;

    let evt;
    try {
      evt = JSON.parse(dataStr);
    } catch {
      continue;
    }

    // Anthropic SSE: message_start carries input + cache tokens; message_delta carries final output tokens
    if (evt.type === 'message_start' && evt.message) {
      if (evt.message.model) model = evt.message.model;
      const u = evt.message.usage;
      if (u) {
        uncachedInputTokens = Number(u.input_tokens || 0);
        cacheReadTokens = Number(u.cache_read_input_tokens || 0);
        cacheWriteTokens = Number(u.cache_creation_input_tokens || 0);
        if (u.output_tokens !== undefined) outputTokens = Number(u.output_tokens || 0);
        found = true;
      }
      continue;
    }
    if (evt.type === 'message_delta' && evt.usage) {
      if (evt.usage.output_tokens !== undefined) {
        outputTokens = Math.max(outputTokens, Number(evt.usage.output_tokens || 0));
        found = true;
      }
      if (evt.usage.cache_read_input_tokens !== undefined) {
        cacheReadTokens = Number(evt.usage.cache_read_input_tokens || 0);
      }
      if (evt.usage.cache_creation_input_tokens !== undefined) {
        cacheWriteTokens = Number(evt.usage.cache_creation_input_tokens || 0);
      }
      continue;
    }

    // OpenAI Responses SSE: response.completed carries full usage
    if (evt.type === 'response.completed' && evt.response) {
      const extracted = extractUsageFromJson('openai-responses', evt.response);
      if (extracted) {
        model = extracted.model || model;
        uncachedInputTokens = extracted.uncachedInputTokens;
        cacheReadTokens = extracted.cacheReadTokens;
        cacheWriteTokens = extracted.cacheWriteTokens;
        outputTokens = extracted.outputTokens;
        found = true;
      }
      continue;
    }

    // OpenAI Chat Completions SSE chunk with usage
    if (evt.model && !model) model = evt.model;
    if (evt.usage) {
      const extracted = extractUsageFromJson(protocol, evt);
      if (extracted) {
        model = extracted.model || model;
        uncachedInputTokens = extracted.uncachedInputTokens;
        cacheReadTokens = extracted.cacheReadTokens;
        cacheWriteTokens = extracted.cacheWriteTokens;
        outputTokens = extracted.outputTokens;
        found = true;
      }
    }
  }

  if (!found) return null;
  return {
    model,
    uncachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens
  };
}

/**
 * Stateful session tracker recording sanitized cache events and diagnosing prefix drift.
 */
export class CacheRadarSession {
  constructor(options = {}) {
    this.customRates = options.customRates || {};
    this.events = [];
    this.lastFingerprint = null;
  }

  recordTurn({
    timestamp = new Date().toISOString(),
    pathname = '/v1/chat/completions',
    statusCode = 200,
    latencyMs = 0,
    fingerprint,
    usage
  }) {
    const fp = fingerprint || fingerprintRequest(pathname, {});
    const resolvedUsage = usage || {
      model: fp.model,
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0
    };
    const model = resolvedUsage.model || fp.model || 'unknown';
    const totalInputTokens =
      Number(resolvedUsage.uncachedInputTokens || 0) +
      Number(resolvedUsage.cacheReadTokens || 0) +
      Number(resolvedUsage.cacheWriteTokens || 0);
    const hitRate =
      totalInputTokens > 0
        ? Math.round((Number(resolvedUsage.cacheReadTokens || 0) / totalInputTokens) * 10000) / 100
        : 0;

    const diagnostics = this.#diagnose(fp, resolvedUsage, totalInputTokens, hitRate);
    const cost = estimateTurnCost(resolvedUsage, model, this.customRates);

    const record = {
      index: this.events.length + 1,
      timestamp,
      protocol: fp.protocol,
      pathname,
      model,
      statusCode,
      latencyMs: Math.round(latencyMs),
      stream: fp.stream,
      messageCount: fp.messageCount,
      toolCount: fp.toolCount,
      cacheBreakpoints: fp.cacheBreakpoints,
      systemHash: fp.systemHash,
      toolsOrderedHash: fp.toolsOrderedHash,
      usage: {
        uncachedInputTokens: Number(resolvedUsage.uncachedInputTokens || 0),
        cacheReadTokens: Number(resolvedUsage.cacheReadTokens || 0),
        cacheWriteTokens: Number(resolvedUsage.cacheWriteTokens || 0),
        outputTokens: Number(resolvedUsage.outputTokens || 0),
        totalInputTokens
      },
      cacheHitRatePct: hitRate,
      cost,
      diagnostics
    };

    this.events.push(record);
    this.lastFingerprint = { ...fp, model };
    return record;
  }

  #diagnose(fp, usage, totalInputTokens, hitRate) {
    const issues = [];
    const prev = this.lastFingerprint;

    if (fp.protocol === 'anthropic' && fp.cacheBreakpoints === 0 && totalInputTokens >= 1024) {
      issues.push({
        code: 'missing_cache_control',
        severity: 'high',
        message: 'Anthropic request >=1024 input tokens has 0 cache_control breakpoints; add ephemeral cache_control to system prompt and last static tool.'
      });
    }

    if (prev && prev.protocol === fp.protocol) {
      if (prev.model !== fp.model) {
        issues.push({
          code: 'model_switched',
          severity: 'medium',
          message: `Model switched from ${prev.model} to ${fp.model}, resetting model-scoped KV cache.`
        });
      }
      if (prev.systemHash && fp.systemHash && prev.systemHash !== fp.systemHash) {
        issues.push({
          code: 'system_prompt_drift',
          severity: 'high',
          message: 'System prompt hash changed between consecutive turns (often caused by injecting live timestamps or per-turn state before static instructions).'
        });
      }
      if (prev.toolsOrderedHash && fp.toolsOrderedHash && prev.toolsOrderedHash !== fp.toolsOrderedHash) {
        if (prev.toolsSortedHash === fp.toolsSortedHash) {
          issues.push({
            code: 'tool_order_changed',
            severity: 'high',
            message: 'Tool definitions are identical but their array order changed between turns; sort tools deterministically to preserve KV cache prefixes.'
          });
        } else {
          issues.push({
            code: 'tool_schema_drift',
            severity: 'medium',
            message: 'Tool schemas changed between turns, invalidating cached prompt prefixes after the tool block.'
          });
        }
      }
    }

    if (
      prev &&
      issues.length === 0 &&
      totalInputTokens >= 1024 &&
      Number(usage.cacheReadTokens || 0) === 0 &&
      hitRate === 0
    ) {
      issues.push({
        code: 'cold_or_expired_cache',
        severity: 'info',
        message: '0 cached input tokens with stable system/tools hashes (likely first warm-up turn, TTL expiration, or non-deterministic early message prefix).'
      });
    }

    return issues;
  }

  loadEvents(records = []) {
    for (const r of records) {
      if (r && typeof r === 'object' && r.usage) {
        this.events.push(r);
      }
    }
  }

  getSummary() {
    let totalInput = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalUncachedInput = 0;
    let totalOutput = 0;
    let totalActualUsd = 0;
    let totalBaselineUsd = 0;
    const issueCounts = {};
    const byModel = {};

    for (const evt of this.events) {
      const u = evt.usage || {};
      const c = evt.cost || {};
      totalInput += Number(u.totalInputTokens || 0);
      totalCacheRead += Number(u.cacheReadTokens || 0);
      totalCacheWrite += Number(u.cacheWriteTokens || 0);
      totalUncachedInput += Number(u.uncachedInputTokens || 0);
      totalOutput += Number(u.outputTokens || 0);
      totalActualUsd += Number(c.actualUsd || 0);
      totalBaselineUsd += Number(c.baselineUsd || 0);

      const m = evt.model || 'unknown';
      if (!byModel[m]) {
        byModel[m] = { turns: 0, totalInputTokens: 0, cacheReadTokens: 0, netSavingsUsd: 0 };
      }
      byModel[m].turns += 1;
      byModel[m].totalInputTokens += Number(u.totalInputTokens || 0);
      byModel[m].cacheReadTokens += Number(u.cacheReadTokens || 0);
      byModel[m].netSavingsUsd =
        Math.round((byModel[m].netSavingsUsd + Number(c.netSavingsUsd || 0)) * 1_000_000) /
        1_000_000;

      for (const d of evt.diagnostics || []) {
        issueCounts[d.code] = (issueCounts[d.code] || 0) + 1;
      }
    }

    const overallHitRatePct =
      totalInput > 0 ? Math.round((totalCacheRead / totalInput) * 10000) / 100 : 0;
    const netSavingsUsd = Math.round((totalBaselineUsd - totalActualUsd) * 1_000_000) / 1_000_000;
    const savingsPct =
      totalBaselineUsd > 0
        ? Math.round(((totalBaselineUsd - totalActualUsd) / totalBaselineUsd) * 10000) / 100
        : 0;

    return {
      turns: this.events.length,
      totalInputTokens: totalInput,
      uncachedInputTokens: totalUncachedInput,
      cacheReadTokens: totalCacheRead,
      cacheWriteTokens: totalCacheWrite,
      outputTokens: totalOutput,
      overallHitRatePct,
      actualUsd: Math.round(totalActualUsd * 1_000_000) / 1_000_000,
      baselineUsd: Math.round(totalBaselineUsd * 1_000_000) / 1_000_000,
      netSavingsUsd,
      savingsPct,
      issueCounts,
      byModel
    };
  }

  formatMarkdownReport() {
    const s = this.getSummary();
    const lines = [
      '# Prompt Cache Radar Report',
      '',
      `- **Turns inspected**: ${s.turns}`,
      `- **Overall cache hit rate**: ${s.overallHitRatePct}% (${s.cacheReadTokens.toLocaleString()} / ${s.totalInputTokens.toLocaleString()} input tokens)`,
      `- **Estimated spend**: $${s.actualUsd.toFixed(6)} actual vs $${s.baselineUsd.toFixed(6)} uncached baseline`,
      `- **Estimated net savings**: $${s.netSavingsUsd.toFixed(6)} (${s.savingsPct}%)`,
      ''
    ];

    const issueEntries = Object.entries(s.issueCounts);
    if (issueEntries.length > 0) {
      lines.push('## Detected Cache-Bust Causes', '');
      for (const [code, count] of issueEntries.sort((a, b) => b[1] - a[1])) {
        lines.push(`- \`${code}\`: ${count} turn(s)`);
      }
      lines.push('');
    } else {
      lines.push('## Detected Cache-Bust Causes', '', '- None detected — prompt prefixes stayed stable.', '');
    }

    lines.push('## Per-Model Breakdown', '', '| Model | Turns | Input Tokens | Cached Read | Hit Rate | Net Savings |', '| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const [model, m] of Object.entries(s.byModel)) {
      const hit =
        m.totalInputTokens > 0
          ? ((m.cacheReadTokens / m.totalInputTokens) * 100).toFixed(1) + '%'
          : '0.0%';
      lines.push(
        `| \`${model}\` | ${m.turns} | ${m.totalInputTokens.toLocaleString()} | ${m.cacheReadTokens.toLocaleString()} | ${hit} | $${m.netSavingsUsd.toFixed(6)} |`
      );
    }
    return lines.join('\n');
  }
}
