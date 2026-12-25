/**
 * Reference per-1M-token USD pricing used for estimating prompt-cache savings.
 * Users can override rates via --rates <json-file> or custom lookup maps.
 */
export const DEFAULT_RATES_PER_MILLION = {
  // 2026-12 frontier & public reference rates (input, cacheRead, cacheWrite, output in USD / 1M tokens)
  'claude-opus-5-6': { input: 5.0, cacheRead: 0.5, cacheWrite: 6.25, output: 25.0 },
  'claude-sonnet-5-6': { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0 },
  'claude-opus-4-8': { input: 5.0, cacheRead: 0.5, cacheWrite: 6.25, output: 25.0 },
  'claude-fable-5': { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0 },
  'gpt-6.3-astra': { input: 2.5, cacheRead: 0.25, cacheWrite: 2.5, output: 10.0 },
  'gpt-6.2-sol': { input: 2.0, cacheRead: 0.2, cacheWrite: 2.0, output: 8.0 },
  'gpt-6.2-astra': { input: 1.5, cacheRead: 0.15, cacheWrite: 1.5, output: 6.0 },
  'gpt-5.6-sol': { input: 2.0, cacheRead: 0.2, cacheWrite: 2.0, output: 8.0 },
  'gpt-5.6-luna': { input: 0.5, cacheRead: 0.05, cacheWrite: 0.5, output: 2.0 },
  'gpt-5.6-terra': { input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 5.0 },
  'gemini-4-carbon': { input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 10.0 },
  'gemini-4-argon': { input: 0.75, cacheRead: 0.075, cacheWrite: 0.75, output: 4.5 },
  'gemini-3.8-flash': { input: 0.3, cacheRead: 0.03, cacheWrite: 0.3, output: 2.5 },
  'deepseek-v4-pro': { input: 0.28, cacheRead: 0.028, cacheWrite: 0.28, output: 0.42 },
  'deepseek-v4.1-flash': { input: 0.2, cacheRead: 0.02, cacheWrite: 0.2, output: 0.35 },
  'glm-5.3-flash': { input: 0.4, cacheRead: 0.04, cacheWrite: 0.4, output: 1.2 },
  'glm-5.2': { input: 0.5, cacheRead: 0.05, cacheWrite: 0.5, output: 1.5 },
  'kimi-k3': { input: 0.6, cacheRead: 0.06, cacheWrite: 0.6, output: 2.0 },
  'kimi-k2.7-code': { input: 0.5, cacheRead: 0.05, cacheWrite: 0.5, output: 1.8 },
  'qwen-3.8-max': { input: 0.8, cacheRead: 0.08, cacheWrite: 0.8, output: 3.2 },
  'minimax-m3': { input: 0.45, cacheRead: 0.045, cacheWrite: 0.45, output: 1.6 },
  default: { input: 2.0, cacheRead: 0.2, cacheWrite: 2.5, output: 8.0 }
};

/**
 * Resolve token pricing for a model ID by exact or prefix match.
 */
export function resolveRates(modelId = '', customRates = {}) {
  const normalized = String(modelId || '').toLowerCase().trim();
  const merged = { ...DEFAULT_RATES_PER_MILLION, ...customRates };
  if (normalized && merged[normalized]) {
    return { matched: normalized, ...merged[normalized] };
  }
  for (const [key, rates] of Object.entries(merged)) {
    if (key !== 'default' && normalized.includes(key.toLowerCase())) {
      return { matched: key, ...rates };
    }
  }
  return { matched: 'default', ...merged.default };
}

/**
 * Estimate actual USD cost vs uncached baseline USD cost for a single call.
 *
 * For Anthropic:
 *   input_tokens = uncached input tokens
 *   cache_read_input_tokens = cache hit tokens
 *   cache_creation_input_tokens = cache write tokens
 *   baseline uncached input = input_tokens + cache_read_input_tokens + cache_creation_input_tokens
 *
 * For OpenAI / Responses:
 *   total_input = prompt_tokens (already includes cached_tokens)
 *   uncached_input = max(0, total_input - cache_read_tokens)
 */
export function estimateTurnCost(usage, modelId, customRates = {}) {
  const rates = resolveRates(modelId, customRates);
  const uncachedInput = Math.max(0, Number(usage.uncachedInputTokens || 0));
  const cacheRead = Math.max(0, Number(usage.cacheReadTokens || 0));
  const cacheWrite = Math.max(0, Number(usage.cacheWriteTokens || 0));
  const output = Math.max(0, Number(usage.outputTokens || 0));

  const totalInput = uncachedInput + cacheRead + cacheWrite;
  const actualInputCost =
    (uncachedInput * rates.input +
      cacheRead * rates.cacheRead +
      cacheWrite * rates.cacheWrite) /
    1_000_000;
  const baselineInputCost = (totalInput * rates.input) / 1_000_000;
  const outputCost = (output * rates.output) / 1_000_000;

  const actualTotalCost = actualInputCost + outputCost;
  const baselineTotalCost = baselineInputCost + outputCost;
  const netSavingsUsd = baselineTotalCost - actualTotalCost;

  return {
    rateModel: rates.matched,
    totalInputTokens: totalInput,
    actualUsd: roundUsd(actualTotalCost),
    baselineUsd: roundUsd(baselineTotalCost),
    netSavingsUsd: roundUsd(netSavingsUsd)
  };
}

function roundUsd(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}
