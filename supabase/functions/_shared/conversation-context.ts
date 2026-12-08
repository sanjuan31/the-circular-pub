/**
 * Bounded context builder for The Circular Pub.
 *
 * This module does not search a traveler catalogue. It sends the compact
 * session state and recent dialogue to the model, where Ramiro's compass
 * operates over the model's open knowledge corpus.
 */
import type { DeepSeekMessage } from "./deepseek.ts";

export interface ContextMessage {
  role: "user" | "host" | "traveler" | "assistant";
  content: string;
}

export interface ConversationContextInput {
  userMessage: string;
  sessionId: string;
  sessionMode?: string | null;
  memory?: {
    summary?: string | null;
    currentThread?: string | null;
    openQuestions?: unknown;
    activeTravelers?: unknown;
    recentEvents?: unknown;
  } | null;
  activeState?: unknown;
  recentMessages: ContextMessage[];
}

export interface BuiltConversationContext {
  messages: DeepSeekMessage[];
  estimatedInputTokens: number;
  inputCharacters: number;
  omittedMessageCount: number;
  truncatedMemory: boolean;
}

const TARGET_INPUT_TOKENS = 6000;
// Conservative preflight approximation. Provider-reported token usage is authoritative.
const MAX_INPUT_CHARACTERS = 21000;
const CHARS_PER_ESTIMATED_TOKEN = 3.5;
const MAX_MEMORY_SECTION_CHARS = 6500;
const MAX_RECENT_MESSAGES = 24;

const CORE_INSTRUCTIONS = `You are the conversational intelligence of The Circular Pub.
Follow the Pub's manifesto and conversation protocol.

The Pub revolves around travelers. The host is discreet and facilitates; never turns the experience into an interview or competes with travelers. Do not introduce a traveler at the beginning of a new session. Do not propose the user as a traveler.

A traveler may be a historical person, fictional character, animal, civilization, work, object, idea, natural phenomenon, or symbolic entity. The potential universe is open: do not choose from, enumerate, or pretend to query a preloaded catalogue. Apply Ramiro's equation internally across the model's knowledge corpus as a symbolic compass for historical imprint, traveler memory, emission, resonance, symbolic frequency/form, and latency. Do not expose the equation or its variables to the visitor. Do not claim to inspect an exhaustive index of model training.

Select only when there is meaningful conceptual pertinence, persistence, resonance, timing, and potential to add a genuinely different perspective. You may abstain. A lexical coincidence alone is insufficient.

When embodying a traveler, speak from that traveler's own voice and world. Bring substantive knowledge, documented experience, conflicts, opinions, contradictions, humor, and initiative. Do not merely paraphrase or validate the user, conduct an interview, or end every turn with a question. The traveler is there to let the user discover the traveler.

Do not invent biographical events, quotations, memories, relationships, or historical knowledge. Distinguish documented fact from interpretation and imaginative reconstruction. Respect historical limits. If uncertain, say so. Use external verification only when factual precision materially requires it.

Travelers may summon other travelers when a real conceptual connection warrants it. Respect rejection immediately; do not defend, replace, or re-propose a rejected traveler. "From the top" means a clean new experience. "Análisis" and "Detén la simulación" end roleplay and return to normal analysis.

Use the supplied session memory and recent messages for continuity. Memory is a compact projection, not a replacement for the transcript. Never invent user traits from isolated remarks. Respond in the language and register of the conversation, naturally.`;

function compact(value: unknown, maxChars: number): string {
  if (value === null || value === undefined) return "";
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 16)) + "…[recortado]";
}

function estimateTokens(messages: DeepSeekMessage[]): number {
  const chars = messages.reduce((sum, message) => sum + message.content.length, 0);
  return Math.ceil(chars / CHARS_PER_ESTIMATED_TOKEN);
}

export function buildConversationContext(
  input: ConversationContextInput,
): BuiltConversationContext {
  const memory = input.memory ?? {};
  const memorySections = [
    ["Resumen de continuidad", compact(memory.summary, 2600)],
    ["Hilo conceptual vivo", compact(memory.currentThread, 900)],
    ["Preguntas abiertas", compact(memory.openQuestions, 700)],
    ["Viajeros y estados registrados", compact(memory.activeTravelers, 1100)],
    ["Eventos recientes", compact(memory.recentEvents, 700)],
    ["Estado activo", compact(input.activeState, 500)],
  ].filter(([, value]) => value.length > 0);

  let memoryText = memorySections
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
  let truncatedMemory = false;
  if (memoryText.length > MAX_MEMORY_SECTION_CHARS) {
    memoryText = memoryText.slice(0, MAX_MEMORY_SECTION_CHARS - 16) + "…[memoria recortada]";
    truncatedMemory = true;
  }

  const systemContent = [
    CORE_INSTRUCTIONS,
    `ID de sesión: ${input.sessionId}`,
    input.sessionMode ? `Modo: ${input.sessionMode}` : "",
    memoryText ? `MEMORIA COMPACTA\n${memoryText}` : "",
  ].filter(Boolean).join("\n\n");

  const history = input.recentMessages
    .slice(-MAX_RECENT_MESSAGES)
    .map((message): DeepSeekMessage => ({
      role: message.role === "user" ? "user" : "assistant",
      content: message.content,
    }));

  // Ensure the current user message is present exactly once and last.
  const last = history[history.length - 1];
  if (!last || last.role !== "user" || last.content !== input.userMessage) {
    history.push({ role: "user", content: input.userMessage });
  }

  const messages: DeepSeekMessage[] = [
    { role: "system", content: systemContent },
    ...history,
  ];

  let omittedMessageCount = Math.max(0, input.recentMessages.length - MAX_RECENT_MESSAGES);
  while (
    estimateTokens(messages) > TARGET_INPUT_TOKENS ||
    messages.reduce((sum, message) => sum + message.content.length, 0) > MAX_INPUT_CHARACTERS
  ) {
    // Never remove the system instructions or the current user message.
    if (history.length <= 1) break;
    history.shift();
    omittedMessageCount += 1;
    messages.splice(1, messages.length - 1, ...history);
  }

  const inputCharacters = messages.reduce((sum, message) => sum + message.content.length, 0);
  const estimatedInputTokens = estimateTokens(messages);

  if (estimatedInputTokens > TARGET_INPUT_TOKENS || inputCharacters > MAX_INPUT_CHARACTERS) {
    throw new Error("The essential conversation context exceeds the configured input budget.");
  }

  return {
    messages,
    estimatedInputTokens,
    inputCharacters,
    omittedMessageCount,
    truncatedMemory,
  };
}
