-- WhatsApp 1.3: one thread per customer (contact_id), with conversations as episodes.
-- protocol_revision "1.3" adds contact_id to every event, contact.upserted, contact.state and the
-- historical backfill. Agreed in docs/integrations/whatsapp-events-1.3-crm-response.md and
-- whatsapp-events-1.3-crm-closed-history.md. Revisions 1.1 and 1.2 keep their rules unchanged:
-- whatsapp_receive_event hands "1.3" to whatsapp_receive_event_13, which registers the contact and
-- its conversation, handles contact.* and the closed history itself, and delegates everything else
-- to the 1.2 path with contact_id and the historical fields removed.
BEGIN;
CREATE TABLE public.whatsapp_contacts (
  contact_id text PRIMARY KEY CHECK (contact_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  -- From contact.upserted; NULL until it arrives (the thread is created on first sight).
  phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  name text CHECK (length(trim(name)) BETWEEN 1 AND 200),
  revision integer CHECK (revision > 0),
  -- From contact.state; ordered only by state_version.
  state text CHECK (state IN ('ready_to_quote','handed_off','seller_held','qualifying','idle')),
  state_version integer CHECK (state_version > 0),
  progress smallint CHECK (progress BETWEEN 0 AND 100),
  stage text CHECK (stage ~ '^[a-z][a-z0-9_]{0,63}$'),
  state_conversation_id text,
  state_changed_at timestamptz,
  -- The CRM customer, once a live lead.qualified or a CRM opportunity links one.
  customer_id uuid REFERENCES public.clientes(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_contacts_state_fields_check CHECK ((state IS NULL) = (state_version IS NULL) AND (state IS NULL) = (state_changed_at IS NULL))
);
-- Each conversation belongs to exactly one contact (422 contact_mismatch otherwise).
CREATE TABLE public.whatsapp_contact_conversations (
  conversation_id text PRIMARY KEY,
  contact_id text NOT NULL REFERENCES public.whatsapp_contacts(contact_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX whatsapp_contact_conversations_contact_idx ON public.whatsapp_contact_conversations(contact_id);
-- One ownership counter per customer (1.3). The bot starts it above every per-conversation version.
CREATE TABLE public.whatsapp_contact_ownership (
  contact_id text PRIMARY KEY REFERENCES public.whatsapp_contacts(contact_id),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 2147483647),
  owner text NOT NULL CHECK (owner IN ('bot','human')),
  crm_seller_id uuid REFERENCES public.usuarios(id),
  source text,
  release_reason text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_contact_ownership_state_check CHECK ((owner='bot' AND crm_seller_id IS NULL AND source IS NULL)
    OR (owner='human' AND source IN ('clickup','crm') AND release_reason IS NULL))
);
-- Leads that had already ended before the backfill: history only, no customer or opportunity.
CREATE TABLE public.whatsapp_historical_leads (
  external_lead_id text PRIMARY KEY,
  contact_id text NOT NULL REFERENCES public.whatsapp_contacts(contact_id),
  conversation_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('won','lost')),
  closed_at timestamptz NOT NULL,
  content jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX whatsapp_historical_leads_contact_idx ON public.whatsapp_historical_leads(contact_id);
-- Backfilled messages: stored without notifying anyone; content keeps the bot's message fields only.
ALTER TABLE public.whatsapp_messages ADD COLUMN historical boolean NOT NULL DEFAULT false;
DO $grants$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_contacts','whatsapp_contact_conversations','whatsapp_contact_ownership','whatsapp_historical_leads'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated',t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO service_role',t);
  END LOOP;
END $grants$;

CREATE FUNCTION public.whatsapp_receive_event_13(p_event jsonb, p_hash text) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  eid text := p_event->>'event_id'; typ text := p_event->>'type'; cid text := p_event->>'contact_id';
  conv text := p_event->>'conversation_id'; d jsonb := p_event->'data';
  hist boolean := coalesce(p_event->'data'->'historical' = 'true'::jsonb, false);
  idre constant text := '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$';
  uuidre constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  tsre constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$';
  stripped jsonb; result jsonb; old_event public.whatsapp_event_inbox%ROWTYPE;
  h public.whatsapp_handoffs%ROWTYPE; hl public.whatsapp_historical_leads%ROWTYPE;
  episode text; opportunity uuid; v integer; field text; o public.whatsapp_contact_ownership%ROWTYPE;
BEGIN
  -- Envelope: contact_id always; conversation_id on every type except contact.*.
  IF jsonb_typeof(p_event) IS DISTINCT FROM 'object' OR p_event->'schema_version' IS DISTINCT FROM '1'::jsonb
    OR p_event - ARRAY['schema_version','protocol_revision','event_id','contact_id','conversation_id','type','data'] <> '{}'::jsonb
    OR p_event->'protocol_revision' IS DISTINCT FROM '"1.3"'::jsonb
    OR jsonb_typeof(p_event->'event_id') IS DISTINCT FROM 'string' OR eid !~ idre
    OR jsonb_typeof(p_event->'contact_id') IS DISTINCT FROM 'string' OR cid !~ idre
    OR jsonb_typeof(d) IS DISTINCT FROM 'object' OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$'
    OR typ IS NULL OR typ NOT IN ('contact.upserted','contact.state','lead.qualified','message.new','handoff.created','ownership.taken','ownership.released')
    OR (typ LIKE 'contact.%') = (p_event ? 'conversation_id')
    OR (p_event ? 'conversation_id' AND (jsonb_typeof(p_event->'conversation_id') IS DISTINCT FROM 'string' OR conv !~ idre))
  THEN RAISE EXCEPTION 'invalid_event'; END IF;
  -- Historical fields: "historical" is true or absent, on the three backfilled types only.
  IF (d ? 'historical' AND (NOT hist OR typ NOT IN ('lead.qualified','handoff.created','message.new')))
    OR (typ='lead.qualified' AND (hist IS DISTINCT FROM (d ? 'outcome')
      OR (d ? 'outcome' AND (jsonb_typeof(d->'outcome') IS DISTINCT FROM 'string' OR d->>'outcome' NOT IN ('won','lost','open')))
      OR (d ? 'closed_at') IS DISTINCT FROM coalesce(d->>'outcome' IN ('won','lost'), false)))
    OR (typ='handoff.created' AND d ? 'resolved_at' AND NOT hist)
    OR (d ? 'closed_at' AND (jsonb_typeof(d->'closed_at') IS DISTINCT FROM 'string' OR d->>'closed_at' !~ tsre))
    OR (d ? 'resolved_at' AND (jsonb_typeof(d->'resolved_at') IS DISTINCT FROM 'string' OR d->>'resolved_at' !~ tsre))
  THEN RAISE EXCEPTION 'invalid_event'; END IF;
  PERFORM (d->>'closed_at')::timestamptz, (d->>'resolved_at')::timestamptz;
  IF typ='contact.upserted' AND (d - ARRAY['revision','phone','name'] <> '{}'::jsonb
    OR jsonb_typeof(d->'revision') IS DISTINCT FROM 'number' OR d->>'revision' !~ '^[0-9]{1,10}$' OR (d->>'revision')::numeric NOT BETWEEN 1 AND 2147483647
    OR jsonb_typeof(d->'phone') IS DISTINCT FROM 'string' OR d->>'phone' !~ '^\+[1-9][0-9]{7,14}$'
    OR (d ? 'name' AND d->'name'<>'null'::jsonb AND (jsonb_typeof(d->'name') IS DISTINCT FROM 'string' OR length(trim(d->>'name')) NOT BETWEEN 1 AND 200)))
  THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF typ='contact.state' AND (d - ARRAY['state_version','state','progress','stage','conversation_id','changed_at'] <> '{}'::jsonb
    OR jsonb_typeof(d->'state_version') IS DISTINCT FROM 'number' OR d->>'state_version' !~ '^[0-9]{1,10}$' OR (d->>'state_version')::numeric NOT BETWEEN 1 AND 2147483647
    OR jsonb_typeof(d->'state') IS DISTINCT FROM 'string' OR d->>'state' NOT IN ('ready_to_quote','handed_off','seller_held','qualifying','idle')
    OR jsonb_typeof(d->'changed_at') IS DISTINCT FROM 'string' OR d->>'changed_at' !~ tsre
    OR (d ? 'progress' AND d->'progress'<>'null'::jsonb AND (jsonb_typeof(d->'progress') IS DISTINCT FROM 'number' OR d->>'progress' !~ '^[0-9]{1,3}$' OR (d->>'progress')::integer>100))
    OR (d ? 'stage' AND d->'stage'<>'null'::jsonb AND (jsonb_typeof(d->'stage') IS DISTINCT FROM 'string' OR d->>'stage' !~ '^[a-z][a-z0-9_]{0,63}$'))
    OR (d ? 'conversation_id' AND d->'conversation_id'<>'null'::jsonb AND (jsonb_typeof(d->'conversation_id') IS DISTINCT FROM 'string' OR d->>'conversation_id' !~ idre)))
  THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF typ='contact.state' THEN PERFORM (d->>'changed_at')::timestamptz; END IF;

  -- Ownership data is read before the 1.2 path (the customer's counter may answer alone): same rules.
  IF typ IN ('ownership.taken','ownership.released') AND (
    d - CASE WHEN typ='ownership.taken' THEN ARRAY['version','crm_seller_id','source'] ELSE ARRAY['version','reason'] END <> '{}'::jsonb
    OR jsonb_typeof(d->'version') IS DISTINCT FROM 'number' OR d->>'version' !~ '^[0-9]{1,10}$' OR (d->>'version')::numeric NOT BETWEEN 1 AND 2147483647
    OR (typ='ownership.taken' AND (NOT (d ? 'crm_seller_id') OR jsonb_typeof(d->'source') IS DISTINCT FROM 'string' OR d->>'source' NOT IN ('clickup','crm')
      OR (d->'crm_seller_id'<>'null'::jsonb AND (jsonb_typeof(d->'crm_seller_id') IS DISTINCT FROM 'string' OR d->>'crm_seller_id' !~* uuidre))))
    OR (typ='ownership.released' AND (jsonb_typeof(d->'reason') IS DISTINCT FROM 'string'
      OR d->>'reason' NOT IN ('seller_released','sla_expired','customer_new_quote','opportunity_closed')))
  ) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  -- Same integration lock and replay as the 1.2 path.
  PERFORM pg_advisory_xact_lock(174931,1);
  SELECT * INTO old_event FROM public.whatsapp_event_inbox WHERE event_id=eid;
  IF FOUND THEN
    IF old_event.payload_hash<>p_hash THEN RAISE EXCEPTION 'event_conflict'; END IF;
    RETURN old_event.result || CASE WHEN typ LIKE 'contact.%' THEN '{"result":"duplicate"}'::jsonb
      WHEN typ IN ('lead.qualified','message.new') THEN '{"status":"duplicate"}'::jsonb ELSE '{}'::jsonb END;
  END IF;

  -- The thread exists from the first event that names it; each conversation has one contact.
  INSERT INTO public.whatsapp_contacts(contact_id) VALUES(cid) ON CONFLICT DO NOTHING;
  FOREACH episode IN ARRAY array_remove(ARRAY[conv, CASE WHEN typ='contact.state' THEN d->>'conversation_id' END], NULL) LOOP
    INSERT INTO public.whatsapp_contact_conversations(conversation_id,contact_id) VALUES(episode,cid) ON CONFLICT DO NOTHING;
    PERFORM 1 FROM public.whatsapp_contact_conversations WHERE conversation_id=episode AND contact_id=cid;
    IF NOT FOUND THEN RAISE EXCEPTION 'contact_mismatch'; END IF;
  END LOOP;

  IF typ='contact.upserted' THEN
    UPDATE public.whatsapp_contacts SET phone=d->>'phone', name=d->>'name', revision=(d->>'revision')::integer, updated_at=now()
      WHERE contact_id=cid AND (revision IS NULL OR revision<(d->>'revision')::integer);
    result := jsonb_build_object('event_id',eid,'result',CASE WHEN FOUND THEN 'applied' ELSE 'ignored_stale' END);
  ELSIF typ='contact.state' THEN
    UPDATE public.whatsapp_contacts SET state=d->>'state', state_version=(d->>'state_version')::integer,
      progress=(d->>'progress')::smallint, stage=d->>'stage', state_conversation_id=d->>'conversation_id',
      state_changed_at=(d->>'changed_at')::timestamptz, updated_at=now()
      WHERE contact_id=cid AND (state_version IS NULL OR state_version<(d->>'state_version')::integer);
    result := jsonb_build_object('event_id',eid,'result',CASE WHEN FOUND THEN 'applied' ELSE 'ignored_stale' END);
  ELSIF typ='lead.qualified' AND d->>'outcome' IN ('won','lost') THEN
    -- A lead that already ended: kept in the customer's history only.
    stripped := d - ARRAY['historical','outcome','closed_at'];
    IF stripped - ARRAY['lead_id','revision','phone','name','rut','crm_seller_id','title','requirement','customer_type','company','tax_document',
        'purchase_order','service','fulfillment','city','commune','address','use_case','urgency','desired_date','source_number','site','items','ai_summary'] <> '{}'::jsonb
      OR jsonb_typeof(d->'lead_id') IS DISTINCT FROM 'string' OR d->>'lead_id' !~ idre
      OR jsonb_typeof(d->'phone') IS DISTINCT FROM 'string' OR d->>'phone' !~ '^\+[1-9][0-9]{7,14}$'
      OR coalesce(length(trim(d->>'name')),0) NOT BETWEEN 1 AND 200
      OR coalesce(length(trim(d->>'title')),0) NOT BETWEEN 1 AND 200
      OR coalesce(length(trim(d->>'requirement')),0) NOT BETWEEN 1 AND 16000
      OR jsonb_typeof(d->'revision') IS DISTINCT FROM 'number' OR d->>'revision' !~ '^[0-9]{1,10}$' OR (d->>'revision')::numeric NOT BETWEEN 1 AND 2147483647
      OR jsonb_typeof(d->'crm_seller_id') IS DISTINCT FROM 'string' OR d->>'crm_seller_id' !~* uuidre
    THEN RAISE EXCEPTION 'invalid_event'; END IF;
    FOR field IN SELECT jsonb_object_keys(stripped) LOOP
      IF field NOT IN ('revision','site','items','ai_summary') AND jsonb_typeof(stripped->field) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END LOOP;
    PERFORM public.whatsapp_validate_lead12(stripped);
    IF EXISTS(SELECT 1 FROM public.whatsapp_lead_links WHERE external_lead_id=d->>'lead_id') THEN RAISE EXCEPTION 'identity_conflict'; END IF;
    SELECT * INTO hl FROM public.whatsapp_historical_leads WHERE external_lead_id=d->>'lead_id';
    IF FOUND THEN
      IF hl.contact_id<>cid OR hl.conversation_id<>conv OR hl.outcome<>d->>'outcome'
        OR hl.closed_at<>(d->>'closed_at')::timestamptz OR hl.content<>stripped THEN RAISE EXCEPTION 'identity_conflict'; END IF;
    ELSE
      INSERT INTO public.whatsapp_historical_leads(external_lead_id,contact_id,conversation_id,outcome,closed_at,content)
        VALUES(d->>'lead_id',cid,conv,d->>'outcome',(d->>'closed_at')::timestamptz,stripped);
    END IF;
    result := jsonb_build_object('event_id',eid,'status','historical','crm_customer_id',NULL,'crm_opportunity_id',NULL);
  ELSIF typ='handoff.created' AND d ? 'resolved_at' THEN
    -- A handoff that was already resolved: stored resolved, without routing or notification.
    stripped := d - ARRAY['historical','resolved_at'];
    IF stripped - ARRAY['handoff_id','kind','area','reason','priority','description','crm_opportunity_id','postventa_type','crm_seller_id','phone','name'] <> '{}'::jsonb
      OR jsonb_typeof(d->'handoff_id') IS DISTINCT FROM 'string' OR d->>'handoff_id' !~ idre
      OR coalesce(length(trim(d->>'description')),0) NOT BETWEEN 1 AND 16000
      OR coalesce(length(d->>'reason'),0) NOT BETWEEN 1 AND 64 OR d->>'reason' !~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'
      OR coalesce(d->>'priority','') NOT IN ('urgente','alta','media','baja')
      OR NOT coalesce((d->>'kind'='commercial' AND coalesce(d->>'area','') IN ('sales','management'))
        OR (d->>'kind'='operational' AND coalesce(d->>'area','') IN ('finance','scheduling') AND NOT (d ? 'crm_opportunity_id'))
        OR (d->>'kind'='complaint' AND (NOT (d ? 'area') OR d->>'area'='claims')), false)
      OR (d ? 'crm_opportunity_id' AND coalesce(d->>'crm_opportunity_id','') !~* uuidre)
      OR (d ? 'crm_seller_id' AND coalesce(d->>'crm_seller_id','') !~* uuidre)
      OR (d ? 'phone' AND coalesce(d->>'phone','') !~ '^\+[1-9][0-9]{7,14}$')
      OR (d ? 'name' AND coalesce(length(trim(d->>'name')),0) NOT BETWEEN 1 AND 200)
      OR (d ? 'postventa_type' AND (d->>'kind'<>'complaint' OR d->>'postventa_type' NOT IN ('producto_defectuoso','problema_fabricacion','problema_instalacion','dano_transporte','uso_incorrecto','movimiento_terreno','trabajo_adicional','dano_terceros','faltante','defecto','cantidad_adicional','otro')))
    THEN RAISE EXCEPTION 'invalid_event'; END IF;
    IF d ? 'crm_opportunity_id' THEN
      opportunity := (d->>'crm_opportunity_id')::uuid;
      PERFORM 1 FROM public.oportunidades WHERE id=opportunity;
      IF NOT FOUND THEN RAISE EXCEPTION 'invalid_opportunity'; END IF;
    END IF;
    SELECT * INTO h FROM public.whatsapp_handoffs WHERE external_handoff_id=d->>'handoff_id';
    IF FOUND THEN
      IF h.conversation_id<>conv OR h.content<>stripped OR h.state<>'resolved' THEN RAISE EXCEPTION 'identity_conflict'; END IF;
    ELSE
      INSERT INTO public.whatsapp_handoffs(external_handoff_id,conversation_id,content,kind,protocol_revision,opportunity_id,state,state_changed_at)
        VALUES(d->>'handoff_id',conv,stripped,d->>'kind','1.2',opportunity,'resolved',(d->>'resolved_at')::timestamptz) RETURNING * INTO h;
    END IF;
    result := jsonb_build_object('event_id',eid,'external_handoff_id',h.external_handoff_id,'crm_case_id',NULL,
      'crm_opportunity_id',h.opportunity_id,'status','historical');
  ELSIF typ IN ('ownership.taken','ownership.released')
    AND EXISTS(SELECT 1 FROM public.whatsapp_contact_ownership WHERE contact_id=cid AND version>=(d->>'version')::integer) THEN
    -- The customer's counter decides: not newer than it, the event changes nothing and answers the
    -- customer's current state, whatever conversation it names. Same version, other state: conflict.
    SELECT * INTO o FROM public.whatsapp_contact_ownership WHERE contact_id=cid FOR UPDATE;
    IF o.version=(d->>'version')::integer AND (o.owner IS DISTINCT FROM CASE WHEN typ='ownership.taken' THEN 'human' ELSE 'bot' END
      OR o.crm_seller_id IS DISTINCT FROM (d->>'crm_seller_id')::uuid OR o.source IS DISTINCT FROM d->>'source'
      OR o.release_reason IS DISTINCT FROM d->>'reason') THEN RAISE EXCEPTION 'ownership_conflict'; END IF;
    result := jsonb_build_object('event_id',eid,'ownership_version',o.version,'owner',o.owner,'crm_seller_id',o.crm_seller_id,'source',o.source);
  ELSE
    -- Everything else is the 1.2 event without contact_id and its backfill fields; any backfill
    -- field the type does not take stays in and the 1.2 path rejects it.
    stripped := d - CASE WHEN typ='lead.qualified' THEN ARRAY['historical','outcome'] ELSE ARRAY['historical'] END;
    IF hist AND typ='lead.qualified' THEN PERFORM set_config('whatsapp.quiet','on',true); END IF;
    result := public.whatsapp_receive_event((p_event - 'contact_id') || jsonb_build_object('protocol_revision','1.2','data',stripped),p_hash);
    PERFORM set_config('whatsapp.quiet','',true);
    IF typ='lead.qualified' THEN
      UPDATE public.whatsapp_contacts SET customer_id=(result->>'crm_customer_id')::uuid, updated_at=now()
        WHERE contact_id=cid AND customer_id IS NULL;
    ELSIF typ='message.new' AND hist AND result->>'status'='created' THEN
      UPDATE public.whatsapp_messages SET historical=true WHERE id=(result->>'crm_message_id')::uuid;
    ELSIF typ IN ('ownership.taken','ownership.released') THEN
      v := (d->>'version')::integer;
      INSERT INTO public.whatsapp_contact_ownership(contact_id,version,owner,crm_seller_id,source,release_reason)
        VALUES(cid,v,CASE WHEN typ='ownership.taken' THEN 'human' ELSE 'bot' END,
          CASE WHEN typ='ownership.taken' THEN (d->>'crm_seller_id')::uuid END,
          CASE WHEN typ='ownership.taken' THEN d->>'source' END,
          CASE WHEN typ='ownership.released' THEN d->>'reason' END)
        ON CONFLICT(contact_id) DO UPDATE SET version=excluded.version,owner=excluded.owner,crm_seller_id=excluded.crm_seller_id,
          source=excluded.source,release_reason=excluded.release_reason,updated_at=now()
        WHERE whatsapp_contact_ownership.version<excluded.version;
      -- Answer with the customer's state; the inbox keeps the same answer for replays.
      SELECT * INTO o FROM public.whatsapp_contact_ownership WHERE contact_id=cid;
      result := jsonb_build_object('event_id',eid,'ownership_version',o.version,'owner',o.owner,'crm_seller_id',o.crm_seller_id,'source',o.source);
      UPDATE public.whatsapp_event_inbox SET result=jsonb_build_object('event_id',eid,'ownership_version',o.version,'owner',o.owner,
        'crm_seller_id',o.crm_seller_id,'source',o.source) WHERE event_id=eid;
    END IF;
    -- The 1.2 path already recorded the event in the inbox.
    RETURN result;
  END IF;
  INSERT INTO public.whatsapp_event_inbox(event_id,payload_hash,event_type,result) VALUES(eid,p_hash,typ,result);
  RETURN result;
END $function$;
REVOKE ALL ON FUNCTION public.whatsapp_receive_event_13(jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_receive_event_13(jsonb,text) TO service_role;

CREATE FUNCTION pg_temp.patch(source text, old_text text, new_text text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF position(old_text IN source)=0 OR position(old_text IN substring(source FROM position(old_text IN source)+length(old_text)))>0 THEN
    RAISE EXCEPTION 'whatsapp 1.3 prerequisite function drift';
  END IF;
  RETURN replace(source,old_text,new_text);
END $$;

DO $migration$
DECLARE body text;
BEGIN
  SELECT pg_get_functiondef('public.whatsapp_receive_event(jsonb,text)'::regprocedure) INTO body;
  -- Ingress: "1.3" goes to its own function before the 1.1/1.2 envelope check.
  body := pg_temp.patch(body,$old$IF jsonb_typeof(p_event) IS DISTINCT FROM 'object' OR p_event->'schema_version'$old$,
    $new$IF p_event->>'protocol_revision'='1.3' THEN RETURN public.whatsapp_receive_event_13(p_event,p_hash); END IF;
  IF jsonb_typeof(p_event) IS DISTINCT FROM 'object' OR p_event->'schema_version'$new$);
  -- A backfilled open lead (whatsapp.quiet, set by the 1.3 path) notifies nobody.
  body := pg_temp.patch(body,$old$INSERT INTO public.notificaciones(usuario_id,mensaje,tipo,entidad_relacionada,link_url)$old$,
    $new$IF coalesce(current_setting('whatsapp.quiet',true),'')<>'on' THEN INSERT INTO public.notificaciones(usuario_id,mensaje,tipo,entidad_relacionada,link_url)$new$);
  body := pg_temp.patch(body,$old$'/ventas/'||opportunity::text);$old$,$new$'/ventas/'||opportunity::text); END IF;$new$);
  EXECUTE body;
END $migration$;
COMMIT;
