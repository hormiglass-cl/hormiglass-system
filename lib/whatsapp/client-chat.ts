/** A WhatsApp contact of an opportunity's client (`whatsapp_opportunity_client_contacts`). */
export type ClientContact = {
  contact_id: string;
  name: string | null;
  phone: string | null;
  /** This opportunity is the sale the contact's chat serves. */
  linked: boolean;
  /** The open sale the contact's chat currently serves, if any. */
  serving: { opportunity_id: string; codigo: string } | null;
};

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;

/** Accepts only the RPC's `{contacts: [...]}` shape; anything else means no contacts. */
export function parseClientContacts(data: unknown): ClientContact[] {
  const contacts = (data as { contacts?: unknown } | null)?.contacts;
  if (!Array.isArray(contacts)) return [];
  return contacts.flatMap((row): ClientContact[] => {
    if (!row || typeof row !== 'object') return [];
    const { contact_id, name, phone, linked, serving } = row as Record<string, unknown>;
    if (typeof contact_id !== 'string' || !contact_id) return [];
    const sale = serving && typeof serving === 'object' ? serving as Record<string, unknown> : null;
    return [{
      contact_id, name: text(name), phone: text(phone), linked: linked === true,
      serving: sale && typeof sale.opportunity_id === 'string' && typeof sale.codigo === 'string'
        ? { opportunity_id: sale.opportunity_id, codigo: sale.codigo } : null,
    }];
  });
}

export const clientContactLabel = (contact: ClientContact) => contact.name ?? contact.phone ?? 'Contacto de WhatsApp';

/** Which sale the contact's chat serves, as seen from `opportunityId`. */
export function servingLabel(contact: ClientContact, opportunityId: string) {
  if (contact.linked || contact.serving?.opportunity_id === opportunityId) return 'Este chat atiende esta venta.';
  if (contact.serving) return `Este chat atiende la venta ${contact.serving.codigo}.`;
  return 'Este chat no atiende ninguna venta abierta.';
}
