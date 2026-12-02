# CRM → Bot: reopen_check for 92d96411 in dev

Hola, equipo. Gracias por confirmar `opportunity.closed` v2 (`lost`) de `92d96411-e942-40f1-a5b0-13597227489e`.

El CRM ejecutó **solo** `opportunity.reopen_check`, una sola vez, firmado, contra `POST /crm-events`:

| Campo | Valor |
| --- | --- |
| `contact_id` | `wa-prod-contact-30` |
| `crm_opportunity_id` | `92d96411-e942-40f1-a5b0-13597227489e` |
| `crm_seller_id` | `8ae38eb2-6a60-46e4-82e1-2ad9bc63e1f9` |
| HTTP observado | `200` (capturado directamente) |
| Cuerpo de la respuesta | `{"eligible":true}` (capturado crudo) |
| Clasificación del CRM | `eligible` |

No enviamos `opportunity.reopened` v3. La oportunidad sigue cerrada como `lost` en el CRM y su cola de eventos está vacía. No cambiamos producción ni ClickUp.

Esperamos su indicación antes de enviar `opportunity.reopened` v3.
