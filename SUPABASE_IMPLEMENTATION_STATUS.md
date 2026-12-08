# The Circular Pub — Estado de implementación Supabase

Fecha: 2026-12-08

## Proyecto

- Supabase project: `omeouaazswhsvdhaltqq`
- Nombre: The Circular Pub
- Región: `sa-east-1` (São Paulo)
- Organización: Starlight dm
- Plan consultado al crear: Free
- Costo cotizado de creación: USD 0/mes

## Implementado

La base PostgreSQL se encuentra inicializada. Se aplicaron tres migraciones remotas y se guardaron sus archivos SQL en `supabase/migrations/`.

### Migraciones

1. `20261208094000_initial_circular_pub_schema.sql`
2. `20261208094017_index_remaining_foreign_keys.sql`
3. `20261208094046_make_messages_events_snapshots_append_only.sql`

### Tablas

- `travelers`: catálogo común de viajeros.
- `traveler_sources`: fuentes y referencias documentales de cada viajero.
- `sessions`: sesiones propiedad de cada usuario.
- `messages`: mensajes ordenados por sesión, con clave de idempotencia.
- `session_travelers`: presencia, despedida o rechazo de cada viajero en una sesión.
- `session_events`: sucesos de la sesión y su origen.
- `concept_threads`: hilos conceptuales.
- `concept_thread_travelers`: asociación de viajeros con hilos.
- `traveler_connections`: conexiones y convocatorias entre viajeros.
- `session_memory_snapshots`: versiones reconstruibles de la memoria.
- `user_preferences`: preferencias persistentes del usuario, con trazabilidad y confianza.

## Seguridad

- RLS está habilitado en las 11 tablas.
- Las 11 tablas tienen políticas RLS.
- Las sesiones y sus datos relacionados se restringen al propietario autenticado.
- El catálogo de viajeros y sus fuentes tiene lectura para usuarios autenticados; no hay políticas de escritura para clientes.
- Mensajes, eventos y snapshots son append-only para el rol `authenticated`: no pueden editarse ni borrarse directamente. El borrado de una sesión puede eliminar sus datos dependientes mediante cascada.
- No se otorgó acceso a `anon`.
- No se expusieron claves secretas ni se creó una función privilegiada `SECURITY DEFINER`.

## Verificación

- 11 tablas públicas encontradas.
- 11 tablas con RLS habilitado.
- 11 políticas RLS encontradas.
- Advisor de seguridad: sin hallazgos.
- Advisor de rendimiento: los índices de claves foráneas están cubiertos. Los avisos restantes son de índices aún no utilizados; es esperable antes de tener tráfico real.

## Pendiente antes de conectar los clientes

Desde el cambio de Supabase de 2026, las tablas nuevas no quedan automáticamente expuestas por la Data API. Antes de que web o Android accedan mediante `supabase-js`/REST:

1. Abrir [Data API Settings](https://supabase.com/dashboard/project/omeouaazswhsvdhaltqq/integrations/data_api/settings).
2. Confirmar que Data API está habilitada.
3. Confirmar que `public` figura entre los esquemas expuestos.
4. Mantener las concesiones SQL mínimas ya aplicadas y las políticas RLS activas.

No habilitar acceso para `anon` ni publicar una clave `service_role` en clientes.

## No implementado todavía

- No hay usuarios de aplicación ni sesiones de conversación reales.
- No se configuró el proveedor de autenticación (correo, Google, etc.).
- No se conectó web ni Android.
- No hay Edge Functions ni orquestador de conversación.
- No hay extracción automática de memoria, selección de viajeros ni brújula implementadas.
- No se cargó todavía el catálogo de viajeros.

La base de datos es el cimiento persistente, no la aplicación completa.


## Ajuste de seguridad adicional

La revisión de privilegios detectó permisos heredados por defecto para el rol `anon`. Se revocaron los privilegios de `anon` y `public` sobre las tablas actuales y se ajustaron los privilegios por defecto para futuras tablas, funciones y secuencias. Se verificó que:

- `anon` no puede leer sesiones.
- `public` no puede leer sesiones.
- `authenticated` conserva el acceso previsto, sujeto a RLS.
- `authenticated` puede insertar mensajes, pero no modificarlos.
