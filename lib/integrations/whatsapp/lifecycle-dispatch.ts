import type { LifecycleRpc } from './lifecycle-rpc';
import type { LifecycleSendResult, ReopenCheckResult, ReopenIdentity } from './lifecycle-transport';

type DeliveryDeps = { rpc: LifecycleRpc; send(body: string): Promise<LifecycleSendResult> };
type RecoveryDeps = { rpc: LifecycleRpc; precheck(identity: ReopenIdentity): Promise<ReopenCheckResult> };
type DeliveryStatus = 'pending' | 'sending' | 'delivered' | 'blocked';
type DispatchResult = { kind: 'idle' } | { kind: 'unavailable' } | { kind: 'settled'; status: DeliveryStatus };
type RecoveryResult = { kind: 'pending' } | { kind: 'refused'; code: string };

const object = (data: unknown): Record<string, unknown> | null =>
  data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
const isStatus = (value: unknown): value is DeliveryStatus =>
  value === 'pending' || value === 'sending' || value === 'delivered' || value === 'blocked';

function botReceipt(sent: LifecycleSendResult): { status: number | null; result: object | null } {
  switch (sent.kind) {
    case 'accepted': return { status: 200, result: { result: sent.disposition } };
    case 'version_gap': return { status: 503, result: { error: 'opportunity_version_gap', expected_opportunity_version: sent.expectedOpportunityVersion } };
    case 'recoverable': return { status: sent.reason === 'identity_conflict' ? 409 : 422, result: { error: sent.reason } };
    case 'permanent': return { status: sent.reason === 'contact_mismatch' || sent.reason === 'not_reopenable' ? 422 : 409, result: { error: sent.reason } };
    case 'transient': return { status: sent.httpStatus, result: null };
    case 'unknown': return { status: sent.httpStatus, result: sent.httpStatus === 429 ? null : { error: 'invalid_response' } };
    case 'not_sent': return { status: null, result: { error: sent.reason === 'invalid_input' ? 'invalid_response' : 'invalid_config' } };
  }
}

// One scheduled tick sends at most one persisted head. The next tick consults the DB again,
// including when a version gap rewinds that stream. No generic HTTP retry loop is involved.
export async function dispatchLifecycleHead(deps: DeliveryDeps): Promise<DispatchResult> {
  const selected = await deps.rpc('head', {});
  if (!selected.ok) return { kind: 'unavailable' };
  if (selected.data === null) return { kind: 'idle' };
  const h = object(selected.data);
  if (!h || typeof h.opportunity_id !== 'string' || typeof h.event_id !== 'string' || typeof h.body !== 'string') {
    return { kind: 'unavailable' };
  }
  if ((h.status !== 'pending' && h.status !== 'sending') || h.link_confirmed !== true) return { kind: 'idle' };
  const leased = await deps.rpc('claim', { p_opportunity_id: h.opportunity_id, p_expected_event_id: h.event_id });
  if (!leased.ok) return { kind: 'unavailable' };
  if (leased.data === null) return { kind: 'idle' };
  const w = object(leased.data);
  if (!w || w.event_id !== h.event_id || w.opportunity_id !== h.opportunity_id || w.body !== h.body ||
      w.status !== 'sending' || typeof w.claim_token !== 'string') return { kind: 'unavailable' };
  const receipt = botReceipt(await deps.send(h.body));
  const stored = await deps.rpc('result', {
    p_event_id: h.event_id, p_claim_token: w.claim_token, p_http_status: receipt.status, p_result: receipt.result,
  });
  const row = stored.ok ? object(stored.data) : null;
  return row?.event_id === h.event_id && isStatus(row.status)
    ? { kind: 'settled', status: row.status } : { kind: 'unavailable' };
}

export async function recoverLifecycleHead(input: { actor: string; opportunity: string; event: string; reason: string },
  deps: RecoveryDeps): Promise<RecoveryResult> {
  const selection = await deps.rpc('head', { p_opportunity_id: input.opportunity });
  if (!selection.ok) return { kind: 'refused', code: selection.code };
  const row = object(selection.data);
  if (!row || row.event_id !== input.event || row.opportunity_id !== input.opportunity || row.status !== 'blocked' ||
      row.type !== 'opportunity.reopened' || typeof row.body !== 'string' || typeof row.blocked_attempt_id !== 'string' || !(
        (row.http_status === 409 && row.error_code === 'identity_conflict') ||
        (row.http_status === 422 && row.error_code === 'invalid_seller')
      )) return { kind: 'refused', code: 'reconciliation_required' };
  let event: Record<string, unknown> | null;
  try { event = object(JSON.parse(row.body)); } catch { event = null; }
  const data = object(event?.data);
  if (!data || event?.event_id !== input.event || event.type !== row.type || data.opportunity_version !== row.opportunity_version ||
      data.crm_opportunity_id !== input.opportunity || typeof data.contact_id !== 'string' || typeof data.crm_seller_id !== 'string') {
    return { kind: 'refused', code: 'reconciliation_required' };
  }
  const decision = await deps.precheck({ contactId: data.contact_id, opportunityId: input.opportunity, sellerId: data.crm_seller_id });
  if (decision.kind !== 'eligible') {
    return { kind: 'refused', code: decision.kind === 'ineligible' ? decision.reason : 'precheck_unavailable' };
  }
  const save = await deps.rpc('recover_prechecked', {
    p_actor_auth_id: input.actor, p_event_id: input.event, p_blocked_attempt_id: row.blocked_attempt_id, p_reason: input.reason,
  });
  if (!save.ok) return { kind: 'refused', code: save.code };
  const updated = object(save.data);
  return updated?.event_id === input.event && updated.body === row.body && updated.status === 'pending'
    ? { kind: 'pending' } : { kind: 'refused', code: 'persistence_unavailable' };
}
