'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '../../components/ui/crm';
import { DemoInbox } from '../../components/whatsapp/DemoInbox';
import { RealConversations } from '../../components/whatsapp/RealConversations';

/**
 * Real conversations first; the fictional inbox stays one click away, like in the opportunity's WhatsApp tab.
 * `?conversacion=<conversation_id>` (a seller notification link) opens that conversation.
 */
export default function ConversacionesPage() {
  const [demo, setDemo] = useState(false);
  const requested = useSearchParams().get('conversacion');
  if (!demo) return <RealConversations onDemo={() => setDemo(true)} requested={requested} />;
  return <div className="-mx-4 -my-5 flex h-[calc(100dvh-56px)] min-h-0 flex-col sm:-mx-6 lg:-mx-8">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface-muted px-4 py-2">
      <p className="text-xs font-semibold text-ink-muted">Conversaciones de demostración · sin vínculo con el CRM</p>
      <Button size="sm" onClick={() => setDemo(false)}>Volver a conversaciones reales</Button>
    </div>
    <div className="min-h-0 flex-1"><DemoInbox embedded /></div>
  </div>;
}
