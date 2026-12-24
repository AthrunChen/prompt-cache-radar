/**
 * Reference per-1M-token USD pricing used for estimating prompt-cache savings.
 * Users can override rates via --rates <json-file> or custom lookup maps.
 */
export const DEFAULT_RATES_PER_MILLION = {
  // Public reference rates (input, cacheRead, cacheWrite, output in USD / 1M tokens)
  'claude-opus-4-8': { input: 5.0, cacheRead: 0.5, cacheWrite: 6.25, output: 25.0 },
  'claude-fable-5': { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0 },
  'claude-sonnet-4': { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0 },
  'claude-haiku-4': { input: 0.8, cacheRead: 0.08, cacheWrite: 1.0, output: 4.0 },
  'gpt-5.6-sol': { input: 2.0, cacheRead: 0.2, cacheWrite: 2.0, output: 8.0 },
  'gpt-5.6-luna': { input: 0.5, cacheRead: 0.05, cacheWrite: 0.5, output: 2.0 },
  'gpt-5.6-terra': { input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 5.0 },
  'deepseek-v4-pro': { input: 0.28, cacheRead: 0.028, cacheWrite: 0.28, output: 0.42 },
  'glm-5.2': { input: 0.5, cacheRead: 0.05, cacheWrite: 0.5, output: 1.5 },
  'kimi-k3': { input: 0.6, cacheRead: 0.06, cacheWrite: 0.6, output: 2.0 },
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
