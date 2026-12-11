/**
 * Server-only model usage accounting.
 * Persists token counts and estimated USD cost, never prompt/completion text.
 */
export interface ProviderUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  promptCacheHitTokens?: number | null;
  promptCacheMissTokens?: number | null;
}

export interface UsageAdminClient {
  from(table: string): {
    insert(row: Record<string, unknown>): PromiseLike<{ error: { code?: string } | null }>;
  };
}

export interface UsageEventInput {
  userId: string;
  sessionId: string;
  turnId: string;
  model: string;
  callKind: "main" | "memory" | "verification" | "other";
  usage: ProviderUsage;
  durationMs?: number | null;
  occurredAt?: Date;
}

const FLASH_OFF_PEAK = {
  cacheHit: 0.003,
  cacheMiss: 0.15,
  output: 0.60,
};
const FLASH_PEAK_MULTIPLIER = 2;

function pricingTier(at: Date): "off_peak" | "peak" {
  const day = at.getUTCDay(); // 0 Sunday, 6 Saturday
  const hour = at.getUTCHours();
  const weekday = day >= 1 && day <= 5;
  const peakWindow = (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
  // Conservatively classify weekday peak windows as peak, including Chinese
  // public holidays: this can slightly overestimate, never understate, cost.
  return weekday && peakWindow ? "peak" : "off_peak";
}

function nonNegativeInteger(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

export function estimateDeepSeekCostUsd(
  model: string,
  usage: ProviderUsage,
  tier: "off_peak" | "peak",
): number | null {
  if (usage.promptTokens === null || usage.completionTokens === null) return null;

  const rates = model === "deepseek-flash"
    ? FLASH_OFF_PEAK
    : model === "deepseek-v4-pro"
    ? { cacheHit: 0.022, cacheMiss: 0.66, output: 1.98 }
    : null;
  if (!rates) return null;

  const multiplier = tier === "peak" ? FLASH_PEAK_MULTIPLIER : 1;
  const prompt = nonNegativeInteger(usage.promptTokens) ?? 0;
  const output = nonNegativeInteger(usage.completionTokens) ?? 0;
  const hit = Math.min(prompt, nonNegativeInteger(usage.promptCacheHitTokens) ?? 0);
  const miss = Math.max(0, prompt - hit);
  const cost = (
    hit * rates.cacheHit +
    miss * rates.cacheMiss +
    output * rates.output
  ) * multiplier / 1_000_000;
  return Number(cost.toFixed(8));
}

export async function recordModelUsage(
  admin: UsageAdminClient,
  event: UsageEventInput,
): Promise<{ recorded: boolean; estimatedCostUsd: number | null }> {
  const occurredAt = event.occurredAt ?? new Date();
  const tier = pricingTier(occurredAt);
  const estimatedCostUsd = estimateDeepSeekCostUsd(event.model, event.usage, tier);
  const promptTokens = nonNegativeInteger(event.usage.promptTokens);
  const completionTokens = nonNegativeInteger(event.usage.completionTokens);
  const cacheHitTokens = nonNegativeInteger(event.usage.promptCacheHitTokens);
  const cacheMissTokens = nonNegativeInteger(event.usage.promptCacheMissTokens);

  try {
    const { error } = await admin.from("model_usage_events").insert({
      user_id: event.userId,
      session_id: event.sessionId,
      turn_id: event.turnId,
      provider: event.model.toLowerCase().includes("gemini") ? "gemini" : "deepseek",
      model: event.model,
      call_kind: event.callKind,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: nonNegativeInteger(event.usage.totalTokens),
      prompt_cache_hit_tokens: cacheHitTokens,
      prompt_cache_miss_tokens: cacheMissTokens,
      pricing_tier: tier,
      estimated_cost_usd: estimatedCostUsd,
      duration_ms: nonNegativeInteger(event.durationMs ?? null),
      created_at: occurredAt.toISOString(),
  });

    if (error) {
      // Telemetry failure must not leak provider data or fail an otherwise valid turn.
      return { recorded: false, estimatedCostUsd };
    }
    return { recorded: true, estimatedCostUsd };
  } catch {
    return { recorded: false, estimatedCostUsd };
  }
}
