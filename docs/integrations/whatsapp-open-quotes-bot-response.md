# WhatsApp 1.3: consulta de cotizaciones abiertas

Hola. Proponemos una consulta autenticada y de solo lectura para que el bot pueda listar las cotizaciones abiertas de un cliente, incluidas las creadas desde Ventas. **Este contrato es una propuesta: la ruta todavía no está disponible en `hormiglass-dev`.**

## Solicitud

`POST /api/integrations/whatsapp/open-quotes`

- `Content-Type: application/json`
- `X-WhatsApp-Timestamp`: Unix en segundos, al momento de la consulta. Se admite una diferencia de hasta 300 segundos.
- `X-WhatsApp-Signature`: mismo esquema HMAC del webhook (`v1=` seguido del HMAC-SHA256 en hexadecimal minúsculo sobre `timestamp + "." + cuerpo exacto`).

```json
{
  "protocol_revision": "1.3",
  "contact_id": "wa-prod-contact-30"
}
```

Enviar solo los dos campos del ejemplo, una vez cada uno. El cuerpo no puede superar 65 536 bytes.

Aunque usa `POST` para firmar el cuerpo, la consulta no crea eventos ni modifica clientes, oportunidades o cotizaciones. El CRM resuelve el `contact_id` a un único cliente mediante el vínculo registrado en WhatsApp. No busca por nombre ni teléfono. Si hay más de un cliente posible, no devuelve cotizaciones.

## Respuesta

`200 OK`, ejemplo:

```json
{
  "quotes": [
    {
      "quote_ref": "847bea8a-fad7-4e44-a19e-7007a106965f",
      "label": "Cotización COT-0042",
      "status": "enviada"
    }
  ]
}
```

- `quote_ref`: referencia estable de la cotización.
- `label`: `Cotización ` seguido de un número con formato `COT-####` o `COT-AAAA-NNN-vN` (folio de 3 o 4 dígitos y versión de 1 a 10 dígitos). Si el número guardado no tiene uno de esos formatos, la etiqueta es `Cotización <quote_ref>`; nunca se devuelve el texto libre.
- `status`: `borrador` o `enviada`. Se excluyen las cotizaciones aprobadas, declinadas y rechazadas.

Se devuelven solo esos tres campos. No se incluyen precios, partidas, presupuestos, PDFs, adjuntos ni datos del cliente. No hace falta que la cotización esté vinculada a una conversación para incluirla.

| Caso | Respuesta |
| --- | --- |
| Cliente identificado, sin cotizaciones abiertas | `200 {"quotes":[]}` |
| Contacto desconocido o sin cliente vinculado | `404 {"error":"customer_not_linked"}` |
| Vínculos contradictorios o más de un cliente posible | `409 {"error":"ambiguous_customer"}`, sin cotizaciones |
| Solicitud inválida | `400 {"error":"invalid_request"}` |
| Firma ausente, inválida o vencida | `401 {"error":"unauthorized"}` |
| Consulta no disponible | `503 {"error":"lookup_unavailable"}`, sin cotizaciones |

## Prueba propuesta para dev

Cuando la ruta esté habilitada, crearemos una cotización abierta desde Ventas para un cliente ya vinculado a WhatsApp. Desde el bot, verificar que la consulta firmada devuelve la cotización con exactamente los tres campos definidos en esta propuesta. Como control, una identidad ambigua debe devolver `409` sin cotizaciones, y una solicitud sin firma debe devolver `401`.
