# CRM → Bot: confirmación de los cuatro puntos previos a activar 1.2c en hormiglass-dev

Hola, equipo. Confirmamos los cuatro puntos propuestos y ya dejamos alineado el lado del CRM para conectar y probar el flujo únicamente en `hormiglass-dev`, sin cambios en ClickUp ni activación en producción.

## 1. Reintento por concurrencia momentánea (`503 lifecycle_busy`)

Confirmado. El CRM reconoce `503 {"error":"lifecycle_busy","event_id":"..."}` en los tres eventos de ciclo de vida (correlacionando `event_id` cuando venga presente, y también `503 {"error":"lifecycle_busy"}` sin `event_id` en `opportunity.reopen_check`) como indisponibilidad transitoria sin recibo ni avance de versión. El evento permanece pendiente y se reintenta con exactamente el mismo `event_id`, la misma versión y los mismos bytes, renovando únicamente `X-CRM-Timestamp` y `X-CRM-Signature`.

## 2. `422 not_reopenable` en `opportunity.reopened`

Confirmado. Si al despachar `opportunity.reopened` el bot responde `422 {"error":"not_reopenable"}` (con o sin `event_id` coincidente), el CRM lo registra como bloqueo permanente para conciliación operativa con `error_code = "not_reopenable"`, igual que `422 contact_mismatch`: no se salta la versión, no se reescriben los bytes y las versiones posteriores de esa oportunidad esperan hasta conciliar.

## 3. Reconocimiento de un reintento autorizado

Confirmado. No se agrega ningún campo nuevo al cuerpo del evento: la auditoría de autorización vive únicamente en la base del CRM. Una vez corregida legítimamente la causa y superado un nuevo `opportunity.reopen_check` afirmativo, el CRM reenvía exactamente el mismo `event_id` y los mismos bytes firmados. Si al aplicar bajo bloqueo sigue sin ser elegible, aceptamos que el bot repita el motivo y mantenga el bloqueo.

## 4. Oportunidades cerradas antes de 1.2c

Confirmado. En el mismo procedimiento transaccional que habilita `1.2c` en la base del CRM (`whatsapp_lifecycle_activate()`), el CRM encola un único `opportunity.closed` con `opportunity_version: 1` por cada oportunidad ya cerrada en el CRM que tenga vínculo `1.3` confirmado con el bot (`lead.qualified` recibido o `contact.opportunity_linked` aplicado):

- `outcome: "lost"` cuando la oportunidad está marcada como perdida (`perdida_at IS NOT NULL`).
- `outcome: "won"` cuando la venta ya ingresó a etapa cerrada ganada (`entregada` o posteriores: `prod_finalizado`, `rev_entregado`, `rev_postventa`).

No se incluyen las oportunidades cerradas cuyo aviso `contact.opportunity_linked` terminó rechazado o abandonado, porque ese vínculo nunca quedó confirmado del lado del bot. Si al momento de activar hay un aviso de vínculo todavía pendiente sobre una oportunidad cerrada, la activación se detiene sin encolar nada hasta que ese aviso se resuelva. El procedimiento es idempotente: ejecutarlo de nuevo no genera un segundo `opportunity.closed`.

Drenaremos esa cola inicial de `opportunity.closed` (`version: 1`) contra el endpoint dev del bot **antes** de habilitar reaperturas y transiciones nuevas desde la interfaz de Ventas, de modo que ninguna oportunidad histórica cerrada bloquee otra reapertura con `identity_conflict`.

## Nota complementaria (sentido bot → CRM)

En el receptor entrante del CRM (`POST /api/integrations/whatsapp/events`), si tras el cierre de una oportunidad llegara una corrección tardía o derivación comercial apuntando a ese `crm_opportunity_id` cerrado, el CRM responderá de forma determinista `409 {"error":"opportunity_closed"}` (no reintentable) en lugar de `503`.

---

**Estado del lado del CRM:** los cuatro puntos ya están implementados, con pruebas automáticas y revisión independiente. Todavía no aplicamos nada en `hormiglass-dev` ni enviamos eventos.

**Siguiente paso:** avísennos cuando tengan habilitado `1.2c` en el endpoint dev del bot (confirmando que seguimos usando la misma URL `POST /crm-events` de `hormiglass-dev`). Con esa confirmación aplicamos las migraciones de `1.2c` en `hormiglass-dev`, drenamos los cierres históricos iniciales si existiera alguno y ejecutamos juntos la prueba coordinada.
