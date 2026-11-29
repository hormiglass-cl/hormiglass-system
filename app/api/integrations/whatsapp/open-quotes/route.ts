import { verifySignature } from '../../../../../lib/integrations/whatsapp/hmac';
import { lookupOpenQuotes } from '../../../../../lib/integrations/whatsapp/open-quotes';
import { receiverConfig } from '../../../../../lib/integrations/whatsapp/server';

export const runtime = 'nodejs';
const MAX_BYTES = 65_536;
// Count raw members before JSON.parse can collapse duplicates, including escaped key aliases.
const jsonSpace = String.raw`[\x20\t\r\n]*`;
const jsonString = String.raw`"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"`;
const member = `${jsonString}${jsonSpace}:${jsonSpace}${jsonString}`;
const requestShape = new RegExp(String.raw`^${jsonSpace}\{${jsonSpace}${member}${jsonSpace},${jsonSpace}${member}(${jsonSpace},${jsonSpace}${member})?${jsonSpace}\}${jsonSpace}$`);
const reply = (status: number, body: object) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const invalid = () => reply(400, { error: 'invalid_request' });
const unauthorized = () => reply(401, { error: 'unauthorized' });
const unavailable = () => reply(503, { error: 'lookup_unavailable' });

async function readBody(request: Request): Promise<Buffer> {
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks, bytes);
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error('body_limit');
    }
    chunks.push(value);
  }
}

export async function POST(request: Request) {
  const timestamp = request.headers.get('x-whatsapp-timestamp');
  const signature = request.headers.get('x-whatsapp-signature');
  if (!signature || !timestamp) return unauthorized();
  const config = receiverConfig();
  if (!config) return unavailable();

  let raw: Buffer;
  try { raw = await readBody(request); } catch { return invalid(); }
  if (!verifySignature(raw, timestamp, signature, config.secret)) return unauthorized();
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return invalid();

  let body: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    const match = requestShape.exec(text);
    if (!match) return invalid();
    body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Object.keys(body).length !== (match[1] ? 3 : 2)) return invalid();
  } catch { return invalid(); }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !('protocol_revision' in body) || body.protocol_revision !== '1.3'
    || !('contact_id' in body) || typeof body.contact_id !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(body.contact_id)) return invalid();

  const descriptive = Object.keys(body).length === 3;
  if (descriptive && (!Object.hasOwn(body, 'label_format') || !('label_format' in body)
    || body.label_format !== 'customer_v1')) return invalid();

  try {
    const result = await lookupOpenQuotes(config, body.contact_id, descriptive);
    if ('error' in result) return reply(result.error === 'ambiguous_customer' ? 409 : 404, result);
    return reply(200, result);
  } catch {
    return unavailable();
  }
}
