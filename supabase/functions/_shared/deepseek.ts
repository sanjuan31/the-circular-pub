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

type ProviderCallContext = {
  sessionId?: string;
  turnId?: string;
  callKind?: "main" | "memory" | "verification" | "other";
};

function auditProviderCall(
  provider: "gemini" | "deepseek" | "openrouter",
  model: string,
  messages: DeepSeekMessage[],
  options: { telemetry?: ProviderCallContext },
  attempt: number,
  result: Record<string, unknown>,
): void {
  // Log metadata only. Never log prompts, responses, API keys, or user text.
  console.info("provider_call_audit", {
    provider,
    model,
    session_id: options.telemetry?.sessionId ?? null,
    turn_id: options.telemetry?.turnId ?? null,
    call_kind: options.telemetry?.callKind ?? "unspecified",
    attempt,
    input_characters: messages.reduce((sum, message) => sum + message.content.length, 0),
    ...result,
  });
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function createDeepSeekDirectCompletion(
  messages: DeepSeekMessage[],
  options: { signal?: AbortSignal; maxOutputTokens?: number; responseFormat?: "json_object" | "text"; telemetry?: ProviderCallContext } = {},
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

  let auditLogged = false;
  const attemptStartedAt = Date.now();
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

    auditProviderCall("deepseek", model, messages, options, 1, {
      outcome: response.ok ? "http_ok" : "http_error",
      http_status: response.status,
      duration_ms: Date.now() - attemptStartedAt,
    });
    auditLogged = true;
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
    if (!auditLogged) {
      auditProviderCall("deepseek", model, messages, options, 1, {
        outcome: "request_error",
        duration_ms: Date.now() - attemptStartedAt,
        error_code: error instanceof DeepSeekError ? error.code : error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network_error",
      });
    }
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
 * Gemini is the preferred provider. DeepSeek remains an optional fallback.
 * All provider credentials are read only from Supabase Edge Function secrets.
 */

/**
 * OpenRouter free-only adapter.
 * The fixed openrouter/free router selects only currently free models.
 * When this key is configured, failures are fail-closed: no paid provider fallback.
 */
async function createOpenRouterFreeCompletion(
  messages: DeepSeekMessage[],
  options: { signal?: AbortSignal; maxOutputTokens?: number; responseFormat?: "json_object" | "text"; telemetry?: ProviderCallContext } = {},
): Promise<DeepSeekResult> {
  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  if (!apiKey) throw new DeepSeekError("missing_api_key", "The OpenRouter API key is not configured.");
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new DeepSeekError("invalid_response", "At least one message is required.");
  }

  const model = "openrouter/free";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  let auditLogged = false;
  const startedAt = Date.now();
  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://thecircularpub.com",
        "X-Title": "The Circular Pub",
      },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        temperature: 0.2,
        max_tokens: Math.min(MAX_OUTPUT_TOKENS, Math.max(1, Math.floor(options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS))),
        ...(options.responseFormat === "text" ? {} : { response_format: { type: "json_object" } }),
      }),
      signal: controller.signal,
    });
    auditProviderCall("openrouter", model, messages, options, 1, {
      outcome: response.ok ? "http_ok" : "http_error",
      http_status: response.status,
      duration_ms: Date.now() - startedAt,
    });
    auditLogged = true;
    if (!response.ok) {
      throw new DeepSeekError("provider_error", `OpenRouter free router returned HTTP ${response.status}.`);
    }

    let payload: Record<string, unknown>;
    try { payload = await response.json(); }
    catch { throw new DeepSeekError("invalid_provider_json", "OpenRouter returned invalid JSON."); }
    const choices = payload.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new DeepSeekError("no_completion_choices", "OpenRouter returned no completion choices.");
    }
    const choice = choices[0] as Record<string, unknown>;
    const message = choice.message as Record<string, unknown> | undefined;
    const content = typeof message?.content === "string" ? message.content.trim() : "";
    const usage = (payload.usage ?? {}) as Record<string, unknown>;
    const finishReason = typeof choice.finish_reason === "string" ? choice.finish_reason : "unknown";
    if (!content) {
      throw new DeepSeekError("empty_completion", `OpenRouter returned no usable completion (finish_reason=${finishReason}).`);
    }
    return {
      content,
      model: typeof payload.model === "string" ? payload.model : model,
      finishReason,
      usage: {
        promptTokens: nullableNumber(usage.prompt_tokens),
        completionTokens: nullableNumber(usage.completion_tokens),
        totalTokens: nullableNumber(usage.total_tokens),
        promptCacheHitTokens: null,
        promptCacheMissTokens: null,
      },
    };
  } catch (error) {
    if (!auditLogged) {
      auditProviderCall("openrouter", model, messages, options, 1, {
        outcome: "request_error",
        duration_ms: Date.now() - startedAt,
        error_code: error instanceof DeepSeekError ? error.code : error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network_error",
      });
    }
    if (error instanceof DeepSeekError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new DeepSeekError("timeout", "The OpenRouter request timed out.");
    }
    throw new DeepSeekError("provider_error", "The OpenRouter request could not be completed.");
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

async function createGeminiCompletion(
  messages: DeepSeekMessage[],
  options: { signal?: AbortSignal; maxOutputTokens?: number; responseFormat?: "json_object" | "text"; telemetry?: ProviderCallContext } = {},
): Promise<DeepSeekResult> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new DeepSeekError("missing_api_key", "The Gemini API key is not configured on the server.");
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new DeepSeekError("invalid_response", "At least one message is required.");
  }

  const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
  const systemText = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const contents = messages.filter((m) => m.role !== "system").map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  let auditLogged = false;
  const attemptStartedAt = Date.now();
  try {
    const requestBody = JSON.stringify({
      ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
      contents,
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: Math.min(
          MAX_OUTPUT_TOKENS,
          Math.max(1, Math.floor(options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS)),
        ),
        ...(options.responseFormat === "text" ? {} : { responseMimeType: "application/json" }),
      },
    });

    // Keep one provider request per orchestration attempt. If Gemini is
    // unavailable, the orchestrator may use the independent DeepSeek fallback.
    // Avoid hidden multi-request retry chains that multiply cost per turn.
    const retryModels = [model];
    const retryDelays = [0];
    let response: Response | null = null;
    for (let attempt = 0; attempt < retryModels.length; attempt++) {
      if (retryDelays[attempt] > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
      }
      const providerAttemptStartedAt = Date.now();
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(retryModels[attempt])}:generateContent`,
        {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: requestBody,
          signal: controller.signal,
        },
      );
      auditProviderCall("gemini", retryModels[attempt], messages, options, attempt + 1, {
        outcome: response.ok ? "http_ok" : "http_error",
        http_status: response.status,
        duration_ms: Date.now() - providerAttemptStartedAt,
      });
      auditLogged = true;
      if (response.ok || response.status !== 503) break;
    }

    if (!response || !response.ok) {
      const status = response?.status ?? 0;
      let providerMessage = "";
      if (response) {
        try {
          const errorPayload = await response.clone().json();
          const errorObject = errorPayload?.error as Record<string, unknown> | undefined;
          if (typeof errorObject?.message === "string") {
            providerMessage = errorObject.message.slice(0, 240);
          }
        } catch { /* Keep diagnostics to the HTTP status only. */ }
      }
      throw new DeepSeekError(
        "provider_error",
        `Gemini returned HTTP ${status}.${providerMessage ? ` ${providerMessage}` : ""}`,
      );
    }

    let payload: Record<string, unknown>;
    try {
      payload = await response.json();
    } catch {
      throw new DeepSeekError("invalid_provider_json", "Gemini returned invalid JSON.");
    }

    const candidates = payload.candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) {
      throw new DeepSeekError("no_completion_choices", "Gemini returned no completion candidates.");
    }
    const candidate = candidates[0] as Record<string, unknown>;
    const candidateContent = candidate.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(candidateContent?.parts) ? candidateContent.parts : [];
    const content = parts.map((part) => {
      const p = part as Record<string, unknown>;
      return typeof p.text === "string" ? p.text : "";
    }).join("").trim();
    const usage = (payload.usageMetadata ?? {}) as Record<string, unknown>;
    const finishReason = typeof candidate.finishReason === "string" ? candidate.finishReason : "unknown";
    if (!content) {
      throw new DeepSeekError("empty_completion", `Gemini returned no usable completion (finish_reason=${finishReason}).`);
    }

    return {
      content,
      model: typeof payload.modelVersion === "string" ? payload.modelVersion : model,
      finishReason,
      usage: {
        promptTokens: nullableNumber(usage.promptTokenCount),
        completionTokens: nullableNumber(usage.candidatesTokenCount),
        totalTokens: nullableNumber(usage.totalTokenCount),
        promptCacheHitTokens: nullableNumber(usage.cachedContentTokenCount),
        promptCacheMissTokens: null,
      },
    };
  } catch (error) {
    if (!auditLogged) {
      auditProviderCall("gemini", model, messages, options, 1, {
        outcome: "request_error",
        duration_ms: Date.now() - attemptStartedAt,
        error_code: error instanceof DeepSeekError ? error.code : error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network_error",
      });
    }
    if (error instanceof DeepSeekError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new DeepSeekError("timeout", "The Gemini request timed out.");
    }
    throw new DeepSeekError("provider_error", "The Gemini request could not be completed.");
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

/**
 * Backwards-compatible orchestration entry point. Existing conversation code
 * keeps its current call sites; Gemini is primary and DeepSeek is fallback.
 */
export async function createDeepSeekCompletion(
  messages: DeepSeekMessage[],
  options: { signal?: AbortSignal; maxOutputTokens?: number; responseFormat?: "json_object" | "text"; telemetry?: ProviderCallContext } = {},
): Promise<DeepSeekResult> {
  // A configured OpenRouter key switches the Pub to the free-only router.
  // Fail closed on any error: never fall through to Gemini or DeepSeek billing.
  if (Deno.env.get("OPENROUTER_API_KEY")) {
    return await createOpenRouterFreeCompletion(messages, options);
  }

  const geminiKey = Deno.env.get("GEMINI_API_KEY");
  const deepseekKey = Deno.env.get("DEEPSEEK_API_KEY");
  const preferDeepSeek = Deno.env.get("AI_PROVIDER") === "deepseek";

  if (geminiKey && !preferDeepSeek) {
    try {
      return await createGeminiCompletion(messages, options);
    } catch (geminiError) {
      // Do not launch a second provider request if the caller cancelled the turn.
      if (options.signal?.aborted) throw geminiError;
      if (!deepseekKey) throw geminiError;

      const primaryMessage = geminiError instanceof Error
        ? geminiError.message.slice(0, 220)
        : "Gemini failed for an unknown reason.";
      console.warn("Gemini failed; trying configured DeepSeek continuity fallback.", {
        error_code: geminiError instanceof DeepSeekError ? geminiError.code : "unknown_error",
      });

      try {
        return await createDeepSeekDirectCompletion(messages, options);
      } catch (deepSeekError) {
        const fallbackMessage = deepSeekError instanceof Error
          ? deepSeekError.message.slice(0, 180)
          : "DeepSeek failed for an unknown reason.";
        console.error("Both configured AI providers failed.", {
          primary: primaryMessage,
          fallback: fallbackMessage,
        });
        throw new DeepSeekError(
          "provider_error",
          `Gemini failed (${primaryMessage}) and DeepSeek fallback failed (${fallbackMessage}).`,
        );
      }
    }
  }

  if (preferDeepSeek || deepseekKey) {
    try {
      return await createDeepSeekDirectCompletion(messages, options);
    } catch (deepSeekError) {
      if (!geminiKey) throw deepSeekError;
      console.warn("DeepSeek request failed; trying configured Gemini fallback.");
      return await createGeminiCompletion(messages, options);
    }
  }

  if (geminiKey) return await createGeminiCompletion(messages, options);
  throw new DeepSeekError("missing_api_key", "No AI provider API key is configured on the server.");
}
