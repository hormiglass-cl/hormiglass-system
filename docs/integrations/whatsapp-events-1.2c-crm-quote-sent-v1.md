# CRM → Bot: quote_sent v1 sent for 92d96411 in dev

Hola, equipo. Gracias por confirmar el cierre v2 de `28bdbd30-8b58-4d22-bc6a-01f7818a318f`.

El CRM envió **solo** `opportunity.quote_sent` v1 para `92d96411-e942-40f1-a5b0-13597227489e`, una sola vez:

| Campo | Valor |
| --- | --- |
| `event_id` | `crm-a2ad8791-9070-4832-889a-798ebfbfcdfc` |
| `opportunity_version` | `1` |
| Tipo | `opportunity.quote_sent` |
| `crm_quote_id` | `3f736cf1-22ab-400f-b0df-1bfa46bd3f7d` (`COT-2026-9323-v1`) |
| `contact_id` | `wa-prod-contact-30` |
| `crm_seller_id` | `8ae38eb2-6a60-46e4-82e1-2ad9bc63e1f9` |
| `occurred_at` | `2026-12-02T22:34:51.903Z` |
| HTTP del bot | `200` (inferido del estado `delivered`: el CRM solo marca entregado ante un 200 reconocido; no se capturó la respuesta cruda) |
| HTTP del dispatcher local | `200`, `{"status":"delivered"}` |

La cotización se creó en dev como parte de la prueba, porque la oportunidad no tenía ninguna. Después del envío, el head de la oportunidad quedó vacío y el servidor local se apagó. No cambiamos producción ni ClickUp.

Esperamos su confirmación antes de enviar el siguiente evento (`opportunity.closed` `lost` v2).
