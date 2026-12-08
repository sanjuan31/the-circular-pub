# The Circular Pub — Estado de implementación Supabase

Fecha: 2026-12-08

## Proyecto

- Supabase project: `omeouaazswhsvdhaltqq`
- Nombre: The Circular Pub
- Región: `sa-east-1` (São Paulo)
- Organización: Starlight dm
- Plan consultado al crear: Free
- Costo cotizado de creación: USD 0/mes
- Estado observado: `ACTIVE_HEALTHY`

## Base de datos implementada

Once migraciones remotas aplicadas y versionadas en `supabase/migrations/`:

1. `20261208094000_initial_circular_pub_schema.sql`
2. `20261208094017_index_remaining_foreign_keys.sql`
3. `20261208094046_make_messages_events_snapshots_append_only.sql`
4. `20261208094111_revoke_implicit_anon_and_public_access.sql`
5. `20261208095056_add_atomic_user_message_rpc.sql`
6. `20261208095200_require_active_session_for_new_messages.sql`
7. `20261208101728_create_conversation_turns_and_secure_server_writes.sql`
8. `20261208101803_reject_null_assistant_participant_role.sql`
9. `20261208101849_add_atomic_conversation_turn_claim_and_failure.sql`
10. `20261208103331_create_server_only_model_usage_events.sql`
11. `20261208103508_enforce_append_only_model_usage_events.sql`

### Tablas

- `travelers`: registro de identidades que ya aparecieron efectivamente en sesiones; no es catálogo de candidatos ni limita el universo abierto de viajeros.
- `traveler_sources`: procedencia documental opcional para verificar o contextualizar viajeros que ya aparecieron; no alimenta una lista cerrada de selección.
- `sessions`: sesiones propiedad de cada usuario.
- `messages`: mensajes ordenados, con clave de idempotencia.
- `conversation_turns`: ledger privado de procesamiento, reintentos e idempotencia por turno.
- `model_usage_events`: registro privado de tokens, caché, duración y costo estimado por llamada al modelo; no almacena prompts ni respuestas.
- `session_travelers`: presencia, despedida o rechazo de viajeros.
- `session_events`: sucesos de sesión.
- `concept_threads`: hilos conceptuales.
- `concept_thread_travelers`: relación entre hilos y viajeros.
- `traveler_connections`: conexiones y convocatorias.
- `session_memory_snapshots`: snapshots versionados.
- `user_preferences`: preferencias persistentes con trazabilidad.

## Seguridad verificada

- RLS habilitado en las 13 tablas, incluidas `conversation_turns` y `model_usage_events`.
- `conversation_turns` no tiene políticas para clientes y no concede privilegios a `anon` ni `authenticated`; el ledger queda reservado al backend (`service_role`).
- Los clientes autenticados conservan lectura RLS de mensajes, eventos, snapshots, viajeros presentes, hilos y conexiones, pero ya no pueden escribir directamente esos estados.
- Se revocó el INSERT directo de `authenticated` sobre `messages`; no pueden suplantar al anfitrión ni a un viajero.
- `append_session_user_message` y `begin_conversation_turn` son RPC `SECURITY DEFINER` deliberadamente acotadas: exigen `auth.uid()`, verifican propiedad y estado activo, usan `search_path` vacío y no ejecutan SQL dinámico. Solo están concedidas a `authenticated`/`service_role` según corresponda.
- `complete_conversation_turn` es `SECURITY INVOKER` y solo puede ejecutarla `service_role`; inserta la respuesta y completa el turno en una sola transacción.
- `claim_conversation_turn` reclama un turno con bloqueo, impide dos procesamientos simultáneos y permite recuperar un `processing` abandonado tras un umbral acotado.
- `fail_conversation_turn` marca el turno como recuperable o terminal y normaliza el código de error; ambas RPC son `SECURITY INVOKER` y exclusivas de `service_role`.
- El advisor actual informa dos advertencias por las RPC `SECURITY DEFINER` accesibles a usuarios autenticados y una nota por la tabla privada sin políticas. Son decisiones intencionales y acotadas; no se ocultan como «sin hallazgos».
- La metadata de funciones, RLS y privilegios fue consultada después de aplicar las migraciones. Todavía falta una prueba funcional con un usuario autenticado real.

## API desplegada

Edge Functions `session-api` versión 5, `conversation-api` versión 2 y `test-console` versión 1, todas `ACTIVE` (verificado en Supabase el 2026-12-08).

URL: `https://omeouaazswhsvdhaltqq.supabase.co/functions/v1/session-api`

Autenticación: `@supabase/server` con `auth: "user"`. El gateway JWT está desactivado para esta función porque el SDK valida el JWT y crea un cliente con el contexto RLS del usuario. No se utiliza una clave privilegiada.

Acciones:
- `create_session` / `new_start`
- `get_session`
- `pause_session`
- `resume_session`
- `append_user_message`
- `list_messages`

Contrato detallado: [SESSION_API.md](./SESSION_API.md).\n\n### Orquestación conversacional desplegada\n\n`conversation-api`, versión 1, está desplegada en `https://omeouaazswhsvdhaltqq.supabase.co/functions/v1/conversation-api`. Exige JWT validado por `withSupabase({ auth: "user" })`; gateway JWT verification permanece desactivada porque la función valida internamente la sesión.\n\nContrato: [CONVERSATION_API.md](./CONVERSATION_API.md). Consola temporal de prueba: `https://omeouaazswhsvdhaltqq.supabase.co/functions/v1/test-console`.\n\nLa función integra `begin_conversation_turn`, `claim_conversation_turn`, `complete_conversation_turn` y `fail_conversation_turn`; lee historial/memoria/estado bajo RLS, construye contexto acotado, llama al adaptador DeepSeek, valida la salida JSON, registra identidades/presencia de viajeros cuando corresponde, persiste la respuesta y registra uso agregado. La recuperación de turnos abandonados y las repeticiones idempotentes están contempladas.

## Pendiente de configuración del proyecto

La exposición de `public` en Data API no se pudo confirmar desde la consulta SQL. Antes de conectar los clientes, revisar [Data API Settings](https://supabase.com/dashboard/project/omeouaazswhsvdhaltqq/integrations/data_api/settings):

1. Confirmar que Data API esté habilitada.
2. Confirmar que `public` esté entre los esquemas expuestos.
3. Mantener las concesiones SQL mínimas y RLS activas.

No habilitar acceso anónimo ni publicar claves secretas en los clientes.

## Persistencia de turnos implementada

- Se creó `conversation_turns`, con idempotencia por sesión, vínculo al mensaje de usuario y al mensaje de respuesta, estados de procesamiento, participante decidido por servidor e información de recuperación.
- `begin_conversation_turn` registra mensaje de usuario y ledger en una transacción; las repeticiones con la misma clave recuperan el turno existente y el mismo contenido. Reutilizar la clave con contenido distinto se rechaza.
- `claim_conversation_turn` realiza la reclamación exclusiva, incrementa intentos y recupera procesamientos abandonados tras el umbral.
- `complete_conversation_turn` inserta el mensaje del anfitrión/viajero y marca el turno como completado atómicamente. Solo `service_role` puede ejecutarla; un viajero debe constar como presente en esa sesión.
- `fail_conversation_turn` registra un error no sensible y deja el turno listo para reintento o lo cierra de forma terminal.
- La numeración se asigna bajo bloqueo de la sesión.
- Se verificaron RLS, grants, ACL de las funciones y las nueve migraciones remotas.
- `session-api` sigue siendo la única Edge Function activa. `conversation-api` todavía no existe ni está desplegada.

## Proveedor de modelos elegido

- Proveedor: DeepSeek.
- Integración prevista: API compatible con OpenAI desde una Edge Function.
- Base URL: `https://api.deepseek.com`.
- Modelo predeterminado del prototipo: `deepseek-flash`; `deepseek-v4-pro` queda disponible para futuras comparaciones.
- Documentación oficial: [API](https://api-docs.deepseek.com/), [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/), [Modelos y precios](https://api-docs.deepseek.com/quick_start/pricing/).
- El usuario informó que guardó el secreto `DEEPSEEK_API_KEY` en Supabase Edge Functions Secrets. La herramienta disponible no permite inspeccionar secretos, por lo que su presencia y validez todavía no se verificaron.
- Adaptador inicial creado en `supabase/functions/_shared/deepseek.ts`: lee la clave en runtime, usa `https://api.deepseek.com`, predetermina `deepseek-flash`, aplica timeout, usa 1.600 tokens como salida predeterminada (con techo técnico de 4.096 si el orquestador justifica un override) y normaliza la respuesta.
- El adaptador está integrado en `conversation-api` y desplegado. No se ha realizado todavía una llamada real a DeepSeek.

## Constructor de contexto y medición de consumo

Implementado y versionado:
- `supabase/functions/_shared/conversation-context.ts`: compone instrucciones del Pub, memoria compacta, estado y hasta 24 mensajes recientes; objetivo preventivo de 6.000 tokens estimados y 21.000 caracteres. Recorta primero los mensajes más antiguos y preserva instrucciones y mensaje actual.
- `supabase/functions/_shared/model-usage.ts`: calcula costo estimado por llamada con tarifa/modelo y nivel horario; usa métricas de caché cuando el proveedor las devuelve; registra eventos sin contenido conversacional.
- `supabase/functions/_shared/deepseek.ts`: normaliza `prompt_cache_hit_tokens` y `prompt_cache_miss_tokens` además de los tokens totales.
- Migración `20261208103331_create_server_only_model_usage_events.sql` aplicada y versionada.
- Se verificó RLS habilitado: `anon` y `authenticated` no pueden leer ni insertar; `service_role` puede leer e insertar, pero no actualizar, borrar ni truncar. La telemetría es append-only.

Límites: el cálculo previo de tokens es aproximado por caracteres; el dato autoritativo será el uso devuelto por DeepSeek. Los días festivos chinos dentro de una ventana pico se clasifican conservadoramente como pico, lo que puede sobreestimar ligeramente. El constructor y el registro están conectados a `conversation-api`. La telemetría solo se escribe después de una generación exitosa.

## No implementado todavía

- No hay frontend web ni aplicación Android conectados.
- No se configuró el flujo de autenticación de usuarios (registro, login, confirmación o OAuth).
- `conversation-api` está desplegada e integrada con DeepSeek, pero la integración no se ha ejercitado con una llamada real.
- El código para generar y persistir respuestas de anfitrión/viajero está desplegado; todavía no se ha validado end-to-end.
- No hay extracción automática de memoria ni una implementación matemática independiente de la brújula. La primera decisión de anfitrión/viajero está implementada dentro de la llamada principal al modelo, guiada por el protocolo y la ecuación de Ramiro como brújula conceptual; no se consulta un catálogo cerrado ni se ejecuta un ranking separado.
- No se cargó ningún catálogo de candidatos. El universo de viajeros se mantiene abierto y la ecuación de Ramiro orientará su emergencia desde el conocimiento del modelo. Las tablas `travelers` y `traveler_sources` se reservan para registrar apariciones efectivas y procedencia, no para precargar el universo.
- No se probó todavía el flujo completo con un usuario real autenticado.

La base de datos incluye el ledger transaccional y la separación de escrituras cliente/backend. Las dos Edge Functions están desplegadas. La conversación generativa está implementada en código y existe una consola web temporal para que el usuario autentique su propia cuenta, cree una sesión y decida cuándo autorizar una llamada pagada. El funcionamiento real queda pendiente de completar ese flujo.


## Presupuesto inicial de tokens y costos

Se definió en TURN_ORCHESTRATION.md un presupuesto inicial para el prototipo:

- Una llamada principal por turno ordinario; la misma operación orienta la selección con la ecuación de Ramiro y redacta la intervención.
- Entrada objetivo: hasta 6.000 tokens por turno.
- Salida objetivo: hasta 1.600 tokens por turno.
- Memoria compacta; no reenviar la transcripción completa.
- Extracción de memoria diferida/agrupada, no una llamada adicional por mensaje.
- Llamadas adicionales solo para verificaciones o tareas justificadas.

Estimación con tarifas oficiales de DeepSeek Flash consultadas el 2026-12-08, fuera de pico y suponiendo entrada sin caché:
- 3.000 entrada + 600 salida: USD 0,00081 por turno.
- 6.000 entrada + 1.600 salida: USD 0,00186 por turno.
- 12.000 entrada + 3.000 salida: USD 0,00360 por turno.

Las tarifas pico duplican esos importes. La caché puede reducir la parte repetida de la entrada, pero no se presupone un porcentaje. Estas cifras son estimaciones, no consumo medido. El límite de entrada de 6.000 tokens está implementado como preflight aproximado en el constructor de contexto; la medición autoritativa llegará desde DeepSeek. No se ha realizado una llamada de prueba a DeepSeek. El constructor, el adaptador y la telemetría están integrados en `conversation-api` y desplegados, pendientes de validación end-to-end.


## Actualización de consola de prueba — 2026-12-08

La consola ya no se sirve desde Supabase Edge Functions. La antigua `test-console` presentó reiteradamente respuestas interpretadas como `text/plain` por el navegador. Para evitar esa ruta, se creó una página web independiente en `web-test/index.html` y un servidor HTTP mínimo en `server.js`, publicados en Railway.

- URL de la consola: https://pub-test-console-production.up.railway.app/
- Proyecto Railway: `The Circular Pub Web Test` (`7c542681-a36d-4fc5-bead-b9ec2e6a7878`).
- Servicio: `pub-test-console` (`aa1efefa-eb9d-4890-b044-cda55de2aa71`).
- Deployment: `af8786c5-205c-4eeb-884b-44cab6f34f39`, estado `SUCCESS`.
- Health check: `Online`, una réplica activa, cero fallos recientes y cero alertas.
- Dominio Railway asignado al puerto 3000.
- La página estática llama directamente a Supabase Auth, `session-api` y `conversation-api`; no contiene la clave DeepSeek ni credenciales de servidor.
- La confirmación del usuario antes de cada llamada generativa se mantiene.

La publicación está desplegada y saludable, pero la apertura HTTP final desde el navegador del usuario sigue pendiente. La antigua Edge Function `test-console` permanece desplegada pero ya no debe utilizarse como interfaz.
