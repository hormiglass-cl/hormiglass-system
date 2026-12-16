# Oportunidad: ajustes de dimensiones, sin rediseño

Tres artboards para Canvas: `design.json`. Cada HTML es autocontenido, sin dependencias, fuentes remotas, imágenes externas ni conexión con el CRM. El botón superior compara en el mismo sitio con **la misma réplica de la base compacta actual**, no con las propuestas antiguas.

## Criterio Impeccable

Modo **Operate**, refinamiento del producto existente. Se leyeron `.pi/skills/impeccable/SKILL.md`, `reference/layout.md` y `reference/craft-floor.md`. Se usó el contexto directo autorizado por el padre: no se ejecutaron launcher, detector ni descargas.

La ruta de trabajo sigue siendo navegación principal → secciones de oportunidad → resumen → actividad/chat → comentario interno. No se cambia la topología, el orden, el contenido o el tamaño del texto entre variantes. El sidebar expandido conserva exactamente su DOM, ancho y estilos en todas las comparaciones. La identidad del contacto y el estado siguen separados del historial; el compositor permanece al pie del panel derecho, fuera del chat.

- **Más ancho para el resumen:** reduce sólo el rail interno y los márgenes del resumen. No toma ancho del chat. Es la alternativa más conservadora para quien necesita leer la ficha.
- **Más altura para el chat:** reduce sólo el aire vertical; no altera anchos. Aumenta el historial visible manteniendo dos líneas de comentario y tamaños de controles. La cabecera del contacto queda más ajustada.
- **Equilibrada:** combina el ajuste horizontal con un recorte vertical moderado. Mantiene el relleno del estado y del comentario. Punto de partida recomendado si ambas zonas importan.

### Diagnóstico y comprobación visual

La jerarquía se conserva: título de oportunidad, ficha, campos; identidad, estado, mensajes. No se agrega un sistema de tarjetas ni decoración nueva al contenido. El rail y los bordes existentes separan regiones, y la reducción de espacios no requiere esconder secciones. Se revisaron capturas finales de las tres propuestas a 1280×720 y de la equilibrada a 1366×768; también la base a 1280×720 antes del ajuste subpíxel del divisor.

Los títulos largos siguen disponibles en `title` y usan elipsis, los datos largos de la ficha envuelven y el resumen/historial tienen scroll propio. Los controles nativos conservan sus nombres accesibles. El comparador funciona con teclado y las pestañas admiten flechas, Inicio/Fin. Hay foco visible de 2px, selección y caret de la paleta. No hay animación, zoom ni transformaciones. Las acciones fuera de esta maqueta están deshabilitadas; no simulan cambios del CRM.

## Base: evidencia de código y límites

Fuentes leídas: `design/system.md`, `app/ventas/OpportunityDensity.module.css`, secciones acotadas de `app/ventas/page.tsx`, `components/AppShell.tsx`, `components/Sidebar.tsx`, `components/whatsapp/OpportunityActivity.tsx`, `OpportunityChatPanel.tsx`, `ChatOwnershipControl.tsx`, `WhatsAppHistory.tsx` y tokens de `app/globals.css`. La propuesta antigua `design/opportunity-dimensions/01-spacing.html` sirve sólo como referencia estructural, **no como base dimensional**.

| Elemento | Base representada | Evidencia |
| --- | --- | --- |
| Sidebar principal expandido | 272px | `Sidebar.tsx`, `w-[272px]` |
| Padding exterior horizontal | 32px | `AppShell.tsx`, `lg:px-8` |
| Columna izquierda | 64% antes del divisor de 4px | valor inicial `modalLeftColRatio = 64` y resizer `w-1` en `page.tsx` |
| Rail interno expandido | 208px, padding 8px | media query compacta de `OpportunityDensity.module.css` |
| Padding lateral del resumen | 14px | misma media query |
| Padding de toolbar | 4px vertical / 12px horizontal | misma media query; botones 32px en `page.tsx` |
| Separación inferior de tabs | 12px | `OpportunityActivity.tsx`, `mb-3` |
| Cabecera de chat | 60px | `OpportunityChatPanel.tsx`, `min-h-[60px]` |
| Estado de atención | padding vertical 8px | `ChatOwnershipControl.tsx`, `py-2` |
| Comentario interno | padding 8px / 12px; textarea 48px | media query compacta |
| Título / cuerpo / controles de ejemplo | 22px / 14px / 12px | escala actual y clases de componentes |

La media query compacta aplica en escritorio con puntero fino, hover, anchos 1024–1366px y alturas hasta 800px: ambos tamaños verificados están dentro de ese rango. No se presenta 256px de rail ni 56px de textarea como la base a estos tamaños. No se leen preferencias del usuario: se representa el split **por defecto**, no una proporción persistida desconocida.

**No son mediciones de la aplicación en vivo ni una réplica píxel a píxel.** No se accedió a la ruta autenticada. El marco del visor sustituye el navbar por una franja de 56px y reserva el resto para la oportunidad (`100dvh - 96px`), idéntico en todas las variantes. La app usa `h-[88vh]`, por lo que la altura absoluta del historial en la app puede diferir. El sidebar replica su ancho, escena oscura y navegación expandida de referencia, pero simplifica logo, decoración y estado de grupos; no modifica el sidebar real. La ficha, campos y conversación usan datos ficticios. WhatsApp se muestra seleccionado para poder comparar la altura del historial; esto no cambia el tab inicial de producción. La fidelidad se concentra en estructura, escala tipográfica y dimensiones pertinentes del código compacto actual.

## Cambios dimensionales

| Variable | Base | Resumen | Chat | Equilibrada |
| --- | ---: | ---: | ---: | ---: |
| Rail interno | 208px | 192px | 208px | 192px |
| Padding lateral resumen | 14px | 12px | 14px | 12px |
| Padding vertical toolbar | 4px | 4px | 0px | 0px |
| Separación inferior tabs | 12px | 12px | 8px | 8px |
| Alto cabecera chat | 60px | 60px | 48px | 56px |
| Padding vertical estado | 8px | 8px | 4px | 8px |
| Padding vertical compositor | 8px | 8px | 4px | 8px |
| Alto textarea | 48px | 48px | 48px | 48px |

El recorte de la toolbar elimina relleno, no reduce sus botones de 32px. El cambio de padding 14→12 continúa la escala existente; 14px se conserva sólo donde es la base explícita de la prueba compacta. Las etiquetas del rail pueden envolver en contenido más largo; no se ocultan ni colapsan.

## Verificación reproducible

Comando local, sin servidor ni autenticación:

```sh
node design/opportunity-impeccable-density/verify.mjs
```

Resultado final observado: **6 combinaciones PASS** (3 artboards × 2 tamaños) en Chromium aislado. El primer intento detectó un detalle del comprobador: Playwright deja `style=""` en el textarea al capturar el caret. Se corrigió la comparación normalizando exclusivamente atributos de estilo vacíos en un clon; no se ignoraron diferencias de estilos reales. Se repitió con éxito, y nuevamente después de ajustar el split al 64% exacto antes del divisor.

Mediciones finales de **estas maquetas**, en píxeles CSS. Ancho de resumen = content box; altura de chat = viewport del historial, no altura total del panel.

| Tamaño | Estado | Ancho útil resumen | Alto historial | Ganancia vs. base |
| --- | --- | ---: | ---: | --- |
| 1280×720 | Base común | 366.875 | 326 | — |
| 1280×720 | Resumen | 386.875 | 326 | +20 ancho / +0 alto |
| 1280×720 | Chat | 366.875 | 366 | +0 ancho / +40 alto |
| 1280×720 | Equilibrada | 386.875 | 342 | +20 ancho / +16 alto |
| 1366×768 | Base común | 421.90625 | 374 | — |
| 1366×768 | Resumen | 441.90625 | 374 | +20 ancho / +0 alto |
| 1366×768 | Chat | 421.90625 | 414 | +0 ancho / +40 alto |
| 1366×768 | Equilibrada | 441.90625 | 390 | +20 ancho / +16 alto |

Comprobaciones automatizadas: ausencia de overflow horizontal en página y regiones de contenido en ambos estados; base idéntica entre los tres archivos; 64% de columna izquierda; sidebar 272px; rail base 208px; padding base 14px; textarea 48px; igualdad de tipografía computada para todos los elementos de la oportunidad; igualdad de DOM/contenido al alternar; sidebar idéntico; orden izquierda-centro-derecha; ida/vuelta del comparador; foco visible y activación con Espacio; pestañas y flechas; comentario local, mención y select; comentario vacío no habilita envío; cero solicitudes externas y errores de JavaScript.

No se modificó código compartido o de producción; no corresponde RED de lógica productiva ni prueba diferencial de comandos. Se hizo verificación funcional y visual proporcional a los prototipos. No se ejecutó build, lint general ni suite del CRM.

## Evidencia visual

Las 12 capturas finales están en `evidence/` con el patrón:

- `01-summary-{1280x720,1366x768}-{base,proposal}.png`
- `02-chat-{1280x720,1366x768}-{base,proposal}.png`
- `03-balanced-{1280x720,1366x768}-{base,proposal}.png`

Son entregables de revisión, no cachés. El script cierra Chromium y su perfil temporal; no crea scratch propio. El padre puede abrir Canvas con `design/opportunity-impeccable-density/design.json`.
