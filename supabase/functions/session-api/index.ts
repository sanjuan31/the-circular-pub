import { withSupabase } from "npm:@supabase/server@^1";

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

const handler = withSupabase({ auth: "user" }, async (req, ctx) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const userId = ctx.userClaims?.id;
  if (typeof userId !== "string") return json({ error: "Unauthorized" }, 401);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Request body must be valid JSON" }, 400);
  }

  const action = body.action;
  const supabase = ctx.supabase;

  try {
    if (action === "create_session" || action === "new_start") {
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 160) : null;
      const { data, error } = await supabase
        .from("sessions")
        .insert({ user_id: userId, title, status: "active", mode: "simulation" })
        .select("id, title, status, mode, started_at, updated_at, active_state, memory_version")
        .single();

      if (error) {
        console.error("create_session failed", error.code);
        return json({ error: "Could not create session" }, 500);
      }
      return json({ session: data }, 201);
    }

    if (action === "get_latest_active_session") {
      const { data, error } = await supabase.from("sessions")
        .select("id, title, status, mode, started_at, updated_at, ended_at, active_state, memory_version")
        .eq("user_id", userId).eq("status", "active")
        .order("updated_at", { ascending: false }).limit(1).maybeSingle();
      if (error) {
        console.error("get_latest_active_session failed", error.code);
        return json({ error: "Could not retrieve active session" }, 500);
      }
      return json({ session: data });
    }


    if (action === "list_sessions") {
      const requestedLimit = typeof body.limit === "number" ? Math.floor(body.limit) : 20;
      const limit = Math.min(50, Math.max(1, requestedLimit));
      if (body.before_updated_at !== undefined &&
          (typeof body.before_updated_at !== "string" || !Number.isFinite(Date.parse(body.before_updated_at)))) {
        return json({ error: "before_updated_at must be a valid date-time" }, 400);
      }

      let query = supabase.from("sessions")
        .select("id, title, status, mode, started_at, updated_at, ended_at, memory_version")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(limit);
      if (typeof body.before_updated_at === "string") {
        query = query.lt("updated_at", new Date(body.before_updated_at).toISOString());
      }

      const { data, error } = await query;
      if (error) {
        console.error("list_sessions failed", error.code);
        return json({ error: "Could not retrieve sessions" }, 500);
      }
      return json({
        sessions: data ?? [],
        has_more: (data ?? []).length === limit,
        next_before_updated_at: data?.length ? data[data.length - 1].updated_at : null,
      });
    }

    if (action === "get_session_journey") {
      if (!isUuid(body.session_id)) return json({ error: "A valid session_id is required" }, 400);
      const { data: session, error: sessionError } = await supabase.from("sessions")
        .select("id, title, status, mode, started_at, updated_at, ended_at, memory_version")
        .eq("id", body.session_id)
        .maybeSingle();
      if (sessionError) {
        console.error("get_session_journey session failed", sessionError.code);
        return json({ error: "Could not retrieve session journey" }, 500);
      }
      if (!session) return json({ error: "Session not found" }, 404);

      const [travelerResult, eventResult, connectionResult, threadResult, snapshotResult] = await Promise.all([
        supabase.from("session_travelers")
          .select("traveler_id, status, arrival_reason, conversation_contribution, topics, introduced_at, departed_at")
          .eq("session_id", body.session_id)
          .order("introduced_at", { ascending: true })
          .limit(100),
        supabase.from("session_events")
          .select("id, event_type, payload, source_message_id, created_at")
          .eq("session_id", body.session_id)
          .order("created_at", { ascending: true })
          .limit(200),
        supabase.from("traveler_connections")
          .select("id, from_traveler_id, to_traveler_id, connection_type, explanation, initiated_by, source_message_ids, created_at")
          .eq("session_id", body.session_id)
          .order("created_at", { ascending: true })
          .limit(200),
        supabase.from("concept_threads")
          .select("id, label, description, status, origin_message_id, last_relevant_message_id, created_at, updated_at")
          .eq("session_id", body.session_id)
          .order("created_at", { ascending: true })
          .limit(100),
        supabase.from("session_memory_snapshots")
          .select("version, summary, current_thread, open_questions, active_travelers, recent_events, source_message_range, created_at")
          .eq("session_id", body.session_id)
          .order("version", { ascending: false })
          .limit(1),
      ]);
      const failed = [travelerResult, eventResult, connectionResult, threadResult, snapshotResult]
        .find(result => result.error);
      if (failed?.error) {
        console.error("get_session_journey data failed", failed.error.code);
        return json({ error: "Could not retrieve session journey details" }, 500);
      }

      const travelerRows = travelerResult.data ?? [];
      const connectionRows = connectionResult.data ?? [];
      const travelerIds = [...new Set([
        ...travelerRows.map((item: any) => item.traveler_id),
        ...connectionRows.flatMap((item: any) => [item.from_traveler_id, item.to_traveler_id]),
      ].filter((id: unknown): id is string => typeof id === "string"))];
      let travelerById = new Map<string, any>();
      if (travelerIds.length) {
        const { data: identities, error: identityError } = await supabase.from("travelers")
          .select("id, canonical_name, traveler_type, disambiguation, time_context")
          .in("id", travelerIds);
        if (identityError) {
          console.error("get_session_journey identities failed", identityError.code);
          return json({ error: "Could not retrieve traveler identities" }, 500);
        }
        travelerById = new Map((identities ?? []).map((item: any) => [item.id, item]));
      }

      return json({
        session,
        travelers: travelerRows.map((item: any) => ({
          ...item,
          traveler: travelerById.get(item.traveler_id) ?? null,
        })),
        events: eventResult.data ?? [],
        connections: connectionRows.map((item: any) => ({
          ...item,
          from_traveler: travelerById.get(item.from_traveler_id) ?? null,
          to_traveler: travelerById.get(item.to_traveler_id) ?? null,
        })),
        concept_threads: threadResult.data ?? [],
        memory_snapshot: snapshotResult.data?.[0] ?? null,
      });
    }

    if (action === "list_encountered_travelers") {
      const { data: appearances, error: appearancesError } = await supabase.from("session_travelers")
        .select("session_id, traveler_id, status, arrival_reason, conversation_contribution, topics, introduced_at, departed_at")
        .order("introduced_at", { ascending: false })
        .limit(500);
      if (appearancesError) {
        console.error("list_encountered_travelers appearances failed", appearancesError.code);
        return json({ error: "Could not retrieve encountered travelers" }, 500);
      }

      const rows = appearances ?? [];
      const travelerIds = [...new Set(rows
        .map((item: any) => item.traveler_id)
        .filter((id: unknown): id is string => typeof id === "string"))];
      let travelerById = new Map<string, any>();
      if (travelerIds.length) {
        const { data: identities, error: identityError } = await supabase.from("travelers")
          .select("id, canonical_name, traveler_type, disambiguation, time_context")
          .in("id", travelerIds);
        if (identityError) {
          console.error("list_encountered_travelers identities failed", identityError.code);
          return json({ error: "Could not retrieve traveler identities" }, 500);
        }
        travelerById = new Map((identities ?? []).map((item: any) => [item.id, item]));
      }

      const grouped = new Map<string, any>();
      for (const appearance of rows) {
        const identity = travelerById.get(appearance.traveler_id);
        if (!identity) continue;
        const current = grouped.get(appearance.traveler_id) ?? {
          traveler: identity,
          appearances: [],
        };
        current.appearances.push({
          session_id: appearance.session_id,
          status: appearance.status,
          arrival_reason: appearance.arrival_reason,
          conversation_contribution: appearance.conversation_contribution,
          topics: appearance.topics,
          introduced_at: appearance.introduced_at,
          departed_at: appearance.departed_at,
        });
        grouped.set(appearance.traveler_id, current);
      }
      return json({
        travelers: [...grouped.values()],
        has_more: rows.length === 500,
      });
    }

    if (action === "get_session" || action === "pause_session" || action === "resume_session") {
      if (!isUuid(body.session_id)) return json({ error: "A valid session_id is required" }, 400);

      if (action === "get_session") {
        const { data, error } = await supabase
          .from("sessions")
          .select("id, title, status, mode, started_at, updated_at, ended_at, active_state, memory_version")
          .eq("id", body.session_id)
          .maybeSingle();

        if (error) {
          console.error("get_session failed", error.code);
          return json({ error: "Could not retrieve session" }, 500);
        }
        if (!data) return json({ error: "Session not found" }, 404);
        return json({ session: data });
      }

      let update = supabase.from("sessions").update({
        status: action === "pause_session" ? "paused" : "active",
      }).eq("id", body.session_id);

      if (action === "pause_session") update = update.eq("status", "active");
      if (action === "resume_session") update = update.eq("status", "paused");

      const { data, error } = await update
        .select("id, status, updated_at")
        .maybeSingle();

      if (error) {
        console.error("session status update failed", error.code);
        return json({ error: "Could not update session" }, 500);
      }
      if (!data) return json({ error: "Session not found or invalid state transition" }, 404);
      return json({ session: data });
    }

    if (action === "append_user_message") {
      if (!isUuid(body.session_id)) return json({ error: "A valid session_id is required" }, 400);
      if (typeof body.content !== "string" || body.content.trim().length === 0) {
        return json({ error: "Message content cannot be empty" }, 400);
      }
      if (body.content.length > 20000) return json({ error: "Message is too long" }, 413);
      if (body.idempotency_key !== undefined && !isUuid(body.idempotency_key)) {
        return json({ error: "idempotency_key must be a UUID" }, 400);
      }

      const { data, error } = await supabase.rpc("append_session_user_message", {
        p_session_id: body.session_id,
        p_content: body.content,
        p_idempotency_key: body.idempotency_key ?? null,
        p_metadata: {},
      });

      if (error) {
        console.error("append_user_message failed", error.code);
        if (error.code === "P0002") return json({ error: "Session not found" }, 404);
        if (error.code === "42501") return json({ error: "Not authorized" }, 403);
        if (error.code === "55000") return json({ error: "Session is not active" }, 409);
        return json({ error: "Could not save message" }, 500);
      }
      return json({ message: data }, 201);
    }

    if (action === "list_messages") {
      if (!isUuid(body.session_id)) return json({ error: "A valid session_id is required" }, 400);
      const requestedLimit = typeof body.limit === "number" ? Math.floor(body.limit) : 50;
      const limit = Math.min(100, Math.max(1, requestedLimit));
      if (body.before_sequence !== undefined &&
          (typeof body.before_sequence !== "number" || !Number.isInteger(body.before_sequence) || body.before_sequence < 1)) {
        return json({ error: "before_sequence must be a positive integer" }, 400);
      }

      let query = supabase
        .from("messages")
        .select("id, sequence_number, role, traveler_id, content, metadata, created_at")
        .eq("session_id", body.session_id)
        .order("sequence_number", { ascending: false })
        .limit(limit);

      if (typeof body.before_sequence === "number") {
        query = query.lt("sequence_number", body.before_sequence);
      }

      const { data, error } = await query;
      if (error) {
        console.error("list_messages failed", error.code);
        return json({ error: "Could not retrieve messages" }, 500);
      }

      const messages = (data ?? []).reverse();
      const travelerIds = [...new Set(messages
        .map((message: any) => message.traveler_id)
        .filter((id: unknown): id is string => typeof id === "string"))];
      let travelerById = new Map<string, any>();
      if (travelerIds.length) {
        const { data: travelers, error: travelerError } = await supabase
          .from("travelers")
          .select("id, canonical_name, traveler_type, disambiguation, time_context")
          .in("id", travelerIds);
        if (travelerError) {
          console.error("list message travelers failed", travelerError.code);
          return json({ error: "Could not retrieve traveler identities" }, 500);
        }
        travelerById = new Map((travelers ?? []).map((traveler: any) => [traveler.id, traveler]));
      }
      const enrichedMessages = messages.map((message: any) => ({
        ...message,
        traveler: message.traveler_id ? travelerById.get(message.traveler_id) ?? null : null,
      }));
      return json({
        messages: enrichedMessages,
        has_more: messages.length === limit,
        next_before_sequence: messages.length ? messages[0].sequence_number : null,
      });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (error) {
    console.error("session-api unexpected error", error instanceof Error ? error.message : "unknown");
    return json({ error: "Unexpected server error" }, 500);
  }
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  return handler(req);
});
