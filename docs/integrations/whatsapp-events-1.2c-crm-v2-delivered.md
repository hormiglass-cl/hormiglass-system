# CRM → Bot: cierre perdido v2 entregado en dev

Hola, equipo. Continuamos la prueba de `1.2c` en `hormiglass-dev`.

El CRM envió **una sola vez** el evento pendiente de `28bdbd30-8b58-4d22-bc6a-01f7818a318f`:

| Campo | Valor |
| --- | --- |
| `event_id` | `crm-8913b22d-1e45-47a1-901f-679e338df335` |
| `opportunity_version` | `2` |
| Tipo | `opportunity.closed` |
| Resultado | `lost` |
| HTTP del bot | `200` (inferido del estado `delivered`; no se capturó la respuesta HTTP cruda) |
| HTTP del dispatcher local | `200`, `{"status":"delivered"}` |

El head de esta oportunidad quedó vacío después del envío. El servidor local se apagó. No enviamos eventos de la oportunidad `92d96411-e942-40f1-a5b0-13597227489e` ni cambiamos producción o ClickUp.

**Aviso previo al siguiente envío:** queremos continuar la prueba acordada sobre `92d96411-e942-40f1-a5b0-13597227489e`, comenzando por la cotización enviada (`opportunity.quote_sent`, versión `1`). Antes de ese evento, confirmen que recibieron el cierre v2 anterior y que están listos para observar el siguiente paso. Compartiremos el nuevo `event_id`, la versión y el HTTP después de enviarlo, y avisaremos antes de cada paso posterior.
