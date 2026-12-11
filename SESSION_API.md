# The Circular Pub — Session API

## Estado

API de gestión de sesiones desplegada en Supabase Edge Functions. Es compartida por web y Android y exige un usuario autenticado. Para enviar mensajes y recibir una respuesta generada, usar la API complementaria [CONVERSATION_API.md](./CONVERSATION_API.md).

- Function: `session-api`
- URL: `https://omeouaazswhsvdhaltqq.supabase.co/functions/v1/session-api`
- Authentication: `@supabase/server`, modo `user`; valida el JWT recibido y ejecuta consultas con el contexto RLS del usuario.
- Gateway JWT verification: desactivada para esta función porque la autenticación se valida dentro de `withSupabase({ auth: "user" })`. No es un endpoint anónimo.
- No usa una clave `service_role` ni una clave secreta.
- Los clientes llaman mediante `supabase.functions.invoke("session-api", { body })`.

## Acciones disponibles

Todas las acciones usan POST con JSON.

### Crear sesión limpia

```json
{ "action": "create_session", "title": "Opcional" }
```

`new_start` es un alias explícito para crear un recorrido nuevo sin importar el estado de una sesión anterior.

### Recuperar una sesión

```json
{ "action": "get_session", "session_id": "UUID" }
```

La autorización de propietario se aplica mediante RLS.

### Pausar o reanudar

```json
{ "action": "pause_session", "session_id": "UUID" }
{ "action": "resume_session", "session_id": "UUID" }
```

Solo se permiten transiciones active → paused y paused → active.

### Guardar un mensaje del usuario

```json
{
  "action": "append_user_message",
  "session_id": "UUID",
  "content": "Texto del usuario",
  "idempotency_key": "UUID"
}
```

- El contenido no puede estar vacío ni superar 20.000 caracteres.
- La clave de idempotencia permite reintentar una solicitud móvil sin duplicar el mensaje.
- La numeración se asigna dentro de una transacción que bloquea la sesión; no depende del cliente.
- Solo se admite el rol `user` desde este endpoint. El cliente no puede hacerse pasar por el anfitrión o por un viajero.
- Solo se aceptan mensajes en sesiones activas.

### Consultar historial paginado

```json
{
  "action": "list_messages",
  "session_id": "UUID",
  "limit": 50,
  "before_sequence": 101
}
```

`before_sequence` es opcional. El límite admitido es de 1 a 100 mensajes.

## Ejemplo TypeScript

```ts
const { data, error } = await supabase.functions.invoke("session-api", {
  body: { action: "create_session", title: "Nuevo recorrido" },
});
if (error) throw error;

const sessionId = data.session.id;
const { data: saved, error: saveError } = await supabase.functions.invoke("session-api", {
  body: {
    action: "append_user_message",
    session_id: sessionId,
    content: "Quiero hablar de la memoria.",
    idempotency_key: crypto.randomUUID(),
  },
});
if (saveError) throw saveError;
```

## Límites de esta API

Esta función gestiona sesiones e historial; no es el orquestador conversacional. La generación de respuestas corresponde a `conversation-api`.

Todavía no:
- genera respuestas con un modelo;
- elige o convoca viajeros;
- actualiza automáticamente eventos, hilos conceptuales o snapshots;
- gestiona login, registro, confirmación de correo o proveedores OAuth;
- implementa streaming de respuestas.

Los mensajes guardados por esta función siguen siendo fuente primaria. La ruta de conversación generativa está documentada por separado en [CONVERSATION_API.md](./CONVERSATION_API.md); su primera versión está desplegada, pero aún no fue validada end-to-end con un usuario autenticado ni una llamada real al proveedor.


### Consultar el recorrido de encuentros

```json
{ "action": "list_sessions", "limit": 20 }
{ "action": "get_session_journey", "session_id": "UUID" }
{ "action": "list_encountered_travelers" }
```

- list_sessions devuelve sesiones propias ordenadas por actividad, con paginación mediante before_updated_at.
- get_session_journey reúne viajeros que participaron, eventos, conexiones, hilos conceptuales y el snapshot más reciente de una sesión.
- list_encountered_travelers devuelve únicamente viajeros que efectivamente aparecieron en sesiones del usuario, agrupados con sus encuentros. No consulta ni construye un catálogo de candidatos.
- Todas las consultas usan el contexto autenticado del usuario y respetan RLS. Los límites de respuesta están acotados para evitar cargar recorridos completos innecesariamente.
