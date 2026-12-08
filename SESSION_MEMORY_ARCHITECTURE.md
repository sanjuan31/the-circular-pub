# The Circular Pub — Arquitectura de memoria y continuidad

## Estado del documento

Diseño funcional y técnico inicial. Define contratos, entidades, ciclo de vida y responsabilidades. No representa una implementación ya desplegada.

## 1. Objetivo

Permitir que The Circular Pub sostenga sesiones largas y recuperables aunque el modelo tenga una ventana de contexto limitada.

La memoria debe conservar:
- qué viajeros participaron y por qué;
- qué aportó cada uno;
- qué conexiones surgieron entre ellos;
- qué hilo conceptual sigue vivo;
- qué límites y correcciones deben respetarse;
- dónde quedó exactamente la conversación.

La memoria no debe convertirse en una transcripción paralela ni en un perfil psicológico del usuario.

## 2. Principios de diseño

1. **Una sola lógica, varios clientes.** Web y Android consumen los mismos contratos y reglas de sesión.
2. **La sesión pertenece al servidor.** El cliente no es la autoridad sobre el estado narrativo.
3. **Memoria estructurada antes que resumen libre.** Los hechos, entidades, vínculos y estados se guardan en campos consultables.
4. **Transcripción como fuente primaria.** La memoria es una proyección compacta de los mensajes; si hay conflicto, se puede reconstruir desde los mensajes.
5. **Separación de escalas.** Memoria de sesión, preferencias persistentes y conocimiento de viajeros son dominios distintos.
6. **Trazabilidad.** Cada dato recordado debe poder vincularse al mensaje o evento que lo originó.
7. **Privacidad y minimización.** Guardar solo lo necesario para la continuidad; no inferir ni almacenar diagnósticos, atributos sensibles o perfiles personales innecesarios.
8. **Portabilidad.** La arquitectura no debe depender de un proveedor de modelo ni de una plataforma cliente.

## 3. Capas de memoria

### A. Memoria inmediata (contexto activo)

Contenido preparado para la siguiente respuesta del modelo:
- últimos turnos relevantes;
- estado actual de la conversación;
- viajeros presentes;
- último punto de continuidad;
- instrucciones permanentes aplicables;
- conexiones activas.

Es una vista efímera que se construye en cada turno. No es el almacenamiento canónico.

### B. Memoria de sesión (recorrido)

Persistencia estructurada de una sesión concreta:
- viajeros que aparecieron, fueron despedidos o rechazados;
- temas tratados;
- aportes y afirmaciones relevantes;
- conexiones entre viajeros;
- cuestiones abiertas;
- correcciones del usuario;
- resumen evolutivo y punto de reanudación.

Una sesión nueva no hereda automáticamente el recorrido de otra.

### C. Preferencias persistentes

Reglas que el usuario ha expresado para futuras sesiones, por ejemplo:
- el Pub gira alrededor de los viajeros;
- el anfitrión es un conductor discreto;
- no presentar viajeros al comienzo;
- no convertir a los viajeros en entrevistadores;
- salir del modo simulación ante «Análisis» o «Detén la simulación».

Estas preferencias no deben mezclarse con hechos de una sesión concreta. Deben tener origen, fecha y posibilidad de corrección o eliminación.

### D. Biblioteca de viajeros

Conocimiento reutilizable sobre viajeros:
- identidad y desambiguación;
- biografía y contexto;
- obras y fuentes;
- experiencias documentadas;
- perspectivas y contradicciones;
- límites históricos;
- notas de interpretación;
- relaciones con otros viajeros.

La biblioteca no es memoria de una conversación. Es conocimiento de referencia que puede utilizarse en distintas sesiones.

## 4. Modelo de datos conceptual

Las siguientes entidades describen el contrato lógico. Se pueden implementar en SQL, documentos o una combinación, sin cambiar su significado.

### Session

- id
- user_id
- title (opcional)
- status: active | paused | completed
- started_at
- updated_at
- ended_at (opcional)
- last_message_id (opcional)
- memory_version
- active_state (JSON validado)

### Message

- id
- session_id
- sequence_number
- role: user | host | traveler | system
- traveler_id (opcional)
- content
- created_at
- metadata (JSON acotado: herramientas, fuentes, modo, etc.)

Los mensajes deben conservar el orden y no modificarse para reescribir retrospectivamente la historia. Las correcciones se agregan como nuevos mensajes o eventos.

### Traveler

- id
- canonical_name
- traveler_type: person | fictional_character | animal | civilization | work | idea | object | phenomenon | other
- disambiguation
- time_context
- knowledge_profile
- source_status
- created_at
- updated_at

### SessionTraveler

Relación entre una sesión y un viajero:
- id
- session_id
- traveler_id
- status: present | departed | rejected
- arrival_reason
- conversation_contribution
- topics
- introduced_at
- departed_at (opcional)
- source_message_ids

Un viajero rechazado debe conservar el estado rejected para impedir que el sistema lo vuelva a introducir automáticamente en esa sesión.

### SessionEvent

Registro de sucesos significativos:
- id
- session_id
- event_type
- payload
- source_message_id
- created_at

Tipos iniciales:
- traveler_arrived
- traveler_departed
- traveler_rejected
- traveler_invoked_traveler
- topic_opened
- topic_resolved
- user_correction
- user_requested_pause
- user_requested_new_session
- session_resumed

### ConceptThread

Hilo conceptual que puede atravesar varios encuentros:
- id
- session_id
- label
- description
- status: active | dormant | resolved
- origin_message_id
- last_relevant_message_id
- related_traveler_ids
- evidence_message_ids

No se debe crear un hilo por cada palabra o asunto pasajero. Solo por ideas que realmente organizan el recorrido.

### TravelerConnection

Conexión entre viajeros dentro de una sesión:
- id
- session_id
- from_traveler_id
- to_traveler_id
- connection_type
- explanation
- initiated_by: traveler | host | user
- source_message_ids

Una conexión no equivale a una convocatoria. Puede existir una resonancia sin que el segundo viajero llegue a aparecer.

### SessionMemorySnapshot

Versión compacta de la memoria:
- id
- session_id
- version
- summary
- current_thread
- open_questions
- active_travelers
- recent_events
- source_message_range
- created_at

Los snapshots son reconstruibles. No sustituyen a los mensajes ni a los eventos.

## 5. Ciclo de actualización por turno

Cada intervención debe recorrer este ciclo:

1. **Recibir el mensaje.** Validar sesión, identidad y orden.
2. **Guardar el mensaje original.** La persistencia debe ocurrir antes de depender de una respuesta generada.
3. **Cargar el estado.** Recuperar preferencias pertinentes, estado de sesión, memoria reciente y viajeros relevantes.
4. **Preparar contexto.** Construir un paquete compacto y ordenado para el modelo.
5. **Generar respuesta.** El modelo responde bajo el manifiesto y el protocolo.
6. **Guardar respuesta.** Persistir el mensaje del anfitrión o viajero con su identidad correcta.
7. **Extraer eventos y cambios.** Detectar llegadas, despedidas, rechazos, convocatorias, temas y correcciones.
8. **Actualizar memoria.** Modificar relaciones y snapshot con referencias a mensajes de origen.
9. **Validar consistencia.** No permitir estados incompatibles, como un viajero simultáneamente rechazado y presente.
10. **Preparar el siguiente turno.** La siguiente llamada recibe la memoria actualizada, no una copia creciente de toda la transcripción.

Si falla la extracción de memoria, la conversación no debe perder el mensaje ya guardado. El sistema debe poder reintentar la actualización y reconstruir el estado desde los mensajes.

## 6. Paquete de contexto para el modelo

Cada turno recibe un paquete con secciones explícitas y límites de tamaño:

1. Identidad del Pub y reglas esenciales.
2. Preferencias permanentes relevantes.
3. Estado de la sesión.
4. Viajeros presentes y su estado.
5. Resumen de encuentros anteriores.
6. Hilo conceptual vivo.
7. Últimos mensajes literales necesarios.
8. Conocimiento documental de los viajeros que intervienen.
9. Límites de rigor y fuentes.
10. Instrucción concreta para el turno actual.

Orden de prioridad:
- instrucciones de seguridad y del sistema;
- manifiesto y protocolo;
- correcciones explícitas del usuario;
- estado de sesión y mensajes recientes;
- memoria resumida;
- conocimiento externo.

La memoria resumida nunca debe contradecir un mensaje literal reciente. Si existe contradicción, se utiliza el mensaje y se marca la memoria para revisión.

El paquete debe construirse con un presupuesto de tokens configurable. No se fija un número universal: depende del modelo seleccionado y de la longitud de la respuesta esperada.

## 7. Reglas de memoria y extracción

La extracción debe distinguir cuatro categorías:

### Hechos de la conversación
Ejemplo: «El usuario preguntó a Tolstói si había leído textos taoístas».

### Aportes del viajero
Ejemplo: «Tolstói habló de su crisis existencial y de la tensión entre sus ideales y las necesidades de su familia».

### Conexiones conceptuales
Ejemplo: «La respetabilidad y la contradicción entre privilegio y vida sencilla conectaron los encuentros con Twain y Tolstói».

### Preferencias o correcciones del usuario
Ejemplo: «El usuario señaló que los viajeros no deben comportarse como entrevistadores».

No convertir:
- una pregunta en una creencia del usuario;
- una provocación en una preferencia;
- una frase aislada en un rasgo psicológico;
- una interpretación del modelo en un hecho biográfico;
- una recreación dramática en una fuente histórica.

Cada elemento debe incluir confianza, categoría y referencias a mensajes. Si la confianza es baja, se omite del estado persistente o se guarda como hipótesis claramente marcada.

## 8. Continuidad y reanudación

Al reanudar una sesión:
1. cargar el snapshot más reciente;
2. verificar eventos posteriores al snapshot;
3. recuperar los últimos mensajes literales;
4. reconstruir viajeros presentes y rechazados;
5. recuperar el hilo conceptual vivo;
6. generar el paquete de contexto.

No presentar al usuario un resumen mecánico salvo que lo solicite. La memoria debe notarse en la continuidad, no en una recitación.

Si el usuario pide «From the top»:
- crear una sesión nueva;
- no importar viajeros, temas ni eventos de la sesión anterior;
- conservar solo las preferencias permanentes aplicables;
- registrar el inicio como sesión nueva.

Si el usuario dice «Análisis» o «Detén la simulación»:
- cambiar inmediatamente al modo análisis;
- registrar el cambio de modo;
- no borrar ni cerrar automáticamente la sesión;
- permitir continuar el análisis sin que un viajero siga hablando.

## 9. Integración de la brújula y selección de viajeros

La brújula consulta:
- el mensaje actual;
- los hilos conceptuales activos;
- los viajeros presentes y anteriores;
- las conexiones registradas;
- la biblioteca de viajeros;
- las restricciones y rechazos de la sesión.

La ecuación de Ramiro permanece como lógica interna de orientación. No se expone al usuario ni se transforma en una puntuación visible que pretenda medir científicamente el valor de una entidad.

El proceso de selección debe producir:
- candidatos pertinentes;
- razón conceptual de pertinencia;
- qué aportaría cada candidato que todavía no esté presente;
- posibles conexiones con viajeros actuales;
- riesgos de redundancia o anacronismo.

La selección puede concluir que no corresponde convocar a nadie. No se debe forzar una llegada.

Los viajeros pueden convocar a otros. La convocatoria debe registrarse con initiated_by = traveler y una explicación de la conexión, sin convertirla en una obligación de que el candidato aparezca.

## 10. Persistencia, privacidad y seguridad

La arquitectura debe contemplar:
- separación de datos por usuario;
- autorización en cada lectura y escritura;
- políticas de acceso a nivel de fila cuando la base de datos las soporte;
- cifrado en tránsito y en reposo según las capacidades de la plataforma;
- retención y eliminación de sesiones bajo control del usuario;
- exportación de conversaciones cuando corresponda;
- no registrar secretos, credenciales ni información sensible innecesaria en logs;
- no usar preferencias persistentes para inferir atributos sensibles.

La memoria persistente debe ser inspeccionable y corregible por el usuario. El usuario debe poder iniciar una sesión limpia sin perder sus preferencias permanentes.

## 11. Arquitectura lógica de servicios

Separar responsabilidades en módulos, aunque inicialmente se implementen dentro de un único backend:

- **Session Service:** crea, pausa, reanuda y cierra sesiones.
- **Message Service:** persiste y recupera mensajes ordenados.
- **Memory Service:** extrae, actualiza, versiona y reconstruye memoria.
- **Traveler Library Service:** gestiona perfiles y conocimiento documental.
- **Compass / Selection Service:** propone viajeros y conexiones según la brújula.
- **Conversation Orchestrator:** arma el contexto y coordina la generación.
- **Client API:** ofrece las mismas operaciones a web y Android.

Los clientes no deben implementar versiones distintas de la brújula o del sistema de memoria. La lógica compartida vive en el backend.

## 12. API conceptual

Rutas ilustrativas; los nombres definitivos se ajustarán al backend existente:

- POST /sessions — crear sesión.
- GET /sessions/{id} — recuperar estado.
- POST /sessions/{id}/messages — enviar mensaje y obtener respuesta.
- GET /sessions/{id}/messages — recuperar historial paginado.
- GET /sessions/{id}/memory — consultar memoria de sesión.
- POST /sessions/{id}/resume — reanudar.
- POST /sessions/{id}/new-start — iniciar recorrido limpio.
- GET /travelers/{id} — consultar ficha de viajero.
- GET /sessions/{id}/connections — consultar conexiones del recorrido.

Las operaciones deben ser autenticadas, autorizadas y resistentes a reintentos. El envío de mensajes debe incluir una clave de idempotencia para evitar duplicados cuando la conexión móvil falle.

## 13. Estrategia de implementación por etapas

### Etapa 1 — Base de continuidad
- sesiones;
- mensajes ordenados;
- estado de viajeros;
- eventos;
- snapshot de memoria;
- recuperación de sesión.

### Etapa 2 — Memoria semántica
- hilos conceptuales;
- conexiones entre viajeros;
- extracción con referencias a mensajes;
- detección de contradicciones y reconstrucción.

### Etapa 3 — Biblioteca y brújula
- fichas documentadas de viajeros;
- fuentes y límites históricos;
- selección contextual;
- convocatoria entre viajeros.

### Etapa 4 — Experiencia multiplataforma
- web y Android consumiendo la misma API;
- sincronización;
- reanudación en otro dispositivo;
- controles de memoria y privacidad.

No se debe empezar por una memoria vectorial como solución mágica. La estructura relacional y los eventos son la fuente de verdad. La búsqueda semántica puede añadirse después para localizar conocimiento y conversaciones relevantes.

## 14. Pruebas de aceptación técnicas

- Un mensaje guardado no se pierde si falla la extracción de memoria.
- Una sesión puede reanudarse desde otro dispositivo.
- Los viajeros despedidos no reaparecen como presentes.
- Los viajeros rechazados no se vuelven a proponer automáticamente en la misma sesión.
- «From the top» crea una sesión nueva y conserva solo preferencias permanentes.
- Una sesión larga puede continuar con un paquete de contexto limitado.
- Cada recuerdo relevante remite a mensajes fuente.
- La memoria se puede reconstruir desde mensajes y eventos.
- Una corrección explícita del usuario prevalece sobre una inferencia previa.
- Web y Android observan el mismo estado de sesión.
- Una falla del servicio de memoria no impide recuperar la transcripción.
- El usuario puede inspeccionar, corregir y eliminar la memoria de sesión según la política del producto.

## 15. Ejemplo de memoria compacta

Ejemplo ilustrativo basado en una sesión de prueba:

- **Sesión:** recorrido Twain → Tolstói → Bukowski.
- **Hilo vivo:** respetabilidad, riqueza, contradicciones personales y relación entre obra y leyenda pública.
- **Twain:** conversó sobre su juventud, la sociedad esclavista, su éxito literario y sus problemas financieros. Algunas anécdotas de la simulación quedaron cuestionadas y no deben tratarse como hechos documentados.
- **Tolstói:** habló de su origen aristocrático, crisis existencial, búsqueda de sencillez y tensiones familiares. La conversación tocó su interés por el pensamiento oriental, con cautela sobre títulos concretos.
- **Bukowski:** habló de su trayectoria, alcohol, pobreza, escritura y fama tardía. La conversación terminó distinguiendo al escritor de su leyenda pública.
- **Corrección del usuario:** los viajeros deben aportar conocimiento y mundo propio; no limitarse a entrevistar al usuario.
- **Punto de continuidad:** análisis de la calidad de la experiencia y mejoras en autonomía, sustancia y memoria.
- **Estado:** análisis, no simulación activa.

Este ejemplo demuestra el tipo de información que la memoria debe preservar: recorrido, aportes, cautelas y punto de continuidad, no una transcripción comprimida frase por frase.

## 16. Decisión de arquitectura

La memoria de sesión debe ser una proyección estructurada, versionada y reconstruible de mensajes y eventos. La brújula consume esa memoria para orientar conexiones; el orquestador la convierte en contexto para el modelo; web y Android la comparten mediante una API común.

La memoria no reemplaza la conversación. La protege de desaparecer dentro de los límites técnicos del modelo.
