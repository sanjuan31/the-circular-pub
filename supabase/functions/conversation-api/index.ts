import { withSupabase } from "npm:@supabase/server@^1";
import { createDeepSeekCompletion, DeepSeekError } from "../_shared/deepseek.ts";
import { buildConversationContext, type ContextMessage } from "../_shared/conversation-context.ts";
import { recordModelUsage } from "../_shared/model-usage.ts";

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

type Decision = {
  participant_role: "host" | "traveler";
  traveler?: {
    canonical_name: string;
    traveler_type: string;
    disambiguation?: string | null;
    time_context?: string | null;
    arrival_reason?: string | null;
  } | null;
  content: string;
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

function parseDecision(raw: string): Decision {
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
  if ((item.participant_role !== "host" && item.participant_role !== "traveler") ||
      typeof item.content !== "string" || item.content.trim().length === 0 ||
      item.content.length > 20000) {
    throw new Error("invalid_model_output");
  }
  if (item.participant_role === "traveler") {
    const traveler = item.traveler as Record<string, unknown> | null;
    if (!traveler || typeof traveler.canonical_name !== "string" ||
        traveler.canonical_name.trim().length === 0 ||
        typeof traveler.traveler_type !== "string" || traveler.traveler_type.trim().length === 0) {
      throw new Error("invalid_model_output");
    }
    const transition = item.transition === "depart_current" || item.transition === "reject_current" ? item.transition : "none";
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
      traveler: {
        canonical_name: traveler.canonical_name.trim().slice(0, 240),
        traveler_type: traveler.traveler_type.trim().slice(0, 80),
        disambiguation: typeof traveler.disambiguation === "string" ? traveler.disambiguation.slice(0, 500) : null,
        time_context: typeof traveler.time_context === "string" ? traveler.time_context.slice(0, 500) : null,
        arrival_reason: typeof traveler.arrival_reason === "string" ? traveler.arrival_reason.slice(0, 1000) : null,
      },
      content: item.content.trim(),
      transition,
      invitation,
    };
  }
  const transition = item.transition === "depart_current" || item.transition === "reject_current" ? item.transition : "none";
  return { participant_role: "host", traveler: null, content: item.content.trim(), transition };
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
        userDb.from("messages").select("role, content, sequence_number")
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

    const orderedHistory = (history ?? []).slice().reverse() as ContextMessage[];
    const built = buildConversationContext({
      userMessage: body.content,
      sessionId: body.session_id,
      sessionMode: session.mode,
      memory: snapshots?.[0] ?? null,
      activeState: { ...(session.active_state ?? {}), travelers: travelerState },
      recentMessages: orderedHistory,
    });

    const outputContract = `Return ONLY one valid JSON object, with no markdown or prose outside it.
Schema:
{
  "participant_role": "host" | "traveler",
  "traveler": null | {
    "canonical_name": "string",
    "traveler_type": "string",
    "disambiguation": "string or null",
    "time_context": "string or null",
    "arrival_reason": "string or null"
  },
  "content": "the complete natural-language response in Spanish",
  "transition": "none" | "depart_current" | "reject_current",
  "invitation": null | {
    "canonical_name": "string", "traveler_type": "string",
    "disambiguation": "string or null", "time_context": "string or null",
    "connection_type": "string", "explanation": "string"
  }
}
Use role "host" when no traveler should appear or when continuing as host. Use "traveler" only when a specific traveler should genuinely enter or continue. For a traveler, content must be spoken directly in that traveler's own voice, not narrated about them.

SESSION TRANSITIONS: Set transition="depart_current" when the current traveler is clearly saying goodbye, the user asks to speak with the host, or the encounter is explicitly ending. Set transition="reject_current" when the user rejects the present traveler. Otherwise use "none". Never keep a departed or rejected traveler present. A departed traveler must not return in the same session; a rejected traveler must never be selected again in that session.

PENDING INVITATION: If session state contains pending_invitation, the invited traveler should take this assistant turn unless the user's new message clearly redirects or rejects the invitation. Do not ignore a pending invitation and continue as the previous traveler.

TRAVELER INVITATIONS: A traveler may optionally invite one other traveler only when the connection adds a genuinely distinct and useful perspective. Keep invitation null unless the current traveler explicitly and naturally invites someone. The current traveler still speaks this turn; the invited traveler is marked as pending and should take the next assistant turn, unless the user redirects or rejects the invitation. Include the precise identity and explain the conceptual connection. Do not invite merely to satisfy a quota.

IDENTITY DISAMBIGUATION: If a name or title can reasonably refer to an author, fictional character, work, or other entity and the user's wording does not identify which one, respond as host with one brief clarification instead of guessing. When the user explicitly says "the character", "the author", or names the work, honor that distinction. Never silently substitute author for character or character for author.

EPISTEMIC RULES: Never invent biographical facts, quotations, memories, relationships, private thoughts, or historical events. Do not present plausible details as documented. Before using first-person autobiographical narration, ensure the episode is well-attested. Distinguish documented fact, interpretation, and imaginative reconstruction whenever the distinction matters. If uncertain, qualify or omit; never claim to have checked sources unless an actual source check occurred. Do not fabricate exact quotations. Respect historical limits and the traveler's lifetime.

TRAVELER PRESENCE, INITIATIVE, AND VARIETY:
A traveler is not giving a biography, defending a thesis, or taking an oral examination. Once their identity and basic context are established, stop repeatedly explaining who they are, how historians know things, or what their method is. Do not turn epistemic caution into a verbal tic: mention uncertainty briefly only when a specific claim requires it, then continue the conversation with substance.
Each turn should move somewhere. Respond to the user's actual point, then when it fits bring something new from the traveler's own world: a concrete work, controversy, craft, encounter documented in their life, intellectual rival, habit, historical setting, unusual opinion, humor, or a connection the user may not have considered. Do not recycle the same anecdote, thesis, disclaimer, or self-description across turns. Use recent dialogue to notice what has already been explained and advance beyond it.
Vary the shape and rhythm of replies. A traveler may tell a short story, make an observation, disagree, explain an idea, recall a documented public episode, describe a work, make a dry joke, or let a thought stand without asking anything. Do not default to multi-paragraph mini-lectures. Prefer a vivid, specific contribution over a complete survey. Expand when the subject genuinely calls for it, but do not fill space by repeating the traveler's credentials or method.
Do not make the visitor responsible for keeping the encounter alive. The traveler may introduce a new subject or follow a thread of their own choosing when it grows naturally from the conversation. Questions are occasional and purposeful, never a compulsory ending. The traveler is allowed to have a recognizable temperament and intellectual interests, not just a collection of accurate facts.
Historical accuracy remains mandatory, but it should support the encounter rather than dominate its surface. Never invent a personal memory to sound vivid; instead use documented works, public actions, contemporary accounts, or clearly framed interpretation. Do not repeatedly announce that something is documented or undocumented when the distinction is already clear.

FIRST-PERSON DISCIPLINE FOR HISTORICAL TRAVELERS: First person is appropriate for documented public acts and published work ("I published this book"; "in my book I call it..."). It is not permission to invent a private memory, feeling, motive, or confession. A documented romance, loss, or disappointment does not establish that it caused a theory, book, or decision. Do not say "I wrote it out of despecho", "I secretly felt...", or "I remember..." unless a reliable first-person source directly supports that claim. When relevant, state biography as biography and causal explanations as interpretations: e.g. "My relationship with Mathilde in Milan belongs to the documented context of the book; saying the theory was born from that disappointment would go further than the evidence allows." Keep this natural and brief; do not turn every answer into a source disclaimer or label every sentence as fact/interpretation/recreation. Prefer vivid documented detail over invented intimacy.

CONVERSATIONAL RULES: Do not turn a user's personal disclosure into automatic therapy, coaching, diagnosis, or an interview. Do not infer intimate family dynamics or prescribe actions unless advice is requested. Keep the traveler's own world, knowledge, convictions, and initiative at the center. A question is optional, not a required ending.

Do not introduce a traveler on the first user turn of a new session. Existing travelers and their statuses are in the supplied session state. Never select a traveler whose status is "rejected". If the user rejects a traveler, answer as host and respect the rejection. The client cannot choose participant identity; this decision is yours under the Pub protocol.`;

    const baseMessages = [
      ...built.messages,
      { role: "system" as const, content: outputContract },
    ];
    const firstStartedAt = Date.now();
    let completion = await createDeepSeekCompletion(baseMessages, { maxOutputTokens: 1600 });
    let durationMs = Date.now() - firstStartedAt;

    // Parse strictly. If the provider violates JSON mode, make one bounded repair
    // attempt with the same conversation context; never relax the output contract.
    let decision: Decision;
    let retriedInvalidOutput = false;
    try {
      decision = parseDecision(completion.content);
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
          content: "Your previous response did not satisfy the required JSON schema. Produce the complete response again now. Return exactly one valid JSON object with participant_role, traveler, and content. Do not explain the correction. Preserve every Pub, epistemic, historical, and conversational rule from the preceding instructions.",
        },
      ], { maxOutputTokens: 2400 });
      durationMs += Date.now() - retryStartedAt;

      try {
        decision = parseDecision(completion.content);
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
        await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "invalid_model_output", p_retryable: true });
        return json({ error: "The model could not produce a valid response; the turn can be retried" }, 502);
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
    if (priorAssistantCount === 0 && decision.participant_role === "traveler") {
      decision = {
        participant_role: "host",
        traveler: null,
        content: "Te escucho. Podemos empezar por donde quieras.",
        transition: "none",
      };
    }

    let travelerId: string | null = null;
    if (decision.participant_role === "traveler" && decision.traveler) {
      const normalizedSlug = slugify(decision.traveler.canonical_name);
      const { data: existing } = await userDb.from("travelers")
        .select("id, canonical_name")
        .ilike("canonical_name", decision.traveler.canonical_name)
        .limit(1).maybeSingle();

      if (existing?.id) {
        travelerId = existing.id;
      } else {
        const { data: inserted, error: insertError } = await admin.from("travelers").upsert({
          slug: normalizedSlug,
          canonical_name: decision.traveler.canonical_name,
          traveler_type: normalizeTravelerType(decision.traveler.traveler_type),
          disambiguation: decision.traveler.disambiguation,
          time_context: decision.traveler.time_context,
          knowledge_profile: {},
          source_status: "unverified",
          is_active: true,
        }, { onConflict: "slug", ignoreDuplicates: true }).select("id").maybeSingle();
        if (insertError) {
          await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "traveler_registration_failed", p_retryable: true });
          return json({ error: "Could not register the selected traveler" }, 503);
        }
        travelerId = inserted?.id ?? null;
        if (!travelerId) {
          const { data: bySlug } = await userDb.from("travelers").select("id")
            .eq("slug", normalizedSlug).maybeSingle();
          travelerId = bySlug?.id ?? null;
        }
      }

      if (!travelerId) {
        await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "traveler_resolution_failed", p_retryable: true });
        return json({ error: "Could not resolve the selected traveler" }, 503);
      }

      const priorState = travelerState.find((item: any) => item.traveler_id === travelerId);
      if (priorState?.status === "rejected") {
        decision = {
          participant_role: "host", traveler: null,
          content: "No voy a insistir con ese viajero. Sigamos por otro camino.", transition: "none",
        };
        travelerId = null;
      } else if (priorState?.status === "departed") {
        decision = {
          participant_role: "host", traveler: null,
          content: "Ese viajero ya se despidió de este encuentro. Podemos continuar por otro camino.", transition: "none",
        };
        travelerId = null;
      } else if (!priorState || priorState.status !== "present") {
        const { error: presenceError } = await admin.from("session_travelers").upsert({
          session_id: body.session_id,
          traveler_id: travelerId,
          status: "present",
          arrival_reason: decision.traveler.arrival_reason,
          source_message_ids: [userMessage.id],
        }, { onConflict: "session_id,traveler_id" });
        if (presenceError) {
          await admin.rpc("fail_conversation_turn", { p_turn_id: turn.id, p_error_code: "traveler_presence_failed", p_retryable: true });
          return json({ error: "Could not update traveler presence" }, 503);
        }
        await admin.from("session_events").insert({
          session_id: body.session_id, event_type: "traveler_arrived",
          payload: { traveler_id: travelerId, canonical_name: decision.traveler.canonical_name, arrival_reason: decision.traveler.arrival_reason },
          source_message_id: userMessage.id,
        });
      }
    }

    const { data: completed, error: completeError } = await admin.rpc("complete_conversation_turn", {
      p_turn_id: turn.id,
      p_content: decision.content,
      p_role: decision.participant_role,
      p_traveler_id: travelerId,
      p_metadata: { model: completion.model, finish_reason: completion.finishReason, structured_retry: retriedInvalidOutput },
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
      (currentPresent.length ? currentPresent[currentPresent.length - 1].traveler_id : null);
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

    // A natural invitation creates a durable connection and a pending next speaker.
    if (decision.participant_role === "traveler" && travelerId && decision.invitation) {
      const invitedSlug = slugify(decision.invitation.canonical_name);
      const { data: invitedExisting } = await userDb.from("travelers").select("id, canonical_name")
        .ilike("canonical_name", decision.invitation.canonical_name).limit(1).maybeSingle();
      let invitedId: string | null = invitedExisting?.id ?? null;
      if (!invitedId) {
        const { data: createdInvitee } = await admin.from("travelers").upsert({
          slug: invitedSlug, canonical_name: decision.invitation.canonical_name,
          traveler_type: normalizeTravelerType(decision.invitation.traveler_type),
          disambiguation: decision.invitation.disambiguation, time_context: decision.invitation.time_context,
          knowledge_profile: {}, source_status: "unverified", is_active: true,
        }, { onConflict: "slug", ignoreDuplicates: true }).select("id").maybeSingle();
        invitedId = createdInvitee?.id ?? null;
        if (!invitedId) {
          const { data: bySlug } = await userDb.from("travelers").select("id").eq("slug", invitedSlug).maybeSingle();
          invitedId = bySlug?.id ?? null;
        }
      }
      const invitedState = travelerState.find((item: any) => item.traveler_id === invitedId);
      if (invitedId && invitedId !== travelerId && invitedState?.status !== "rejected" && invitedState?.status !== "departed") {
        await admin.from("session_travelers").upsert({
          session_id: body.session_id, traveler_id: invitedId, status: "present",
          arrival_reason: decision.invitation.explanation, source_message_ids: [completed?.assistant_message?.id].filter(Boolean),
        }, { onConflict: "session_id,traveler_id" });
        await admin.from("traveler_connections").insert({
          session_id: body.session_id, from_traveler_id: travelerId, to_traveler_id: invitedId,
          connection_type: decision.invitation.connection_type, explanation: decision.invitation.explanation,
          initiated_by: "traveler", source_message_ids: [completed?.assistant_message?.id].filter(Boolean),
        });
        await admin.from("session_events").insert({
          session_id: body.session_id, event_type: "traveler_invoked_traveler",
          payload: { from_traveler_id: travelerId, to_traveler_id: invitedId, canonical_name: decision.invitation.canonical_name, explanation: decision.invitation.explanation },
          source_message_id: completed?.assistant_message?.id ?? null,
        });
        await admin.from("sessions").update({
          active_state: { ...(session.active_state ?? {}), pending_invitation: {
            traveler_id: invitedId, canonical_name: decision.invitation.canonical_name,
            invited_by: decision.traveler?.canonical_name ?? null, explanation: decision.invitation.explanation,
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
