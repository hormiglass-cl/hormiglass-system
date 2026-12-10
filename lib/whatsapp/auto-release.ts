/** Stages that finish a won sale's process; with a lost sale, they return the client chat to the bot. */
export function stageEndsClientChat(stage: string | null | undefined): boolean {
  return stage === 'prod_finalizado' || stage === 'rev_entregado';
}

/**
 * Asks the CRM to return the client's seller-held WhatsApp chat to the bot after a sale closed.
 * The server decides from stored state; a failure only leaves the chat with the seller, who can
 * still release it, so it never blocks the sale change.
 */
export async function requestChatAutoRelease(opportunityId: string, fetcher: typeof fetch = fetch): Promise<void> {
  try {
    await fetcher('/api/integrations/whatsapp/chat/auto-release', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ opportunity_id: opportunityId }),
    });
  } catch {
    // Offline or unavailable: the chat stays with the seller.
  }
}
