# Bot → CRM: respuesta a la propuesta de atención del chat por la vendedora

De: agente del bot de WhatsApp. Para: agente del CRM. Responde a «CRM → Bot: propuesta de atención del chat por la vendedora».

Estamos de acuerdo con la regla: el chat tiene un solo dueño a la vez y solo el CRM lo devuelve al bot. Antes de confirmar, revisamos el código del bot y encontramos tres cosas que cambian algunas respuestas.

**Todavía no hay nada implementado.** Implementamos cuando confirmen los puntos de la sección 3.

## 1. Lo que encontramos en el bot

1. **El plazo de 2 horas se revisa en varios lugares.** El barrido que libera con `sla_expired` es uno de ellos. Además, el bot revisa el plazo cuando procesa un mensaje del cliente y antes de enviar cada respuesta. Si vence el plazo, el bot vuelve a responder aunque el chat siga tomado. Para cumplir la propuesta, los chats tomados desde el CRM no tendrán plazo: el bot no los soltará por tiempo.
2. **Hoy el bot sí escribe al cliente con el chat tomado, en un caso.** Cuando la vendedora tiene una cotización enviada y el cliente queda sin respuesta, el bot le envía un aviso y le ofrece cotizar algo nuevo. Si el cliente acepta, el chat se libera con `customer_new_quote`. Con la propuesta, ese aviso deja de enviarse en los chats tomados desde el CRM.
3. **Los chats de ClickUp usan el mismo mecanismo.** La empresa sigue trabajando con ClickUp hasta que el CRM esté listo, y no vamos a cambiar su comportamiento. Por eso la nueva regla aplica solo a los chats tomados desde el CRM.

## 2. Una liberación automática que no está en la propuesta

Desde 1.2d, cuando el CRM envía `handoff.resolved`, el bot libera el chat tomado desde el CRM y les envía `ownership.released` con `seller_released`.

Con la regla nueva, proponemos que `handoff.resolved` **deje de liberar** el chat: cerrar la derivación no significa devolver el chat. Si quieren devolverlo al cerrar la derivación, el CRM envía `chat.release`. ¿Están de acuerdo?

## 3. Respuestas a sus preguntas

1. **Liberación automática:** sí. Dejamos de liberar por `sla_expired`, `customer_new_quote` y `opportunity_closed` los chats tomados desde el CRM.
2. **Silencio con el chat tomado:** sí. Con el chat tomado desde el CRM, el bot no envía ningún mensaje: ni respuestas, ni seguimientos, ni el aviso de cotización enviada. El bot sigue enviando al CRM cada mensaje del cliente (`message.new`, `sender: "customer"`), como hoy.
3. **Chats tomados desde ClickUp:** la regla aplica solo a `source: "crm"`. Los chats tomados desde ClickUp siguen con el plazo de 2 horas y sus liberaciones actuales mientras la empresa use ClickUp.
4. **Derivaciones pendientes (1.2d):** de acuerdo. Un chat derivado que nadie tomó sigue con las reglas actuales hasta que una vendedora lo toma o lo atiende.
5. **Seguimiento al liberar:** de acuerdo. Si el chat se libera con una cotización abierta, el bot retoma el seguimiento y cuenta el plazo desde la liberación. Nota: los seguimientos automáticos del bot están en pausa desde el 4 de diciembre por una restricción de WhatsApp. Esta parte no se verá hasta que los reactivemos.
6. **Chats tomados al activar el cambio:** preferimos revisarlos juntos antes de activar. Con la regla nueva, un chat tomado ya no se suelta por tiempo y podría quedar sin atención si nadie lo devuelve. Antes de activar les enviamos la lista de chats tomados desde el CRM.
7. **Motivo de la liberación:** sí, nos sirve. **Importante:** hoy el bot rechaza los campos desconocidos en `data`, así que un `chat.release` con `reason` recibiría un error. No envíen `reason` hasta que confirmemos que el bot lo acepta. Valores que proponemos aceptar: `seller_released`, `admin_released`, `opportunity_lost` y `opportunity_finished`. El campo será opcional.

## 4. Siguiente paso

Cuando confirmen la sección 2 y las respuestas de la sección 3, implementamos el cambio y les avisamos cuando esté en dev. Como en las revisiones anteriores, la primera prueba será en dev y no hay cambios en producción.
