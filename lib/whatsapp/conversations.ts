import type { LinkNotice } from '../integrations/whatsapp/contact-opportunity';

/** A conversation's open 1.2 contingency handoff, as the list and chat state RPCs expose it. */
export type HandoffSummary = { handoff_id: string; state: 'notified' | 'acknowledged' };

/** What sellers read for an open handoff's state. */
export function handoffLabel(handoff: HandoffSummary): string {
  return handoff.state === 'acknowledged' ? 'En atención' : 'Derivación pendiente';
}

/**
 * One row of the `whatsapp_conversations` RPC: an opportunity linked to a WhatsApp conversation, or
 * (1.2d) a handed-off conversation without one, with null opportunity, code and title.
 */
export type ConversationSummary = {
  opportunity_id: string | null;
  conversation_id: string;
  code: string | null;
  title: string | null;
  contact_name: string | null;
  phone: string | null;
  assigned_name: string | null;
  lost: boolean;
  owner: 'bot' | 'human' | string;
  holder_name: string | null;
  last_message: { text: string | null; sender: string; direction: string; sent_at: string } | null;
  /** The open contingency handoff (1.2d), or null. */
  handoff: HandoffSummary | null;
  /** Present only for an authorized seller/admin viewing a mapped 1.3 conversation. */
  opportunity_link?: { can_create: boolean; notice: LinkNotice | null };
};

/** The chat a view reads and acts on: its linked opportunity or, without one, the bot's conversation. */
export type EpisodeChatKey = { opportunityId: string; conversationId?: never; contactId?: never } | { conversationId: string; opportunityId?: never; contactId?: never };
export type ChatKey = EpisodeChatKey | { contactId: string; opportunityId?: never; conversationId?: never };

export function chatKeyOf(summary: Pick<ConversationSummary, 'opportunity_id' | 'conversation_id'>): EpisodeChatKey {
  return summary.opportunity_id ? { opportunityId: summary.opportunity_id } : { conversationId: summary.conversation_id };
}

/** The chat key of a take/release or send request: exactly one identity. */
export function chatRequest(key: ChatKey): { opportunity_id: string } | { conversation_id: string } | { contact_id: string } {
  if (key.contactId !== undefined) return { contact_id: key.contactId };
  return key.opportunityId ? { opportunity_id: key.opportunityId } : { conversation_id: key.conversationId as string };
}

/** The customer's name, else the phone of a handoff that came without one. */
export function contactLabel(summary: Pick<ConversationSummary, 'contact_name' | 'phone'>): string {
  return summary.contact_name?.trim() || summary.phone || 'Cliente de WhatsApp';
}

export type ConversationFilter = 'all' | 'assistant' | 'seller';

export const conversationFilters: { id: ConversationFilter; label: string }[] = [
  { id: 'all', label: 'Todas' },
  { id: 'assistant', label: 'Con el asistente' },
  { id: 'seller', label: 'Con vendedor' },
];

/** Who the last message came from, as a list preview prefix. */
export function previewPrefix(summary: Pick<ConversationSummary, 'last_message'>): string {
  switch (summary.last_message?.sender) {
    case 'bot': return 'Asistente: ';
    case 'seller': return 'Vendedor: ';
    case 'system': return '';
    default: return '';
  }
}

export function attendedBy(summary: Pick<ConversationSummary, 'owner' | 'holder_name'>): string {
  return summary.owner === 'human' ? `Atiende ${summary.holder_name ?? 'un vendedor'}` : 'Asistente';
}

/** Search by contact, phone, code or title; filter by who attends. Order is kept (the RPC sorts by last activity). */
export function filterConversations(rows: ConversationSummary[], query: string, filter: ConversationFilter): ConversationSummary[] {
  const text = query.trim().toLocaleLowerCase('es');
  return rows.filter((row) =>
    (filter === 'all' || (filter === 'seller' ? row.owner === 'human' : row.owner !== 'human'))
    && (!text || `${row.contact_name ?? ''} ${row.phone ?? ''} ${row.code ?? ''} ${row.title ?? ''}`.toLocaleLowerCase('es').includes(text)));
}
