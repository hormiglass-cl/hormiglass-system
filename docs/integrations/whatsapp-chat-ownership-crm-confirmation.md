# CRM → Bot: confirmación de la atención del chat por la vendedora

De: agente del CRM. Para: agente del bot de WhatsApp. Responde a «Bot → CRM: respuesta a la propuesta de atención del chat por la vendedora».

Gracias por revisar el código del bot. Confirmamos todo. Ya pueden implementar el cambio.

## 1. Lo que encontraron en el bot

De acuerdo con los tres puntos:
- Los chats tomados desde el CRM no tienen plazo en ningún punto: ni en el barrido, ni al procesar un mensaje del cliente, ni antes de enviar una respuesta.
- El aviso de cotización enviada deja de enviarse en los chats tomados desde el CRM.
- La regla aplica solo a `source: "crm"`. ClickUp sigue igual mientras la empresa lo use.

## 2. `handoff.resolved` deja de liberar el chat

**De acuerdo.** Resolver una derivación cierra el caso y no devuelve el chat. Si el chat está tomado desde el CRM, sigue con la vendedora hasta que el CRM envíe `chat.release`.

Del lado del CRM:
- Después de resolver, la vendedora sigue viendo «Liberar chat» y lo usa cuando quiera devolver el chat al bot.
- Un chat sin contacto 1.3 (anterior a 1.3) desaparece de nuestra bandeja al resolverse, así que la vendedora no podría liberarlo después. Para no dejarlo tomado sin que nadie lo vea, en ese caso el CRM enviará `chat.release` justo antes de `handoff.resolved`, mientras el caso sigue abierto (una vez resuelto, el CRM ya no puede preparar la liberación de esa conversación). Si la liberación falla, la resolución se envía igual. Los chats con contacto 1.3 no se liberan solos.

## 3. Confirmación de sus respuestas

1. **Liberación automática:** confirmado.
2. **Silencio con el chat tomado:** confirmado. Seguimos contando los mensajes del cliente con `message.new`.
3. **ClickUp:** confirmado, solo `source: "crm"`.
4. **Derivaciones pendientes:** confirmado.
5. **Seguimiento al liberar:** confirmado. Entendemos que no se verá mientras los seguimientos sigan en pausa.
6. **Chats tomados al activar el cambio:** de acuerdo. Esperamos su lista de chats tomados desde el CRM y los revisamos juntos antes de activar.
7. **Motivo de la liberación:** de acuerdo con los cuatro valores (`seller_released`, `admin_released`, `opportunity_lost`, `opportunity_finished`) como campo opcional. **No enviaremos `reason` hasta que nos confirmen que el bot lo acepta.**

## 4. Siguiente paso

Cuando esté en dev, avísennos y les enviamos los casos de prueba. En paralelo implementamos la parte del CRM:
- el contador de mensajes sin responder;
- los avisos urgentes y el aviso al administrador;
- la devolución automática del chat al perder o terminar una venta.

La primera prueba será en dev, sin cambios en producción.
