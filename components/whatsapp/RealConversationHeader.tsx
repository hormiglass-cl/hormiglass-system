import type { Ref } from 'react';
import { IdCard } from 'lucide-react';
import { contactLabel, handoffLabel, type ConversationSummary } from '../../lib/whatsapp/conversations';
import { contactStageLabel, type InboxContact } from '../../lib/whatsapp/contact-inbox';
import { CodeStamp, StatusBadge } from '../ui/crm';
import { ContactAvatar } from './ChatPrimitives';

export function RealConversationHeader({ conversation, contact, detailsId, detailsOpen, onToggleDetails, headingRef, toggleRef }: {
  conversation?: ConversationSummary;
  contact?: InboxContact;
  detailsId: string;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  headingRef: Ref<HTMLHeadingElement>;
  toggleRef: Ref<HTMLButtonElement>;
}) {
  const phone = (contact ?? conversation)?.phone;
  const code = conversation?.code;
  const handoff = conversation?.handoff;
  const name = contactLabel(contact ?? conversation!);
  return <header className="flex min-h-[60px] shrink-0 items-center gap-3 border-b border-accent-line bg-accent-soft px-3 py-2 text-ink">
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <ContactAvatar name={name} />
      <div className="min-w-0 flex-1">
        <h2 ref={headingRef} tabIndex={-1} className="truncate text-[15px] font-semibold leading-snug focus-visible:outline-2 focus-visible:outline-accent" title={name}>{name}</h2>
        <div className="flex flex-wrap items-center gap-x-2 text-xs font-medium">
          {phone && phone !== name && <p className="t-num truncate" title={phone}>{phone}</p>}
          {code && <p className="truncate" title={code}><span className="sr-only">Oportunidad: </span><CodeStamp>{code}</CodeStamp></p>}
          {contact?.stage && <p className="truncate" title={contactStageLabel(contact.stage)}>{contactStageLabel(contact.stage)}</p>}
          {handoff && <p><StatusBadge tone={handoff.state === 'acknowledged' ? 'info' : 'warning'}>{handoffLabel(handoff)}</StatusBadge></p>}
        </div>
      </div>
    </div>
    <button ref={toggleRef} type="button" aria-expanded={detailsOpen} aria-controls={detailsId} onClick={onToggleDetails}
      className="inline-flex min-h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-accent-line bg-surface px-2.5 text-[13px] font-semibold transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent aria-expanded:border-accent aria-expanded:bg-accent-line">
      <IdCard size={16} aria-hidden /><span className="sr-only @min-[560px]:not-sr-only">Ficha del cliente</span>
    </button>
  </header>;
}
