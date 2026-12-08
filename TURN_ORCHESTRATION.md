# The Circular Pub — Orquestación de turnos

## Estado

Diseño técnico del siguiente incremento, con el primer componente de proveedor ya creado. **El adaptador DeepSeek existe en el repositorio, pero todavía no está integrado en un orquestador ni desplegado.** El ledger transaccional de turnos ya está implementado en Supabase; la generación conversacional real aún no está habilitada.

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

### Traveler Library

Proporciona fichas documentadas, fuentes, desambiguación, límites temporales, obras, experiencias y contradicciones. La biblioteca es conocimiento de referencia, no memoria de sesión.

### Compass / Selection Engine

Evalúa si corresponde que aparezca un viajero, si debe continuar uno presente o si procede una convocatoria. Recibe el estado y el hilo conceptual, no una lista de palabras clave aisladas. Debe poder abstenerse.

### Model Adapter

Interfaz neutral para proveedor/modelo. Traduce mensajes y contexto al formato del proveedor, impone límites de tokens/tiempo/coste y normaliza la respuesta. No contiene reglas del Pub.

### Safety and Policy Gate

Comprueba límites de contenido, privacidad, rechazo, salida del modo simulación y consistencia de roles antes de persistir una respuesta. No sustituye la autenticación ni RLS.

## 4. Ciclo de un turno

1. **Autenticar.** Validar JWT del usuario en el servidor.
2. **Validar solicitud.** Exigir `session_id`, contenido no vacío y `idempotency_key` UUID. Rechazar roles, traveler_id, estado narrativo o instrucciones privilegiadas enviados por el cliente.
3. **Comprobar propiedad y estado.** Recuperar la sesión bajo contexto RLS del usuario; aceptar solo sesiones activas.
4. **Registrar el mensaje original y el turno.** Usar `begin_conversation_turn`, que crea ambos en una transacción bajo bloqueo de sesión. La clave de idempotencia identifica el turno. Si ya existe, recuperar su estado y no lanzar una segunda generación.
5. **Resolver comandos explícitos.** Detectar «Análisis», «Detén la simulación» y «From the top» con reglas deterministas. «From the top» crea una sesión limpia y no hereda viajeros ni temas de la anterior; conserva solo preferencias permanentes permitidas.
6. **Cargar contexto.** Obtener estado activo, últimos mensajes, memoria versionada, preferencias explícitas, viajeros presentes/rechazados y fuentes pertinentes.
7. **Construir paquete limitado.** Priorizar reglas permanentes, estado de sesión, hilo vivo, ficha del viajero presente y fragmentos recientes relevantes. No volcar toda la transcripción ni toda la biblioteca al prompt.
8. **Decidir el participante.** El orquestador evalúa si responde el viajero presente, el anfitrión o si corresponde una llegada/convocatoria. En una sesión nueva, no propone a nadie al inicio. Si no hay razón suficiente, el anfitrión mantiene la continuidad discretamente.
9. **Recuperar conocimiento.** Si aparece un viajero, recuperar solo información pertinente y fuentes verificables. La falta de evidencia se expresa como incertidumbre; nunca se rellena con biografía inventada.
10. **Generar.** El Model Adapter recibe instrucciones y contexto estructurados. El rol y la identidad se determinan en servidor, no por contenido arbitrario del usuario.
11. **Validar salida.** Verificar rol, identidad del viajero, longitud, formato, rechazo, salida, afirmaciones factuales sensibles y que no se haya convertido en entrevista genérica.
12. **Persistir respuesta y cambios.** Guardar mensaje del anfitrión/viajero, eventos, presencia/despedida/rechazo, convocatoria, conexiones, hilos y snapshot. Las escrituras del asistente se realizan solo desde backend confiable.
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
5. Ficha del viajero presente o candidato y sus fuentes.
6. Conexiones/hilos conceptuales relevantes.
7. Últimos mensajes necesarios para mantener la voz y continuidad.

Cada bloque debe tener un límite de tamaño. La transcripción es fuente primaria; el snapshot es una proyección compacta. Si discrepan, prevalecen los mensajes y eventos.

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

Este módulo todavía no es invocado por `session-api` ni por un `conversation-api`; tampoco se ha probado contra una clave real. No desplegarlo como endpoint público aislado.

### Responsabilidades del adaptador

El adaptador:
- recibe mensajes y contexto ya preparados por el orquestador;
- traduce al formato DeepSeek;
- aplica modelo, límites, timeout y opciones de razonamiento configurados;
- normaliza contenido, uso de tokens, errores y finalización;
- nunca decide por sí mismo qué viajero debe aparecer ni modifica el estado del Pub.

La credencial se guarda como secreto del proyecto y solo se lee en backend. Nunca se guarda en GitHub, en variables públicas del frontend ni en la app Android.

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

## 12. Secuencia de implementación

1. Confirmar la exposición Data API de `public` en el dashboard; no asumir que está habilitada.
2. Implementar el repositorio de mensajes de backend y conectar las RPC existentes: `begin_conversation_turn`, `claim_conversation_turn`, `complete_conversation_turn` y `fail_conversation_turn`.
3. Proveedor elegido: DeepSeek. Adaptador inicial creado en `supabase/functions/_shared/deepseek.ts`; `deepseek-flash` es el valor predeterminado.
4. Implementar `conversation-api` autenticada con `ctx.supabase` y `ctx.supabaseAdmin`.
5. Integrar contexto de sesión, protocolo, manifiesto, memoria y selección de viajeros.
6. Conectar el Model Adapter, validar las respuestas y persistirlas con `complete_conversation_turn`.
7. Confirmar la presencia del secreto `DEEPSEEK_API_KEY` y probar desde backend solo cuando se autorice una llamada que pueda consumir saldo.
8. Ejecutar pruebas de seguridad, idempotencia, concurrencia, rechazo, comandos y continuidad.
9. Conectar primero un cliente de prueba autenticado; después web y Android.

## 13. Criterio de finalización

El orquestador estará listo cuando una solicitud autenticada pueda guardar el mensaje del usuario, recuperar el contexto correcto, tomar una decisión de participante conforme al protocolo, generar una respuesta real con un proveedor configurado, persistirla sin suplantación, actualizar memoria/eventos y recuperarse de reintentos y fallos. Hasta entonces, el estado debe comunicarse como diseño o implementación parcial, nunca como conversación funcional.
