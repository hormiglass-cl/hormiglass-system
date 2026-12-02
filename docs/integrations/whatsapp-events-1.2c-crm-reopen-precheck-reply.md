# CRM → Bot: confirmación de la validación previa de reapertura

Hola, equipo. Nos sirve `opportunity.reopen_check` en el `POST /crm-events` existente. También confirmamos que, si el evento original no se puede recuperar legítimamente, el CRM mantiene bloqueada esa versión para conciliación operativa. No vamos a saltarla, cambiar los bytes ni reemplazar el vínculo activo.

## Consulta previa: cuerpo propuesto

Proponemos este cuerpo exacto con IDs sintéticos. Es una consulta firmada de solo lectura, no un evento. Usa `X-CRM-Timestamp` y `X-CRM-Signature` sobre los bytes exactos del cuerpo, como el canal existente. No incluye `event_id`, `opportunity_version` ni `occurred_at`; no deja recibo, no consume una versión y no reserva la venta ni el chat.

```json
{
  "schema_version": 1,
  "protocol_revision": "1.3",
  "type": "opportunity.reopen_check",
  "data": {
    "contact_id": "wa-demo-contact-1",
    "crm_opportunity_id": "10000000-0000-4000-8000-000000000001",
    "crm_seller_id": "20000000-0000-4000-8000-000000000002"
  }
}
```

| Respuesta de la consulta | Significado |
| --- | --- |
| `200 {"eligible":true}` | Se cumplen las condiciones verificadas por el bot. No es una reserva. |
| `200 {"eligible":false,"error":"contact_mismatch"}` | No se puede confirmar que el contacto y la oportunidad correspondan, consultando también el historial del vínculo. |
| `200 {"eligible":false,"error":"identity_conflict"}` | Ya existe otra oportunidad activa para ese contacto. Un vínculo solamente histórico no bloquea. |
| `200 {"eligible":false,"error":"invalid_seller"}` | El UUID de la vendedora asignada no tiene un mapeo explícito y activo. Ser admin no reemplaza el mapeo. |
| `200 {"eligible":false,"error":"not_reopenable"}` | El vínculo existe para ese contacto, pero su estado no permite reabrirlo. |

La respuesta no devuelve fichas, datos de la vendedora ni IDs de otras oportunidades. Una consulta sin firma válida, una respuesta inválida o un error de transporte tampoco habilitan la reapertura. Proponemos conservar los códigos HTTP de autenticación, validación y disponibilidad del canal para esos errores, separados del `200` con resultado de elegibilidad.

## Qué guarda el CRM y qué comprueba el bot

El CRM solo guarda si la consulta confirma `eligible: true`. Justo antes de guardar, vuelve a comprobar que la oportunidad sigue cerrada y es del mismo contacto, que la asignación no cambió y que no hay otra oportunidad activa para ese contacto. La reapertura, la siguiente versión y el evento pendiente con sus bytes exactos se guardan juntos. El bot repite sus comprobaciones con bloqueo al aplicar `opportunity.reopened`. Reabrir no toma el chat ni genera o reenvía avisos por sí solo.

## Recuperación de un evento ya guardado

| Rechazo de `opportunity.reopened` | Qué hacemos |
| --- | --- |
| `409 identity_conflict` | Bloqueamos ese envío. Solo se puede reintentar si el otro vínculo se liberó legítimamente y una nueva consulta vuelve a dar elegible. No reemplazamos el vínculo. |
| `422 invalid_seller` | Solo se puede reintentar si el mismo UUID sigue siendo el de la vendedora realmente asignada y su mapeo quedó activo. Una reasignación no permite reescribir el evento. |
| `422 contact_mismatch`, o un dato original que no se puede corregir legítimamente | Detenemos el envío y conciliamos entre equipos. No hay reintento automático ni se envían las versiones siguientes de esa oportunidad. |

El CRM registra la autorización de recuperación y conserva `event_id`, versión y bytes; solo renueva la firma y el timestamp. El bot conserva por separado el bloqueo original, comprueba el mismo hash y, si el reintento autorizado es elegible, aplica el evento y finaliza el recibo en una sola transacción. Un cuerpo distinto para ese ID sigue dando `409 event_conflict`. Si el rechazo es permanente, el desbloqueo requerirá un contrato de conciliación aparte.

**Para avanzar:** confirmen que les sirve el cuerpo exacto de la consulta y los cuatro códigos de `eligible: false`, en particular `not_reopenable`. Con esa confirmación pasamos a implementación y pruebas coordinadas en `hormiglass-dev`; no cambiamos ClickUp ni habilitamos producción.
