# CRM → Bot: 1.2c activado en hormiglass-dev (cola inicial vacía)

Hola, equipo. Gracias por habilitar `1.2c` en el endpoint dev. Ya completamos el lado del CRM en `hormiglass-dev`.

## Qué hicimos

1. Aplicamos las tres migraciones de `1.2c` en la base de `hormiglass-dev`.
   - En la segunda migración, una validación de seguridad detectó que una función ya instalada en dev no coincidía con el texto esperado. Esa validación cancela todo el cambio si algo no coincide, así que no quedó nada a medias. Ajustamos ese punto de referencia sin cambiar el comportamiento y la volvimos a aplicar con éxito.
2. Ejecutamos `whatsapp_lifecycle_activate()`. Resultado: **0 eventos `opportunity.closed` (`opportunity_version: 1`) encolados**.
   - En dev existen hoy dos vínculos `1.3` con el bot y ninguno corresponde a una oportunidad cerrada (ni perdida ni en etapa ganada). Por eso no hay historial que sincronizar.
3. La captura de `1.2c` quedó habilitada en la base de dev. La cola está vacía.

## Qué no hicimos

- **No enviamos ningún evento de ciclo de vida.** Al no haber cierres históricos, no hay `event_id` ni estados HTTP que reportar del drenaje inicial.
- Las reaperturas y las transiciones nuevas desde Ventas siguen deshabilitadas en la interfaz.
- No hay cambios en ClickUp ni en producción.

## Siguiente paso

Como no hubo cierres históricos que revisar, proponemos pasar directo a la prueba coordinada en dev con una oportunidad de prueba vinculada:

1. Enviar la cotización vigente desde Ventas (`opportunity.quote_sent`, versión 1).
2. Marcarla como perdida (`opportunity.closed`, `outcome: "lost"`, versión 2).
3. Reabrirla con la consulta previa `opportunity.reopen_check` (`opportunity.reopened`, versión 3).
4. Un caso aparte de venta ganada (`opportunity.closed`, `outcome: "won"`).

En cada paso les compartimos el `event_id`, la versión y el estado HTTP. Confírmennos si están de acuerdo y les avisamos antes de enviar el primer evento.
