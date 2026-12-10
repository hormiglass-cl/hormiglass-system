'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { ArrowLeft, Search, Sparkles, UserRound } from 'lucide-react';
import { createClient } from '../../lib/supabase/client';
import { useAuth } from '../../lib/context/AuthContext';
import { watchChatState } from '../../lib/whatsapp/chat-refresh';
import { attendedBy, chatKeyOf, contactLabel, conversationFilters, previewPrefix, type ConversationFilter } from '../../lib/whatsapp/conversations';
import { contactStateLabel, filterInbox, inboxKey, matchesEpisode, singleContext, unansweredState, type InboxRow } from '../../lib/whatsapp/contact-inbox';
import { formatListTimestamp } from '../../lib/whatsapp/format';
import { Button, CodeStamp, EmptyState } from '../ui/crm';
import { ContactAvatar } from './ChatPrimitives';
import { LinkedOpportunityChat } from './LinkedOpportunityChat';
import { RealConversationDetails } from './RealConversationDetails';
import { RealConversationHeader } from './RealConversationHeader';
import styles from './Scrollbars.module.css';

const THREE_PANES_MIN_WIDTH = 1120;

function Row({ entry, selected, now, onSelect }: { entry: InboxRow; selected: boolean; now: number; onSelect: (id: string, trigger: HTMLButtonElement) => void }) {
  const row = entry.kind === 'contact' ? entry : entry.legacy;
  const code = singleContext(entry)?.code;
  const last = row.last_message;
  const at = last ? Date.parse(last.sent_at) : NaN;
  const human = row.owner === 'human';
  const OwnerIcon = human ? UserRound : Sparkles;
  const name = contactLabel(row);
  const pending = unansweredState(entry);
  return <li><button type="button" aria-pressed={selected} data-urgent={pending.urgent || undefined} onClick={(event) => onSelect(inboxKey(entry), event.currentTarget)}
    className={clsx('flex min-h-[72px] w-full cursor-pointer items-center gap-3 border-l px-4 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
      selected ? 'border-accent bg-accent-soft' : pending.urgent ? 'border-danger bg-danger-soft hover:bg-danger-soft' : 'border-transparent bg-surface hover:bg-surface-muted')}>
    <span className={clsx('relative flex shrink-0 rounded-full ring-[1.5px] ring-offset-2 ring-offset-transparent', human ? 'ring-success-line' : 'ring-info-line')}>
      <ContactAvatar name={name} size="lg" />
      <span className={clsx('absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full border-2 border-surface', human ? 'bg-success-soft text-success' : 'bg-info-soft text-info')}><OwnerIcon size={11} strokeWidth={2.5} aria-hidden /></span>
    </span>
    <span className="min-w-0 flex-1 space-y-0.5">
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[15px] font-semibold text-ink">{name}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          {!Number.isNaN(at) && <time dateTime={new Date(at).toISOString()} className="t-micro t-num font-medium text-ink-muted">{formatListTimestamp(at, now)}</time>}
          {pending.count > 0 && <span aria-label={`${pending.count} ${pending.count === 1 ? 'mensaje' : 'mensajes'} sin responder`}
            className={clsx('t-micro t-num grid h-5 min-w-5 place-items-center rounded-full px-1.5 font-semibold text-white', pending.urgent ? 'bg-danger' : 'bg-accent')}>{pending.count}</span>}
        </span>
      </span>
      <span className="t-caption block truncate">{last ? <>{previewPrefix(row)}{last.text || 'Mensaje sin texto'}</> : 'Sin mensajes todavía'}</span>
      <span className="mt-0.5 flex items-center gap-2">
        {code && <CodeStamp>{code}</CodeStamp>}
        {entry.kind === 'contact' && entry.state && <span className="t-micro truncate text-ink" title={contactStateLabel(entry.state)}>{contactStateLabel(entry.state)}</span>}
        {pending.urgent && <span className="t-micro shrink-0 font-semibold text-danger">Urgente</span>}
        <span className={clsx('t-micro truncate', human ? 'text-success' : 'text-info')}>{attendedBy(row)}</span>
      </span>
    </span>
  </button></li>;
}

/**
 * Contact-keyed inbox in RPC order, followed by unmapped legacy conversations.
 * A notification's episode alias opens its contact chat, not an arbitrary opportunity or case.
 */
export function RealConversations({ onDemo, requested = null }: { onDemo: () => void; requested?: string | null }) {
  const supabase = useMemo(() => createClient(), []);
  const { currentUser, hasPermission } = useAuth();
  const [rows, setRows] = useState<InboxRow[] | undefined>(undefined);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileChat, setMobileChat] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ConversationFilter>('all');
  const [now, setNow] = useState(0);
  const [wide, setWide] = useState(false);
  const [detailsChoice, setDetailsChoice] = useState<boolean | null>(null);
  const id = useId();
  const detailsId = `${id}-details`;
  const inboxRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const lastRow = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<'thread' | 'list' | 'details' | 'toggle' | null>(null);
  const opened = useRef<string | null>(null);

  useEffect(() => {
    const element = inboxRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= THREE_PANES_MIN_WIDTH));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Move focus after the pane becomes visible rather than leaving it in a hidden pane.
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target === 'thread') headingRef.current?.focus();
    if (target === 'list') (lastRow.current?.isConnected ? lastRow.current : searchRef.current)?.focus();
    if (target === 'details') closeRef.current?.focus();
    if (target === 'toggle') toggleRef.current?.focus();
  });

  useEffect(() => watchChatState(() => setReloadKey((key) => key + 1)), []);
  useEffect(() => {
    let active = true;
    void (async () => {
      const { data, error: failure } = await supabase.rpc('whatsapp_contact_inbox');
      if (!active) return;
      if (failure) {
        // Keep the last list on a failed refresh.
        setError('No se pudieron cargar las conversaciones.');
        setRows((current) => current ?? []);
        return;
      }
      setError('');
      setRows((data as InboxRow[] | null) ?? []);
      setNow(Date.now());
    })();
    return () => { active = false; };
  }, [supabase, reloadKey]);

  const shown = filterInbox(rows ?? [], search, filter);
  const selected = rows?.find(row => inboxKey(row) === selectedId);
  const context = selected && singleContext(selected);
  const contact = selected?.kind === 'contact' ? selected : undefined;
  const identity = contact ?? context;
  const viewingChat = mobileChat && !!selected;
  const detailsOpen = !!selected && (detailsChoice ?? wide);
  const listBesideChat = wide || !detailsOpen;
  const columns = wide
    ? (detailsOpen ? 'lg:grid-cols-[320px_minmax(0,1fr)_320px]' : 'lg:grid-cols-[320px_minmax(0,1fr)]')
    : (detailsOpen ? 'lg:grid-cols-[minmax(0,1fr)_320px]' : 'lg:grid-cols-[300px_minmax(0,1fr)]');

  // Open the requested conversation once it is listed; a later link opens its own conversation.
  useEffect(() => {
    if (!requested || opened.current === requested) return;
    const target = rows?.find(row => matchesEpisode(row, requested));
    if (!target) return;
    opened.current = requested;
    pendingFocus.current = 'thread';
    setSelectedId(inboxKey(target));
    setMobileChat(true);
  }, [requested, rows]);

  function select(conversationId: string, trigger: HTMLButtonElement) {
    lastRow.current = trigger;
    if (viewingChat && selectedId === conversationId && (wide || detailsChoice === null)) {
      headingRef.current?.focus();
      return;
    }
    pendingFocus.current = 'thread';
    setSelectedId(conversationId);
    setMobileChat(true);
    if (!wide) setDetailsChoice(null);
  }

  function backToList() {
    pendingFocus.current = 'list';
    setMobileChat(false);
    setDetailsChoice(null);
  }

  function setDetails(open: boolean) {
    pendingFocus.current = open ? 'details' : 'toggle';
    setDetailsChoice(open);
  }

  return <div ref={inboxRef} className={`${styles.scope} -mx-4 -my-5 flex h-[calc(100dvh-56px)] min-h-0 flex-col overflow-hidden border-t border-line bg-surface sm:-mx-6 lg:-mx-8`}>
    <h1 className="sr-only">Conversaciones</h1>
    {viewingChat && <div className="flex shrink-0 items-center border-b border-line px-3 py-2 lg:hidden">
      <Button size="sm" icon={ArrowLeft} onClick={backToList}>Volver a la lista</Button>
    </div>}
    <div className={clsx('grid min-h-0 flex-1', columns)}>
      <section aria-labelledby={`${id}-title`} className={clsx('min-h-0 min-w-0 flex-col border-r border-line bg-surface', viewingChat ? 'hidden' : 'flex', listBesideChat ? 'lg:flex' : 'lg:hidden')}>
        <div className="flex h-15 shrink-0 items-center justify-between gap-2 border-b border-line-subtle px-4">
          <h2 id={`${id}-title`} className="text-lg font-semibold text-ink">Chats</h2>
          <Button size="sm" onClick={onDemo}>Ver demo</Button>
        </div>
        <div className="shrink-0 space-y-2 border-b border-line-subtle py-2.5">
          <div className="relative px-3">
            <Search size={16} aria-hidden className="pointer-events-none absolute left-6 top-1/2 -translate-y-1/2 text-ink-muted" />
            <input ref={searchRef} type="search" aria-label="Buscar conversaciones" placeholder="Buscar nombre, teléfono o código" value={search} onChange={(event) => setSearch(event.target.value)}
              className="h-10 w-full rounded-full border border-line bg-surface-muted pl-9 pr-4 text-sm text-ink placeholder:text-ink-muted focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-2 focus-visible:outline-accent-line" />
          </div>
          <div role="group" aria-label="Filtrar chats" className="flex gap-1.5 overflow-x-auto px-3 py-0.5 [scrollbar-width:none]">
            {conversationFilters.map((item) => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}
              className={clsx('inline-flex h-8 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full border px-3 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                filter === item.id ? 'border-accent-line bg-accent-soft text-accent-ink' : 'border-line bg-surface text-ink-muted hover:bg-surface-muted hover:text-ink')}>{item.label}</button>)}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          {error && <p role="alert" className="px-4 py-2 text-xs text-danger">{error}</p>}
          {rows === undefined ? <p className="px-4 py-4 text-xs text-ink-muted">Cargando conversaciones…</p>
            : shown.length > 0 ? <ul>{shown.map((row) => <Row key={inboxKey(row)} entry={row} selected={inboxKey(row) === selectedId} now={now} onSelect={select} />)}</ul>
            : <EmptyState title={rows.length ? 'Sin resultados' : 'Aún no hay conversaciones'} description={rows.length ? 'Prueba otra búsqueda u otro filtro.' : 'Aparecerán aquí cuando el asistente registre un contacto o derive una conversación al CRM.'} />}
        </div>
      </section>
      {selected && identity ? <>
        <div className={clsx('min-h-0 min-w-0 flex-col lg:flex', viewingChat && !detailsOpen ? 'flex' : 'hidden')}>
          <LinkedOpportunityChat key={contact ? inboxKey(contact) : JSON.stringify([context!.conversation_id, context!.opportunity_id])} supabase={supabase}
            chatKey={contact ? { contactId: contact.contact_id } : chatKeyOf(context!)} contactName={contactLabel(identity)} sellerName={currentUser?.nombre}
            onCommand={() => setReloadKey((key) => key + 1)}
            header={<RealConversationHeader conversation={context} contact={contact} detailsId={detailsId} detailsOpen={detailsOpen} onToggleDetails={() => setDetails(!detailsOpen)} headingRef={headingRef} toggleRef={toggleRef} />} />
        </div>
        <div id={detailsId} className={clsx('min-h-0 min-w-0 border-l border-line', !detailsOpen ? 'hidden' : viewingChat ? 'block' : 'hidden lg:block')}>
          {detailsOpen && <RealConversationDetails key={contact ? inboxKey(contact) : undefined} conversation={context} contact={contact} supabase={supabase} canQuote={hasPermission(['user'])}
            canCreateOpportunity={hasPermission(['user'])} onOpportunityCreated={() => setReloadKey((key) => key + 1)}
            titleId={`${detailsId}-title`} closeRef={closeRef} onClose={() => setDetails(false)} revision={reloadKey} sellerId={currentUser?.id ?? null} />}
        </div>
      </> : <div className="hidden place-items-center bg-accent-soft p-6 lg:grid"><EmptyState title="Selecciona una conversación" description="Lee el historial y responde al cliente desde aquí." /></div>}
    </div>
  </div>;
}
