/** Alert created when a customer writes in a WhatsApp chat held by a seller (the bot stays silent). */
export const TIPO_WHATSAPP_URGENTE = 'whatsapp_urgente';

type AvisoBase = { tipo?: string | null; leido?: boolean | null };

/** Urgent while unread: the alert asks for a reply, not just a look. */
export function esNotificacionUrgente(n: AvisoBase): boolean {
  return n.tipo === TIPO_WHATSAPP_URGENTE && n.leido !== true;
}

export function contarUrgentesPendientes(avisos: AvisoBase[]): number {
  return avisos.filter(esNotificacionUrgente).length;
}
