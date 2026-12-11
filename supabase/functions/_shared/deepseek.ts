/**
 * DeepSeek Chat Completions adapter.
 *
 * Server-only module. Never import this from browser or Android code.
 * The API key is read at runtime from Supabase Edge Function secrets.
 */

export type DeepSeekRole = "system" | "user" | "assistant";

export interface DeepSeekMessage {
  role: DeepSeekRole;
  content: string;
}

export interface DeepSeekResult {
  content: string;
  model: string;
  finishReason: string | null;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
    promptCacheHitTokens: number | null;
    promptCacheMissTokens: number | null;
  };
}

export class DeepSeekError extends Error {
  constructor(
    public readonly code:
      | "missing_api_key"
      | "invalid_model"
      | "timeout"
      | "provider_error"
      | "invalid_response"
      | "invalid_provider_json"
      | "no_completion_choices"
      | "empty_completion",
    message: string,
  ) {
    super(message);
    this.name = "DeepSeekError";
  }
}

const BASE_URL = "https://api.deepseek.com";
const DEFAULT_MODEL = "deepseek-flash";
const ALLOWED_MODELS = new Set(["deepseek-flash", "deepseek-v4-pro"]);
const REQUEST_TIMEOUT_MS = 45_000;
const MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_OUTPUT_TOKENS = 1600;

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function createDeepSeekDirectCompletion(
  messages: DeepSeekMessage[],
  options: { signal?: AbortSignal; maxOutputTokens?: number; responseFormat?: "json_object" | "text" } = {},
): Promise<DeepSeekResult> {
  const apiKey = Deno.env.get("DEEPSEEK_API_KEY");
  if (!apiKey) {
    throw new DeepSeekError(
      "missing_api_key",
      "The DeepSeek API key is not configured on the server.",
    );
  }

  const model = Deno.env.get("DEEPSEEK_MODEL") || DEFAULT_MODEL;
  if (!ALLOWED_MODELS.has(model)) {
    throw new DeepSeekError("invalid_model", "The configured DeepSeek model is not supported.");
  }

  if (!Array.isArray(messages) || messages.length === 0) {
    throw new DeepSeekError("invalid_response", "At least one message is required.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  try {
    const response = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        // Structured conversational output does not need chain-of-thought. Disabling\n        // thinking preserves the token budget for the JSON response itself.\n        thinking: { type: "disabled" },
        // A low temperature improves consistency for the strict orchestration JSON contract.
        temperature: 0.2,
        // The orchestration layer parses this response; require valid JSON at provider level.
        ...(options.responseFormat === "text" ? {} : { response_format: { type: "json_object" } }),
        max_tokens: Math.min(
          MAX_OUTPUT_TOKENS,
          Math.max(1, Math.floor(options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS)),
        ),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      // Do not return provider response bodies: they may contain sensitive diagnostics.
      throw new DeepSeekError("provider_error", `DeepSeek returned HTTP ${response.status}.`);
    }

    let payload: Record<string, unknown>;
    try {
      payload = await response.json();
    } catch {
      throw new DeepSeekError("invalid_provider_json", "DeepSeek returned invalid JSON.");
    }

    const choices = payload.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new DeepSeekError("no_completion_choices", "DeepSeek returned no completion choices.");
    }

    const choice = choices[0] as Record<string, unknown>;
    const message = choice.message as Record<string, unknown> | undefined;
    const content = message?.content;
    const usage = (payload.usage ?? {}) as Record<string, unknown>;
    const finishReason = typeof choice.finish_reason === "string" ? choice.finish_reason : "unknown";
    if ((typeof content !== "string" || content.trim().length === 0) && finishReason !== "stop") {
      const completionTokens = nullableNumber(usage.completion_tokens) ?? 0;
      const promptTokens = nullableNumber(usage.prompt_tokens) ?? 0;
      throw new DeepSeekError("empty_completion", `DeepSeek returned no usable completion (finish_reason=${finishReason}, completion_tokens=${completionTokens}, prompt_tokens=${promptTokens}).`);
    }

    // DeepSeek JSON Output may blank content when generated text is not recognized as JSON.
    // Let the orchestration layer perform its bounded structured retry.

    return {
      content: typeof content === "string" ? content.trim() : "",
      model: typeof payload.model === "string" ? payload.model : model,
      finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
      usage: {
        promptTokens: nullableNumber(usage.prompt_tokens),
        completionTokens: nullableNumber(usage.completion_tokens),
        totalTokens: nullableNumber(usage.total_tokens),
        promptCacheHitTokens: nullableNumber(usage.prompt_cache_hit_tokens),
        promptCacheMissTokens: nullableNumber(usage.prompt_cache_miss_tokens),
      },
    };
  } catch (error) {
    if (error instanceof DeepSeekError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new DeepSeekError("timeout", "The DeepSeek request timed out.");
    }
    throw new DeepSeekError("provider_error", "The DeepSeek request could not be completed.");
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}


/**
 * Multi-provider completion adapter.
 * Groq is preferred when GROQ_API_KEY is configured; DeepSeek remains a
 * fallback (and can be preferred explicitly with AI_PROVIDER=deepseek).
 * Both providers are called server-side only. Provider keys never leave Supabase.
 */
async function createGroqCompletion(
  messages: DeepSeekMessage[],
  options: { signal?: AbortSignal; maxOutputTokens?: number; responseFormat?: "json_object" | "text" } = {},
): Promise<DeepSeekResult> {
  const apiKey = Deno.env.get("GROQ_API_KEY");
  if (!apiKey) {
    throw new DeepSeekError("missing_api_key", "The Groq API key is not configured on the server.");
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new DeepSeekError("invalid_response", "At least one message is required.");
  }

  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        temperature: 0.2,
        ...(options.responseFormat === "text" ? {} : { response_format: { type: "json_object" } }),
        max_tokens: Math.min(
          MAX_OUTPUT_TOKENS,
          Math.max(1, Math.floor(options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS)),
        ),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new DeepSeekError("provider_error", `Groq returned HTTP ${response.status}.`);
    }

    let payload: Record<string, unknown>;
    try {
      payload = await response.json();
    } catch {
      throw new DeepSeekError("invalid_provider_json", "Groq returned invalid JSON.");
    }

    const choices = payload.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new DeepSeekError("no_completion_choices", "Groq returned no completion choices.");
    }

    const choice = choices[0] as Record<string, unknown>;
    const message = choice.message as Record<string, unknown> | undefined;
    const content = message?.content;
    const usage = (payload.usage ?? {}) as Record<string, unknown>;
    const finishReason = typeof choice.finish_reason === "string" ? choice.finish_reason : "unknown";
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new DeepSeekError("empty_completion", `Groq returned no usable completion (finish_reason=${finishReason}).`);
    }

    return {
      content: content.trim(),
      model: typeof payload.model === "string" ? payload.model : model,
      finishReason,
      usage: {
        promptTokens: nullableNumber(usage.prompt_tokens),
        completionTokens: nullableNumber(usage.completion_tokens),
        totalTokens: nullableNumber(usage.total_tokens),
        promptCacheHitTokens: nullableNumber(usage.prompt_cache_hit_tokens),
        promptCacheMissTokens: nullableNumber(usage.prompt_cache_miss_tokens),
      },
    };
  } catch (error) {
    if (error instanceof DeepSeekError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new DeepSeekError("timeout", "The Groq request timed out.");
    }
    throw new DeepSeekError("provider_error", "The Groq request could not be completed.");
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

/**
 * Backwards-compatible public name: existing conversation orchestration keeps
 * its current call sites while provider selection and fallback happen here.
 */
export async function createDeepSeekCompletion(
  messages: DeepSeekMessage[],
  options: { signal?: AbortSignal; maxOutputTokens?: number; responseFormat?: "json_object" | "text" } = {},
): Promise<DeepSeekResult> {
  const groqKey = Deno.env.get("GROQ_API_KEY");
  const deepseekKey = Deno.env.get("DEEPSEEK_API_KEY");
  const preferDeepSeek = Deno.env.get("AI_PROVIDER") === "deepseek";

  if (groqKey && !preferDeepSeek) {
    try {
      return await createGroqCompletion(messages, options);
    } catch (groqError) {
      if (!deepseekKey) throw groqError;
      console.warn("Groq request failed; trying configured DeepSeek fallback.");
      return await createDeepSeekDirectCompletion(messages, options);
    }
  }

  if (preferDeepSeek || deepseekKey) {
    try {
      return await createDeepSeekDirectCompletion(messages, options);
    } catch (deepSeekError) {
      if (!groqKey) throw deepSeekError;
      console.warn("DeepSeek request failed; trying configured Groq fallback.");
      return await createGroqCompletion(messages, options);
    }
  }

  if (groqKey) return await createGroqCompletion(messages, options);
  throw new DeepSeekError("missing_api_key", "No AI provider API key is configured on the server.");
}
