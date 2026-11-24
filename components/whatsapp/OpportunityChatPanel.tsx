'use client';

import type { ReactNode } from 'react';
import { CodeStamp } from '../ui/crm';
import { ContactAvatar } from './ChatPrimitives';
import styles from './Scrollbars.module.css';

/** Real opportunity identity only: never borrow demo contact details or controls. */
export function OpportunityChatPanel({ contactName, opportunityCode, children }: {
  contactName?: string | null;
  opportunityCode?: string | null;
  children?: ReactNode;
}) {
  const name = contactName?.trim() || 'WhatsApp';
  return <section aria-label={`Chat de WhatsApp · ${name}`} className={`${styles.scope} hg-panel @container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-sm text-ink`}>
    <header className="flex min-h-[60px] shrink-0 items-center gap-2.5 border-b border-accent-line bg-accent-soft px-3 py-2">
      <ContactAvatar name={name} />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[15px] font-semibold leading-snug" title={name}>{name}</h2>
        {opportunityCode && <p className="truncate text-xs"><span className="sr-only">Oportunidad: </span><CodeStamp>{opportunityCode}</CodeStamp></p>}
      </div>
    </header>
    {children}
  </section>;
}
