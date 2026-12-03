'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { createClient } from '../../lib/supabase/client';
import { useConversations } from '../../lib/whatsapp/store';
import { Button, EmptyState, Tabs } from '../ui/crm';
import { ChatOwnershipSection } from './ChatOwnershipControl';
import { ChatWorkspace } from './ChatWorkspace';
import { DemoNotice } from './InboxParts';
import { WhatsAppHistorySection } from './WhatsAppHistory';
import { OpportunityChatPanel } from './OpportunityChatPanel';
import { ChatComposer } from './ChatComposer';
import type { WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { parseClientContacts, type ClientContact } from '../../lib/whatsapp/client-chat';
import { ClientChatHistory } from './ClientChatHistory';
import { ContactHistoryTimeline } from './ContactHistoryTimeline';
import { chatTarget, linkToClientChat, type ChatTarget } from '../../lib/whatsapp/contact-opportunity-client';

/** The client's WhatsApp contacts for this opportunity; empty when none or unavailable. */
function useClientContacts(supabase: ReturnType<typeof createClient> | undefined, opportunityId: string | undefined, revision: number) {
  const [contacts, setContacts] = useState<ClientContact[]>([]);
  const [target, setTarget] = useState<ChatTarget | null>(null);
  useEffect(() => {
    if (!supabase || !opportunityId) return;
    let active = true;
    void Promise.resolve(supabase.rpc('whatsapp_opportunity_client_contacts', { p_opportunity_id: opportunityId }))
      .then(({ data, error }) => { if (active) setContacts(error ? [] : parseClientContacts(data)); })
      .catch(() => { if (active) setContacts([]); });
    void chatTarget(supabase, opportunityId).then(value => { if (active) setTarget(value); });
    return () => { active = false; };
  }, [supabase, opportunityId, revision]);
  return { contacts, target };
}

export function UnlinkedChat({ onDemo }: { onDemo: () => void }) {
  return <EmptyState title="No hay un chat de WhatsApp vinculado" description="Esta venta real no está conectada a WhatsApp. Puedes explorar una conversación ficticia sin vincularla ni modificar la oportunidad." action={<Button onClick={onDemo}>Ver conversación demo sin vincular</Button>} />;
}

export function CapturedDataPending() {
  return <section className="mt-3 rounded-control border border-line bg-surface p-3 text-sm text-ink"><h3 className="font-semibold">Datos capturados por el asistente</h3><p className="mt-1 text-xs text-ink-muted">Integración pendiente: no hay datos del asistente disponibles para esta oportunidad. Los ejemplos de la bandeja demo no pertenecen a esta venta.</p></section>;
}

/**
 * Key this component by opportunity ID: changing records resets tab and demo opt-in.
 * With `supabase` and `opportunityId`, a linked chat shows its ownership control; a sale of a client with a WhatsApp contact shows that contact's chat; otherwise the demo.
 */
export function OpportunityActivity({ children, onClose, onTabChange, sellerName, supabase, opportunityId, contactName, opportunityCode }: {
  children: ReactNode;
  onClose: () => void;
  /** Reports the active tab (also on mount) so the host can show its Actividad-only controls. */
  onTabChange?: (tab: string) => void;
  /** Name shown on a reply until the stored copy replaces it. */
  sellerName?: string | null;
  supabase?: ReturnType<typeof createClient>;
  opportunityId?: string;
  contactName?: string | null;
  opportunityCode?: string | null;
}) {
  const [tab, setTab] = useState('activity');
  const [demo, setDemo] = useState(false);
  const [sent, setSent] = useState<WhatsAppHistoryRecord[]>([]);
  useEffect(() => { onTabChange?.(tab); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const { chats, openChat } = useConversations();
  const demoChat = chats.find(chat => chat.id === 'demo-1');
  const [revision, setRevision] = useState(0);
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState('');
  const { contacts, target } = useClientContacts(supabase, opportunityId, revision);
  async function takeOver() {
    if (!supabase || !opportunityId || linking) return;
    setLinking(true);
    setLinkError('');
    try {
      await linkToClientChat(supabase, opportunityId);
      setRevision(value => value + 1);
    } catch (reason) {
      setLinkError(reason instanceof Error ? reason.message : 'No se pudo vincular el chat de WhatsApp.');
    } finally {
      setLinking(false);
    }
  }
  const linkedContact = contacts.find(contact => contact.linked);
  const unlinked = supabase && opportunityId && contacts.length > 0 && !demo
    ? <ClientChatHistory supabase={supabase} opportunityId={opportunityId} opportunityCode={opportunityCode} contacts={contacts}
      clientName={contactName} sellerName={sellerName}
      action={contact => target?.contact_id === contact.contact_id && <>
        <Button size="sm" variant="primary" disabled={linking} onClick={() => void takeOver()}>{linking ? 'Vinculando…' : 'Este chat atiende esta venta'}</Button>
        {linkError && <p role="alert" className="w-full text-danger">{linkError}</p>}
      </>} />
    : demo ? <>
    <DemoNotice />
    <p className="text-xs font-semibold text-ink-muted">Conversación ficticia de Camila · sin vínculo con esta venta</p>
    <Button size="sm" onClick={() => setDemo(false)}>Salir de la demo</Button>
    <div className="flex h-[clamp(360px,60dvh,640px)] shrink-0 flex-col"><ChatWorkspace conversationId="demo-1" /></div>
  </> : <UnlinkedChat onDemo={() => { openChat('demo-1'); setDemo(true); }} />;
  return <>
    <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
      <Tabs label="Actividad de la oportunidad" active={tab} onChange={setTab} items={[{ id: 'activity', label: 'Actividad' }, { id: 'whatsapp', label: demo ? 'WhatsApp · demo' : 'WhatsApp', count: demo ? demoChat?.unread ?? 0 : 0 }]} />
      {tab === 'whatsapp' && <Button size="sm" onClick={onClose} aria-label="Cerrar oportunidad">Cerrar</Button>}
    </div>
    {tab === 'activity' ? children : <div key={revision} role="tabpanel" aria-label="WhatsApp" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      {supabase && opportunityId ? <ChatOwnershipSection supabase={supabase} opportunityId={opportunityId} fallback={unlinked} renderContent={control =>
        <OpportunityChatPanel contactName={contactName} opportunityCode={opportunityCode}>
          {control}
          {linkedContact
            ? <ContactHistoryTimeline supabase={supabase} contactId={linkedContact.contact_id} pending={sent} />
            : <WhatsAppHistorySection supabase={supabase} opportunityId={opportunityId} pending={sent} />}
          <ChatComposer opportunityId={opportunityId} sellerName={sellerName} onSent={(message) => setSent((current) => [...current, message])} />
        </OpportunityChatPanel>
      } /> : unlinked}
    </div>}
  </>;
}
