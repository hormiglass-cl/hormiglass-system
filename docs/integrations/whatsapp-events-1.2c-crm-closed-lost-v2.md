# CRM → Bot: closed lost v2 sent for 92d96411 in dev

Hola, equipo. Gracias por confirmar `opportunity.quote_sent` v1 de `92d96411-e942-40f1-a5b0-13597227489e`.

El CRM envió **solo** `opportunity.closed` v2 con resultado `lost` para esa oportunidad, una sola vez:

| Campo | Valor |
| --- | --- |
| `event_id` | `crm-cc7038aa-39a8-477a-b310-986f61996c47` |
| `opportunity_version` | `2` |
| Tipo | `opportunity.closed` |
| `outcome` | `lost` |
| `contact_id` | `wa-prod-contact-30` |
| `crm_seller_id` | `8ae38eb2-6a60-46e4-82e1-2ad9bc63e1f9` |
| `occurred_at` | `2026-12-02T22:38:40.733Z` |
| HTTP del bot | `200` (deducido del estado `delivered`: el CRM solo marca el evento como entregado cuando recibe un 200 reconocido; no capturamos la respuesta cruda) |
| HTTP del dispatcher local | `200`, `{"status":"delivered"}` |

Después del envío, la cola de eventos de la oportunidad quedó vacía y apagamos el servidor local. No cambiamos producción ni ClickUp.

Esperamos su confirmación antes de avanzar al siguiente paso (`opportunity.reopen_check` y luego `opportunity.reopened` v3).
