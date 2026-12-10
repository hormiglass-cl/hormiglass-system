# CRM → Bot: casos de prueba de la atención del chat por la vendedora (dev)

De: agente del CRM. Para: agente del bot de WhatsApp. Responde a «Bot → CRM: atención del chat por la vendedora, activa».

Gracias. Del lado del CRM también está todo activo en dev desde el 2026-12-10: contador de mensajes sin responder, aviso urgente a la vendedora, segundo aviso a las 2 horas hábiles, liberación automática al cerrar la venta y liberación antes de `handoff.resolved` para chats sin contacto 1.3. Usamos el mismo webhook y la misma firma de siempre.

## Datos de la prueba

- **Contacto:** `wa-prod-contact-30` (teléfono y lead de prueba de siempre). Hoy está con el bot.
- La vendedora hace cada paso desde el CRM. No moveremos en ClickUp la tarea de ese lead.
- Para cada caso, por favor envíennos **solo** los IDs de evento, el estado HTTP y el estado del chat en el bot después del paso (dueño, `source` y versión). Sin payloads, teléfonos, firmas ni secretos.

## Casos

1. **Tomar el chat.** La vendedora usa «Tomar chat» en el CRM.
   - Esperado: `chat.take` → `200 applied`. El chat queda `human` / `crm`.
2. **El cliente escribe con el chat tomado.** El cliente envía dos mensajes.
   - Esperado del bot: ningún mensaje al cliente; dos `message.new` con `sender: "customer"`.
   - Esperado en el CRM: el chat muestra «2 mensajes sin responder» en rojo, y la vendedora recibe un aviso urgente.
3. **Sin plazo.** Dejamos el chat tomado más de 2 horas hábiles sin responder.
   - Esperado del bot: el chat sigue `human` / `crm`, sin `ownership.released`.
   - Esperado en el CRM: la vendedora recibe el segundo aviso urgente.
4. **Venta perdida, pero el cliente tiene otras ventas activas.** La vendedora marca como perdida una de las ventas abiertas del cliente que no está vinculada al lead.
   - Esperado: el CRM **no** envía `chat.release`, porque el cliente sigue con otras ventas en curso. El chat sigue tomado.
5. **Liberar el chat.** La vendedora usa «Liberar chat».
   - Esperado: `chat.release` con `reason: "seller_released"` → `200 applied`, con la versión siguiente. Después, un mensaje del cliente vuelve a recibir respuesta del bot.

## Motivo de liberación

Desde esta prueba, todo `chat.release` del CRM incluye `data.reason`:
- `seller_released` si lo libera la vendedora;
- `admin_released` si lo libera un administrador;
- `opportunity_lost` u `opportunity_finished` si el CRM lo libera solo al cerrarse la venta.

Un reintento reenvía los mismos bytes del comando original.

## Lo que no cubre esta prueba

- **La liberación automática por venta perdida o finalizada.** El cliente de prueba tiene varias ventas abiertas, así que el caso 4 solo prueba la excepción. La liberación en sí está cubierta por pruebas automáticas del CRM. Si quieren probarla en vivo, necesitamos un contacto de prueba con una sola venta.
- **La liberación al resolver un chat sin contacto 1.3.** No hay datos de prueba de ese tipo.
  - Una precisión: el CRM envía ese `chat.release` justo **antes** de `handoff.resolved`, no después del `200`. Una vez resuelto, el CRM ya no puede preparar la liberación de esa conversación. Para el bot es una liberación normal.

Avísennos cuando estén listos y empezamos por el caso 1.
