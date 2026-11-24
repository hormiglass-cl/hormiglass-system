\set ON_ERROR_STOP on
-- 1.2d: contingency handoffs routed to one seller, with or without an opportunity.
CREATE OR REPLACE FUNCTION pg_temp.assert_true(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'assertion: %',label; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.receive(e jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.whatsapp_receive_event(e,repeat(md5(e::text),2)) $$;
CREATE OR REPLACE FUNCTION pg_temp.h12(eid text, data jsonb, conv text) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id',eid,'type','handoff.created','conversation_id',conv,
   'data','{"kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"Wants a person"}'::jsonb||data) $$;
CREATE OR REPLACE FUNCTION pg_temp.snap() RETURNS text LANGUAGE sql AS $$
 SELECT jsonb_build_array(
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM notificaciones t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY event_id) FROM whatsapp_event_inbox t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY external_handoff_id) FROM whatsapp_handoffs t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY external_handoff_id,usuario_id) FROM whatsapp_handoff_notifications t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM postventa_casos t))::text $$;
CREATE OR REPLACE FUNCTION pg_temp.reject(e jsonb, expected text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE before_value text := pg_temp.snap();
BEGIN
 BEGIN PERFORM pg_temp.receive(e); RAISE EXCEPTION 'expected rejection %',expected;
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>expected THEN RAISE EXCEPTION 'expected %, got %',expected,SQLERRM; END IF; END;
 PERFORM pg_temp.assert_true(before_value IS NOT DISTINCT FROM pg_temp.snap(),'rejection leaves nothing stored: '||expected);
END $$;
INSERT INTO usuarios(id,nombre,email,rol,activo) VALUES
 ('10000000-0000-4000-8000-0000000012d1','Rotation seller','rotation@example.invalid','user',true),
 ('10000000-0000-4000-8000-0000000012d2','Inactive seller','inactive@example.invalid','user',false),
 ('10000000-0000-4000-8000-0000000012d3','Claims desk','claims@example.invalid','user',true);
INSERT INTO whatsapp_area_recipients(area,usuario_id) VALUES('claims','10000000-0000-4000-8000-0000000012d3');
SET ROLE service_role;

-- S1: no opportunity, routed to the rotation seller; nothing fabricated.
SELECT pg_temp.receive(pg_temp.h12('h12d-1','{"handoff_id":"h12d-a","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"+56911112222","name":"Ana"}','h12d-chat')) AS first \gset
SELECT pg_temp.assert_true(:'first'::jsonb = '{"event_id":"h12d-1","external_handoff_id":"h12d-a","crm_case_id":null,"crm_opportunity_id":null,"status":"pending_association","routing_status":"routed"}'::jsonb,'S1 result shape: '||:'first');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM notificaciones WHERE usuario_id='10000000-0000-4000-8000-0000000012d1' AND link_url='/conversaciones' AND mensaje='Derivación WhatsApp: human_requested'),'S1 rotation seller notified once');
SELECT pg_temp.assert_true((SELECT routed_seller_id='10000000-0000-4000-8000-0000000012d1' AND state='notified' AND escalates IS NULL AND opportunity_id IS NULL FROM whatsapp_handoffs WHERE external_handoff_id='h12d-a'),'S1 handoff stored with routed seller');
-- Same handoff with a new event ID: same result, no second notification.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.h12('h12d-1b','{"handoff_id":"h12d-a","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"+56911112222","name":"Ana"}','h12d-chat'))->>'routing_status'='routed','S1 redelivery');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM whatsapp_handoff_notifications WHERE external_handoff_id='h12d-a'),'S1 redelivery does not notify again');

-- S1: contract rejections store nothing.
SELECT pg_temp.reject(pg_temp.h12('h12d-r1','{"handoff_id":"h12d-r","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"+56911112222","crm_opportunity_id":"20000000-0000-4000-8000-000000000001"}','h12d-r'),'invalid_event');
SELECT pg_temp.reject(pg_temp.h12('h12d-r2','{"handoff_id":"h12d-r"}','h12d-r'),'invalid_event');
SELECT pg_temp.reject(pg_temp.h12('h12d-r3','{"handoff_id":"h12d-r","crm_seller_id":"10000000-0000-4000-8000-0000000012d1"}','h12d-r'),'invalid_event');
SELECT pg_temp.reject(pg_temp.h12('h12d-r4','{"handoff_id":"h12d-r","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"911112222"}','h12d-r'),'invalid_event');
SELECT pg_temp.reject(pg_temp.h12('h12d-r5',jsonb_build_object('handoff_id','h12d-r','crm_seller_id','10000000-0000-4000-8000-0000000012d1','phone','+56911112222','name',repeat('n',201)),'h12d-r'),'invalid_event');
SELECT pg_temp.reject(pg_temp.h12('h12d-r6','{"handoff_id":"h12d-r","crm_opportunity_id":"20000000-0000-4000-8000-000000000001","phone":"+56911112222"}','h12d-r'),'invalid_event');
SELECT pg_temp.reject(pg_temp.h12('h12d-r7','{"handoff_id":"h12d-r","crm_seller_id":"not-a-uuid","phone":"+56911112222"}','h12d-r'),'invalid_event');
SELECT pg_temp.reject(jsonb_set(pg_temp.h12('h12d-r8','{"handoff_id":"h12d-r","phone":"+56911112222"}','h12d-r'),'{data}','{"handoff_id":"h12d-r","kind":"operational","area":"finance","reason":"x","priority":"baja","description":"y","phone":"+56911112222"}'),'invalid_event');

-- S1: 422 invalid_seller stores nothing, so the rotation retry with the same handoff_id is a fresh handoff.
SELECT pg_temp.reject(pg_temp.h12('h12d-s1','{"handoff_id":"h12d-retry","crm_seller_id":"10000000-0000-4000-8000-0000000012d2","phone":"+56933334444"}','h12d-retry'),'invalid_seller');
SELECT pg_temp.reject(pg_temp.h12('h12d-s2','{"handoff_id":"h12d-retry","crm_seller_id":"10000000-0000-4000-8000-000000000002","phone":"+56933334444"}','h12d-retry'),'invalid_seller');
SELECT pg_temp.reject(pg_temp.h12('h12d-s3','{"handoff_id":"h12d-retry","crm_seller_id":"10000000-0000-4000-8000-0000000012ff","phone":"+56933334444"}','h12d-retry'),'invalid_seller');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.h12('h12d-s4','{"handoff_id":"h12d-retry","crm_seller_id":"10000000-0000-4000-8000-000000000001","phone":"+56933334444"}','h12d-retry'))->>'routing_status'='routed','S1 retry with next seller');
-- Once accepted, the routing key of a handoff is fixed.
SELECT pg_temp.reject(pg_temp.h12('h12d-s5','{"handoff_id":"h12d-retry","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"+56933334444"}','h12d-retry'),'identity_conflict');

-- S1b: re-escalation after 48 h, same routing key: 200 with its own id, the open handoff stays the only one, its seller is notified again.
SELECT pg_temp.receive(pg_temp.h12('h12d-e1','{"handoff_id":"h12d-b","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"+56911112222","name":"Ana"}','h12d-chat')) AS esc \gset
SELECT pg_temp.assert_true(:'esc'::jsonb = '{"event_id":"h12d-e1","external_handoff_id":"h12d-b","crm_case_id":null,"crm_opportunity_id":null,"status":"pending_association","routing_status":"routed"}'::jsonb,'S1b result shape: '||:'esc');
SELECT pg_temp.assert_true((SELECT escalates='h12d-a' FROM whatsapp_handoffs WHERE external_handoff_id='h12d-b'),'S1b recorded against the open handoff');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM whatsapp_handoffs WHERE conversation_id='h12d-chat' AND escalates IS NULL AND state<>'resolved'),'S1b one open handoff');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM notificaciones WHERE usuario_id='10000000-0000-4000-8000-0000000012d1' AND mensaje='WhatsApp: el cliente sigue esperando atención (human_requested).'),'S1b seller notified again');
SELECT pg_temp.receive(pg_temp.h12('h12d-e1b','{"handoff_id":"h12d-b","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"+56911112222","name":"Ana"}','h12d-chat'));
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM whatsapp_handoff_notifications WHERE external_handoff_id='h12d-b'),'S1b redelivery does not notify again');
-- A re-escalation with another routing key is an identity conflict.
SELECT pg_temp.reject(pg_temp.h12('h12d-e2','{"handoff_id":"h12d-c","crm_seller_id":"10000000-0000-4000-8000-000000000001","phone":"+56911112222"}','h12d-chat'),'identity_conflict');

-- S1: claims go to the opportunity's current seller, never to the claims mapping (no fan-out).
SELECT pg_temp.receive(jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id','h12d-lead','type','lead.qualified','conversation_id','h12d-linked',
 'data',jsonb_build_object('lead_id','h12d-lead','revision',1,'phone','+56955556666','name','Linked','rut','h12d-rut','crm_seller_id','10000000-0000-4000-8000-000000000001','title','Linked','requirement','Glass'))) AS lead \gset
SELECT pg_temp.receive(pg_temp.h12('h12d-c1',jsonb_build_object('handoff_id','h12d-claim','kind','complaint','area','claims','reason','complaint','crm_opportunity_id',:'lead'::jsonb->>'crm_opportunity_id'),'h12d-linked')) AS claim \gset
SELECT pg_temp.assert_true(:'claim'::jsonb->>'routing_status'='routed' AND :'claim'::jsonb->>'status'='associated' AND :'claim'::jsonb->>'crm_case_id' IS NOT NULL,'S1 claim routed and case created: '||:'claim');
SELECT pg_temp.assert_true((SELECT array_agg(usuario_id)='{10000000-0000-4000-8000-000000000001}' FROM whatsapp_handoff_notifications WHERE external_handoff_id='h12d-claim'),'S1 claim to the opportunity seller only');
-- A claim without an opportunity goes to the rotation seller and creates no case.
SELECT pg_temp.receive(pg_temp.h12('h12d-c2','{"handoff_id":"h12d-claim2","kind":"complaint","area":"claims","reason":"complaint","crm_seller_id":"10000000-0000-4000-8000-0000000012d1","phone":"+56977778888"}','h12d-claim-chat')) AS claim2 \gset
SELECT pg_temp.assert_true(:'claim2'::jsonb->>'routing_status'='routed' AND :'claim2'::jsonb->>'crm_case_id' IS NULL,'S1 claim without opportunity: '||:'claim2');
SELECT pg_temp.assert_true((SELECT array_agg(usuario_id)='{10000000-0000-4000-8000-0000000012d1}' FROM whatsapp_handoff_notifications WHERE external_handoff_id='h12d-claim2'),'S1 claim without opportunity to rotation seller only');

-- 1.1 handoffs keep the 1.1 rules: no routing key still answers pending_routing.
SELECT pg_temp.assert_true(pg_temp.receive(jsonb_set(pg_temp.h12('h12d-11','{"handoff_id":"h12d-11"}','h12d-11-chat'),'{protocol_revision}','"1.1"'))->>'routing_status'='pending_routing','1.1 unchanged');
RESET ROLE;
