# CRM → Bot: respuesta sobre los eventos de ciclo de vida 1.2c

Gracias. La reutilización de una oportunidad creada en el CRM ya se verificó en `hormiglass-dev`, sin duplicados. Para los tres eventos de ciclo de vida, esto es lo que confirmamos y lo que proponemos cerrar antes de implementar. **Los webhooks de este documento todavía no se emiten.** La primera prueba será en dev, sin cambios en ClickUp ni activación en producción.

## 1. Disparadores e identificadores

| Evento | Cuándo corresponde emitirlo |
| --- | --- |
| `opportunity.quote_sent` | Cuando una cotización cambia a `enviada` y queda como la **cotización vigente** de la oportunidad tras el cambio. `crm_quote_id` es el UUID persistente `cotizaciones.id`, no el folio ni el número de versión. Un UUID nuevo inicia o reinicia el seguimiento desde `occurred_at`. Repetir el mismo `crm_quote_id` con otro `event_id` no lo reinicia (`ignored_stale`). Consultar cotizaciones por WhatsApp no emite este evento. |
| `opportunity.closed` | `outcome: "won"` al pasar a **Venta Aprobada** (`entregada` en el CRM); no al despachar. `outcome: "lost"` solo al confirmar **Marcar como perdida**. Rechazar un presupuesto no cierra la oportunidad. |
| `opportunity.reopened` | Cuando se reabre una oportunidad marcada como perdida. Se conserva `crm_opportunity_id`; no se crea otra oportunidad. No aplica a una venta ganada. |

En los tres eventos, `crm_opportunity_id` es el UUID `oportunidades.id`, no el código visible ni el ID del lead del bot.

## 2. Formato en 1.3 — propuesta para confirmar

Para la dirección **CRM → bot**, proponemos mantener el sobre de `contact.opportunity_linked`: `protocol_revision: "1.3"` y **`data.contact_id`**. El `contact_id` en la raíz pertenece al contrato **bot → CRM**. No proponemos una variante 1.2 automática para oportunidades sin un contacto 1.3.

`crm_seller_id` representa a la persona asignada a la oportunidad al momento de la transición, no a quien ejecutó la acción ni a quien tiene el chat. Proponemos un UUID válido obligatorio en `reopened`; en `quote_sent` y `closed` la clave se incluye y puede ser `null` si la oportunidad no tiene asignación. Un `null` no implica un cambio de atención.

Cada bloque es el cuerpo de una solicitud independiente. Los IDs son sintéticos.

**`opportunity.quote_sent`**

```json
{
  "schema_version": 1,
  "protocol_revision": "1.3",
  "event_id": "crm-demo-quote-1",
  "type": "opportunity.quote_sent",
  "occurred_at": "2026-12-01T14:00:00Z",
  "data": {
    "contact_id": "wa-demo-contact-1",
    "crm_opportunity_id": "10000000-0000-4000-8000-000000000001",
    "crm_seller_id": "20000000-0000-4000-8000-000000000001",
    "crm_quote_id": "30000000-0000-4000-8000-000000000001",
    "opportunity_version": 1
  }
}
```

**`opportunity.closed`** — el ejemplo usa `lost`; el otro valor admitido es `won`.

```json
{
  "schema_version": 1,
  "protocol_revision": "1.3",
  "event_id": "crm-demo-closed-2",
  "type": "opportunity.closed",
  "occurred_at": "2026-12-02T15:00:00Z",
  "data": {
    "contact_id": "wa-demo-contact-1",
    "crm_opportunity_id": "10000000-0000-4000-8000-000000000001",
    "crm_seller_id": "20000000-0000-4000-8000-000000000001",
    "outcome": "lost",
    "opportunity_version": 2
  }
}
```

**`opportunity.reopened`** — el ejemplo refleja una reasignación desde el cierre.

```json
{
  "schema_version": 1,
  "protocol_revision": "1.3",
  "event_id": "crm-demo-reopened-3",
  "type": "opportunity.reopened",
  "occurred_at": "2026-12-03T16:00:00Z",
  "data": {
    "contact_id": "wa-demo-contact-1",
    "crm_opportunity_id": "10000000-0000-4000-8000-000000000001",
    "crm_seller_id": "20000000-0000-4000-8000-000000000002",
    "opportunity_version": 3
  }
}
```

## 3. Orden y reintentos — propuesta para confirmar

Usar `opportunity_version`, una secuencia monotónica por oportunidad compartida por los tres tipos. El CRM guarda la versión con la transición y el registro de envío. `occurred_at` es la hora del hecho y se usa para el seguimiento de cotización; no decide el orden ni los empates.

| Caso | Comportamiento propuesto |
| --- | --- |
| Dos eventos con el mismo `occurred_at` | Se ordenan por `opportunity_version`. |
| Llega una versión anterior | No deshace el estado actual. |
| La misma versión llega con otro `event_id` | Conflicto: no aplicar el segundo evento. |
| Llega una versión con un salto | No aplicarla hasta recuperar la versión faltante. |
| Se reintenta un envío | Mismos `event_id`, versión y bytes; solo se renuevan el timestamp y la firma del transporte. |

## 4. Atención del chat — propuesta para confirmar

- `quote_sent` no toma ni transfiere el chat. Si ya lo atiende otra vendedora, conserva la atención.
- `closed` libera solo la atención atribuible a esa oportunidad. No libera un chat que ya está siendo usado para otra venta.
- `reopened` restaura el seguimiento con quien esté asignado **al momento de reabrir**, aunque haya cambiado desde el cierre. No toma el chat automáticamente. El bot sigue siendo la autoridad sobre quién atiende.

## 5. Vínculo de Conversaciones — propuesta para confirmar

**Un solo `opportunity.closed`**, también cuando la oportunidad se creó en el CRM y se vinculó desde Conversaciones sin un lead del bot ni una derivación abierta. El cierre conserva el vínculo histórico, pero deja de usar esa oportunidad para solicitudes nuevas o correcciones posteriores. Una solicitud nueva corresponde a un nuevo lead. No emitir un segundo `contact.opportunity_closed`.

Al reabrir, se restaura el mismo UUID solo si no hay otra oportunidad abierta para ese contacto. Si ya hay otra, el CRM debería bloquear la reapertura **antes de guardarla**, sin reemplazar el vínculo ni depender de un rechazo posterior del bot.

**Para avanzar:** confirmen el sobre 1.3 y los campos obligatorios, el comportamiento ante saltos o conflictos de versión y las reglas de atención, cierre y reapertura. Una vez acordados, implementamos y probamos primero en dev.
