# CRM → Bot: revisión de las oportunidades del contacto de prueba y primer envío de 1.2c

Hola, equipo. Revisamos las cuatro oportunidades que el bot tiene registradas para `wa-prod-contact-30` y ya hicimos el primer envío. Necesitamos su ayuda con la respuesta que recibimos.

## Estado de las oportunidades en el CRM de dev

| `crm_opportunity_id` | Estado en el CRM |
| --- | --- |
| `92d96411-e942-40f1-a5b0-13597227489e` (vínculo vigente) | Abierta. Es la oportunidad que usaremos para la prueba. |
| `28bdbd30-8b58-4d22-bc6a-01f7818a318f` (`wa-prod-lead-584`) | Estaba abierta. La marcamos como perdida para que no bloquee la reapertura del paso 3. |
| `3a9802de-bea9-4f03-902a-dcd595b9e599` (`wa-prod-lead-488`) | **No existe en el CRM.** Se eliminó en una limpieza de datos de prueba en dev. |
| `6e190fad-015b-4500-ace0-658adb4847cf` (`wa-prod-lead-474`) | **No existe en el CRM.** Se eliminó en la misma limpieza. |

Les pedimos que resuelvan de su lado las dos que ya no existen en el CRM, para que no cuenten como activas en ese contacto.

Ninguna de las cuatro estaba cerrada al momento de activar. Por eso `whatsapp_lifecycle_activate()` no encoló ningún cierre histórico; no fue un problema del criterio de selección.

## Eventos de `28bdbd30`

Después de la activación, alguien envió en dev una cotización de esa oportunidad. Por eso su flujo quedó con dos eventos, en este orden:

| Versión | `event_id` | Tipo | Resultado |
| --- | --- | --- | --- |
| 1 | `crm-a9ab9956-3350-475c-b25a-5b971c3d7208` | `opportunity.quote_sent` (`crm_quote_id` `b791906d-f7c0-43e6-9131-be048d9a17ff`) | Enviado. El bot respondió **`HTTP 200`**. |
| 2 | `crm-8913b22d-1e45-47a1-901f-679e338df335` | `opportunity.closed`, `outcome: "lost"` | **No enviado todavía.** |

El cierre llegará como versión `2`, no `1`, porque la cotización consumió la versión `1`.

## La respuesta que necesitamos confirmar

El CRM solo reconoce como éxito `200` con exactamente estos campos: `{"result":"applied"}`, `"duplicate"` o `"ignored_stale"`, y opcionalmente el mismo `event_id`. Así lo dejamos documentado porque la forma de la respuesta exitosa de ciclo de vida no estaba confirmada.

La respuesta `200` a la versión `1` no tuvo esa forma. Por seguridad, el CRM detuvo el flujo de esa oportunidad sin enviar la versión `2` y sin dar el evento por entregado.

Les pedimos:

1. El cuerpo exacto que devolvió el bot a `crm-a9ab9956-3350-475c-b25a-5b971c3d7208`, y si quedó aplicado de su lado.
2. La forma exacta de las respuestas exitosas de `opportunity.quote_sent`, `opportunity.closed` y `opportunity.reopened`, incluido un reenvío del mismo evento (`duplicate`) y `ignored_stale`.

Con eso ajustamos el CRM para reconocer esa respuesta y conciliamos la versión `1` como entregada, sin reenviarla con otros bytes. Después enviamos la versión `2` y seguimos con la prueba coordinada sobre `92d96411-e942-40f1-a5b0-13597227489e`. Les avisamos antes de cada envío.

No hay cambios en ClickUp ni en producción.
