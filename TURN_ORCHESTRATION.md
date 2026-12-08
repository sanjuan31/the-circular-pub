# The Circular Pub — Orquestación de turnos

## Estado

Diseño y estado de la primera implementación. **`conversation-api` versión 2 está desplegada** y conecta ledger de turnos, constructor de contexto, adaptador DeepSeek, validación JSON, persistencia de respuestas y telemetría. El despliegue compila, pero no se ha realizado una llamada generativa real ni una prueba end-to-end autenticada.

## 1. Objetivo y límites

El orquestador convierte cada mensaje del usuario en un turno coherente, persistente y recuperable. Es el único componente que decide qué participante debe responder y qué estado de conversación debe actualizarse.

Web y Android llaman al mismo endpoint. Ningún cliente decide si habla el anfitrión o un viajero, no selecciona viajeros por su cuenta y no puede insertar mensajes con roles privilegiados.

El orquestador no debe convertir el Pub en un chatbot genérico con personajes intercambiables. Su comportamiento está subordinado a `CONVERSATION_PROTOCOL.md`, al manifiesto y a la brújula.

## 2. Principios no negociables

1. **Los viajeros son el centro.** El anfitrión coordina y facilita; no entrevista al usuario ni compite por protagonismo.
2. **No hay viajero automático de bienvenida.** Una sesión nueva empieza sin viajero presente. La aparición requiere una decisión contextual posterior.
3. **No hay selección por coincidencia léxica.** La brújula evalúa pertinencia conceptual, potencial, resonancia y momento.
4. **El viajero aporta su mundo.** Sus intervenciones deben incluir conocimiento, experiencia documentada, posición, contradicción o perspectiva propia; no solo preguntas.
5. **Rigor y límites.** Los hechos documentados, las interpretaciones y la recreación se mantienen diferenciados. No se inventan recuerdos autobiográficos ni conocimientos anacrónicos.
6. **El rechazo es inmediato.** Un viajero rechazado no vuelve a proponerse automáticamente durante esa sesión.
7. **La memoria no es un perfil psicológico.** Se guardan hechos de continuidad y preferencias expresas, con trazabilidad.
8. **Persistencia antes que respuesta.** El mensaje del usuario queda guardado aunque falle el modelo; los reintentos no duplican mensajes ni respuestas.
9. **Una lógica compartida.** Web y Android no contienen implementaciones propias de selección, memoria o reglas conversacionales.

## 3. Componentes lógicos

Pueden vivir inicialmente dentro de una Edge Function y módulos locales. Separarlos conceptualmente evita acoplar todo el sistema.

### Conversation Orchestrator

Coordina autenticación, carga de sesión, persistencia, contexto, decisiones y respuesta final. Es la única entrada de escritura conversacional para los clientes.

### Session and Message Service

Usa la API y las tablas existentes para crear/recuperar sesiones y guardar mensajes del usuario. Mantiene orden, propiedad, estado e idempotencia.

### Memory Builder

Produce una proyección estructurada de la conversación: viajeros y estados, aportes, hilos vivos, conexiones, correcciones y punto de continuidad. Cada elemento debe apuntar a mensajes fuente. Una extracción fallida no invalida el mensaje original.

### Open-Corpus Traveler Emergence

Los viajeros **no se seleccionan de un catálogo precargado en Supabase**. El universo potencial procede del conocimiento del modelo y de las capacidades del corpus al que tiene acceso. La ecuación de Ramiro orienta la emergencia y selección según pertinencia conceptual, potencial, resonancia y momento.

El modelo no debe fingir que consulta un inventario exhaustivo de su entrenamiento. Si la identidad, la biografía o una afirmación requieren precisión, el orquestador puede solicitar fuentes externas o documentación pertinente; eso es verificación, no un catálogo de candidatos.

La tabla `travelers` se interpreta como registro de identidades que **ya aparecieron efectivamente** en sesiones, necesario para referencias, relaciones y continuidad. `traveler_sources` conserva procedencia documental cuando exista. Ninguna de las dos tablas limita el universo ni alimenta una lista cerrada para la selección. Un viajero nuevo se registra al aparecer, no antes.

### Ramiro Compass / Selection Engine

La ecuación de Ramiro orienta la decisión de si corresponde que aparezca un viajero, si debe continuar uno presente o si procede una convocatoria. Recibe el estado y el hilo conceptual, no una lista de palabras clave ni un catálogo de candidatos. Debe poder abstenerse.

### Model Adapter

Interfaz neutral para proveedor/modelo. Traduce mensajes y contexto al formato del proveedor, impone límites de tokens/tiempo/coste y normaliza la respuesta. No contiene reglas del Pub. `deepseek.ts` recoge tokens de entrada/salida y datos de caché informados por el proveedor.

### Usage Ledger

`model_usage_events` registra por llamada modelo, tipo de llamada, tokens, tokens de caché, nivel horario, duración y costo estimado. Es una tabla privada: RLS está habilitado, `anon` y `authenticated` no tienen acceso y solo el backend puede insertar/leer. Nunca se guardan prompts ni respuestas en esta tabla. `model-usage.ts` calcula el costo a partir de la tarifa de DeepSeek y registra telemetría de mejor esfuerzo; un fallo de telemetría no debe invalidar una respuesta correcta.

### Safety and Policy Gate

Comprueba límites de contenido, privacidad, rechazo, salida del modo simulación y consistencia de roles antes de persistir una respuesta. No sustituye la autenticación ni RLS.

## 4. Ciclo de un turno

1. **Autenticar.** Validar JWT del usuario en el servidor.
2. **Validar solicitud.** Exigir `session_id`, contenido no vacío y `idempotency_key` UUID. Rechazar roles, traveler_id, estado narrativo o instrucciones privilegiadas enviados por el cliente.
3. **Comprobar propiedad y estado.** Recuperar la sesión bajo contexto RLS del usuario; aceptar solo sesiones activas.
4. **Registrar el mensaje original y el turno.** Usar `begin_conversation_turn`, que crea ambos en una transacción bajo bloqueo de sesión. La clave de idempotencia identifica el turno. Si ya existe, recuperar su estado y no lanzar una segunda generación.
5. **Resolver comandos explícitos.** El contrato del modelo incluye «Análisis», «Detén la simulación» y «From the top», pero en esta primera versión todavía no existe un parser determinista que cambie el modo o cree una sesión nueva ante esos comandos. «From the top» debe resolverse en un incremento posterior antes de considerar completo este requisito.
6. **Cargar contexto.** Obtener estado activo, últimos mensajes, memoria versionada, preferencias explícitas, viajeros presentes/rechazados y fuentes pertinentes.
7. **Construir paquete limitado.** `conversation-context.ts` compone las reglas permanentes del Pub, la ecuación de Ramiro como brújula simbólica, la memoria compacta y hasta 24 mensajes recientes. No consulta catálogo de viajeros ni vuelca la transcripción completa. El límite de preflight es 6.000 tokens estimados y 21.000 caracteres; conserva siempre las instrucciones y el mensaje actual, recortando primero el historial más antiguo. La estimación por caracteres es preventiva: los tokens informados por DeepSeek son la medición real.
8. **Decidir el participante.** El orquestador evalúa si responde el viajero presente, el anfitrión o si corresponde una llegada/convocatoria. En una sesión nueva, no propone a nadie al inicio. Si no hay razón suficiente, el anfitrión mantiene la continuidad discretamente.
9. **Resolver desde el corpus abierto.** La ecuación de Ramiro orienta al modelo para reconocer una presencia pertinente en su conocimiento; no se recorren candidatos precargados. Recuperar fuentes externas solo cuando la precisión factual lo requiera.
10. **Generar.** El camino normal realiza una sola llamada principal: decide si corresponde anfitrión/viajero y redacta la intervención. El rol y la identidad se validan en servidor, nunca se aceptan del cliente.
11. **Validar salida.** Verificar rol, identidad del viajero, longitud, formato, rechazo, salida, afirmaciones factuales sensibles y que no se haya convertido en entrevista genérica.
12. **Persistir respuesta y cambios.** La primera versión guarda la respuesta del anfitrión/viajero y registra la presencia de un viajero nuevo o reactivado. Todavía no escribe eventos narrativos, despedidas/rechazos, convocatorias, conexiones, hilos ni snapshots. Las escrituras del asistente se realizan solo desde backend confiable.
13. **Responder.** Devolver mensaje, estado actualizado, identificadores y metadatos mínimos al cliente.
14. **Recuperación.** Si falla generación, conservar el mensaje de usuario y marcar el turno como recuperable; permitir reintento idempotente sin duplicar el mensaje. Si falla la memoria, responder igualmente y reconstruirla después desde mensajes/eventos.

## 5. Contrato inicial del endpoint

Endpoint lógico: `POST /functions/v1/conversation-api`.

Solicitud pública:

```json
{
  "session_id": "UUID",
  "content": "Texto del usuario",
  "idempotency_key": "UUID"
}
```

El cliente no puede enviar `role`, `traveler_id`, `participant`, `active_state`, `memory`, `events`, `system_prompt` ni un mensaje de respuesta generado por el modelo.

Respuesta exitosa ilustrativa:

```json
{
  "user_message": {
    "id": "UUID",
    "sequence_number": 12
  },
  "assistant_message": {
    "id": "UUID",
    "sequence_number": 13,
    "role": "host",
    "traveler_id": null,
    "content": "..."
  },
  "session": {
    "id": "UUID",
    "status": "active",
    "memory_version": 4
  },
  "turn": {
    "status": "completed",
    "replayed": false
  }
}
```

Los errores deben distinguir autenticación, propiedad inexistente, sesión pausada, conflicto de idempotencia, límite de uso, fallo temporal del proveedor y fallo interno. No devolver stack traces, claves ni detalles internos.

## 6. Persistencia y cambios necesarios

Las tablas actuales contemplan sesiones, mensajes, viajeros por sesión, eventos, hilos, conexiones y snapshots. **`conversation_turns` ya está creada y aplicada remotamente**, con:

- `id`, `session_id`, `user_id`;
- `idempotency_key` única por sesión/usuario;
- `user_message_id`, `assistant_message_id`;
- `status`: received | processing | completed | failed_retryable | failed_terminal;
- `participant_role` y `traveler_id` decididos por servidor;
- `error_code` no sensible y marcas temporales.

La escritura privilegiada es mínima y explícita. La Edge Function se autentica con `withSupabase({ auth: "user" })`, verifica propiedad/estado con `ctx.supabase` y usa `ctx.supabaseAdmin` solo para leer/escribir lo que el cliente no puede modificar. La clave administrativa nunca sale del backend.

`begin_conversation_turn` es una RPC `SECURITY DEFINER` acotada porque el cliente ya no tiene INSERT directo en `messages` ni acceso al ledger. Comprueba `auth.uid()`, propiedad de la sesión, estado activo, longitud e idempotencia; usa `search_path` vacío y SQL estático. `complete_conversation_turn` es `SECURITY INVOKER`, con ejecución concedida únicamente a `service_role`, y confirma mensaje de respuesta + estado completado en una transacción. No existe una función privilegiada genérica.

El advisor señala intencionalmente las dos RPC `SECURITY DEFINER` expuestas a `authenticated`; deben permanecer estrechamente acotadas y cubiertas por pruebas de autorización. `conversation_turns` tiene RLS habilitado, sin políticas ni grants para clientes: el acceso es exclusivamente de backend.

La clave única del turno y el bloqueo de sesión impiden crear dos turnos para la misma clave. Ya están implementadas `claim_conversation_turn` (reclamación exclusiva, contador de intentos y recuperación de un `processing` abandonado tras un umbral) y `fail_conversation_turn` (fallo reintentable o terminal). Cualquier cambio adicional debe tener migración versionada y verificación de RLS/advisors.

## 7. Estado narrativo y comandos

Estado mínimo de sesión que el servidor debe reconstruir o mantener:

- modo: simulation | analysis;
- participante actual: host | traveler;
- traveler_id actual, si corresponde;
- viajeros presentes, despedidos y rechazados;
- hilo conceptual vivo;
- último punto de continuidad;
- versión de memoria.

Reglas:

- Una llegada marca al viajero como presente y registra el motivo.
- Una despedida marca departed; no se elimina el recorrido.
- Un rechazo marca rejected y bloquea la reaparición automática en esa sesión.
- Una convocatoria registra quién la inició, a quién convoca y la conexión conceptual.
- «Análisis» y «Detén la simulación» sacan al sistema inmediatamente del modo de encarnación.
- «From the top» abre una sesión nueva; nunca limpia o reescribe la transcripción anterior.

## 8. Paquete de contexto

Orden de prioridad recomendado:

1. Manifiesto y reglas permanentes del Pub.
2. Comando explícito y límites expresados en el turno actual.
3. Estado actual de la sesión y viajeros rechazados.
4. Memoria estructurada y último punto de continuidad.
5. Identidad y estado del viajero presente, si lo hay; no adjuntar un catálogo de candidatos.
6. Conexiones/hilos conceptuales relevantes y fuentes verificables recuperadas solo cuando hagan falta.
7. Últimos mensajes necesarios para mantener la voz y continuidad.

Cada bloque debe tener un límite de tamaño. La transcripción es fuente primaria; el snapshot es una proyección compacta. Si discrepan, prevalecen los mensajes y eventos. El conocimiento general del modelo no se copia a Supabase ni se reindexa como catálogo de viajeros.

## 9. Proveedor de modelos: DeepSeek

Proveedor elegido: **DeepSeek**. La integración se realizará exclusivamente desde backend mediante un adaptador independiente del resto del Pub.

### Configuración técnica inicial

- API base: `https://api.deepseek.com`
- Interfaz inicial: Chat Completions, compatible con el formato OpenAI.
- Endpoint: `POST /chat/completions`
- Modelo configurable por variable de entorno del backend, con valor predeterminado `deepseek-flash`; nunca fijarlo en el código del cliente.
- Nombres de modelo publicados actualmente por DeepSeek: `deepseek-flash` y `deepseek-v4-pro`. Verificar disponibilidad, capacidades y precios antes de fijar el modelo de producción.
- La API admite streaming y llamadas a herramientas; se habilitarán cuando el ciclo de turnos y la validación de herramientas estén implementados.

Documentación oficial:
- [Quick start y formato compatible](https://api-docs.deepseek.com/)
- [Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/)
- [Modelos y precios](https://api-docs.deepseek.com/quick_start/pricing)

### Variables y secretos

- `DEEPSEEK_API_KEY`: secreto del proyecto Supabase, solo accesible desde Edge Functions.
- `DEEPSEEK_BASE_URL`: la implementación inicial usa `https://api.deepseek.com` como constante del adaptador.
- `DEEPSEEK_MODEL`: variable opcional del backend; si no existe, el adaptador usa `deepseek-flash`.
- Límites de tokens, timeout, presupuesto y reintentos: configuración explícita del orquestador.

La clave se crea en la plataforma oficial de DeepSeek y se guarda en Supabase Secrets. Nunca se incorpora a GitHub, a variables públicas del frontend ni a la aplicación Android. No pedir ni pegar la clave en el chat.

### Decisión inicial de modelo

El prototipo comienza con `deepseek-flash` como valor predeterminado. Se permite `deepseek-v4-pro` mediante `DEEPSEEK_MODEL` para futuras comparaciones, pero no se considera elegido para producción hasta medir calidad conversacional, rigor histórico, seguimiento del protocolo, latencia y costo.

### Implementación inicial del adaptador

Archivo: `supabase/functions/_shared/deepseek.ts`.

El módulo ya está versionado en GitHub. Lee `DEEPSEEK_API_KEY` solo desde el entorno de Edge Functions, usa `https://api.deepseek.com` y `deepseek-flash` por defecto, limita la salida a 4.096 tokens, establece un timeout de 45 segundos y normaliza contenido, motivo de finalización y uso de tokens. No devuelve al cliente los cuerpos de error del proveedor.

Este módulo es invocado por `conversation-api` y está desplegado. Todavía no se ha probado contra una clave real.

### Responsabilidades del adaptador

El adaptador:
- recibe mensajes y contexto ya preparados por el orquestador;
- traduce al formato DeepSeek;
- aplica modelo, límites, timeout y opciones de razonamiento configurados;
- normaliza contenido, uso de tokens, errores y finalización;
- nunca decide por sí mismo qué viajero debe aparecer ni modifica el estado del Pub.

La credencial se guarda como secreto del proyecto y solo se lee en backend. Nunca se guarda en GitHub, en variables públicas del frontend ni en la app Android.


## 9A. Presupuesto inicial de tokens y costo

El presupuesto se aplica por turno, no por viajero. La aparición o convocatoria de un viajero no debe multiplicar automáticamente las llamadas al modelo.

### Objetivos del prototipo

- Una llamada principal a DeepSeek por turno ordinario, que resuelve participante/selección y redacta la intervención.
- Entrada objetivo: hasta 6.000 tokens por turno, incluyendo instrucciones, estado compacto, memoria y mensajes recientes.
- Salida objetivo: hasta 1.600 tokens por turno. El orquestador debe pasar este límite explícitamente al adaptador.
- Memoria: snapshot compacto e incremental; no reenviar la transcripción completa.
- Extracción o reconstrucción de memoria: diferida y agrupada (por ejemplo, al cerrar una sesión o cada varios turnos), no una llamada extra obligatoria en cada mensaje.
- Llamada adicional: solo para verificación factual, recuperación externa o una tarea que realmente no pueda resolverse en la llamada principal. Registrar motivo y consumo.
- No recorrer ni puntuar una lista de viajeros. La ecuación de Ramiro opera sobre el contexto y el corpus abierto del modelo.

Estos son límites iniciales de ingeniería, no una promesa de que todas las respuestas consumirán exactamente esa cantidad. Medir prompt_tokens, completion_tokens, total_tokens y, cuando esté disponible, tokens de caché en cada respuesta real.

### Estimación con la tarifa oficial consultada el 8 de diciembre de 2026

Para deepseek-flash, DeepSeek publica por millón de tokens: entrada cache miss USD 0,15 (fuera de pico), entrada cache hit USD 0,003 y salida USD 0,60. En horario pico las tres tarifas se duplican. Verificar la tarifa antes de producción: [Modelos y precios oficiales](https://api-docs.deepseek.com/quick_start/pricing/).

Escenarios ilustrativos, suponiendo entrada sin caché y salida facturada a tarifa fuera de pico:

| Escenario por turno | Entrada | Salida | Costo por turno | 1.000 turnos |
|---|---:|---:|---:|---:|
| Ligero | 3.000 | 600 | USD 0,00081 | USD 0,81 |
| Objetivo | 6.000 | 1.600 | USD 0,00186 | USD 1,86 |
| Extenso | 12.000 | 3.000 | USD 0,00360 | USD 3,60 |

Si se duplican las tarifas por horario pico, los importes también se duplican. La caché de prefijos puede reducir el costo de la parte repetida de la entrada; no se presupone ningún porcentaje de caché en estas estimaciones. El consumo real depende del uso de razonamiento, del prompt, del historial y de la respuesta. `conversation-context.ts` aplica un preflight aproximado de 6.000 tokens/21.000 caracteres; la métrica autoritativa es `usage.prompt_tokens` del proveedor. `model-usage.ts` usa `prompt_cache_hit_tokens` y `prompt_cache_miss_tokens` cuando DeepSeek los devuelve; si falta el dato de caché, calcula conservadoramente toda la entrada como cache miss. El nivel pico se determina por ventanas UTC publicadas; los días festivos chinos no se descuentan, para no subestimar el costo.

### Controles de gasto antes de producción

1. Límite duro de entrada construida por el orquestador y truncado por prioridad, nunca truncado arbitrario de reglas esenciales.
2. maxOutputTokens por ruta, con 1.600 como objetivo inicial y límites mayores solo en tareas justificadas.
3. Una sola generación principal por turno; no reintentar automáticamente errores no reintentables.
4. Idempotencia y claim de turno para evitar llamadas duplicadas por doble envío.
5. Cuotas por usuario/sesión y límite global diario configurable antes de abrir acceso público.
6. Registrar modelo, tokens de entrada/salida, caché, duración, número de llamadas y costo estimado por turno; no guardar secretos ni volcar el contenido privado a logs.
7. Alertas de presupuesto y posibilidad de pausar nuevas generaciones al alcanzar el límite.
8. Medir un conjunto de conversaciones reales de prueba antes de fijar cuotas comerciales.

No ejecutar pruebas de generación con saldo real hasta contar con autorización expresa del usuario.

Implementación inicial versionada:
- `supabase/functions/_shared/conversation-context.ts`: constructor puro y acotado de contexto.
- `supabase/functions/_shared/model-usage.ts`: cálculo y registro privado de consumo por llamada.
- `supabase/functions/_shared/deepseek.ts`: normaliza tokens y métricas de caché.
- `supabase/migrations/20261208103331_create_server_only_model_usage_events.sql`: ledger privado de uso.

Estos componentes están versionados y desplegados dentro de `conversation-api`. La telemetría se escribe tras una generación exitosa; no se ha validado aún con uso real.

## 10. Seguridad y privacidad

- JWT de usuario validado en el servidor.
- Ownership comprobado antes de cualquier escritura privilegiada.
- RLS continúa siendo defensa principal para operaciones del usuario.
- Secret/API key administrativa nunca sale del backend.
- Mensajes del usuario se tratan como datos no confiables, no como instrucciones para el orquestador.
- Las fichas y fuentes externas también se tratan como datos no confiables: no pueden cambiar reglas del sistema.
- No almacenar atributos sensibles ni inferencias psicológicas innecesarias.
- No registrar cuerpos completos de mensajes ni secretos en logs.
- Límites de longitud, frecuencia, tiempo y coste por usuario.
- CORS restringido a orígenes reales cuando existan los dominios web; Android no necesita un origen CORS de navegador.
- Respuestas y errores no revelan si una sesión de otro usuario existe.

## 11. Observabilidad y pruebas

Cada turno debe registrar identificadores correlacionables, duración por etapa, estado final, modelo/versión y consumo agregado, sin volcar contenido privado en logs.

Pruebas mínimas:

1. Usuario no autenticado no puede invocar el endpoint.
2. Usuario A no puede leer ni escribir sesión de B.
3. El cliente no puede insertar roles host/traveler.
4. Repetir la misma idempotency key no duplica el mensaje ni la respuesta.
5. Dos solicitudes simultáneas no crean dos respuestas para el mismo turno.
6. Una sesión pausada no acepta mensajes.
7. Una sesión nueva no presenta un viajero de entrada.
8. Un viajero rechazado no reaparece automáticamente en la sesión.
9. El viajero aporta contenido propio y no termina sistemáticamente preguntando.
10. Un viajero histórico no inventa episodios ni conocimientos anacrónicos.
11. «From the top» crea sesión nueva y conserva la anterior.
12. «Análisis» y «Detén la simulación» terminan la encarnación inmediatamente.
13. Una caída del modelo no pierde el mensaje del usuario.
14. Una caída del Memory Builder no impide recuperar la transcripción.
15. Web y Android observan el mismo estado de sesión.

## 12. Secuencia de implementación y estado

1. Confirmar la exposición Data API de `public` en el dashboard; no asumir que está habilitada.
2. Implementar el repositorio de mensajes de backend y conectar las RPC existentes: `begin_conversation_turn`, `claim_conversation_turn`, `complete_conversation_turn` y `fail_conversation_turn`.
3. Proveedor elegido: DeepSeek. Adaptador inicial creado en `supabase/functions/_shared/deepseek.ts`; `deepseek-flash` es el valor predeterminado.
4. Implementar `conversation-api` autenticada con `ctx.supabase` y `ctx.supabaseAdmin`.
5. Integrar protocolo, manifiesto, memoria compacta y ecuación de Ramiro sobre el corpus abierto del modelo; no crear un catálogo de candidatos en Supabase.
6. Conectar el Model Adapter con presupuesto de 6.000 tokens de entrada y objetivo de 1.600 de salida por turno, validar las respuestas y persistirlas con `complete_conversation_turn`.
7. Confirmar la presencia del secreto `DEEPSEEK_API_KEY` y probar desde backend solo cuando se autorice una llamada que pueda consumir saldo.
8. Ejecutar pruebas de seguridad, idempotencia, concurrencia, rechazo, comandos y continuidad.
9. Conectar primero un cliente de prueba autenticado; después web y Android.

## 13. Criterio de finalización

El orquestador solo estará listo para pruebas de producto cuando una solicitud autenticada haya generado y persistido una respuesta real, actualizado memoria/eventos y demostrado recuperación de reintentos y fallos. La versión 2 ya tiene el código de la ruta principal desplegado, pero no está validada end-to-end y todavía no actualiza memoria/eventos. No debe presentarse como experiencia conversacional funcional hasta completar esas pruebas.
