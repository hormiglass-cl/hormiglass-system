import type { ReopenCheckResult, ReopenIdentity } from './lifecycle-transport';

export type LifecycleRpcResult = { ok: true; data: unknown } | { ok: false; code: string };

type ReopenDeps = {
  context(actor: string, opportunityId: string): Promise<LifecycleRpcResult>;
  precheck(identity: ReopenIdentity): Promise<ReopenCheckResult>;
  write(actor: string, identity: ReopenIdentity): Promise<LifecycleRpcResult>;
};

type ReopenResult = { kind: 'legacy' } | { kind: 'reopened'; opportunityId: string }
  | { kind: 'refused'; code: string };

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export async function reopenLinkedOpportunity(actor: string, opportunityId: string, deps: ReopenDeps): Promise<ReopenResult> {
  const context = await deps.context(actor, opportunityId);
  if (!context.ok) return { kind: 'refused', code: context.code };
  if (context.data === null) return { kind: 'legacy' };
  const fields = object(context.data);
  if (!fields || fields.crm_opportunity_id !== opportunityId ||
      typeof fields.contact_id !== 'string' || typeof fields.crm_seller_id !== 'string') {
    return { kind: 'refused', code: 'persistence_unavailable' };
  }
  const identity = { contactId: fields.contact_id, opportunityId, sellerId: fields.crm_seller_id };
  const decision = await deps.precheck(identity);
  if (decision.kind !== 'eligible') {
    return { kind: 'refused', code: decision.kind === 'ineligible' ? decision.reason : 'precheck_unavailable' };
  }
  const write = await deps.write(actor, identity);
  if (!write.ok) return { kind: 'refused', code: write.code };
  if (object(write.data)?.opportunity_id !== opportunityId) return { kind: 'refused', code: 'persistence_unavailable' };
  return { kind: 'reopened', opportunityId };
}
