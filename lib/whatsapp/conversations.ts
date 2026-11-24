/** One row of the `whatsapp_conversations` RPC: an opportunity linked to a WhatsApp conversation. */
export type ConversationSummary = {
  opportunity_id: string;
  code: string;
  title: string;
  contact_name: string;
  phone: string | null;
  assigned_name: string | null;
  lost: boolean;
  owner: 'bot' | 'human' | string;
  holder_name: string | null;
  last_message: { text: string | null; sender: string; direction: string; sent_at: string } | null;
};

export type ConversationFilter = 'all' | 'assistant' | 'seller';

export const conversationFilters: { id: ConversationFilter; label: string }[] = [
  { id: 'all', label: 'Todas' },
  { id: 'assistant', label: 'Con el asistente' },
  { id: 'seller', label: 'Con vendedor' },
];

/** Who the last message came from, as a list preview prefix. */
export function previewPrefix(summary: ConversationSummary): string {
  switch (summary.last_message?.sender) {
    case 'bot': return 'Asistente: ';
    case 'seller': return 'Vendedor: ';
    case 'system': return '';
    default: return '';
  }
}

export function attendedBy(summary: ConversationSummary): string {
  return summary.owner === 'human' ? `Atiende ${summary.holder_name ?? 'un vendedor'}` : 'Asistente';
}

/** Search by contact, phone, code or title; filter by who attends. Order is kept (the RPC sorts by last activity). */
export function filterConversations(rows: ConversationSummary[], query: string, filter: ConversationFilter): ConversationSummary[] {
  const text = query.trim().toLocaleLowerCase('es');
  return rows.filter((row) =>
    (filter === 'all' || (filter === 'seller' ? row.owner === 'human' : row.owner !== 'human'))
    && (!text || `${row.contact_name} ${row.phone ?? ''} ${row.code} ${row.title}`.toLocaleLowerCase('es').includes(text)));
}
