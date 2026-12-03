import type { createClient } from '../supabase/client';

export const CONTACT_OPPORTUNITY_ENDPOINT = '/api/integrations/whatsapp/contact-opportunity';

export const linkRefusals: Record<string, string> = {
  forbidden: 'Solo la persona vendedora asignada o un administrador puede vincular esta oportunidad.',
  contact_not_linked: 'Esta conversación no tiene un cliente registrado. No se realizó el vínculo.',
  opportunity_exists: 'El vínculo o la oportunidad ya no está disponible. Actualiza la ficha para revisar su estado.',
  ambiguous_customer: 'El contacto tiene vínculos con más de un cliente. No se realizó el vínculo.',
  phone_required: 'Falta un teléfono válido en el contacto de WhatsApp.',
  chat_commands_unavailable: 'La integración con WhatsApp no está disponible.',
  command_in_progress: 'Se está enviando otro aviso para este contacto. Espera a que termine y vuelve a abrir el formulario.',
};

/** POST to the contact-opportunity route; a refusal throws its user-facing message. */
export async function postContactOpportunity(body: object, signal?: AbortSignal, fetcher: typeof fetch = fetch) {
  const response = await fetcher(CONTACT_OPPORTUNITY_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify(body), signal });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? linkRefusals[data.error] ?? 'No se pudo completar la acción.' : 'No se pudo completar la acción.');
  return data;
}

export type ChatTarget = { contact_id: string; conversation_id: string };

export function parseChatTarget(data: unknown): ChatTarget | null {
  const row = data && typeof data === 'object' ? data as Record<string, unknown> : null;
  return row && typeof row.contact_id === 'string' && row.contact_id && typeof row.conversation_id === 'string' && row.conversation_id
    ? { contact_id: row.contact_id, conversation_id: row.conversation_id } : null;
}

/** The conversation this sale can take over, or null (none, not allowed, or unavailable). */
export async function chatTarget(supabase: ReturnType<typeof createClient>, opportunityId: string) {
  try {
    const { data, error } = await supabase.rpc('whatsapp_opportunity_chat_target', { p_opportunity_id: opportunityId });
    return error ? null : parseChatTarget(data);
  } catch {
    return null;
  }
}

/**
 * Links the sale to its client's chat through the existing-opportunity link (same bot notice).
 * Returns false when there is nothing to link; a refused link throws its message.
 */
export async function linkToClientChat(supabase: ReturnType<typeof createClient>, opportunityId: string, fetcher: typeof fetch = fetch) {
  const target = await chatTarget(supabase, opportunityId);
  if (!target) return false;
  const result = await postContactOpportunity({ action: 'link_existing', contact_id: target.contact_id,
    conversation_id: target.conversation_id, opportunity_id: opportunityId }, undefined, fetcher);
  if (result?.opportunity_id !== opportunityId || typeof result.event_id !== 'string') {
    throw new Error('No se recibió el comprobante. Actualiza la ficha antes de volver a intentar.');
  }
  return true;
}
