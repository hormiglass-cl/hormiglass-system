import 'server-only';
import { readBoundedJson } from './crm-sender';
import type { LifecycleRpcResult } from './lifecycle-reopen';

export type LifecycleRpc = (name: 'reopen_context' | 'reopen_prechecked' | 'enabled' | 'head' | 'claim' | 'result' | 'recover_prechecked',
  input: Record<string, unknown>) => Promise<LifecycleRpcResult>;

const refused = new Set([
  'forbidden', 'contact_mismatch', 'identity_conflict', 'invalid_seller', 'not_reopenable',
  'whatsapp_lifecycle_disabled', 'reconciliation_required', 'recovery_reason_required', 'stale_claim', 'stale_recovery',
]);

export function lifecycleRpc(config: { url: string; key: string }): LifecycleRpc {
  return async (name, input) => {
    try {
      const response = await fetch(`${config.url}/rest/v1/rpc/whatsapp_lifecycle_${name}`, {
        method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', apikey: config.key, Authorization: `Bearer ${config.key}` },
        body: JSON.stringify(input),
      });
      // Preserve a successful literal null, which is distinct from a missing, malformed, or oversized response.
      const body = await readBoundedJson(response, 131072, bytes => ({ value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }));
      if (response.ok && body) return { ok: true, data: body.value };
      const error = body?.value as { code?: unknown; message?: unknown } | undefined;
      if (error?.code === '40001') return { ok: false, code: 'whatsapp_lifecycle_retry' };
      if (error?.code === 'P0001' && typeof error.message === 'string' && refused.has(error.message)) {
        return { ok: false, code: error.message };
      }
    } catch { /* Never expose upstream details. */ }
    return { ok: false, code: 'persistence_unavailable' };
  };
}
