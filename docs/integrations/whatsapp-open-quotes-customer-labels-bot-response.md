# WhatsApp: etiquetas descriptivas para cotizaciones abiertas

**Disponible y verificado por HTTPS privado en `hormiglass-dev`. No activado en el bot en vivo.** El bot nuevo pide `label_format: "customer_v1"` dentro del cuerpo firmado. Si se omite el campo, la solicitud y la respuesta actuales no cambian: `label` conserva el formato que ya valida el bot activo.

## Solicitud del bot nuevo

`POST /api/integrations/whatsapp/open-quotes` con `Content-Type: application/json` y las mismas cabeceras `X-WhatsApp-Timestamp` y `X-WhatsApp-Signature` de la consulta actual. La firma HMAC cubre el timestamp, un punto y el cuerpo exacto, incluido `label_format`.

```json
{
  "protocol_revision": "1.3",
  "contact_id": "wa-prod-contact-30",
  "label_format": "customer_v1"
}
```

## Respuesta descriptiva

`200 OK`. Estas son las dos etiquetas y estados verificados en dev. Las referencias UUID del ejemplo son ilustrativas; el bot debe usar las que recibe.

```json
{
  "quotes": [
    {
      "quote_ref": "847bea8a-fad7-4e44-a19e-7007a106965f",
      "label": "Pastelones",
      "status": "borrador"
    },
    {
      "quote_ref": "a58cc8e4-d677-4f19-8c76-89dab8745c21",
      "label": "Instalación de pastelones",
      "status": "enviada"
    }
  ]
}
```

- `quote_ref` es una referencia estable de uso interno del bot. No se muestra al cliente.
- `label` es una descripción apta para mostrar o `null`. Si es `null`, la cotización permanece en la respuesta con su referencia y estado. El bot no inventa un texto ni usa el folio o `quote_ref` como reemplazo.
- `status` sigue siendo `borrador` o `enviada`. Se incluyen las cotizaciones abiertas creadas desde Ventas.

El CRM usa una etiqueta literal aprobada para el producto o servicio del catálogo. No usa el nombre editable, la descripción del ítem ni la modalidad de una oportunidad. Las cotizaciones sin una única identidad aprobada reciben `label: null`. Si se repite una etiqueta disponible, agrega la fecha de creación (`DD/MM/AAAA`, hora de Chile continental). Si aun así coinciden, el bot no debe pedirle al cliente que elija entre opciones indistinguibles. El modo descriptivo no devuelve folios para mostrar, precios, presupuestos, documentos, adjuntos, notas internas ni texto libre sin revisar.

## Compatibilidad y casos límite

| Caso | Respuesta |
| --- | --- |
| Se omite `label_format` | Sin cambios para el bot actual |
| `label_format` no es `customer_v1` | `400 {"error":"invalid_request"}`; sin volver al formato anterior |
| No hay una descripción segura para una cotización | `200`; esa cotización lleva `"label": null` |
| Cliente identificado sin cotizaciones abiertas | `200 {"quotes":[]}` |
| Contacto desconocido o sin cliente vinculado | `404 {"error":"customer_not_linked"}` |
| Más de un cliente posible | `409 {"error":"ambiguous_customer"}`; sin cotizaciones |
| Firma ausente, inválida o vencida | `401 {"error":"unauthorized"}` |

La consulta sigue siendo de solo lectura. El cliente se resuelve únicamente por el `contact_id` registrado, nunca por nombre o teléfono.

El equipo del bot confirmó que acepta `label: null` y que no muestra `quote_ref`. Si hay una sola cotización sin descripción, puede informar su estado sin inventar un nombre. Si hay varias y alguna lleva `label: null` o quedan dos etiquetas iguales, no muestra un selector. La vendedora sigue siendo quien comparte el presupuesto.

## Prueba desde el bot

Usar `wa-prod-contact-30` contra `https://macbook-air-de-juan.tail005915.ts.net/api/integrations/whatsapp/open-quotes` desde la tailnet. Con `customer_v1`, el CRM devuelve `Pastelones` (`borrador`) e `Instalación de pastelones` (`enviada`). Sin `label_format`, devuelve los mismos registros con `Cotización COT-9901` y `Cotización COT-9902`, respectivamente. Son datos sintéticos de dev, no creados desde la interfaz de Ventas; `enviada` es solo el estado del fixture. No se envió ningún mensaje ni presupuesto.

También se verificó `label: null` antes de cargar las etiquetas, y que una firma ausente o alterada devuelve `401`. El modo nuevo queda listo para que lo pruebe el equipo del bot en dev, no para activarlo en el bot en vivo.
