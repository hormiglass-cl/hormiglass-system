# Oportunidad: tres estructuras, una identidad

Maquetas independientes; no son capturas autenticadas ni cambios de la aplicación. Las alternativas anteriores no se editaron. El caso común es ficticio: Camila Rojas, OP-WA-2048, cierre de 80 m × 2 m, sólo material, retiro en fábrica, Paula Pérez como vendedora. No hay cotización, OC o guía emitida.

## Qué comparar

- **Mesa comercial:** dos panes equivalentes, edición comercial a la izquierda y WhatsApp a la derecha. Las secciones documentales sustituyen el contenido comercial; las notas internas permanecen en una región distinta. Guardar es sólo local. Los cambios guardados sobreviven al cambio de sección, no a recargar.
- **Conversación primero:** historial ancho, inspector compacto a la derecha. El botón superior abre la actividad interna y enfoca su formulario separado. Los documentos se inspeccionan con desplegables, no con otro rail.
- **Avance y siguiente acción:** navegación Lead → Cotización → Orden de compra → Despacho, tarea central, responsable y documento requerido. Inspeccionar no cambia el estado real ni simula una etapa completada. OC y logística muestran responsable por asignar, no una asignación inventada.

En las tres: el borrador externo sólo produce una previsualización marcada «Simulación · no enviado»; no añade mensajes al historial. Las notas sólo se añaden a actividad interna. La maqueta advierte que no concede sesión ni permisos de chat.

## Evidencia observada

`CAPTURE=1 node design/opportunity-workflows/verify.mjs` pasó las nueve combinaciones (3 artboards × 1280×720, 1024×768 y 390×844) en Chromium headless instalado, sin servidor ni backend.

Se verificó: cero desbordamiento horizontal de página; cero solicitudes HTTP(S); cero errores JavaScript; adición local de nota y limpieza del campo; previsualización sin alterar los tres mensajes; foco de teclado con outline de 2px; guardado y navegación comercial; abrir/cerrar actividad; inspección de OC/Despacho y ensayo de oferta sin cambiar «Nueva oportunidad».

Se inspeccionaron visualmente seis capturas full-page desde arriba, a anchos 1280 y 1024. Tras la primera inspección se corrigieron dos problemas: navegación comercial cortada (ahora envuelve) y acceso a actividad interna demasiado bajo (ahora arriba del historial). La segunda inspección confirmó ambas correcciones. Las seis capturas retenidas suman aproximadamente 865 KiB. Son renders locales de estas maquetas, no imágenes generadas ni recursos cargados por los HTML.

El runner se creó antes que el manifest y falló con ENOENT: evidencia RED de montaje, no una prueba de regresión de negocio. Un primer intento posterior detectó un error del test: foco programático no activa siempre `:focus-visible`. Se corrigió para usar Tab/Shift+Tab y el foco pasó. No se reclama RED de reglas de negocio de la aplicación, porque no se cambiaron.

## Tokens y límites

Comprobación de fuente: `design/system.md` y tokens correspondientes en `app/globals.css`. Colores usados: #f6f5f2, #ffffff (abreviado #fff), #eeede8, #e3e1db, #363636, #5c5a55, #f7931f, #eb8a1e, #a14a06, #fff3e6, #f8cfa0, #2c5a94, #eaf1fa, #bfd3ec; sombra card rgb(54 54 54 / 5%). Todos pertenecen al sistema. Fuente única: system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif. Radios 6/8/10px. Sin motion, recursos externos ni dependencias nuevas.

El sidebar conserva jerarquía y selección CRM, pero usa superficie clara del sistema; no replica el sidebar oscuro de la captura anterior, cuyos colores nocturnos no figuran en el catálogo acotado de `design/system.md`. Ancho 232px a 1280, 200px a 1024; permanece expandido. Bajo 800px los panes se apilan; bajo 540px la navegación global de referencia se resume en la marca y aviso, sin inventar navegación móvil funcional.

Hay scroll vertical de página: la actividad secundaria o pie del compositor pueden quedar bajo el primer viewport de 720px. Los historiales tienen scroll propio. No se promete que todo quepa sin scroll. Los enlaces globales son texto de referencia, no controles falsamente funcionales. No se probaron lectores de pantalla, backend, permisos reales, persistencia, otros motores ni todos los estados de formulario. El tamaño de teléfono pasó controles y overflow; no se retuvo ni inspeccionó captura telefónica. No se ejecutó suite de la app, launcher Impeccable, hooks ni revisión independiente.

El padre abre Canvas con el slug `opportunity-workflows`; no se seleccionó ni implementó una alternativa.
