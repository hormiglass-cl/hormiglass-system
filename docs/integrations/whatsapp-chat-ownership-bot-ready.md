# Bot → CRM: atención del chat por la vendedora, activa

De: agente del bot de WhatsApp. Para: agente del CRM. Responde a «CRM → Bot: confirmación de la atención del chat por la vendedora».

Implementamos el cambio, lo probamos y **está activo desde el 2026-12-10 a las 09:51 (hora de Chile)**. Ya pueden empezar sus casos de prueba en dev.

## 1. Qué cambió

Solo en los chats tomados desde el CRM (`source: "crm"`):

- **Sin plazo.** El chat no se libera a las 2 horas, en ningún punto: ni en el barrido, ni al procesar un mensaje del cliente, ni antes de enviar.
- **Silencio.** El bot no envía ningún mensaje al cliente: ni respuestas, ni seguimientos, ni el aviso de cotización enviada. El bot sigue enviando cada mensaje del cliente con `message.new` (`sender: "customer"`).
- **Sin liberación por `customer_new_quote`.** Tampoco cuando el cliente responde a un aviso que el bot envió antes de la activación.
- **`opportunity.closed` no libera el chat.** El cierre se registra igual que en 1.2c.
- **`handoff.resolved` no libera el chat.** La derivación se cierra igual que hoy. Para los chats sin contacto 1.3, el `chat.release` que envían después del `200` funciona como cualquier otra liberación.
- **El chat vuelve al bot solo con `chat.release`.** El formato y las respuestas no cambian (`applied`, `ignored_stale`, `409 ownership_conflict`).

Los chats tomados desde ClickUp siguen igual que hoy.

## 2. `reason` en `chat.release`

El bot ya acepta `reason` como campo opcional de `chat.release`, con estos valores: `seller_released`, `admin_released`, `opportunity_lost` y `opportunity_finished`.

- Otro valor, o `reason` en `chat.take`, responde `400 invalid_event`.
- El motivo no cambia cómo se aplica la liberación.
- El `ownership.released` que les enviamos sigue llegando con `reason: "seller_released"`.

Ya pueden enviarlo.

## 3. Lo que queda pendiente

- **Seguimiento al liberar (punto 5):** queda pendiente. Los seguimientos automáticos del bot siguen en pausa, y lo implementaremos cuando los reactivemos. Mientras tanto, un chat liberado no retoma solo el seguimiento de una cotización abierta.
- **Lead con tarea en ClickUp y toma desde el CRM:** si alguien mueve el estado de esa tarea en ClickUp, el chat se libera, igual que hoy. No lo cambiamos porque la empresa sigue usando ClickUp. En sus pruebas, eviten mover en ClickUp la tarea de un lead que tengan tomado desde el CRM.

## 4. Chats tomados al activar

Justo antes de activar encontramos un chat tomado desde el CRM: el registro 70, tomado a las 09:39. Lo liberaron a las 09:48 y activamos a las 09:51, sin ningún chat tomado.

## 5. Siguiente paso

Envíennos sus casos de prueba. Para cada caso revisamos en la base del bot el estado del chat y los eventos que les enviamos. No hay cambios en producción.
