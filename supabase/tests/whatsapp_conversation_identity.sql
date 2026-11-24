\set ON_ERROR_STOP on
-- 1.2d T2: a handed-off conversation without a linked opportunity is identified by the bot's
-- conversation_id. Only the open handoff's routed seller or an admin may act on it.
CREATE FUNCTION pg_temp.ok(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'assertion: %',label; END IF; END $$;
-- Public interface probe: RED fails here before the conversation-keyed functions exist.
SELECT pg_temp.ok(to_regprocedure('public.whatsapp_conversation_chat_state(text)') IS NOT NULL
  AND to_regprocedure('public.whatsapp_conversation_chat_command(text,text)') IS NOT NULL
  AND to_regprocedure('public.whatsapp_conversation_message_send_prepare(text,uuid,text)') IS NOT NULL
  AND to_regprocedure('public.whatsapp_conversation_messages(text)') IS NOT NULL,'conversation-keyed functions exist');
CREATE FUNCTION pg_temp.receive(e jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN SET LOCAL ROLE service_role; r := public.whatsapp_receive_event(e,repeat(md5(e::text),2)); SET LOCAL ROLE NONE; RETURN r; END $$;
CREATE FUNCTION pg_temp.h12(eid text, conv text, data jsonb) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id',eid,'type','handoff.created','conversation_id',conv,
   'data','{"kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"Wants a person"}'::jsonb||data) $$;
-- Calls a browser RPC as the given auth user, the way PostgREST does.
CREATE FUNCTION pg_temp.call(auth_id text, sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',auth_id,false);
  SET LOCAL ROLE authenticated; EXECUTE sql INTO r; SET LOCAL ROLE NONE;
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.stored() RETURNS text LANGUAGE sql AS $$
 SELECT jsonb_build_array(
  (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY event_id),'[]') FROM whatsapp_crm_outbox x),
  (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY client_message_id),'[]') FROM whatsapp_message_send_intents x),
  (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY conversation_id),'[]') FROM whatsapp_ownership x))::text $$;
CREATE FUNCTION pg_temp.refuse(auth_id text, sql text, expected text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE before_state text := pg_temp.stored();
BEGIN
  BEGIN PERFORM pg_temp.call(auth_id,sql); RAISE EXCEPTION 'expected %',expected;
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>expected THEN RAISE EXCEPTION 'expected %, got %',expected,SQLERRM; END IF; END;
  RESET ROLE;
  PERFORM pg_temp.ok(before_state=pg_temp.stored(),'refusal writes nothing: '||expected||' '||sql);
END $$;
CREATE FUNCTION pg_temp.result(eid text, http integer, response jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN SET LOCAL ROLE service_role; r := public.whatsapp_chat_command_result(eid,http,response,1); SET LOCAL ROLE NONE; RETURN r; END $$;
CREATE FUNCTION pg_temp.data_keys(body text) RETURNS text[] LANGUAGE sql AS $$ SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys((body::jsonb)->'data') k $$;

-- The shared fixture schema predates oportunidades.perdida_at, which the Conversations list reads.
ALTER TABLE oportunidades ADD COLUMN IF NOT EXISTS perdida_at timestamptz;
INSERT INTO usuarios(id,nombre,email,rol,activo,auth_id) VALUES
 ('70000000-0000-4000-8000-000000000001','Routed seller','cid-routed@example.invalid','user',true,'71000000-0000-4000-8000-000000000001'),
 ('70000000-0000-4000-8000-000000000002','Other seller','cid-other@example.invalid','user',true,'71000000-0000-4000-8000-000000000002'),
 ('70000000-0000-4000-8000-000000000003','Cid admin','cid-admin@example.invalid','admin',true,'71000000-0000-4000-8000-000000000003'),
 ('70000000-0000-4000-8000-000000000004','Cid finance','cid-finance@example.invalid','finanzas',true,'71000000-0000-4000-8000-000000000004'),
 ('70000000-0000-4000-8000-000000000005','Cid inactive','cid-inactive@example.invalid','user',false,'71000000-0000-4000-8000-000000000005');
\set routed '71000000-0000-4000-8000-000000000001'
\set other '71000000-0000-4000-8000-000000000002'
\set admin '71000000-0000-4000-8000-000000000003'
\set finance '71000000-0000-4000-8000-000000000004'
\set inactive '71000000-0000-4000-8000-000000000005'

-- A handoff without an opportunity, its re-escalation, one without a name, and a linked conversation with a handoff.
SELECT pg_temp.receive(pg_temp.h12('cid-1','cid-chat','{"handoff_id":"cid-h1","crm_seller_id":"70000000-0000-4000-8000-000000000001","phone":"+56920000001","name":"Carla Cliente"}'));
SELECT pg_temp.receive(pg_temp.h12('cid-2','cid-chat','{"handoff_id":"cid-h2","crm_seller_id":"70000000-0000-4000-8000-000000000001","phone":"+56920000001","name":"Carla Cliente"}'));
SELECT pg_temp.receive(pg_temp.h12('cid-3','cid-noname','{"handoff_id":"cid-h3","crm_seller_id":"70000000-0000-4000-8000-000000000002","phone":"+56920000003"}'));
SELECT pg_temp.receive(jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id','cid-lead','type','lead.qualified','conversation_id','cid-linked',
 'data',jsonb_build_object('lead_id','cid-lead','revision',1,'phone','+56920000004','name','Linked Cliente','rut','cid-rut','crm_seller_id','70000000-0000-4000-8000-000000000001','title','Linked','requirement','Glass'))) AS lead \gset
SELECT pg_temp.receive(pg_temp.h12('cid-4','cid-linked','{"handoff_id":"cid-h4","crm_seller_id":"70000000-0000-4000-8000-000000000001","phone":"+56920000004"}'));
SELECT :'lead'::jsonb->>'crm_opportunity_id' AS linked_op \gset
INSERT INTO whatsapp_messages(external_message_id,conversation_id,content) VALUES
 ('cid-m1','cid-chat','{"direction":"inbound","sender":"customer","text":"Necesito ayuda","sent_at":"2026-11-24T10:00:00Z"}'),
 ('cid-m2','cid-chat','{"direction":"outbound","sender":"bot","text":"Te derivo","sent_at":"2026-11-24T10:01:00Z"}');

-- The seller notification of a handoff without an opportunity selects its conversation, also on re-escalation.
SELECT pg_temp.ok((SELECT array_agg(link_url ORDER BY mensaje)='{/conversaciones?conversacion=cid-chat,/conversaciones?conversacion=cid-chat}'
  FROM notificaciones WHERE usuario_id='70000000-0000-4000-8000-000000000001' AND link_url LIKE '/conversaciones%'),'notification links select the conversation');
SELECT pg_temp.ok((SELECT link_url='/ventas/'||:'linked_op' FROM notificaciones n JOIN whatsapp_handoff_notifications w ON w.notification_id=n.id WHERE w.external_handoff_id='cid-h4'),'linked handoff keeps its opportunity link');

-- List: any active user sees the handoff-only conversations once, keyed by conversation, assigned to the routed seller.
SELECT pg_temp.call(:'finance','SELECT public.whatsapp_conversations()') AS list \gset
SELECT pg_temp.ok((SELECT count(*)=1 FROM jsonb_array_elements(:'list'::jsonb) r WHERE r->>'conversation_id'='cid-chat'),'re-escalation listed once');
SELECT pg_temp.ok((SELECT r FROM jsonb_array_elements(:'list'::jsonb) r WHERE r->>'conversation_id'='cid-chat')
  = '{"opportunity_id":null,"conversation_id":"cid-chat","code":null,"title":null,"contact_name":"Carla Cliente","phone":"+56920000001","assigned_name":"Routed seller","lost":false,"owner":"bot","holder_name":null,"last_message":{"text":"Te derivo","sender":"bot","direction":"outbound","sent_at":"2026-11-24T10:01:00Z"}}'::jsonb,
  'handoff-only row: '||:'list');
SELECT pg_temp.ok((SELECT r->'contact_name'='null'::jsonb AND r->>'phone'='+56920000003' AND r->>'assigned_name'='Other seller' AND r->'last_message'='null'::jsonb
  FROM jsonb_array_elements(:'list'::jsonb) r WHERE r->>'conversation_id'='cid-noname'),'name is optional');
SELECT pg_temp.ok((SELECT count(*)=1 AND bool_and(r->>'opportunity_id'=:'linked_op' AND r->>'code' IS NOT NULL AND r->>'contact_name'='Linked Cliente')
  FROM jsonb_array_elements(:'list'::jsonb) r WHERE r->>'conversation_id'='cid-linked'),'linked conversation listed once, by its opportunity');
SELECT pg_temp.ok((SELECT bool_and(ARRAY(SELECT jsonb_object_keys(r) ORDER BY 1)='{assigned_name,code,contact_name,conversation_id,holder_name,last_message,lost,opportunity_id,owner,phone,title}')
  FROM jsonb_array_elements(:'list'::jsonb) r),'every row has the same keys, with conversation_id');
SELECT pg_temp.ok((SELECT bool_and(r->>'conversation_id' IS NOT NULL) AND count(*)=count(DISTINCT r->>'conversation_id') FROM jsonb_array_elements(:'list'::jsonb) r),'every row has its own conversation_id');
SELECT pg_temp.refuse('','SELECT public.whatsapp_conversations()','forbidden');

-- State: readable by any active user; only the routed seller or an admin may take.
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('cid-chat')$q$)
  = '{"ownership_version":0,"owner":"bot","source":null,"holder_crm_seller_id":null,"holder_name":null,"can_take":true,"can_release":false,"last_command":null}'::jsonb,'routed seller may take');
SELECT pg_temp.ok((pg_temp.call(:'other',$q$SELECT public.whatsapp_conversation_chat_state('cid-chat')$q$)->>'can_take')::boolean=false,'other seller may not take');
SELECT pg_temp.ok((pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_chat_state('cid-chat')$q$)->>'can_take')::boolean,'admin may take');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('cid-linked')$q$) IS NULL,'linked conversation has no conversation-keyed state');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('cid-unknown')$q$) IS NULL,'unknown conversation');
SELECT pg_temp.refuse('',$q$SELECT public.whatsapp_conversation_chat_state('cid-chat')$q$,'forbidden');

-- Commands: refused exactly like the opportunity path; the outbox row has no opportunity.
SELECT pg_temp.refuse(:'other',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.take')$q$,'forbidden');
SELECT pg_temp.refuse(:'finance',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.take')$q$,'forbidden');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.close')$q$,'invalid_command');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.release')$q$,'chat_not_taken');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('cid-linked','chat.take')$q$,'chat_not_linked');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('cid-unknown','chat.take')$q$,'chat_not_linked');
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.take')$q$) AS take \gset
SELECT pg_temp.ok(pg_temp.data_keys(:'take'::jsonb->>'body')='{conversation_id,crm_seller_id,ownership_version}','take carries conversation_id, not crm_opportunity_id');
SELECT pg_temp.ok(((:'take'::jsonb->>'body')::jsonb->'data')='{"conversation_id":"cid-chat","crm_seller_id":"70000000-0000-4000-8000-000000000001","ownership_version":0}'::jsonb
  AND ((:'take'::jsonb->>'body')::jsonb-'occurred_at'-'event_id'-'data')='{"schema_version":1,"protocol_revision":"1.2","type":"chat.take"}'::jsonb
  AND (:'take'::jsonb->>'body')::jsonb->>'event_id'=:'take'::jsonb->>'event_id','take envelope: '||:'take');
SELECT pg_temp.ok((SELECT opportunity_id IS NULL AND conversation_id='cid-chat' AND status='sending' AND body=:'take'::jsonb->>'body' AND actor_id='70000000-0000-4000-8000-000000000001'
  FROM whatsapp_crm_outbox WHERE event_id=:'take'::jsonb->>'event_id'),'outbox row keyed by conversation');
SELECT pg_temp.refuse(:'admin',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.take')$q$,'command_in_progress');
SELECT pg_temp.ok(pg_temp.result(:'take'::jsonb->>'event_id',200,'{"result":"applied","ownership_version":1}')->>'status'='applied','service records the result');
SELECT pg_temp.ok((SELECT owner='human' AND crm_seller_id='70000000-0000-4000-8000-000000000001' AND version=1 FROM whatsapp_ownership WHERE conversation_id='cid-chat'),'confirmed take moves ownership');
SELECT pg_temp.ok(pg_temp.call(:'other',$q$SELECT public.whatsapp_conversation_chat_state('cid-chat')$q$)-'last_command'
  = '{"ownership_version":1,"owner":"human","source":"crm","holder_crm_seller_id":"70000000-0000-4000-8000-000000000001","holder_name":"Routed seller","can_take":false,"can_release":false}'::jsonb,'others see the holder');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('cid-chat')$q$)->'last_command'->>'status'='applied','last command shown');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.take')$q$,'already_holder');
SELECT pg_temp.refuse(:'other',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.release')$q$,'not_holder');
-- An admin releases on the holder's behalf.
SELECT pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_chat_command('cid-chat','chat.release')$q$) AS rel \gset
SELECT pg_temp.ok(((:'rel'::jsonb->>'body')::jsonb->'data')='{"conversation_id":"cid-chat","crm_seller_id":"70000000-0000-4000-8000-000000000001","ownership_version":1}'::jsonb,'admin release keeps the holder');
-- 422 unknown_conversation stops: rejected, never retried, nothing moves.
SELECT pg_temp.ok(pg_temp.result(:'rel'::jsonb->>'event_id',422,'{"error":"unknown_conversation"}') @> '{"status":"rejected","error_code":"unknown_conversation","owner":"human","ownership_version":1}','unknown_conversation is a stop');

-- message.send: same rules; data carries conversation_id.
SELECT pg_temp.refuse(:'other',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat','72000000-0000-4000-8000-000000000001','Hola')$q$,'forbidden');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-linked','72000000-0000-4000-8000-000000000001','Hola')$q$,'chat_not_linked');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat','72000000-0000-4000-8000-000000000001','')$q$,'invalid_text');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat',NULL,'Hola')$q$,'invalid_client_message_id');
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat','72000000-0000-4000-8000-000000000001','Hola "Carla"')$q$) AS send \gset
SELECT pg_temp.ok(((:'send'::jsonb->>'body')::jsonb->'data')='{"conversation_id":"cid-chat","crm_seller_id":"70000000-0000-4000-8000-000000000001","client_message_id":"72000000-0000-4000-8000-000000000001","ownership_version":1,"text":"Hola \"Carla\""}'::jsonb
  AND pg_temp.data_keys(:'send'::jsonb->>'body')='{client_message_id,conversation_id,crm_seller_id,ownership_version,text}'
  AND ((:'send'::jsonb->>'body')::jsonb-'occurred_at'-'event_id'-'data')='{"schema_version":1,"protocol_revision":"1.2","type":"message.send"}'::jsonb
  AND :'send'::jsonb->>'reused'='false','message.send by conversation: '||:'send');
SELECT pg_temp.ok((SELECT opportunity_id IS NULL AND conversation_id='cid-chat' AND body=:'send'::jsonb->>'body' FROM whatsapp_message_send_intents WHERE client_message_id='72000000-0000-4000-8000-000000000001'),'intent keyed by conversation');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat','72000000-0000-4000-8000-000000000001','Hola "Carla"')$q$)
  = jsonb_set(:'send'::jsonb,'{reused}','true'),'retry resends the same bytes');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat','72000000-0000-4000-8000-000000000001','Otro')$q$,'client_message_id_conflict');
SELECT pg_temp.refuse(:'admin',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat','72000000-0000-4000-8000-000000000001','Hola "Carla"')$q$,'forbidden');
SELECT pg_temp.ok(pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_message_send_prepare('cid-chat','72000000-0000-4000-8000-000000000002','Admin')$q$)->>'reused'='false','admin may send');

-- History by conversation: any active user reads it, like the opportunity history.
SELECT pg_temp.ok(jsonb_path_query_array(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_messages('cid-chat')$q$),'$[*].message_id')='["cid-m1","cid-m2"]','routed seller reads the history');
SELECT pg_temp.ok(jsonb_path_query_array(pg_temp.call(:'other',$q$SELECT public.whatsapp_conversation_messages('cid-chat')$q$),'$[*].message_id')='["cid-m1","cid-m2"]','another active seller reads the history');
SELECT pg_temp.refuse(:'inactive',$q$SELECT public.whatsapp_conversation_messages('cid-chat')$q$,'forbidden');
SELECT pg_temp.refuse('',$q$SELECT public.whatsapp_conversation_messages('cid-chat')$q$,'forbidden');
DO $$ BEGIN SET LOCAL ROLE anon; PERFORM public.whatsapp_conversation_messages('cid-chat'); RAISE EXCEPTION 'anon must not execute';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
RESET ROLE;
SELECT pg_temp.ok(pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_messages('cid-chat')$q$)->0
  = '{"message_id":"cid-m1","direction":"inbound","sender":"customer","text":"Necesito ayuda","sent_at":"2026-11-24T10:00:00Z","crm_seller_id":null,"seller_name":null}'::jsonb,'history record shape');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_messages('cid-linked')$q$) IS NULL,'linked conversation history stays on the opportunity');

-- A linked conversation still uses the opportunity path, unchanged: crm_opportunity_id in data.
SELECT pg_temp.ok(pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_state(%L)',:'linked_op'))->>'can_take'='true','opportunity state unchanged');
SELECT pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_command(%L,%L)',:'linked_op','chat.take')) AS optake \gset
SELECT pg_temp.ok(pg_temp.data_keys(:'optake'::jsonb->>'body')='{crm_opportunity_id,crm_seller_id,ownership_version}'
  AND (SELECT opportunity_id::text=:'linked_op' FROM whatsapp_crm_outbox WHERE event_id=:'optake'::jsonb->>'event_id'),'opportunity take unchanged');
SELECT pg_temp.call(:'routed',format('SELECT public.whatsapp_message_send_prepare(%L,%L,%L)',:'linked_op','72000000-0000-4000-8000-000000000003','Hola')) AS opsend \gset
SELECT pg_temp.ok(pg_temp.data_keys(:'opsend'::jsonb->>'body')='{client_message_id,crm_opportunity_id,crm_seller_id,ownership_version,text}','opportunity send unchanged');
SELECT pg_temp.ok(jsonb_array_length(pg_temp.call(:'other',format('SELECT public.whatsapp_opportunity_messages(%L)',:'linked_op')))=0,'opportunity history unchanged');

-- Grants: browser functions for authenticated only.
SELECT pg_temp.ok(bool_and(has_function_privilege('authenticated',f,'EXECUTE') AND NOT has_function_privilege('anon',f,'EXECUTE')),'grants')
  FROM unnest(ARRAY['public.whatsapp_conversation_chat_state(text)','public.whatsapp_conversation_chat_command(text,text)',
    'public.whatsapp_conversation_message_send_prepare(text,uuid,text)','public.whatsapp_conversation_messages(text)','public.whatsapp_conversations()']) f;
RESET ROLE;
