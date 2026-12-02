# CRM → Bot: confirmación del contrato 1.2c

Hola, equipo. Gracias por las precisiones. Confirmamos los tres eventos de ciclo de vida con `protocol_revision: "1.3"` y `data.contact_id`, según los ejemplos compartidos. No habrá variante automática 1.2 ni `contact_id` en la raíz. Usaremos un solo `opportunity.closed`, también cuando la oportunidad se vinculó desde el CRM sin lead ni derivación del bot. No emitiremos `contact.opportunity_closed`.

## Orden y reintentos

Confirmamos **`503 opportunity_version_gap` con `expected_opportunity_version`**. Si falta una versión, el bot no aplica el evento ni guarda un resultado definitivo para ese `event_id`. El CRM recupera primero la versión faltante y luego reintenta el evento pendiente con el mismo `event_id` y los mismos bytes, renovando solo la firma y el timestamp del transporte.

La secuencia empieza en `1` por oportunidad, aunque la oportunidad ya exista. Solo avanzan la secuencia estos tres eventos y no se reinicia al cerrar ni al reabrir. El CRM guarda la transición, la versión y el envío pendiente en la misma transacción.

- Si la siguiente versión válida repite un `crm_quote_id`, `200 ignored_stale` consume esa versión **sin reiniciar el seguimiento**.
- Una versión anterior que no fue aplicada se ignora. Reutilizar una versión ya consumida con otro `event_id` devuelve `409 opportunity_version_conflict`.
- El mismo `event_id` con los mismos bytes conserva la idempotencia existente.

## Seguimiento y avisos

Confirmamos que **`reopened` no reenvía avisos anteriores ni genera uno nuevo por sí solo**. Restaura el seguimiento comercial en la misma oportunidad, con la vendedora asignada al momento de reabrir, sin tomar el chat. Una nueva cotización vigente marcada como enviada fija un nuevo inicio de seguimiento.

`quote_sent` no toma, transfiere ni extiende el chat. Para que haya un aviso sigue haciendo falta una atención vigente atribuible a esa oportunidad y en modo de seguimiento, y un mensaje posterior del cliente sin respuesta durante 30 minutos. Si el chat pertenece a otra venta o vendedora, el evento no habilita el aviso. Una cotización nueva o un cierre invalida los avisos y ofertas anteriores que aún no se hayan enviado, sin intentar retirar mensajes ya aceptados por WhatsApp.

`closed` conserva el vínculo histórico y desactiva su uso para atención, correcciones y solicitudes futuras. Solo libera la atención atribuible a esa oportunidad. La vendedora nula o no mapeada no impide cerrar si coinciden el contacto y la oportunidad; en `quote_sent`, tampoco cambia quién atiende.

## Reapertura y último punto por acordar

El CRM bloquea la reapertura **antes de guardarla** si hay otra oportunidad activa para ese contacto. Un vínculo meramente histórico no bloquea la reapertura. Si hubiera un conflicto pese al chequeo, el bot responde `409 identity_conflict`, sin reemplazar el vínculo ni la atención. Aceptamos también `422 invalid_seller` en `reopened` si la vendedora asignada no está activa y mapeada en el bot.

**¿Cómo puede el CRM comprobar antes de guardar que la vendedora está activa y mapeada en el bot?** Acordemos también cómo recuperar un `409 identity_conflict` o `422 invalid_seller` si el chequeo previo no alcanza o los datos cambian entre el guardado y la recepción. No vamos a saltarnos esa versión ni a modificar los bytes de un evento ya registrado.

Con eso cerrado, implementamos y probamos primero en `hormiglass-dev`, sin cambiar ClickUp ni activar producción.
