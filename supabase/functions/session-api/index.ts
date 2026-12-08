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
