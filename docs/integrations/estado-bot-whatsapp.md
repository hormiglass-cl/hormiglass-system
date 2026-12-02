# Bot de WhatsApp y Hormiglass: qué está listo y qué falta

**Ya probamos en el ambiente de pruebas que el bot puede pasar una solicitud a Ventas y que una persona puede atenderla desde Hormiglass sin perder el historial.** También probamos con el bot que se entera cuando se envía una cotización, se gana o se pierde una venta y se vuelve a abrir. Nada de la integración está en producción todavía.

## Qué integramos

| Funcionalidad | Qué se puede hacer hoy |
| --- | --- |
| **Recibir solicitudes del bot** | Cuando el bot califica una consulta, el CRM crea o reutiliza al cliente y registra una oportunidad asignada. La Ficha WhatsApp muestra qué necesita el cliente, los productos, la ubicación, la modalidad y la prioridad. Si una corrección del bot choca con un cambio manual, el equipo puede aceptarla o descartarla. Se probó con el bot el ingreso de solicitudes y que un reenvío no genere duplicados. |
| **Derivar a Ventas o Postventa** | El bot puede enviar una consulta comercial a la persona que atiende la oportunidad o indicar a quién derivarla si todavía no hay una. Un reclamo con venta asociada puede generar un caso de Postventa. Si no hay una venta asociada, el reclamo queda pendiente de vincular. Se probó la derivación con y sin oportunidad. |
| **Leer y responder WhatsApp desde Hormiglass** | La bandeja **Conversaciones** permite buscar, filtrar y ver un historial por contacto. También se puede abrir el chat desde una oportunidad vinculada. Una persona autorizada puede tomar el chat, responder con texto y devolverle la atención al bot. Se probó con WhatsApp real en el ambiente de pruebas, incluido que dos vendedores no puedan tomar el mismo chat a la vez. |
| **Atender, resolver y retomar un caso** | El equipo puede marcar una derivación como atendida o resuelta. Si el cliente vuelve a pedir ayuda después del cierre, se puede abrir un nuevo caso de atención sin perder el historial anterior. Se probó el cierre desde el CRM y que el sistema no actúe sobre un caso desactualizado. Resolver un chat **no** cierra la venta. |
| **Crear o vincular una oportunidad desde el chat** | Desde la ficha del contacto se puede crear una oportunidad o vincular una oportunidad abierta del mismo cliente. Vincularla no cambia el vendedor ni crea otra venta. Se probó que, al volver a calificar al cliente, el bot reutiliza la oportunidad vinculada. El botón **Crear oportunidad** está implementado, pero no se encontró una prueba completa con el bot para ese recorrido. |
| **Avisar al bot los cambios de la venta** | Cuando se envía una cotización, se gana o se pierde una venta, el CRM le avisa al bot en orden y sin saltarse pasos. Antes de reabrir una venta perdida, el CRM le pregunta al bot si se puede y vuelve a revisar al guardar. Se probó con el bot el recorrido completo en el ambiente de pruebas: cotización enviada, venta perdida, reapertura, nueva cotización y venta ganada. Ambos sistemas terminaron con el mismo estado. |
| **Acceder a cotizaciones y consultar cuáles siguen abiertas** | El botón **Cotizar** abre la sección de cotizaciones de la oportunidad. Por separado, el bot puede consultar si un cliente registrado tiene cotizaciones en borrador o enviadas, sin recibir precios ni PDF. Se verificó la consulta y el formato de nombres visibles con datos de prueba; falta validar lo que ve el cliente en WhatsApp. |

## Qué falta

1. **Completar las pruebas de cotizaciones.** Crear una desde la pantalla de Ventas y comprobar cómo la muestra el bot al cliente. Las etiquetas para clientes se probaron en el CRM, pero no hay constancia de que el bot ya las use con clientes. La consulta actual no envía la cotización ni su PDF.
2. **Pasar los atajos de demo a acciones reales.** El borrador rápido de cotización no guarda una cotización oficial; **Enviar ficha técnica** no envía un documento real; **Agendar visita** solo prepara un texto y no crea una cita. El envío real comprobado es de texto.
3. **Cerrar los pendientes de historial y Postventa.** Hay soporte para importar solicitudes anteriores, dejando las cerradas solo en el historial, pero no hay constancia de una carga general. Tampoco se encontró una pantalla específica para vincular manualmente un reclamo que quedó sin venta asociada.
4. **Preparar el paso a producción.** Hoy producción no tiene ninguna parte de la integración con WhatsApp, así que habría que llevarla completa. Confirmar configuración, permisos y pruebas con el equipo antes de habilitarlo en producción. Si el objetivo es reemplazar ClickUp, todavía hay que verificar que el CRM cubra el seguimiento, los plazos de atención y los avisos que usa el equipo.

**Siguiente paso recomendado:** cotizar desde la pantalla de Ventas en el ambiente de pruebas y verificar con el equipo del bot qué ve el cliente en WhatsApp.

### Fuentes

- [Contrato de integración y flujos](whatsapp-events.md)
- [Registro de pruebas con el bot en el ambiente de desarrollo](whatsapp-events-1.3-dev-live.md)
- [Prueba de vinculación a una oportunidad existente](../../odd/tasks/whatsapp-link-existing-opportunity.md)
- [Registro de pruebas de cotizaciones abiertas](../../odd/tasks/whatsapp-open-quotes.md)
- [Confirmación sobre las etiquetas visibles al cliente](whatsapp-open-quotes-customer-labels-bot-response.md)
- [Registro de la preparación del cierre y la reapertura de ventas](../../odd/tasks/whatsapp-lifecycle-1-2c.md)
