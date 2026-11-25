\set ON_ERROR_STOP on
-- 1.2d T3: CRM -> bot handoff.acknowledged / handoff.resolved through the chat command outbox.
-- The handoff state moves only after a recorded 200; 409/422 stop and leave it unchanged.
CREATE FUNCTION pg_temp.ok(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'assertion: %',label; END IF; END $$;
-- Public interface probe: RED fails here before the handoff command functions exist.
SELECT pg_temp.ok(to_regprocedure('public.whatsapp_handoff_command(uuid,text)') IS NOT NULL
  AND to_regprocedure('public.whatsapp_conversation_handoff_command(text,text)') IS NOT NULL,'handoff command functions exist');
CREATE FUNCTION pg_temp.receive(e jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN SET LOCAL ROLE service_role; r := public.whatsapp_receive_event(e,repeat(md5(e::text),2)); SET LOCAL ROLE NONE; RETURN r; END $$;
CREATE FUNCTION pg_temp.h12(eid text, conv text, data jsonb) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id',eid,'type','handoff.created','conversation_id',conv,
   'data','{"kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"Wants a person"}'::jsonb||data) $$;
CREATE FUNCTION pg_temp.lead(eid text, conv text, phone text) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id',eid,'type','lead.qualified','conversation_id',conv,
   'data',jsonb_build_object('lead_id',eid,'revision',1,'phone',phone,'name','Cliente '||conv,'rut',eid||'-rut',
     'crm_seller_id','80000000-0000-4000-8000-000000000001','title','Closure '||conv,'requirement','Glass')) $$;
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
  (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY conversation_id),'[]') FROM whatsapp_ownership x),
  (SELECT coalesce(jsonb_agg(jsonb_build_array(external_handoff_id,state,state_changed_at) ORDER BY external_handoff_id),'[]') FROM whatsapp_handoffs))::text $$;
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
CREATE FUNCTION pg_temp.state(handoff text) RETURNS text LANGUAGE sql AS $$ SELECT state FROM whatsapp_handoffs WHERE external_handoff_id=handoff $$;
CREATE FUNCTION pg_temp.keys(j jsonb) RETURNS text[] LANGUAGE sql AS $$ SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(j) k $$;
-- The exact event: envelope keys, type, and data {handoff_id, crm_seller_id} only.
CREATE FUNCTION pg_temp.event_ok(prepared jsonb, kind text, handoff text, seller text) RETURNS boolean LANGUAGE sql AS $$
 SELECT pg_temp.keys((prepared->>'body')::jsonb)='{data,event_id,occurred_at,protocol_revision,schema_version,type}'
   AND ((prepared->>'body')::jsonb-'occurred_at'-'event_id'-'data')=jsonb_build_object('schema_version',1,'protocol_revision','1.2','type',kind)
   AND (prepared->>'body')::jsonb->>'event_id'=prepared->>'event_id' AND prepared->>'event_id' ~ '^crm-[0-9a-f-]{36}$'
   AND (prepared->>'body')::jsonb->>'occurred_at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$'
   AND (prepared->>'body')::jsonb->'data'=jsonb_build_object('handoff_id',handoff,'crm_seller_id',seller)
   AND pg_temp.keys((prepared->>'body')::jsonb->'data')='{crm_seller_id,handoff_id}' $$;
CREATE FUNCTION pg_temp.result_keys_ok(r jsonb) RETURNS boolean LANGUAGE sql AS $$
 SELECT pg_temp.keys(r)='{error_code,event_id,holder_crm_seller_id,http_status,owner,ownership_version,status,type}' $$;

INSERT INTO usuarios(id,nombre,email,rol,activo,auth_id) VALUES
 ('80000000-0000-4000-8000-000000000001','Closure seller','hc-routed@example.invalid','user',true,'81000000-0000-4000-8000-000000000001'),
 ('80000000-0000-4000-8000-000000000002','Closure other','hc-other@example.invalid','user',true,'81000000-0000-4000-8000-000000000002'),
 ('80000000-0000-4000-8000-000000000003','Closure admin','hc-admin@example.invalid','admin',true,'81000000-0000-4000-8000-000000000003'),
 ('80000000-0000-4000-8000-000000000004','Closure finance','hc-finance@example.invalid','finanzas',true,'81000000-0000-4000-8000-000000000004');
\set routed '81000000-0000-4000-8000-000000000001'
\set other '81000000-0000-4000-8000-000000000002'
\set admin '81000000-0000-4000-8000-000000000003'
\set finance '81000000-0000-4000-8000-000000000004'

-- hc-chat: handoff without opportunity plus a re-escalation. hc-two, hc-auto: more of them.
-- hc-linked: an opportunity whose conversation has an open handoff; hc-plain: an opportunity without one.
SELECT pg_temp.receive(pg_temp.h12('hc-1','hc-chat','{"handoff_id":"hc-h1","crm_seller_id":"80000000-0000-4000-8000-000000000001","phone":"+56930000001","name":"Hilda"}'));
SELECT pg_temp.receive(pg_temp.h12('hc-1b','hc-chat','{"handoff_id":"hc-h1b","crm_seller_id":"80000000-0000-4000-8000-000000000001","phone":"+56930000001","name":"Hilda"}'));
SELECT pg_temp.receive(pg_temp.h12('hc-2','hc-two','{"handoff_id":"hc-h2","crm_seller_id":"80000000-0000-4000-8000-000000000001","phone":"+56930000002"}'));
SELECT pg_temp.receive(pg_temp.h12('hc-5','hc-race','{"handoff_id":"hc-h5","crm_seller_id":"80000000-0000-4000-8000-000000000001","phone":"+56930000006"}'));
SELECT pg_temp.receive(pg_temp.h12('hc-3','hc-auto','{"handoff_id":"hc-h3","crm_seller_id":"80000000-0000-4000-8000-000000000001","phone":"+56930000003"}'));
SELECT pg_temp.receive(pg_temp.lead('hc-lead','hc-linked','+56930000004')) AS lead \gset
SELECT :'lead'::jsonb->>'crm_opportunity_id' AS linked_op \gset
SELECT pg_temp.receive(pg_temp.h12('hc-4','hc-linked',jsonb_build_object('handoff_id','hc-h4','crm_opportunity_id',:'linked_op')));
SELECT pg_temp.receive(pg_temp.lead('hc-plain-lead','hc-plain','+56930000005')) AS plain \gset
SELECT :'plain'::jsonb->>'crm_opportunity_id' AS plain_op \gset
SELECT pg_temp.ok(pg_temp.state('hc-h1')='notified' AND pg_temp.state('hc-h1b')='notified' AND (SELECT escalates='hc-h1' FROM whatsapp_handoffs WHERE external_handoff_id='hc-h1b'),'fixture: open handoff and its re-escalation');

-- Chat states expose the open handoff and keep every existing key.
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('hc-chat')$q$) AS cstate \gset
SELECT pg_temp.ok(pg_temp.keys(:'cstate'::jsonb)='{can_manage_handoff,can_release,can_take,handoff,holder_crm_seller_id,holder_name,last_command,owner,ownership_version,source}','conversation state keys: '||:'cstate');
SELECT pg_temp.ok(:'cstate'::jsonb->'handoff'='{"handoff_id":"hc-h1","state":"notified"}'::jsonb AND (:'cstate'::jsonb->>'can_manage_handoff')::boolean,'routed seller sees and manages the open handoff, never the re-escalation');
SELECT pg_temp.ok(:'cstate'::jsonb-'handoff'-'can_manage_handoff'='{"ownership_version":0,"owner":"bot","source":null,"holder_crm_seller_id":null,"holder_name":null,"can_take":true,"can_release":false,"last_command":null}'::jsonb,'conversation state otherwise unchanged');
SELECT pg_temp.ok((pg_temp.call(:'other',$q$SELECT public.whatsapp_conversation_chat_state('hc-chat')$q$)->>'can_manage_handoff')::boolean=false,'other seller cannot manage');
SELECT pg_temp.ok((pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_chat_state('hc-chat')$q$)->>'can_manage_handoff')::boolean,'admin manages');
SELECT pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_state(%L)',:'linked_op')) AS ostate \gset
SELECT pg_temp.ok(pg_temp.keys(:'ostate'::jsonb)='{can_manage_handoff,can_release,can_take,handoff,holder_crm_seller_id,holder_name,last_command,owner,ownership_version,source}'
  AND :'ostate'::jsonb->'handoff'='{"handoff_id":"hc-h4","state":"notified"}'::jsonb AND (:'ostate'::jsonb->>'can_manage_handoff')::boolean,'opportunity state exposes its open handoff: '||:'ostate');
SELECT pg_temp.ok((pg_temp.call(:'other',format('SELECT public.whatsapp_chat_state(%L)',:'linked_op'))->>'can_manage_handoff')::boolean=false,'only the assigned seller or an admin manages a linked handoff');
SELECT pg_temp.ok(pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_state(%L)',:'plain_op'))-'last_command'
  = '{"ownership_version":0,"owner":"bot","source":null,"holder_crm_seller_id":null,"holder_name":null,"can_take":true,"can_release":false,"handoff":null,"can_manage_handoff":false}'::jsonb,'opportunity without a handoff');

-- List rows: every existing key plus handoff (null or {handoff_id,state}).
SELECT pg_temp.call(:'finance','SELECT public.whatsapp_conversations()') AS list \gset
SELECT pg_temp.ok((SELECT bool_and(pg_temp.keys(r)='{assigned_name,code,contact_name,conversation_id,handoff,holder_name,last_message,lost,opportunity_id,owner,phone,title}') FROM jsonb_array_elements(:'list'::jsonb) r),'list keys');
SELECT pg_temp.ok((SELECT r->'handoff'='{"handoff_id":"hc-h1","state":"notified"}'::jsonb AND r->>'contact_name'='Hilda' FROM jsonb_array_elements(:'list'::jsonb) r WHERE r->>'conversation_id'='hc-chat'),'handoff-only row');
SELECT pg_temp.ok((SELECT r->'handoff'='{"handoff_id":"hc-h4","state":"notified"}'::jsonb AND r->>'opportunity_id'=:'linked_op' FROM jsonb_array_elements(:'list'::jsonb) r WHERE r->>'conversation_id'='hc-linked'),'linked row with its handoff');
SELECT pg_temp.ok((SELECT r->'handoff'='null'::jsonb FROM jsonb_array_elements(:'list'::jsonb) r WHERE r->>'conversation_id'='hc-plain'),'linked row without a handoff');

-- Refusals: nothing written, like the chat command refusals.
SELECT pg_temp.refuse('',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.acknowledged')$q$,'forbidden');
SELECT pg_temp.refuse(:'finance',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.acknowledged')$q$,'forbidden');
SELECT pg_temp.refuse(:'other',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.acknowledged')$q$,'forbidden');
SELECT pg_temp.refuse(:'other',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.resolved')$q$,'forbidden');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.created')$q$,'invalid_command');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-unknown','handoff.acknowledged')$q$,'no_open_handoff');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-linked','handoff.acknowledged')$q$,'no_open_handoff');
SELECT pg_temp.refuse(:'other',format('SELECT public.whatsapp_handoff_command(%L,%L)',:'linked_op','handoff.acknowledged'),'forbidden');
SELECT pg_temp.refuse(:'routed',format('SELECT public.whatsapp_handoff_command(%L,%L)',:'plain_op','handoff.acknowledged'),'no_open_handoff');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_handoff_command('8f000000-0000-4000-8000-000000000000','handoff.acknowledged')$q$,'chat_not_linked');

-- «Atender» on hc-chat: exact event, outbox row for the open handoff, no optimistic state.
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.acknowledged')$q$) AS ack \gset
SELECT pg_temp.ok(pg_temp.event_ok(:'ack'::jsonb,'handoff.acknowledged','hc-h1','80000000-0000-4000-8000-000000000001') AND :'ack'::jsonb->>'reused'='false','acknowledge event: '||:'ack');
SELECT pg_temp.ok((SELECT type='handoff.acknowledged' AND handoff_id='hc-h1' AND conversation_id='hc-chat' AND opportunity_id IS NULL AND status='sending' AND body=:'ack'::jsonb->>'body'
  AND actor_id='80000000-0000-4000-8000-000000000001' AND crm_seller_id='80000000-0000-4000-8000-000000000001' FROM whatsapp_crm_outbox WHERE event_id=:'ack'::jsonb->>'event_id'),'outbox row');
SELECT pg_temp.ok(pg_temp.state('hc-h1')='notified','never optimistic');
SELECT pg_temp.refuse(:'admin',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.resolved')$q$,'command_in_progress');
-- 503: retryable, state unchanged; the next press resends the same bytes.
SELECT pg_temp.result(:'ack'::jsonb->>'event_id',503,'{"error":"unavailable"}') AS r503 \gset
SELECT pg_temp.ok(pg_temp.result_keys_ok(:'r503'::jsonb) AND :'r503'::jsonb @> '{"type":"handoff.acknowledged","status":"retryable","http_status":503}' AND pg_temp.state('hc-h1')='notified','503 retryable: '||:'r503');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.acknowledged')$q$)=jsonb_set(:'ack'::jsonb,'{reused}','true'),'retry reuses event_id and bytes');
-- 200 applied: state acknowledged with its timestamp; never sent again for this handoff.
SELECT pg_temp.result(:'ack'::jsonb->>'event_id',200,jsonb_build_object('event_id',:'ack'::jsonb->>'event_id','result','applied')) AS r200 \gset
SELECT pg_temp.ok(pg_temp.result_keys_ok(:'r200'::jsonb) AND :'r200'::jsonb @> '{"status":"applied","http_status":200,"error_code":null}','applied: '||:'r200');
SELECT pg_temp.ok((SELECT state='acknowledged' AND state_changed_at IS NOT NULL FROM whatsapp_handoffs WHERE external_handoff_id='hc-h1') AND pg_temp.state('hc-h1b')='notified','acknowledged after 200');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('hc-chat')$q$)->'handoff'='{"handoff_id":"hc-h1","state":"acknowledged"}'::jsonb,'state shows acknowledged');
SELECT pg_temp.refuse(:'admin',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.acknowledged')$q$,'already_acknowledged');
-- «Cerrar contingencia»: 422 unknown_handoff stops and changes nothing; a confirmed retry gets 200 duplicate.
SELECT pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.resolved')$q$) AS res \gset
SELECT pg_temp.ok(pg_temp.event_ok(:'res'::jsonb,'handoff.resolved','hc-h1','80000000-0000-4000-8000-000000000003'),'resolve event carries the acting admin: '||:'res');
SELECT pg_temp.result(:'res'::jsonb->>'event_id',422,'{"error":"unknown_handoff"}') AS r422 \gset
SELECT pg_temp.ok(:'r422'::jsonb @> '{"type":"handoff.resolved","status":"rejected","http_status":422,"error_code":"unknown_handoff"}' AND pg_temp.state('hc-h1')='acknowledged' AND pg_temp.state('hc-h1b')='notified','422 stops: '||:'r422');
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.resolved')$q$) AS res2 \gset
SELECT pg_temp.ok(:'res2'::jsonb->>'reused'='false' AND :'res2'::jsonb->>'event_id'<>:'res'::jsonb->>'event_id','a rejected resolve is not resent');
SELECT pg_temp.ok(pg_temp.result(:'res2'::jsonb->>'event_id',200,'{"result":"duplicate"}')->>'status'='applied','duplicate counts as reached');
SELECT pg_temp.ok(pg_temp.state('hc-h1')='resolved' AND pg_temp.state('hc-h1b')='resolved' AND (SELECT bool_and(state_changed_at IS NOT NULL) FROM whatsapp_handoffs WHERE external_handoff_id IN ('hc-h1','hc-h1b')),'resolved with its re-escalation');
-- After resolved the conversation without an opportunity leaves the list and its actions refuse.
SELECT pg_temp.ok(NOT (pg_temp.call(:'routed','SELECT public.whatsapp_conversations()') @> '[{"conversation_id":"hc-chat"}]'),'resolved conversation leaves the list');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('hc-chat')$q$) IS NULL,'no conversation state after resolved');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('hc-chat','chat.take')$q$,'chat_not_linked');
SELECT pg_temp.refuse(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-chat','handoff.resolved')$q$,'no_open_handoff');

-- hc-two: 409 invalid_transition stops; resolve straight from notified is allowed.
-- A pending handoff event neither blocks nor shows up in the chat command flow.
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-two','handoff.acknowledged')$q$) AS ack2 \gset
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('hc-two')$q$)->'last_command'='null'::jsonb,'a handoff event is not a conversation last_command');
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('hc-two','chat.take')$q$) AS take2 \gset
SELECT pg_temp.ok((SELECT status='sending' FROM whatsapp_crm_outbox WHERE event_id=:'ack2'::jsonb->>'event_id'),'a chat take does not abandon the handoff event');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_state('hc-two')$q$)->'last_command'->>'type'='chat.take','last_command stays a chat command');
SELECT pg_temp.ok(pg_temp.result(:'take2'::jsonb->>'event_id',409,'{"error":"ownership_conflict"}')->>'status'='rejected','take rejected');
SELECT pg_temp.ok((SELECT count(*)=1 FROM whatsapp_crm_outbox WHERE handoff_id='hc-h2'),'a rejected take queues no acknowledgement');
SELECT pg_temp.ok(pg_temp.result(:'ack2'::jsonb->>'event_id',409,'{"error":"invalid_transition"}') @> '{"status":"rejected","error_code":"invalid_transition"}' AND pg_temp.state('hc-h2')='notified','409 stops, state unchanged');
-- R3-001: a rejected acknowledgement is not a dead end; «Atender» sends a new event.
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-two','handoff.acknowledged')$q$) AS ack2b \gset
SELECT pg_temp.ok(:'ack2b'::jsonb->>'reused'='false' AND :'ack2b'::jsonb->>'event_id'<>:'ack2'::jsonb->>'event_id'
  AND pg_temp.event_ok(:'ack2b'::jsonb,'handoff.acknowledged','hc-h2','80000000-0000-4000-8000-000000000001'),'new acknowledgement after a rejected one: '||:'ack2b');
SELECT pg_temp.ok(pg_temp.result(:'ack2b'::jsonb->>'event_id',503,'{}')->>'status'='retryable','pending again');
SELECT pg_temp.ok(pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_handoff_command('hc-two','handoff.acknowledged')$q$)=jsonb_set(:'ack2b'::jsonb,'{reused}','true'),'a pending acknowledgement is still reused with its bytes');
SELECT pg_temp.ok(pg_temp.result(:'ack2b'::jsonb->>'event_id',422,'{"error":"unknown_handoff"}')->>'error_code'='unknown_handoff' AND pg_temp.state('hc-h2')='notified','422 stops, state unchanged');
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-two','handoff.resolved')$q$) AS res3 \gset
SELECT pg_temp.ok(pg_temp.result(:'res3'::jsonb->>'event_id',200,'{"result":"applied"}')->>'status'='applied' AND pg_temp.state('hc-h2')='resolved','resolve from notified');

-- hc-auto: the first applied chat.take while notified queues one acknowledgement, sent by the taker.
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('hc-auto','chat.take')$q$) AS take3 \gset
SELECT pg_temp.ok((SELECT count(*)=0 FROM whatsapp_crm_outbox WHERE handoff_id='hc-h3'),'nothing queued before the take is confirmed');
SELECT pg_temp.result(:'take3'::jsonb->>'event_id',200,'{"result":"applied","ownership_version":1}') AS tr3 \gset
SELECT pg_temp.ok(:'tr3'::jsonb = jsonb_build_object('event_id',:'take3'::jsonb->>'event_id','type','chat.take','status','applied','http_status',200,'error_code',null,
  'holder_crm_seller_id',null,'ownership_version',1,'owner','human'),'take result recorded unchanged: '||:'tr3');
SELECT pg_temp.ok((SELECT count(*)=1 AND bool_and(type='handoff.acknowledged' AND status='retryable' AND attempts=0 AND conversation_id='hc-auto'
  AND crm_seller_id='80000000-0000-4000-8000-000000000001') FROM whatsapp_crm_outbox WHERE handoff_id='hc-h3'),'one acknowledgement queued');
SELECT pg_temp.ok(pg_temp.state('hc-h3')='notified','queued is not applied');
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-auto','handoff.acknowledged')$q$) AS ack3 \gset
SELECT pg_temp.ok(:'ack3'::jsonb->>'reused'='true' AND pg_temp.event_ok(:'ack3'::jsonb,'handoff.acknowledged','hc-h3','80000000-0000-4000-8000-000000000001'),'the queued acknowledgement is what is sent: '||:'ack3');
-- The after-response send can leave it retryable (503); the next «Atender» resends the same bytes.
SELECT pg_temp.ok(pg_temp.result(:'ack3'::jsonb->>'event_id',503,'{"error":"unavailable"}')->>'status'='retryable' AND pg_temp.state('hc-h3')='notified','queued acknowledgement left retryable');
SELECT pg_temp.ok(pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-auto','handoff.acknowledged')$q$)=:'ack3'::jsonb,'next «Atender» picks it up');
-- R3-004: at most one live acknowledgement per handoff, enforced by the database.
DO $$ BEGIN
  INSERT INTO whatsapp_crm_outbox(event_id,type,opportunity_id,conversation_id,handoff_id,actor_id,crm_seller_id,base_version,body,status)
    VALUES('crm-'||gen_random_uuid(),'handoff.acknowledged',NULL,'hc-auto','hc-h3','80000000-0000-4000-8000-000000000003','80000000-0000-4000-8000-000000000003',0,'{}','retryable');
  RAISE EXCEPTION 'second live acknowledgement accepted';
EXCEPTION WHEN unique_violation THEN NULL; END $$;
SELECT pg_temp.ok(pg_temp.result(:'ack3'::jsonb->>'event_id',200,'{"result":"applied"}')->>'status'='applied' AND pg_temp.state('hc-h3')='acknowledged','auto acknowledge applied');
SELECT pg_temp.call(:'admin',$q$SELECT public.whatsapp_conversation_chat_command('hc-auto','chat.take')$q$) AS take4 \gset
SELECT pg_temp.ok(pg_temp.result(:'take4'::jsonb->>'event_id',200,'{"result":"applied","ownership_version":2}')->>'status'='applied'
  AND (SELECT count(*)=1 FROM whatsapp_crm_outbox WHERE handoff_id='hc-h3'),'a later applied take queues nothing');

-- hc-race: «Atender» in flight while a take is recorded applied: the automatic one inserts nothing.
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_handoff_command('hc-race','handoff.acknowledged')$q$) AS ack5 \gset
SELECT pg_temp.call(:'routed',$q$SELECT public.whatsapp_conversation_chat_command('hc-race','chat.take')$q$) AS take5r \gset
SELECT pg_temp.ok(pg_temp.result(:'take5r'::jsonb->>'event_id',200,'{"result":"applied","ownership_version":1}')->>'status'='applied','race take applied');
SELECT pg_temp.ok((SELECT count(*)=1 AND bool_and(event_id=:'ack5'::jsonb->>'event_id' AND status='sending') FROM whatsapp_crm_outbox WHERE handoff_id='hc-h5'),'one live acknowledgement: the pressed one');
SET ROLE service_role;
SELECT public.whatsapp_handoff_auto_acknowledge('hc-race',NULL,'80000000-0000-4000-8000-000000000003');
RESET ROLE;
SELECT pg_temp.ok((SELECT count(*)=1 FROM whatsapp_crm_outbox WHERE handoff_id='hc-h5'),'the automatic acknowledge yields to the live one (ON CONFLICT DO NOTHING)');
SELECT pg_temp.ok((SELECT count(*)=1 FROM pg_indexes WHERE indexname='whatsapp_crm_outbox_one_live_handoff_event'
  AND indexdef LIKE '%UNIQUE%(handoff_id, type)%'),'partial unique index');

-- hc-linked: the opportunity path, assigned seller acknowledges, admin resolves.
SELECT pg_temp.call(:'routed',format('SELECT public.whatsapp_handoff_command(%L,%L)',:'linked_op','handoff.acknowledged')) AS ack4 \gset
SELECT pg_temp.ok(pg_temp.event_ok(:'ack4'::jsonb,'handoff.acknowledged','hc-h4','80000000-0000-4000-8000-000000000001')
  AND (SELECT opportunity_id::text=:'linked_op' AND conversation_id='hc-linked' FROM whatsapp_crm_outbox WHERE event_id=:'ack4'::jsonb->>'event_id'),'opportunity acknowledge: '||:'ack4');
SELECT pg_temp.ok(pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_state(%L)',:'linked_op'))->'last_command'='null'::jsonb,'a handoff event is not a last_command');
-- The opportunity chat command is not blocked by the handoff event in flight, nor supersedes it.
SELECT pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_command(%L,%L)',:'linked_op','chat.take')) AS take6 \gset
SELECT pg_temp.ok(:'take6'::jsonb->>'reused'='false' AND (SELECT status='sending' FROM whatsapp_crm_outbox WHERE event_id=:'ack4'::jsonb->>'event_id'),'opportunity take beside a handoff event');
SELECT pg_temp.ok(pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_state(%L)',:'linked_op'))->'last_command'->>'type'='chat.take','opportunity last_command stays a chat command');
SELECT pg_temp.result(:'ack4'::jsonb->>'event_id',200,'{"result":"applied"}');
SELECT pg_temp.call(:'admin',format('SELECT public.whatsapp_handoff_command(%L,%L)',:'linked_op','handoff.resolved')) AS res4 \gset
SELECT pg_temp.result(:'res4'::jsonb->>'event_id',200,'{"result":"applied"}');
SELECT pg_temp.ok(pg_temp.state('hc-h4')='resolved','linked handoff resolved');
SELECT pg_temp.ok((pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_state(%L)',:'linked_op'))->'handoff')='null'::jsonb,'opportunity state after resolved');
SELECT pg_temp.ok(pg_temp.call(:'routed','SELECT public.whatsapp_conversations()') @> '[{"conversation_id":"hc-linked","handoff":null}]','opportunity row stays listed');

-- Opportunity chat commands keep their request and recording; no handoff, nothing queued.
SELECT pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_command(%L,%L)',:'plain_op','chat.take')) AS take5 \gset
SELECT pg_temp.ok(((:'take5'::jsonb->>'body')::jsonb->'data')=jsonb_build_object('crm_opportunity_id',:'plain_op','crm_seller_id','80000000-0000-4000-8000-000000000001','ownership_version',0),'opportunity take request unchanged');
SELECT pg_temp.ok(pg_temp.result(:'take5'::jsonb->>'event_id',200,'{"result":"applied","ownership_version":1}')
  = jsonb_build_object('event_id',:'take5'::jsonb->>'event_id','type','chat.take','status','applied','http_status',200,'error_code',null,'holder_crm_seller_id',null,'ownership_version',1,'owner','human')
  AND (SELECT count(*)=0 FROM whatsapp_crm_outbox WHERE conversation_id='hc-plain' AND handoff_id IS NOT NULL),'opportunity take result unchanged');
SELECT pg_temp.call(:'routed',format('SELECT public.whatsapp_chat_command(%L,%L)',:'plain_op','chat.release')) AS rel5 \gset
SELECT pg_temp.ok(pg_temp.result(:'rel5'::jsonb->>'event_id',200,'{"result":"applied","ownership_version":2}') @> '{"type":"chat.release","status":"applied","owner":"bot","ownership_version":2}','opportunity release unchanged');

-- Grants: browser commands for authenticated only; helpers are not browser-callable.
SELECT pg_temp.ok(bool_and(has_function_privilege('authenticated',f,'EXECUTE') AND NOT has_function_privilege('anon',f,'EXECUTE') AND NOT has_function_privilege('service_role',f,'EXECUTE')),'browser grants')
  FROM unnest(ARRAY['public.whatsapp_handoff_command(uuid,text)','public.whatsapp_conversation_handoff_command(text,text)']) f;
SELECT pg_temp.ok(bool_and(NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE')),'helpers are private')
  FROM pg_proc p WHERE p.proname IN ('whatsapp_open_handoff','whatsapp_handoff_summary','whatsapp_handoff_prepare','whatsapp_handoff_enqueue','whatsapp_handoff_applied','whatsapp_handoff_auto_acknowledge');
SELECT pg_temp.ok((SELECT count(*)=6 FROM pg_proc WHERE proname IN ('whatsapp_open_handoff','whatsapp_handoff_summary','whatsapp_handoff_prepare','whatsapp_handoff_enqueue','whatsapp_handoff_applied','whatsapp_handoff_auto_acknowledge')),'helpers exist');
RESET ROLE;
