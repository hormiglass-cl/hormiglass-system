\set ON_ERROR_STOP on
-- T2a only: durable preparation, never transport or optimistic ownership/history.
CREATE FUNCTION pg_temp.ok(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'assertion: %',label; END IF; END $$;
-- Public interface probe: RED must fail for the missing preparation contract.
SELECT pg_temp.ok(to_regprocedure('public.whatsapp_message_send_prepare(uuid,uuid,text)') IS NOT NULL,'message.send preparation RPC exists');
CREATE FUNCTION pg_temp.prepare(auth_id text, op uuid, cid uuid, content text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',auth_id,false);
  SET LOCAL ROLE authenticated;
  r := public.whatsapp_message_send_prepare(op,cid,content);
  SET LOCAL ROLE NONE;
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.snapshot() RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('intents',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY client_message_id),'[]') FROM public.whatsapp_message_send_intents x),
 'ownership',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY conversation_id),'[]') FROM public.whatsapp_ownership x),
 'messages',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id),'[]') FROM public.whatsapp_messages x),
 'commands',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY event_id),'[]') FROM public.whatsapp_crm_outbox x),
 'notifications',(SELECT count(*) FROM public.notificaciones)) $$;
CREATE FUNCTION pg_temp.refuse(auth_id text, op uuid, cid uuid, content text, expected text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE before_state jsonb := pg_temp.snapshot();
BEGIN
  BEGIN
    PERFORM pg_temp.prepare(auth_id,op,cid,content);
    RAISE EXCEPTION 'expected rejection';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>expected THEN RAISE EXCEPTION 'expected %, got %',expected,SQLERRM; END IF; END;
  RESET ROLE;
  PERFORM pg_temp.ok(before_state=pg_temp.snapshot(),'rejected call leaves all stored state unchanged: '||expected);
END $$;
SELECT opportunity_id AS op FROM whatsapp_lead_links WHERE conversation_id='chat-cmd' \gset
SELECT opportunity_id AS other_op FROM whatsapp_lead_links WHERE conversation_id='history-chat' \gset
\set seller '50000000-0000-4000-8000-000000000001'
\set other '50000000-0000-4000-8000-000000000002'
\set admin '50000000-0000-4000-8000-000000000003'
\set cid '60000000-0000-4000-8000-000000000001'
SELECT pg_temp.refuse('',:'op',:'cid','hello','forbidden');
SELECT pg_temp.refuse('50000000-0000-4000-8000-000000000005',:'op',:'cid','hello','forbidden');
SELECT pg_temp.refuse('50000000-0000-4000-8000-000000000004',:'op',:'cid','hello','forbidden');
SELECT pg_temp.refuse(:'other',:'op',:'cid','hello','forbidden');
SELECT pg_temp.refuse(:'seller',gen_random_uuid(),:'cid','hello','chat_not_linked');
SELECT pg_temp.refuse(:'seller',:'op',NULL,'hello','invalid_client_message_id');
SELECT pg_temp.refuse(:'seller',:'op',:'cid',NULL,'invalid_text');
SELECT pg_temp.refuse(:'seller',:'op',:'cid','','invalid_text');
SELECT pg_temp.refuse(:'seller',:'op',:'cid',repeat('界',4097),'invalid_text');
SELECT pg_temp.snapshot()-'intents' AS before_prep \gset
SELECT pg_temp.prepare(:'seller',:'op',:'cid',E'  "Hola" \\ línea\n界 😀  ') AS prepared \gset
SELECT (:'prepared'::jsonb->>'body') AS body \gset
SELECT pg_temp.ok(:'prepared'::jsonb-'body'=jsonb_build_object('event_id',:'prepared'::jsonb->>'event_id','reused',false),'return shape');
SELECT pg_temp.ok(:'prepared'::jsonb->>'event_id' ~ '^crm-[0-9a-f-]{36}$','server event ID');
SELECT pg_temp.ok(:'body'::jsonb=jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id',:'prepared'::jsonb->>'event_id','type','message.send','occurred_at',:'body'::jsonb->>'occurred_at','data',jsonb_build_object('crm_opportunity_id',:'op','crm_seller_id','40000000-0000-4000-8000-000000000001','client_message_id',:'cid','ownership_version',6,'text',E'  "Hola" \\ línea\n界 😀  ')),'one message.send, exact text, CRM seller and base snapshot');
SELECT pg_temp.ok(:'body'::jsonb->>'occurred_at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$','server UTC timestamp');
SELECT pg_temp.ok(pg_temp.snapshot()-'intents'=:'before_prep'::jsonb,'preparation changes no ownership, history, command or notification');
SELECT pg_temp.ok((SELECT body=:'body' AND convert_to(body,'UTF8')=convert_to(:'body','UTF8') FROM whatsapp_message_send_intents WHERE client_message_id=:'cid'),'persisted exact UTF-8 serialization');
-- Replay retains original timestamp and version even after CRM ownership advances.
UPDATE whatsapp_ownership SET version=7 WHERE conversation_id='chat-cmd';
SELECT pg_temp.ok(pg_temp.prepare(:'seller',:'op',:'cid',E'  "Hola" \\ línea\n界 😀  ')=jsonb_set(:'prepared'::jsonb,'{reused}','true'),'exact immutable replay after ownership change');
SELECT pg_temp.refuse(:'seller',:'op',:'cid','different','client_message_id_conflict');
SELECT pg_temp.refuse(:'admin',:'op',:'cid',E'  "Hola" \\ línea\n界 😀  ','forbidden');
SELECT pg_temp.refuse(:'admin',:'other_op',:'cid','different','forbidden');
UPDATE oportunidades SET asignado_a='40000000-0000-4000-8000-000000000002' WHERE id=:'op';
SELECT pg_temp.refuse(:'seller',:'op',:'cid',E'  "Hola" \\ línea\n界 😀  ','forbidden');
UPDATE oportunidades SET asignado_a='40000000-0000-4000-8000-000000000001' WHERE id=:'op';
UPDATE usuarios SET activo=false WHERE id='40000000-0000-4000-8000-000000000001';
SELECT pg_temp.refuse(:'seller',:'op',:'cid',E'  "Hola" \\ línea\n界 😀  ','forbidden');
UPDATE usuarios SET activo=true WHERE id='40000000-0000-4000-8000-000000000001';
SELECT pg_temp.refuse(:'admin',:'other_op',:'cid','different','forbidden');
-- Admin sends as themselves; unknown ownership is zero, whitespace and Unicode count as characters.
SELECT pg_temp.prepare(:'admin',:'other_op',gen_random_uuid(),' ') AS minimum \gset
SELECT pg_temp.ok((:'minimum'::jsonb->>'body')::jsonb->'data'@>'{"text":" ","ownership_version":0,"crm_seller_id":"40000000-0000-4000-8000-000000000003"}','admin own seller and unknown base zero, one space accepted');
SELECT pg_temp.prepare(:'seller',:'op',gen_random_uuid(),repeat('界',4096)) AS maximum \gset
SELECT pg_temp.ok(length((:'maximum'::jsonb->>'body')::jsonb->'data'->>'text')=4096,'4096 Unicode characters accepted, not byte limit');
-- Same actor cannot rebind a stable ID to another authorized opportunity.
SELECT pg_temp.prepare(:'admin',:'op','60000000-0000-4000-8000-000000000002','admin') AS admin_prep \gset
SELECT pg_temp.refuse(:'admin',:'other_op','60000000-0000-4000-8000-000000000002','admin','client_message_id_conflict');
-- No client or service writes, and no browser table reads. Only the checked RPC inserts.
DO $$ DECLARE r text; privilege text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  FOREACH privilege IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
   PERFORM pg_temp.ok(NOT has_table_privilege(r,'public.whatsapp_message_send_intents',privilege),r||' cannot '||privilege);
  END LOOP;
 END LOOP;
 PERFORM pg_temp.ok(NOT has_table_privilege('authenticated','public.whatsapp_message_send_intents','SELECT'),'no direct browser read');
 PERFORM pg_temp.ok(NOT has_table_privilege('anon','public.whatsapp_message_send_intents','SELECT'),'no anonymous read');
 PERFORM pg_temp.ok(NOT has_function_privilege('anon','public.whatsapp_message_send_prepare(uuid,uuid,text)','EXECUTE'),'no anonymous RPC');
 PERFORM pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid='public.whatsapp_message_send_intents'::regclass),'RLS enabled');
END $$;
SELECT set_config('request.jwt.claim.sub','',false);
