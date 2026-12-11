import { withSupabase } from "npm:@supabase/server@^1";
import { createDeepSeekCompletion, DeepSeekError } from "../_shared/deepseek.ts";
import { buildConversationContext, type ContextMessage } from "../_shared/conversation-context.ts";
import { recordModelUsage } from "../_shared/model-usage.ts";
import { maybeUpdateSessionMemory } from "../_shared/session-memory.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

type TravelerIdentity = {
  canonical_name: string;
  traveler_type: string;
  disambiguation?: string | null;
  time_context?: string | null;
  arrival_reason?: string | null;
};
type DialogueSegment = {
  traveler: TravelerIdentity;
  content: string;
  user_requested: boolean;
  traveler_id?: string;
};
type Decision = {
  participant_role: "host" | "traveler";
  traveler?: TravelerIdentity | null;
  content: string;
  dialogue?: DialogueSegment[];
  transition: "none" | "depart_current" | "reject_current";
  invitation?: {
    canonical_name: string;
    traveler_type: string;
    disambiguation?: string | null;
    time_context?: string | null;
    connection_type: string;
    explanation: string;
  } | null;
};

function summarizeModelOutput(raw: string): Record<string, unknown> {
  const trimmed = raw.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { json_parse: "failed", output_length: raw.length };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { json_parse: "ok", root_type: Array.isArray(parsed) ? "array" : typeof parsed };
  }
  const item = parsed as Record<string, unknown>;
  const traveler = item.traveler;
  return {
    json_parse: "ok",
    keys: Object.keys(item).slice(0, 12),
    participant_role_type: typeof item.participant_role,
    participant_role: typeof item.participant_role === "string" ? item.participant_role.slice(0, 40) : null,
    content_type: typeof item.content,
    content_length: typeof item.content === "string" ? item.content.length : null,
    traveler_type: traveler === null ? "null" : typeof traveler,
    traveler_keys: traveler && typeof traveler === "object" && !Array.isArray(traveler)
      ? Object.keys(traveler as Record<string, unknown>).slice(0, 10)
      : [],
  };
}

function parseDecision(raw: string, fallbackTraveler?: Decision["traveler"]): Decision {
  const trimmed = raw.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "");
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first < 0 || last <= first) throw new Error("invalid_model_output");
    value = JSON.parse(trimmed.slice(first, last + 1));
  }
  if (!value || typeof value !== "object") throw new Error("invalid_model_output");
  const item = value as Record<string, unknown>;
  const hasDialogue = Array.isArray(item.dialogue) && item.dialogue.length > 0;
  const hasValidContent = typeof item.content === "string" &&
    item.content.trim().length > 0 && item.content.length <= 20000;
  if ((item.participant_role !== "host" && item.participant_role !== "traveler") ||
      (item.participant_role === "host" && !hasValidContent) ||
      (item.participant_role === "traveler" && !hasDialogue && !hasValidContent)) {
    throw new Error("invalid_model_output");
  }
  const transition = item.transition === "depart_current" || item.transition === "reject_current"
    ? item.transition : "none";
  if (item.participant_role === "traveler") {
    if (Array.isArray(item.dialogue) && item.dialogue.length > 4) {
      throw new Error("too_many_travelers_in_turn");
    }
    const rawSegments = Array.isArray(item.dialogue) ? item.dialogue : [];
    const candidates = rawSegments.length ? rawSegments : [{
      traveler: item.traveler,
      content: item.content,
      user_requested: item.user_requested === true || (item.traveler && typeof item.traveler === "object" && (item.traveler as Record<string, unknown>).user_requested === true),
    }];
    const dialogue: DialogueSegment[] = [];
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
      const segment = candidate as Record<string, unknown>;
      const rawTraveler = segment.traveler && typeof segment.traveler === "object" &&
        !Array.isArray(segment.traveler) ? segment.traveler as Record<string, unknown> : null;
      const identity = rawTraveler &&
        typeof rawTraveler.canonical_name === "string" && rawTraveler.canonical_name.trim() &&
        typeof rawTraveler.traveler_type === "string" && rawTraveler.traveler_type.trim()
        ? rawTraveler
        : (!rawSegments.length ? fallbackTraveler : null);
      if (!identity || typeof segment.content !== "string" ||
          !segment.content.trim() || segment.content.length > 12000) continue;
      dialogue.push({
        traveler: {
          canonical_name: String(identity.canonical_name).trim().slice(0, 240),
          traveler_type: String(identity.traveler_type).trim().slice(0, 80),
          disambiguation: typeof identity.disambiguation === "string" ? identity.disambiguation.slice(0, 500) : null,
          time_context: typeof identity.time_context === "string" ? identity.time_context.slice(0, 500) : null,
          arrival_reason: typeof identity.arrival_reason === "string" ? identity.arrival_reason.slice(0, 1000) : null,
        },
        content: segment.content.trim(),
        user_requested: segment.user_requested === true,
      });
    }
    if (dialogue.length === 0) {
      const rawTraveler = item.traveler && typeof item.traveler === "object" &&
        !Array.isArray(item.traveler) ? item.traveler as Record<string, unknown> : null;
      const identity = rawTraveler ?? fallbackTraveler;
      if (!identity || typeof identity.canonical_name !== "string" ||
          typeof identity.traveler_type !== "string") throw new Error("invalid_model_output");
      dialogue.push({
        traveler: {
          canonical_name: identity.canonical_name.trim(),
          traveler_type: identity.traveler_type.trim(),
          disambiguation: typeof identity.disambiguation === "string" ? identity.disambiguation : null,
          time_context: typeof identity.time_context === "string" ? identity.time_context : null,
          arrival_reason: typeof identity.arrival_reason === "string" ? identity.arrival_reason : null,
        },
        content: item.content.trim(),
        user_requested: false,
      });
    }
    const formattedDialogue = dialogue.map((part) => part.traveler.canonical_name + ":\\n" + part.content).join("\\n\\n");
    if (dialogue.length > 4 || formattedDialogue.length > 20000) {
      throw new Error("too_many_or_oversized_traveler_segments");
    }
    const rawInvitation = item.invitation && typeof item.invitation === "object" && !Array.isArray(item.invitation)
      ? item.invitation as Record<string, unknown> : null;
    const invitation = rawInvitation && typeof rawInvitation.canonical_name === "string" &&
      rawInvitation.canonical_name.trim() && typeof rawInvitation.traveler_type === "string" &&
      typeof rawInvitation.connection_type === "string" && typeof rawInvitation.explanation === "string"
      ? {
          canonical_name: rawInvitation.canonical_name.trim().slice(0, 240),
          traveler_type: rawInvitation.traveler_type.trim().slice(0, 80),
          disambiguation: typeof rawInvitation.disambiguation === "string" ? rawInvitation.disambiguation.slice(0, 500) : null,
          time_context: typeof rawInvitation.time_context === "string" ? rawInvitation.time_context.slice(0, 500) : null,
          connection_type: rawInvitation.connection_type.trim().slice(0, 120),
          explanation: rawInvitation.explanation.trim().slice(0, 1000),
        }
      : null;
    return {
      participant_role: "traveler",
      traveler: dialogue[0].traveler,
      dialogue,
      content: formattedDialogue,
      transition,
      invitation,
    };
  }
  return { participant_role: "host", traveler: null, dialogue: [], content: item.content.trim(), transition, invitation: null };
}

function normalizeTravelerType(value: string): string {
  const allowed = new Set([
    "person", "fictional_character", "animal", "civilization",
    "work", "idea", "object", "phenomenon", "other",
  ]);
  const raw = value.trim().toLowerCase();
  if (allowed.has(raw)) return raw;
  if (/fiction|character|personaje/.test(raw)) return "fictional_character";
  if (/animal|creature|fauna|ser vivo/.test(raw)) return "animal";
  if (/civilization|civilisation|civilización|culture|cultura|people|pueblo/.test(raw)) return "civilization";
  if (/book|novel|song|film|movie|poem|obra|libro|pel[ií]cula|canci[oó]n/.test(raw)) return "work";
  if (/idea|concept|philosoph|theory|concepto|idea/.test(raw)) return "idea";
  if (/object|artifact|objeto|artefacto/.test(raw)) return "object";
  if (/phenomenon|natural|weather|fen[oó]meno/.test(raw)) return "phenomenon";
  if (/person|historical|writer|author|scientist|human|persona|hist[oó]ric|escritor/.test(raw)) return "person";
  return "other";
}

function slugify(value: string): string {
  const slug = value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  return slug || "traveler";
}

const handler = withSupabase({ auth: "user" }, async (req, ctx) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const userId = ctx.userClaims?.id;
  if (typeof userId !== "string") return json({ error: "Unauthorized" }, 401);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
  if (!isUuid(body.session_id)) return json({ error: "A valid session_id is required" }, 400);
  if (!isUuid(body.idempotency_key)) return json({ error: "A valid idempotency_key is required" }, 400);
  if (typeof body.content !== "string" || !body.content.trim()) return json({ error: "Message content cannot be empty" }, 400);
  if (body.content.length > 20000) return json({ error: "Message is too long" }, 413);

  const userDb = ctx.supabase;
  const admin = ctx.supabaseAdmin;
  let activeTurnId: string | null = null;

  try {
    // If the immediately preceding attempt for this exact text failed retryably,
    // reuse its idempotency key so retrying does not append a duplicate user message.
    let effectiveIdempotencyKey = body.idempotency_key;
    if (typeof effectiveIdempotencyKey === "string") {
      const { data: failedTurn } = await admin.from("conversation_turns")
        .select("idempotency_key, user_message_id")
        .eq("session_id", body.session_id)
        .eq("user_id", userId)
        .eq("status", "failed_retryable")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (failedTurn?.idempotency_key && failedTurn.user_message_id) {
        const { data: failedMessage } = await admin.from("messages")
          .select("content")
          .eq("id", failedTurn.user_message_id)
          .maybeSingle();
        if (failedMessage?.content === body.content) {
          effectiveIdempotencyKey = failedTurn.idempotency_key;
        }
      }
    }

    // This RPC verifies ownership and atomically records the user message + turn.
    const { data: begun, error: beginError } = await userDb.rpc("begin_conversation_turn", {
      p_session_id: body.session_id,
      p_content: body.content,
      p_idempotency_key: effectiveIdempotencyKey,
    });
    if (beginError) {
      if (beginError.code === "P0002") return json({ error: "Session not found" }, 404);
      if (beginError.code === "42501") return json({ error: "Not authorized" }, 403);
      if (beginError.code === "55000") return json({ error: "Session is not active" }, 409);
      if (beginError.code === "22023") return json({ error: "Idempotency conflict or invalid message" }, 409);
      console.error("begin turn failed", beginError.code);
      return json({ error: "Could not begin conversation turn" }, 500);
    }

    const turn = begun?.turn;
    const userMessage = begun?.user_message;
    if (!turn?.id || !userMessage?.id) return json({ error: "Could not initialize turn" }, 500);

    if (begun.replayed && turn.status === "completed" && turn.assistant_message_id) {
      const { data: previous } = await userDb.from("messages")
        .select("id, sequence_number, role, traveler_id, content, metadata, created_at")
        .eq("id", turn.assistant_message_id).maybeSingle();
      return json({ user_message: userMessage, assistant_message: previous, turn: { status: "completed", replayed: true } });
    }
    const { data: claimed, error: claimError } = await admin.rpc("claim_conversation_turn", {
      p_turn_id: turn.id,
      p_stale_after_seconds: 120,
    });
    if (claimError) {
      console.error("claim turn failed", claimError.code);
      return json({ error: "Could not claim conversation turn" }, 500);
    }
    if (!claimed?.claimed) {
      if (claimed?.reason === "failed_terminal") {
        return json({ user_message: userMessage, turn: { status: "failed_terminal", replayed: true } }, 409);
      }
      if (claimed?.reason === "completed" && claimed.turn?.assistant_message_id) {
        const { data: previous } = await userDb.from("messages")
          .select("id, sequence_number, role, traveler_id, content, metadata, created_at")
          .eq("id", claimed.turn.assistant_message_id).maybeSingle();
        return json({ user_message: userMessage, assistant_message: previous, turn: { status: "completed", replayed: true } });
      }
      return json({ user_message: userMessage, turn: { status: claimed?.turn?.status ?? "processing", replayed: true } }, 202);
    }
    activeTurnId = turn.id;

    const { data: session, error: sessionError } = await userDb.from("sessions")
      .select("id, status, mode, active_state, memory_version")
      .eq("id", body.session_id).maybeSingle();
    if (sessionError || !session || session.status !== "active") {
      await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "session_unavailable", p_retryable: false });
      return json({ error: "Session is not available" }, 409);
    }

    const [{ data: history, error: historyError }, { data: snapshots, error: memoryError }, { data: sessionTravelers, error: travelersError }] =
      await Promise.all([
        userDb.from("messages").select("role, content, sequence_number, traveler_id")
          .eq("session_id", body.session_id).order("sequence_number", { ascending: false }).limit(24),
        userDb.from("session_memory_snapshots")
          .select("summary, current_thread, open_questions, active_travelers, recent_events, version")
          .eq("session_id", body.session_id).order("version", { ascending: false }).limit(1),
        userDb.from("session_travelers").select("traveler_id, status, arrival_reason")
          .eq("session_id", body.session_id),
      ]);
    if (historyError || memoryError || travelersError) {
      await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "context_read_failed", p_retryable: true });
      return json({ error: "Could not prepare conversation context" }, 503);
    }

    const travelerIds = (sessionTravelers ?? []).map((item: any) => item.traveler_id).filter(isUuid);
    let travelerRows: any[] = [];
    if (travelerIds.length) {
      const { data } = await userDb.from("travelers")
        .select("id, canonical_name, traveler_type, disambiguation, time_context")
        .in("id", travelerIds);
      travelerRows = data ?? [];
    }
    const travelerById = new Map(travelerRows.map((t: any) => [t.id, t]));
    const travelerState = (sessionTravelers ?? []).map((st: any) => ({
      ...st,
      traveler: travelerById.get(st.traveler_id) ?? null,
    }));

    const orderedHistory = (history ?? []).slice().reverse() as (ContextMessage & { traveler_id?: string | null })[];
    // Resolve the current speaker from persisted conversation provenance, not
    // from model-generated text. This repairs a schema slip where the model
    // says participant_role="traveler" but leaves traveler=null.
    const latestAssistantMessage = (history ?? []).find((item: any) =>
      item.role === "traveler" || item.role === "host"
    );
    const currentTravelerState = latestAssistantMessage?.role === "traveler" &&
        isUuid(latestAssistantMessage.traveler_id)
      ? travelerState.find((item: any) =>
          item.traveler_id === latestAssistantMessage.traveler_id &&
          item.status === "present" &&
          item.traveler
        )
      : null;
    const fallbackTraveler: Decision["traveler"] = currentTravelerState?.traveler
      ? {
          canonical_name: currentTravelerState.traveler.canonical_name,
          traveler_type: currentTravelerState.traveler.traveler_type,
          disambiguation: currentTravelerState.traveler.disambiguation ?? null,
          time_context: currentTravelerState.traveler.time_context ?? null,
          arrival_reason: currentTravelerState.arrival_reason ?? null,
        }
      : null;
    const built = buildConversationContext({
      userMessage: body.content,
      sessionId: body.session_id,
      sessionMode: session.mode,
      memory: snapshots?.[0] ? {
        summary: snapshots[0].summary,
        currentThread: snapshots[0].current_thread,
        openQuestions: snapshots[0].open_questions,
        activeTravelers: snapshots[0].active_travelers,
        recentEvents: snapshots[0].recent_events,
      } : null,
      activeState: { ...(session.active_state ?? {}), travelers: travelerState },
      recentMessages: orderedHistory,
    });

    const outputContract = `Return ONLY one valid JSON object. The response must be JSON, not prose, not markdown, and not a schema description.
LANGUAGE REQUIREMENT: Write every user-facing word in the language of the CURRENT user message. Detect it from the exact current message, not from device language, interface language, previous turns, or these instructions. If the current message is English, respond in English; if Spanish, respond in Spanish. This applies to the host, every traveler, greetings, and transitions. This rule overrides any language used in examples.
Choose one structure:
Host:
{"participant_role":"host","traveler":null,"content":"Complete response in the current user message language.","transition":"none","invitation":null}
One traveler:
{"participant_role":"traveler","traveler":{"canonical_name":"Exact name","traveler_type":"person","disambiguation":null,"time_context":null,"arrival_reason":null},"content":"Complete response in the current user message language.","user_requested":false,"transition":"none","invitation":null}
Several travelers in the same assistant turn (only when the user explicitly asks for a joint encounter, or a genuinely necessary brief exchange):
{"participant_role":"traveler","traveler":{"canonical_name":"Primer nombre","traveler_type":"person","disambiguation":null,"time_context":null,"arrival_reason":null},"dialogue":[{"traveler":{"canonical_name":"Primer nombre","traveler_type":"person","disambiguation":null,"time_context":null,"arrival_reason":null},"content":"Primera intervención sustantiva.","user_requested":true},{"traveler":{"canonical_name":"Segundo nombre","traveler_type":"person","disambiguation":null,"time_context":null,"arrival_reason":null},"content":"Segunda intervención que responde desde su propia voz.","user_requested":true}],"transition":"none","invitation":null}
Rules:
- participant_role must be exactly "host" or "traveler".
- Host: traveler=null and content is required.
- Traveler: traveler is the lead speaker's complete identity. For a multi-traveler turn, provide dialogue with 1–4 segments. Each segment has its own complete traveler object, its own natural-language content, and user_requested (true only when the user explicitly summoned that traveler in the current message; otherwise false). Do not use one traveler to write another traveler's words.
- When the user explicitly asks for two or more named travelers to meet, honor the group and give each a distinct voice. If one was previously departed or rejected, it may return because the user explicitly called it; mark user_requested=true. Do not mark someone requested merely because they appear in the transcript or are relevant.
- HIGHEST PRIORITY: identify the travelers named in the CURRENT user message, not names merely mentioned in earlier conversation. If the user asks for Louise Michel and Étienne de La Boétie, the speakers must be Louise Michel and Étienne de La Boétie. Never replace a requested traveler with that person's friend, associate, partner, historical contemporary, or a traveler mentioned in the preceding transcript. If a requested identity is misspelled or abbreviated, resolve the intended identity from the closest well-supported canonical name; do not substitute a different person. If genuinely unable to identify a requested name, ask the host for clarification instead of silently substituting.
- The current user message, whose exact text is: ${JSON.stringify(body.content)}. Treat explicit names in this message as binding instructions. Earlier conversation is context, not permission to override the current request.
- Do not create a multi-traveler exchange unless the user requested it or the conversation genuinely requires it. Usually 2 participants are enough; never exceed 4.
- A single traveler may answer normally without dialogue; the backend will normalize it to one segment.
- content may be omitted for a multi-segment response; if supplied, it is ignored in favor of the individual segment content.
- transition must be exactly "none", "depart_current", or "reject_current".
- invitation must be null or an object with canonical_name, traveler_type, disambiguation, time_context, connection_type, and explanation.
- Never fabricate historical knowledge, private memories, or direct quotations. A traveler can react to facts the user tells them about later events, but must not pretend to have lived through or known them. For historical figures, do not invent specific first-person public or political acts (for example: "I defended this in my club", "I voted", "I spoke", "I attended", "I proposed", "I signed", or "I organized") unless the act is reliably documented. If the record does not establish the person's position or participation, express a clearly framed interpretation or hypothetical response instead; do not present it as biography. In particular, do not infer support for a specific committee, decree, faction, military measure, or institutional arrangement merely because it seems compatible with the person's general convictions or because the institution existed. A traveler may say, in their own voice, what their principles lead them to think about such a measure now; they must not claim "I defended it" or "I supported it" without evidence. When discussing events after the traveler's lifetime, make the temporal boundary clear only as much as needed, then engage substantively with the event through the traveler's known ideas. Also keep separate episodes separate: do not combine a documented role in one event with an action in another place or at another date to create a single eyewitness scene. Preserve the historical function of institutions when naming or translating them; a judicial Parlement must not be described as a modern representative parliament. Preserve force, disagreement, and personality; do not retreat into generic disclaimers.
${fallbackTraveler ? "When continuing the latest traveler who is still present, use that exact identity unless the user explicitly summons another traveler or group. Other travelers already marked present in the session may also speak when relevant: " + JSON.stringify(fallbackTraveler) + "." : "Use only the actual selected or explicitly summoned traveler identities."}
Return only valid JSON. No markdown fences, comments, or text outside the object.`;

    const baseMessages = [
      ...built.messages,
      { role: "system" as const, content: outputContract },
    ];
    const firstStartedAt = Date.now();
    let completion = await createDeepSeekCompletion(baseMessages, { maxOutputTokens: 4096 });
    let durationMs = Date.now() - firstStartedAt;

    // Parse strictly. If the provider violates JSON mode, make one bounded repair
    // attempt with the same conversation context; never relax the output contract.
    let decision: Decision;
    let retriedInvalidOutput = false;
    try {
      decision = parseDecision(completion.content, fallbackTraveler);
    } catch {
      retriedInvalidOutput = true;
      console.error("invalid model output; attempting one structured retry", {
        ...summarizeModelOutput(completion.content),
        finish_reason: completion.finishReason,
      });
      await recordModelUsage(admin, {
        userId,
        sessionId: body.session_id,
        turnId: turn.id,
        model: completion.model,
        callKind: "other",
        usage: completion.usage,
        durationMs,
      });

      const retryStartedAt = Date.now();
      completion = await createDeepSeekCompletion([
        ...baseMessages,
        {
          role: "system",
          content: `Your previous response did not satisfy the JSON contract. Produce the complete response again now. JSON is mandatory. Return exactly one valid JSON object. For a host response use {"participant_role":"host","traveler":null,"content":"Complete response in the current user message language.","transition":"none","invitation":null}. For one traveler use {"participant_role":"traveler","traveler":{"canonical_name":"Nombre exacto","traveler_type":"person","disambiguation":null,"time_context":null,"arrival_reason":null},"content":"Complete response in the current user message language.","user_requested":false,"transition":"none","invitation":null}. If the user explicitly requested several travelers, preserve the group using "dialogue":[{"traveler":{"canonical_name":"Nombre","traveler_type":"person","disambiguation":null,"time_context":null,"arrival_reason":null},"content":"Intervención","user_requested":true},{"traveler":{"canonical_name":"Otro nombre","traveler_type":"person","disambiguation":null,"time_context":null,"arrival_reason":null},"content":"Respuesta propia","user_requested":true}] with 1–4 distinct speakers. Each speaker must have their own voice. Never use one traveler to impersonate another. ${fallbackTraveler ? "The latest traveler still present is " + JSON.stringify(fallbackTraveler) + "; continue them unless another already-present or explicitly summoned traveler/group is appropriate." : "Use the actual selected or explicitly summoned traveler identities."} Use only valid JSON syntax, no markdown, no comments, no prose outside the object. Preserve every Pub, epistemic, historical, and conversational rule from the preceding instructions.`,
        },
      ], { maxOutputTokens: 4096 });
      durationMs += Date.now() - retryStartedAt;

      try {
        decision = parseDecision(completion.content, fallbackTraveler);
      } catch {
        console.error("structured retry also returned invalid output", {
          ...summarizeModelOutput(completion.content),
          finish_reason: completion.finishReason,
        });
        await recordModelUsage(admin, {
          userId,
          sessionId: body.session_id,
          turnId: turn.id,
          model: completion.model,
          callKind: "other",
          usage: completion.usage,
          durationMs: Date.now() - retryStartedAt,
        });
        // Last-resort recovery: if a traveler is already present, ask the model
        // for plain-language prose instead of another strict JSON envelope. The
        // speaker identity comes from persisted conversation state, not inference.
        if (fallbackTraveler) {
          try {
            const fallbackStartedAt = Date.now();
            const prose = await createDeepSeekCompletion([
              ...built.messages,
              {
                role: "system",
                content: `Respond directly to the latest user message in the language of that message, not the interface or earlier turns. Speak naturally in first person as the traveler already present. The latest user message is: ${JSON.stringify(body.content)}. Do not write JSON, labels, technical headings, or explanations of your role. Do not invent memories, quotations, or biographical facts. If you do not know something, say so honestly. Give a substantive response, not an interview.`,
              },
            ], { maxOutputTokens: 1800, responseFormat: "text" });
            durationMs += Date.now() - fallbackStartedAt;
            await recordModelUsage(admin, {
              userId,
              sessionId: body.session_id,
              turnId: turn.id,
              model: prose.model,
              callKind: "other",
              usage: prose.usage,
              durationMs: Date.now() - fallbackStartedAt,
            });
            if (prose.content.trim().length > 0) {
              decision = {
                participant_role: "traveler",
                traveler: fallbackTraveler,
                content: prose.content.trim().slice(0, 20000),
                transition: "none",
              };
            } else {
              throw new Error("empty_plain_text_fallback");
            }
          } catch (fallbackError) {
            console.error("plain-text traveler fallback failed", {
              error: fallbackError instanceof Error ? fallbackError.message : "unknown",
            });
            await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "invalid_model_output", p_retryable: true });
            return json({ error: "The model could not produce a valid response; the turn can be retried" }, 502);
          }
        } else {
          await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "invalid_model_output", p_retryable: true });
          return json({ error: "The model could not produce a valid response; the turn can be retried" }, 502);
        }
      }
    }

    // Explicit user intent is authoritative for encounter state transitions.
    const explicitHostRequest = /(?:quiero|deseo|prefiero)\\s+(?:hablar|conversar|quedarme)\\s+(?:con\\s+)?(?:el\\s+)?anfitri[oó]n|(?:quiero|deseo)\\s+hablar\\s+contigo\\s+como\\s+anfitri[oó]n/i.test(body.content);
    const explicitRejection = /(?:no\\s+(?:quiero|deseo)\\s+(?:hablar|seguir|continuar)|rechazo)\\b.{0,50}\\b(?:contigo|este\\s+viajero|esta\\s+viajera|conversaci[oó]n)?|\\bret[ií]rate\\b|\\bvete\\b/i.test(body.content);
    const explicitFarewell = /\\b(?:me\\s+despido|adi[oó]s|hasta\\s+luego|chau|nos\\s+vemos)\\b/i.test(body.content);
    if (explicitHostRequest) {
      const present = travelerState.filter((item: any) => item.status === "present");
      const current = present.length ? present[present.length - 1].traveler : null;
      decision = {
        participant_role: "host", traveler: null, transition: "depart_current",
        content: decision.participant_role === "traveler"
          ? `Claro. ${current?.canonical_name ?? "El viajero"} se retira; aquí estoy.`
          : decision.content,
      };
    } else if (explicitRejection) {
      decision = {
        participant_role: "host", traveler: null, transition: "reject_current",
        content: "Entendido. No insistiré con este viajero. Seguimos cuando quieras.",
      };
    } else if (explicitFarewell && travelerState.some((item: any) => item.status === "present")) {
      decision.transition = "depart_current";
    }

    // Enforce the no-traveler-at-opening rule on the server, not only in the prompt.
    const priorAssistantCount = orderedHistory.filter((m) => m.role === "host" || m.role === "traveler").length;
    if (priorAssistantCount === 0 && decision.participant_role === "traveler" &&
        !decision.dialogue?.some((segment) => segment.user_requested)) {
      decision = {
        participant_role: "host",
        traveler: null,
        content: "Te escucho. Podemos empezar por donde quieras.",
        transition: "none",
      };
    }

    let travelerId: string | null = null;
    let persistedDialogue: Array<{ traveler_id: string; canonical_name: string; traveler_type: string; content: string; user_requested: boolean }> = [];
    if (decision.participant_role === "traveler" && decision.dialogue?.length) {
      const seenTravelerIds = new Set<string>();
      for (const segment of decision.dialogue) {
        const identity = segment.traveler;
        const normalizedSlug = slugify(identity.canonical_name);
        const { data: existing } = await userDb.from("travelers")
          .select("id, canonical_name")
          .ilike("canonical_name", identity.canonical_name)
          .limit(1).maybeSingle();
        let resolvedId: string | null = existing?.id ?? null;
        if (!resolvedId) {
          const { data: inserted, error: insertError } = await admin.from("travelers").upsert({
            slug: normalizedSlug,
            canonical_name: identity.canonical_name,
            traveler_type: normalizeTravelerType(identity.traveler_type),
            disambiguation: identity.disambiguation,
            time_context: identity.time_context,
            knowledge_profile: {},
            source_status: "unverified",
            is_active: true,
          }, { onConflict: "slug", ignoreDuplicates: true }).select("id").maybeSingle();
          if (insertError) {
            await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "traveler_registration_failed", p_retryable: true });
            return json({ error: "Could not register a selected traveler" }, 503);
          }
          resolvedId = inserted?.id ?? null;
          if (!resolvedId) {
            const { data: bySlug } = await userDb.from("travelers").select("id")
              .eq("slug", normalizedSlug).maybeSingle();
            resolvedId = bySlug?.id ?? null;
          }
        }
        if (!resolvedId) {
          await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "traveler_resolution_failed", p_retryable: true });
          return json({ error: "Could not resolve a selected traveler" }, 503);
        }
        if (seenTravelerIds.has(resolvedId)) continue;
        seenTravelerIds.add(resolvedId);

        const priorState = travelerState.find((item: any) => item.traveler_id === resolvedId);
        const explicitReturn = segment.user_requested === true;
        if ((priorState?.status === "rejected" || priorState?.status === "departed") && !explicitReturn) {
          // A traveler who left or was rejected cannot return on the model's initiative.
          continue;
        }
        if (!priorState || priorState.status !== "present") {
          const returning = priorState?.status === "rejected" || priorState?.status === "departed";
          const { error: presenceError } = await admin.from("session_travelers").upsert({
            session_id: body.session_id,
            traveler_id: resolvedId,
            status: "present",
            arrival_reason: identity.arrival_reason ?? (returning ? "Convocado nuevamente por el usuario." : null),
            source_message_ids: [userMessage.id],
            departed_at: null,
          }, { onConflict: "session_id,traveler_id" });
          if (presenceError) {
            await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "traveler_presence_failed", p_retryable: true });
            return json({ error: "Could not update traveler presence" }, 503);
          }
          await admin.from("session_events").insert({
            session_id: body.session_id,
            event_type: "traveler_arrived",
            payload: {
              traveler_id: resolvedId,
              canonical_name: identity.canonical_name,
              arrival_reason: identity.arrival_reason,
              returning,
              explicitly_summoned: explicitReturn,
            },
            source_message_id: userMessage.id,
          });
        }
        // Materialize the pending invitation only now that the invited traveler
        // has actually appeared in the conversation.
        const pending = (session.active_state ?? {}).pending_invitation;
        if (pending && slugify(String(pending.canonical_name ?? "")) === normalizedSlug &&
            pending.invited_by_traveler_id && pending.invited_by_traveler_id !== resolvedId) {
          const { data: existingConnection } = await userDb.from("traveler_connections")
            .select("id").eq("session_id", body.session_id)
            .eq("from_traveler_id", pending.invited_by_traveler_id)
            .eq("to_traveler_id", resolvedId).limit(1).maybeSingle();
          if (!existingConnection) {
            await admin.from("traveler_connections").insert({
              session_id: body.session_id,
              from_traveler_id: pending.invited_by_traveler_id,
              to_traveler_id: resolvedId,
              connection_type: pending.connection_type ?? "invitation",
              explanation: pending.explanation ?? "Invitación de otro viajero.",
              initiated_by: "traveler",
              source_message_ids: [userMessage.id],
            });
            await admin.from("session_events").insert({
              session_id: body.session_id,
              event_type: "traveler_invoked_traveler",
              payload: {
                from_traveler_id: pending.invited_by_traveler_id,
                to_traveler_id: resolvedId,
                canonical_name: identity.canonical_name,
                explanation: pending.explanation,
              },
              source_message_id: userMessage.id,
            });
          }
        }
        segment.traveler_id = resolvedId;
        persistedDialogue.push({
          traveler_id: resolvedId,
          canonical_name: identity.canonical_name,
          traveler_type: normalizeTravelerType(identity.traveler_type),
          content: segment.content,
          user_requested: explicitReturn,
        });
      }

      if (persistedDialogue.length === 0) {
        decision = {
          participant_role: "host",
          traveler: null,
          dialogue: [],
          content: "Los viajeros que mencionás ya se habían retirado de este encuentro. Puedo volver a convocarlos cuando me lo pidas expresamente.",
          transition: "none",
        };
      } else {
        const lead = persistedDialogue[0];
        travelerId = lead.traveler_id;
        decision.traveler = decision.dialogue!.find((part) => part.traveler_id === lead.traveler_id)?.traveler ?? decision.traveler;
        decision.content = persistedDialogue.map((part) => part.canonical_name + ":\\n" + part.content).join("\\n\\n");
      }
    }

    const { data: completed, error: completeError } = await admin.rpc("complete_conversation_turn", {
      p_turn_id: turn.id,
      p_content: decision.content,
      p_role: decision.participant_role,
      p_traveler_id: travelerId,
      p_metadata: {
        model: completion.model,
        finish_reason: completion.finishReason,
        structured_retry: retriedInvalidOutput,
        dialogue_segments: persistedDialogue,
      },
    });
    if (completeError) {
      console.error("complete turn failed", completeError.code);
      await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "persistence_failed", p_retryable: true });
      return json({ error: "Could not save the assistant response; the turn can be retried" }, 503);
    }

    await recordModelUsage(admin, {
      userId,
      sessionId: body.session_id,
      turnId: turn.id,
      model: completion.model,
      callKind: retriedInvalidOutput ? "other" : "main",
      usage: completion.usage,
      durationMs,
    });

    // Persist explicit departure/rejection as durable session state, not just prose.
    const currentPresent = travelerState.filter((item: any) => item.status === "present");
    const transitionTargetId = decision.participant_role === "traveler" ? travelerId :
      (isUuid(latestAssistantMessage?.traveler_id) ? latestAssistantMessage.traveler_id :
        (currentPresent.length ? currentPresent[currentPresent.length - 1].traveler_id : null));
    if (decision.transition !== "none" && transitionTargetId) {
      const nextStatus = decision.transition === "reject_current" ? "rejected" : "departed";
      const { data: transitioned, error: transitionError } = await admin.from("session_travelers")
        .update({ status: nextStatus, departed_at: new Date().toISOString() })
        .eq("session_id", body.session_id).eq("traveler_id", transitionTargetId).eq("status", "present")
        .select("traveler_id").maybeSingle();
      if (transitionError) console.error("traveler transition failed", transitionError.code);
      if (transitioned) {
        await admin.from("session_events").insert({
          session_id: body.session_id,
          event_type: nextStatus === "rejected" ? "traveler_rejected" : "traveler_departed",
          payload: { traveler_id: transitionTargetId, reason: decision.transition },
          source_message_id: completed?.assistant_message?.id ?? null,
        });
      }
    }

    // Keep an invitation as lightweight session state only. The invitee is not
    // a Library traveler and is not present until they actually speak.
    if (decision.participant_role === "traveler" && travelerId && decision.invitation) {
      const invitedSlug = slugify(decision.invitation.canonical_name);
      if (invitedSlug && invitedSlug !== slugify(decision.traveler?.canonical_name ?? "")) {
        await admin.from("session_events").insert({
          session_id: body.session_id,
          event_type: "traveler_invitation_pending",
          payload: {
            from_traveler_id: travelerId,
            invited_canonical_name: decision.invitation.canonical_name,
            explanation: decision.invitation.explanation,
            connection_type: decision.invitation.connection_type,
          },
          source_message_id: completed?.assistant_message?.id ?? null,
        });
        await admin.from("sessions").update({
          active_state: { ...(session.active_state ?? {}), pending_invitation: {
            canonical_name: decision.invitation.canonical_name,
            traveler_type: normalizeTravelerType(decision.invitation.traveler_type),
            disambiguation: decision.invitation.disambiguation,
            time_context: decision.invitation.time_context,
            invited_by_traveler_id: travelerId,
            invited_by: decision.traveler?.canonical_name ?? null,
            explanation: decision.invitation.explanation,
            connection_type: decision.invitation.connection_type,
          } },
        }).eq("id", body.session_id);
      }
    } else if ((session.active_state ?? {}).pending_invitation) {
      // Any user redirection or completed next turn consumes the pending invitation.
      const nextState = { ...(session.active_state ?? {}) };
      delete nextState.pending_invitation;
      await admin.from("sessions").update({ active_state: nextState }).eq("id", body.session_id);
    }

    let assistantMessage = completed?.assistant_message ?? null;
    if (assistantMessage?.traveler_id) {
      const { data: traveler, error: travelerError } = await userDb.from("travelers")
        .select("id, canonical_name, traveler_type, disambiguation, time_context")
        .eq("id", assistantMessage.traveler_id)
        .maybeSingle();
      if (travelerError) console.error("assistant traveler lookup failed", travelerError.code);
      assistantMessage = { ...assistantMessage, traveler: traveler ?? null };
    }

    // Compact the session into durable semantic memory periodically.
    // This auxiliary task never changes the success/failure status of the turn.
    const memoryResult = await maybeUpdateSessionMemory(admin, {
      sessionId: body.session_id,
      userId,
      turnId: turn.id,
    });
    if (!memoryResult.updated && memoryResult.reason !== "below_threshold" &&
        memoryResult.reason !== "snapshot_version_changed") {
      console.error("session memory compaction skipped", memoryResult.reason);
    }

    return json({
      user_message: userMessage,
      assistant_message: assistantMessage,
      session: { id: session.id, status: session.status, mode: session.mode, memory_version: session.memory_version },
      turn: { status: "completed", replayed: false },
      context: { omitted_message_count: built.omittedMessageCount, estimated_input_tokens: built.estimatedInputTokens },
    }, 201);
  } catch (error) {
    const safeCode = error instanceof DeepSeekError ? error.code : "conversation_internal_error";
    if (activeTurnId) {
      try {
        await admin.rpc("fail_conversation_turn", {
          p_turn_id: activeTurnId,
          p_error_code: safeCode,
          p_retryable: true,
        });
      } catch { /* best-effort failure recording */ }
    }
    console.error("conversation-api failed", safeCode, error instanceof DeepSeekError ? error.message : "");
    // Best effort: the turn may not yet have been claimed if an earlier operation failed.
    return json({
      error: error instanceof DeepSeekError && error.code === "missing_api_key"
        ? "The model provider is not configured"
        : "Conversation could not be completed",
      retryable: true,
    }, error instanceof DeepSeekError && error.code === "missing_api_key" ? 503 : 502);
  }
});

Deno.serve((req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  return handler(req);
});
