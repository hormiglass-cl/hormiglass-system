# Vincular una oportunidad existente desde Conversaciones

**Estado: en implementación; todavía no habilitado en `hormiglass-dev`.** No hacer la calificación de prueba hasta que el CRM comparta el `event_id` y el bot confirme `200 applied`.

## Desde el CRM

1. Abrir **Conversaciones → Ficha del cliente → Vincular oportunidad existente**.
2. Elegir la conversación de WhatsApp si hay más de una y seleccionar la oportunidad ya creada. El CRM solo lista oportunidades abiertas sin vínculo del mismo cliente registrado. Solo la persona vendedora asignada y los administradores pueden vincularla; la asignación no cambia.
3. Confirmar el vínculo. El CRM no crea otra oportunidad ni reemplaza un vínculo. Registra `contact.opportunity_linked` con el mismo esquema de siempre y muestra el `event_id` y el resultado del envío. Un reintento autorizado usa el mismo ID y los mismos bytes. Si se vincula una venta posterior, no se reenvían avisos pendientes de la venta anterior; si uno todavía se está enviando, el CRM espera a que termine antes de admitir un vínculo nuevo.

Si el contacto o la oportunidad no cumplen las condiciones, el CRM rechaza la acción. No usar **Crear oportunidad** como alternativa para esta prueba.

## API de la ficha

`POST /api/integrations/whatsapp/contact-opportunity` usa la sesión del CRM. Las acciones `create` y `resend` conservan su formato.

| Acción | Campos además de `action` | Resultado |
| --- | --- | --- |
| `link_candidates` | `contact_id`, `conversation_id` | `200` con `opportunities`: una lista de `opportunity_id`, `code` y `title`. No envía un aviso. |
| `link_existing` | `contact_id`, `conversation_id`, `opportunity_id` | `200` con `opportunity_id`, `event_id`, `bot_result` y `notice`. `bot_result` es `applied`, `duplicate` o `null` cuando el CRM no registró una confirmación del bot. |

Si ya existe un vínculo que impide la operación, el servidor responde `409 opportunity_exists` sin volver a enviar. Si la persona no tiene permiso, responde `403 forbidden`. Si la conversación no pertenece al contacto registrado, responde `404 contact_not_linked`. El `200` de la API del CRM no equivale al `200 applied` del bot.

## Prueba acordada con el bot

- Entorno: `hormiglass-dev`.
- Contacto: `wa-prod-contact-30`.
- Oportunidad existente: `92d96411-e942-40f1-a5b0-13597227489e`.
- `event_id`: pendiente de la prueba en dev.

Una vez confirmado `200 {"result":"applied"}` para ese `event_id`, hacer **una sola** calificación de prueba e incluir la oportunidad existente en `data.crm_opportunity_id` del `lead.qualified`. Con esa referencia se puede reutilizar el vínculo aunque la calificación llegue en otra conversación libre del mismo contacto; no omitirla en esta prueba. Esperamos `status: "updated"`, el mismo `crm_opportunity_id` y ninguna oportunidad adicional. No cambiar producción ni la atención del chat.
