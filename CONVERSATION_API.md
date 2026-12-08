# The Circular Pub — Conversation API

## Estado

Primera versión desplegada de la orquestación conversacional.

- Function: `conversation-api`
- URL: `https://omeouaazswhsvdhaltqq.supabase.co/functions/v1/conversation-api`
- Authentication: `withSupabase({ auth: "user" })`; valida JWT y propiedad de sesión mediante el contexto del usuario.
- Gateway JWT verification: desactivada porque la función valida internamente el JWT.
- Las escrituras privilegiadas usan `ctx.supabaseAdmin` solo en backend.
- Proveedor: DeepSeek, mediante el adaptador compartido.

## Solicitud

```json
{
  "session_id": "UUID",
  "content": "Texto del usuario",
  "idempotency_key": "UUID"
}
```

El cliente no puede enviar rol, viajero, participante, memoria, estado activo ni instrucciones de sistema.

Ejemplo:

```ts
const { data, error } = await supabase.functions.invoke("conversation-api", {
  body: {
    session_id: sessionId,
    content: "Quiero hablar de la memoria.",
    idempotency_key: crypto.randomUUID(),
  },
});
if (error) throw error;
```

## Flujo implementado

1. `begin_conversation_turn` valida usuario, propiedad y estado activo, y registra mensaje + turno de forma atómica.
2. `claim_conversation_turn` bloquea la reclamación concurrente y permite recuperar un turno `processing` abandonado tras el umbral.
3. La función recupera sesión, memoria compacta, viajeros presentes/rechazados e historial reciente bajo RLS.
4. `buildConversationContext` prepara el contexto con límite preventivo de 6.000 tokens estimados y 21.000 caracteres.
5. DeepSeek recibe el contexto y un contrato de salida JSON que exige decidir anfitrión/viajero y redactar la intervención en una sola llamada.
6. El servidor valida la salida. El cliente nunca determina rol ni identidad.
7. Si aparece un viajero, el backend registra la identidad emergente y su presencia en la sesión; no existe catálogo de candidatos precargado.
8. `complete_conversation_turn` guarda la respuesta y cierra el turno en una transacción.
9. `recordModelUsage` registra tokens, caché, duración y costo estimado, sin guardar prompt ni respuesta.

## Respuestas

Éxito: `201` con `user_message`, `assistant_message`, `session`, estado del turno y métricas preventivas del contexto.

Turno todavía procesándose: `202`. Repetir con la misma clave permite consultar/reanudar de forma idempotente; un procesamiento abandonado puede reclamarse al superar el umbral.

Errores principales:
- `400`: solicitud inválida.
- `401`: no autenticado.
- `404`: sesión no encontrada para el usuario.
- `409`: sesión pausada, conflicto de idempotencia o turno terminal.
- `502/503`: proveedor o procesamiento temporalmente no disponible.

## Límites conocidos de esta primera versión

- La memoria snapshot se lee, pero todavía no se actualiza ni se reconstruye automáticamente.
- No se escriben todavía eventos narrativos, hilos conceptuales ni conexiones de viajeros.
- No hay streaming, cuotas por usuario ni límite global diario.
- La decisión del modelo se valida estructuralmente; todavía no existe una capa completa de verificación factual externa.
- CORS permanece abierto durante el prototipo; debe restringirse a los dominios web definitivos antes de producción.
- El secreto `DEEPSEEK_API_KEY` fue declarado como configurado por el usuario, pero no es inspeccionable mediante las herramientas disponibles.
- El despliegue compila, pero no se ha ejecutado una llamada generativa real ni una prueba autenticada end-to-end. No se ha consumido saldo de DeepSeek.

## Siguiente validación

1. Confirmar el secreto en Supabase Dashboard sin compartir su valor.
2. Conectar un usuario de prueba autenticado.
3. Autorizar una primera llamada real a DeepSeek.
4. Verificar respuesta, persistencia, idempotencia, presencia de viajero y registro de consumo.
5. Implementar actualización de memoria/eventos y cuotas antes de abrir el servicio a usuarios.


## Consola de prueba web

Se desplegó una consola temporal de navegador para validar Auth y la API sin instalar herramientas:

- URL: `https://omeouaazswhsvdhaltqq.supabase.co/functions/v1/test-console`
- Código: `supabase/functions/test-console/index.ts`
- Permite crear cuenta/iniciar sesión con Supabase Auth, crear una sesión y enviar mensajes.
- Usa la publishable key del proyecto, diseñada para clientes; no contiene secretos de servidor.
- La consola no llama a DeepSeek al iniciar sesión ni al crear sesión. Cada mensaje requiere pulsar «Enviar mensaje» y confirmar el aviso de consumo.
- Si el proyecto exige confirmación de correo, completar ese paso antes de iniciar sesión.
- Es una herramienta de prueba, no la interfaz final ni un reemplazo del cliente web/Android.

No se crean cuentas ni se envían mensajes en nombre del usuario desde el backend administrativo. El usuario conserva control de sus credenciales y del momento en que autoriza una generación.


## Consola web alojada fuera de Supabase (2026-12-08)

La consola de prueba se trasladó a un servidor web Node independiente en Railway para evitar que el navegador reciba el HTML como texto desde la Edge Function.

- URL: https://pub-test-console-production.up.railway.app/
- Proyecto Railway: `The Circular Pub Web Test`
- Servicio: `pub-test-console`
- Repositorio/branch: `sanjuan31/the-circular-pub` / `main`
- Código de página: `web-test/index.html`
- Servidor HTTP: `server.js` (responde con `Content-Type: text/html; charset=utf-8`)
- El servidor no guarda credenciales ni llama a DeepSeek. Auth y las funciones `session-api` / `conversation-api` se consumen desde el navegador con la publishable key.
- La llamada generativa continúa protegida por una confirmación explícita del usuario.

El despliegue Railway terminó en estado `SUCCESS`; el servicio figura `Online`, con una réplica activa y sin alertas. El dominio Railway quedó asignado al puerto 3000. La herramienta de verificación HTTP disponible desde este entorno no pudo resolver el dominio en ese momento, por lo que queda pendiente una apertura final desde el navegador del usuario.

La antigua ruta `/functions/v1/test-console` queda obsoleta para uso humano; no usarla para el registro. No se eliminó todavía la Edge Function antigua.
