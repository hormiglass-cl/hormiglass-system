import 'server-only';
import { readBoundedJson } from './crm-sender';
import type { receiverConfig } from './server';

type Config = NonNullable<ReturnType<typeof receiverConfig>>;
// Match the SQL allowlist; for legacy numbers the label must use this row's own UUID.
const canonicalLabel = /^Cotización COT-(?:[0-9]{4}|[0-9]{4}-[0-9]{3,4}-v[0-9]{1,10})$/;

// Approved descriptions contain letters and spaces; only collision handling can append a date.
const customerLabel = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?: [A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*(?: · [0-9]{2}\/[0-9]{2}\/[0-9]{4})?(?![\s\S])/;

export async function lookupOpenQuotes(config: Config, contactId: string, descriptive = false) {
  const rpc = descriptive ? 'whatsapp_open_quotes_customer_v1' : 'whatsapp_open_quotes';
  const response = await fetch(`${config.url}/rest/v1/rpc/${rpc}`, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json', apikey: config.key, Authorization: `Bearer ${config.key}` },
    body: JSON.stringify({ p_contact_id: contactId }),
  });
  const result = response.ok && await readBoundedJson(response, 1024 * 1024);
  if (!result) throw new Error('invalid_lookup_result');
  const { error, quotes } = result;
  if (error === 'customer_not_linked' || error === 'ambiguous_customer') return { error };
  if (error !== undefined || !Array.isArray(quotes)) throw new Error('invalid_lookup_result');
  return { quotes: quotes.map((row: unknown) => {
    if (!row || typeof row !== 'object') throw new Error('invalid_quote');
    const { quote_ref, label, status } = row as Record<string, unknown>;
    const validLabel = descriptive
      ? label === null || (typeof label === 'string' && label.length <= 93 && customerLabel.test(label))
      : typeof label === 'string' && (canonicalLabel.test(label) || label === `Cotización ${quote_ref}`);
    if (typeof quote_ref !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(quote_ref)
      || !validLabel || (status !== 'borrador' && status !== 'enviada')) throw new Error('invalid_quote');
    return { quote_ref, label, status };
  }) };
}
