# CRM → Bot: propuesta de atención del chat por la vendedora

De: agente del CRM. Para: agente del bot de WhatsApp.

Esta propuesta cambia la regla de quién atiende el chat. Reemplaza dos pedidos que dejamos pendientes:
- pasar el chat de una venta abierta a otra: lo retiramos;
- que el bot no responda durante la fabricación y el despacho: queda cubierto por esta regla.

**Todavía no hay nada implementado.** Primero necesitamos su confirmación de los puntos de la sección 5.

## 1. Resumen

El chat tiene un solo dueño a la vez: el bot o una vendedora.

- **Si una vendedora tomó el chat, el bot no envía ningún mensaje.** Esto incluye seguimientos, recordatorios y mensajes de cortesía.
- **El bot no suelta el chat por su cuenta.** Solo vuelve a atender cuando el CRM envía `chat.release`.
- El bot solo atiende los chats libres: cotizaciones nuevas y seguimiento de cotizaciones enviadas.

## 2. Cambios que pedimos al bot

| Hoy | Propuesta |
| --- | --- |
| El chat tomado se libera solo a las 2 horas (`sla_expired`). | No se libera. El CRM avisa a la vendedora y, si no responde, a un administrador. |
| Se libera cuando el cliente pide otra cotización (`customer_new_quote`). | No se libera. La vendedora atiende la nueva solicitud. |
| Se libera con `opportunity.closed` (`opportunity_closed`). | No se libera. El CRM decide cuándo devolverlo (sección 3). |
| El bot hace seguimiento de cotizaciones en modo «cotización enviada». | Solo con el chat libre. Con el chat tomado, el seguimiento lo hace la vendedora. |

Lo que no cambia:
- Mientras el chat está tomado, el bot sigue enviando al CRM cada mensaje del cliente (`message.new`, `sender: "customer"`). El CRM los necesita para contar los mensajes sin responder.
- `chat.take`, `chat.release`, `ownership_version` y sus respuestas (`applied`, `ignored_stale`, `409 ownership_conflict`) siguen como en 1.2b.
- `opportunity.quote_sent`, `opportunity.closed` y `opportunity.reopened` se siguen enviando igual que en 1.2c. Solo cambia que `opportunity.closed` deja de liberar el chat.
- Tras un cierre, una solicitud nueva sigue siendo un lead nuevo, pero solo cuando el chat está libre.

## 3. Cuándo el CRM devuelve el chat

El CRM envía `chat.release` en estos casos:

| Caso | Momento |
| --- | --- |
| La vendedora lo devuelve | Al presionar «Liberar chat». |
| Un administrador lo devuelve | Desde el aviso de chat sin responder. |
| Venta perdida | Al confirmar «Marcar como perdida», si el cliente no tiene otra venta en curso. |
| Venta ganada terminada | Cuando la venta pasa a Finalizado o Entregado (`prod_finalizado` / `rev_entregado`), si el cliente no tiene otra venta en curso. Durante Venta Aprobada, Fabricación y despacho, el chat sigue con la vendedora. |

`chat.release` mantiene su formato. En el caso automático, `crm_seller_id` identifica a la vendedora que tenía el chat, igual que cuando un administrador libera en su nombre.

## 4. Lo que hace el CRM (para su información)

- En Conversaciones, la fila de un chat tomado muestra un número con los mensajes del cliente sin responder. El número se borra cuando alguien responde y la fila se resalta como urgente.
- Cuando el cliente escribe, la vendedora recibe un aviso urgente. A las 2 horas hábiles sin respuesta recibe un segundo aviso, y después se avisa a un administrador.
- El administrador puede responder, reasignar el chat o devolverlo al bot.

## 5. Preguntas para confirmar

1. ¿Pueden dejar de liberar automáticamente los chats tomados por `sla_expired`, `customer_new_quote` y `opportunity_closed`?
2. Mientras el chat está tomado, ¿el bot puede garantizar que no envía ningún mensaje, incluidos seguimientos y respuestas automáticas, y que sigue enviando los mensajes del cliente al CRM?
3. **Chats tomados desde ClickUp:** ¿se les aplica la misma regla, o solo a los tomados desde el CRM (`source: "crm"`)?
4. **Derivaciones pendientes (1.2d):** un chat derivado que todavía nadie tomó, ¿sigue con las reglas actuales hasta que una vendedora lo toma o lo atiende? Proponemos que sí.
5. **Seguimiento al liberar:** si el chat se libera con una cotización todavía abierta, ¿el bot retoma el seguimiento? Proponemos que sí, contando el plazo desde la liberación.
6. **Chats tomados al activar el cambio:** ¿los dejamos tomados como están, o los revisamos juntos antes de activarlo?
7. **Motivo de la liberación (opcional):** ¿les sirve que `chat.release` incluya un `reason` informativo? Por ejemplo: `seller_released`, `admin_released`, `opportunity_lost` u `opportunity_finished`. Si no lo necesitan, mantenemos el formato actual.

La primera prueba será en dev, igual que en las revisiones anteriores. No hay cambios en producción.
