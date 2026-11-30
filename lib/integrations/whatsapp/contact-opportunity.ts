// «Crear oportunidad» from a WhatsApp customer's conversation (1.3 contact.opportunity_linked).
// Same fields as the «Nueva oportunidad» form; the customer and the seller are decided by the database.
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// Same format the receiver accepts for the bot's conversation_id.
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MODALITIES = ['solo_material', 'instalacion'] as const;
export type Modality = typeof MODALITIES[number];

export type CreateContactOpportunity = {
  action: 'create'; conversationId: string; title: string; saleType: string | null; modality: Modality; dueDate: string | null;
};
type EpisodeTarget = { contactId: string; conversationId: string };
export type ContactOpportunityRequest = CreateContactOpportunity | { action: 'resend'; opportunityId: string }
  | (EpisodeTarget & { action: 'link_candidates' })
  | (EpisodeTarget & { action: 'link_existing'; opportunityId: string });

const validDate = (value: string) => DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const only = (input: Record<string, unknown>, keys: string[]) => Object.keys(input).every(key => keys.includes(key));

/** Returns null for an unsupported action or malformed parameters. */
export function parseContactOpportunityRequest(input: Record<string, unknown>): ContactOpportunityRequest | null {
  if (input.action === 'link_candidates' || input.action === 'link_existing') {
    const { action, contact_id: contactId, conversation_id: conversationId, opportunity_id: opportunityId } = input;
    const keys = ['action', 'contact_id', 'conversation_id'];
    if (typeof contactId !== 'string' || !CONVERSATION_ID.test(contactId)
      || typeof conversationId !== 'string' || !CONVERSATION_ID.test(conversationId)) return null;
    if (action === 'link_candidates') return only(input, keys) ? { action, contactId, conversationId } : null;
    return only(input, [...keys, 'opportunity_id']) && typeof opportunityId === 'string' && UUID.test(opportunityId)
      ? { action, contactId, conversationId, opportunityId } : null;
  }
  if (input.action === 'resend') {
    const { opportunity_id: opportunityId } = input;
    return only(input, ['action', 'opportunity_id']) && typeof opportunityId === 'string' && UUID.test(opportunityId) ? { action: 'resend', opportunityId } : null;
  }
  if (input.action !== 'create' || !only(input, ['action', 'conversation_id', 'title', 'sale_type', 'modality', 'due_date'])) return null;
  const { conversation_id: conversationId, title, sale_type: saleType, modality, due_date: dueDate } = input;
  if (typeof conversationId !== 'string' || !CONVERSATION_ID.test(conversationId)) return null;
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (trimmed.length < 1 || trimmed.length > 200) return null;
  if (saleType != null && (typeof saleType !== 'string' || saleType.trim().length > 100)) return null;
  if (!MODALITIES.includes(modality as Modality)) return null;
  if (dueDate != null && dueDate !== '' && (typeof dueDate !== 'string' || !validDate(dueDate))) return null;
  return {
    action: 'create', conversationId, title: trimmed, saleType: typeof saleType === 'string' && saleType.trim() ? saleType.trim() : null,
    modality: modality as Modality, dueDate: typeof dueDate === 'string' && dueDate ? dueDate : null,
  };
}

/** What the bot made of the notice: `unrecorded` when the outcome could not be stored. */
export type LinkNotice = { status: 'applied' | 'rejected' | 'retryable' | 'ignored_stale' | 'unrecorded'; http_status: number | null; error_code: string | null; source?: 'existing' };
