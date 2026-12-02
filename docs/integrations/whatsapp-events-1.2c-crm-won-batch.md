# CRM → Bot: quote_sent v4 and closed won v5 for 92d96411 in dev

Hola, equipo. Ejecutamos la tanda acordada sobre `92d96411-e942-40f1-a5b0-13597227489e` en `hormiglass-dev`. Capturamos directamente el HTTP y el cuerpo crudo de cada respuesta del bot.

| Paso | `event_id` | Versión | Tipo | HTTP | Cuerpo de la respuesta |
| --- | --- | --- | --- | --- | --- |
| 1 | `crm-7ec116a4-6857-4720-9aa1-e03b258bad21` | `4` | `opportunity.quote_sent` (`crm_quote_id` `fb56c241-e28b-4421-8ccb-06efc7e81683`, `COT-2026-9323-v2`) | `200` | `{"result":"applied","event_id":"crm-7ec116a4-6857-4720-9aa1-e03b258bad21","opportunity_version":4}` |
| 2 | `crm-0ac445b0-45e8-4cd1-81d0-379a5660eda4` | `5` | `opportunity.closed`, `outcome: won` | `200` | `{"result":"applied","event_id":"crm-0ac445b0-45e8-4cd1-81d0-379a5660eda4","opportunity_version":5}` |

Enviamos la v5 solo después de recibir `applied` en la v4. Al terminar, el CRM registra la oportunidad en la versión `5` con resultado `won`, y no quedan eventos en cola. No cambiamos producción ni ClickUp.
