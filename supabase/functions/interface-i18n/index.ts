import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SOURCE_VERSION = "2026-12-14-v3";
const SOURCE: Record<string, string> = {
  status_label: "Estado",
  intro_kicker: "UN ESPACIO PARA EL ENCUENTRO",
  intro_copy_1: "No es una red social ni un catálogo de personajes. Es un lugar para poner una idea en conversación y encontrarse con viajeros —personas, voces, obras y presencias de otros tiempos— que pueden abrir perspectivas inesperadas.",
  intro_copy_2: "Aquí la conversación es el centro. Los encuentros dejan memoria, pero no imponen un camino: cada diálogo puede descubrir el suyo.",
  intro_foot: "UNA CONVERSACIÓN PUEDE ABRIR MUCHOS CAMINOS",
  enter_pub: "Entrar al Pub",
  welcome_intro: "Hay ideas, obras y presencias que siguen hablando mucho después de su tiempo. El Pub es un lugar para encontrarse con ellas, conversar y dejar que una conversación abra caminos inesperados.",
  welcome_note: "No hay un catálogo cerrado de viajeros ni un recorrido predeterminado. Cada encuentro encuentra su propio rumbo.",
  auth_title: "Entrar al Pub",
  auth_intro: "Tu cuenta conserva tus encuentros y la memoria de tus conversaciones.",
  email_placeholder: "Tu correo electrónico",
  password_placeholder: "Contraseña",
  signup: "Crear cuenta",
  login: "Iniciar sesión",
  auth_note: "Tu correo y contraseña se utilizan únicamente para acceder a tu cuenta.",
  session_title: "Tu encuentro",
  session_not_started: "Todavía no iniciado",
  start_encounter: "Comenzar un encuentro",
  new_encounter: "Nuevo encuentro",
  logout: "Salir",
  conversation: "Conversación",
  library: "Biblioteca",
  message_placeholder: "¿Qué te gustaría poner en conversación?",
  send: "Enviar mensaje",
  send_wait: "Esperando respuesta…",
  send_help: "La conversación puede tardar unos instantes en responder.",
  support_copy: "Si este espacio te resulta valioso, puedes ayudar a mantener abierto el Pub.",
  donate: "Donar en Patreon",
  status_waiting: "Esperando inicio de sesión.",
  status_ready: "Tu espacio está listo.",
  status_welcome: "Te damos la bienvenida. Cuando quieras, inicia un encuentro.",
  status_started: "El encuentro comenzó. La conversación está abierta.",
  status_resumed: "Tu encuentro anterior está listo para continuar.",
  status_recovered: "Encuentro recuperado. Puedes continuar.",
  status_restore_failed: "Sesión autenticada, pero no se pudo recuperar la conversación.",
  status_history_failed: "Sesión recuperada, pero no se pudo cargar el historial.",
  status_session_error: "No se pudo recuperar la sesión",
  status_session_loading: "Buscando tu sesión activa…",
  status_session_empty: "Todavía no iniciado",
  status_session_active: "Encuentro en curso",
  status_logout: "Sesión cerrada.",
  status_no_session: "Todavía no creada",
  status_start_first: "Primero inicia un encuentro.",
  status_write_first: "Escribí un mensaje antes de enviarlo.",
  status_sending: "Tu mensaje está en camino. Espera la respuesta para continuar.",
  status_continue: "La conversación continúa.",
  status_processing: "Tu mensaje está en proceso. Espera antes de volver a enviarlo.",
  status_pending: "El mensaje fue recibido, pero todavía no hay una respuesta. Revisa el estado antes de volver a enviarlo.",
  status_request_failed: "La solicitud no se completó.",
  status_send_failed: "No se pudo enviar:",
  status_send_error: "Error al enviar:",
  status_account_fields: "Introduce un correo electrónico y una contraseña de al menos 8 caracteres.",
  status_account_created: "La cuenta se ha creado y has iniciado sesión.",
  status_email_confirm: "La cuenta se ha creado. Revisa tu correo electrónico para confirmar la dirección y luego inicia sesión.",
  status_account_error: "No se pudo crear la cuenta:",
  status_login_error: "No se pudo iniciar sesión:",
  status_session_create_error: "No se pudo crear la sesión:",
  status_session_start: "El encuentro comenzó. La conversación está abierta.",
  status_unexpected: "Error inesperado",
  date_unavailable: "Fecha no disponible",
  loading_encounters: "Cargando encuentros…",
  your_encounters: "Tus encuentros",
  no_encounters: "Todavía no hay encuentros guardados.",
  open_journey: "Abrir recorrido",
  load_encounters_error: "No se pudieron cargar los encuentros:",
  loading_travelers: "Buscando viajeros encontrados…",
  travelers_found: "Viajeros que encontraste",
  no_travelers: "Todavía no hay viajeros registrados en tus encuentros.",
  encounter_count: "Encuentros:",
  view_encounters: "Ver encuentros",
  open_encounter: "Abrir encuentro",
  load_travelers_error: "No se pudieron cargar los viajeros:",
  resume_encounter: "Retomar este encuentro",
  encounter: "Encuentro",
  thread_memory: "Hilo y memoria",
  current_thread: "Hilo actual:",
  open_questions: "Preguntas abiertas",
  encounter_travelers: "Viajeros del encuentro",
  connections: "Conexiones",
  one_traveler: "Un viajero",
  another_traveler: "otro viajero",
  conceptual_paths: "Caminos conceptuales",
  milestones: "Hitos del recorrido",
  transcript: "Conversación",
  transcript_limit: "Se muestran los últimos 100 mensajes de este encuentro.",
  open_journey_error: "No se pudo abrir el recorrido:",
  loading_journey: "Recuperando el recorrido…",
  journey_title: "Encuentro",
  user_label: "Tú",
  host_label: "Anfitrión",
  traveler_label: "Viajero",
  journey_date_status: "Fecha no disponible",
  invite_status: "La conversación puede tardar unos instantes en responder."
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

const inflight = new Map<string, Promise<Record<string, string>>>();

async function translate(locale: string): Promise<Record<string, string>> {
  const apiKey = Deno.env.get("DEEPSEEK_API_KEY");
  if (!apiKey) throw new Error("Translation provider is not configured.");
  const model = Deno.env.get("DEEPSEEK_MODEL") || "deepseek-flash";
  const response = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      temperature: 0.1,
      max_tokens: 4096,
      thinking: { type: "disabled" },
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "You are a professional software interface translator. Translate every value into the requested language and locale. Return only a valid JSON object with exactly the same keys and string values. Preserve meaning, tone, punctuation, and concise UI wording. Do not translate the brand name The Circular Pub, personal names, or proper names. Do not add explanations, markdown, or keys. Keep the distinction between the host and travelers. Use natural contemporary language, not literal word-for-word translation."
        },
        {
          role: "user",
          content: JSON.stringify({ target_locale: locale, source_language: "Spanish", strings: SOURCE })
        }
      ]
    }),
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) throw new Error(`Translation provider returned HTTP ${response.status}.`);
  const payload = await response.json();
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("Translation provider returned no content.");
  const parsed = JSON.parse(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid translation object.");
  const result: Record<string, string> = {};
  for (const key of Object.keys(SOURCE)) {
    if (typeof parsed[key] !== "string" || !parsed[key].trim()) {
      throw new Error(`Translation is missing key: ${key}`);
    }
    result[key] = parsed[key].trim();
  }
  return result;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json();
    const rawLocale = typeof body?.locale === "string" ? body.locale.trim() : "";
    if (!/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(rawLocale) || rawLocale.length > 35) {
      return json({ error: "A valid locale is required." }, 400);
    }
    const locale = rawLocale;
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) throw new Error("Database service is not configured.");
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: cached, error: readError } = await admin
      .from("interface_translations")
      .select("translations")
      .eq("locale", locale)
      .eq("source_version", SOURCE_VERSION)
      .maybeSingle();
    if (readError) throw new Error("Could not read translation cache.");
    if (cached?.translations) return json({ locale, source_version: SOURCE_VERSION, translations: cached.translations, cache_hit: true });

    const cacheKey = locale + ":" + SOURCE_VERSION;
    let job = inflight.get(cacheKey);
    if (!job) {
      job = (async () => {
        const translations = await translate(locale);
        const { error: writeError } = await admin.from("interface_translations").upsert({
          locale,
          source_version: SOURCE_VERSION,
          translations,
          updated_at: new Date().toISOString()
        }, { onConflict: "locale,source_version", ignoreDuplicates: true });
        if (writeError) throw new Error("Could not save interface translation.");
        const { data: stored, error: verifyError } = await admin
          .from("interface_translations")
          .select("translations")
          .eq("locale", locale)
          .eq("source_version", SOURCE_VERSION)
          .single();
        if (verifyError || !stored?.translations) throw new Error("Could not verify saved interface translation.");
        return stored.translations as Record<string, string>;
      })();
      inflight.set(cacheKey, job);
      job.finally(() => inflight.delete(cacheKey)).catch(() => {});
    }
    const translations = await job;
    return json({ locale, source_version: SOURCE_VERSION, translations, cache_hit: false });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Could not prepare interface language." }, 500);
  }
});
