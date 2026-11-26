\set ON_ERROR_STOP on
-- 1.3: customer-keyed thread (contact_id), contact.upserted, contact.state and historical backfill.
CREATE OR REPLACE FUNCTION pg_temp.assert_true(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'assertion: %',label; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.receive(e jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.whatsapp_receive_event(e,repeat(md5(e::text),2)) $$;
-- A 1.3 envelope; conv NULL leaves conversation_id out (contact.* events).
CREATE OR REPLACE FUNCTION pg_temp.e13(eid text, typ text, contact text, conv text, data jsonb) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('schema_version',1,'protocol_revision','1.3','event_id',eid,'type',typ,
   'contact_id',contact,'conversation_id',conv)) || jsonb_build_object('data',data) $$;
CREATE OR REPLACE FUNCTION pg_temp.lead13(eid text, lid text, contact text, conv text, extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
 SELECT pg_temp.e13(eid,'lead.qualified',contact,conv,jsonb_build_object('lead_id',lid,'revision',1,'phone','+56977776666','name','Carla',
   'rut','11111111-1','crm_seller_id','10000000-0000-4000-8000-000000000001','title','Ventana','requirement','Ventana 1x1')||extra) $$;
CREATE OR REPLACE FUNCTION pg_temp.msg13(eid text, mid text, contact text, conv text, extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
 SELECT pg_temp.e13(eid,'message.new',contact,conv,jsonb_build_object('message_id',mid,'direction','inbound','text','Hola',
   'sent_at','2026-10-01T12:00:00Z','sender','customer')||extra) $$;
CREATE OR REPLACE FUNCTION pg_temp.snap() RETURNS text LANGUAGE sql AS $$
 SELECT jsonb_build_array(
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM notificaciones t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY event_id) FROM whatsapp_event_inbox t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY contact_id) FROM whatsapp_contacts t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY conversation_id) FROM whatsapp_contact_conversations t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY external_lead_id) FROM whatsapp_historical_leads t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY external_message_id) FROM whatsapp_messages t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY external_handoff_id) FROM whatsapp_handoffs t),
 (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM oportunidades t))::text $$;
CREATE OR REPLACE FUNCTION pg_temp.reject(e jsonb, expected text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE before_value text := pg_temp.snap();
BEGIN
 BEGIN PERFORM pg_temp.receive(e); RAISE EXCEPTION 'expected rejection %',expected;
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>expected THEN RAISE EXCEPTION 'expected %, got %',expected,SQLERRM; END IF; END;
 PERFORM pg_temp.assert_true(before_value IS NOT DISTINCT FROM pg_temp.snap(),'rejection leaves nothing stored: '||expected);
END $$;
SET ROLE service_role;

-- contact.upserted: applied, stale by revision, replayed as duplicate.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-u1','contact.upserted','wa-t-contact-1',NULL,'{"revision":2,"phone":"+56977776666","name":"Carla"}'))
  = '{"event_id":"c13-u1","result":"applied"}'::jsonb,'upserted applied');
SELECT pg_temp.assert_true((SELECT phone='+56977776666' AND name='Carla' AND revision=2 FROM whatsapp_contacts WHERE contact_id='wa-t-contact-1'),'upserted stored');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-u2','contact.upserted','wa-t-contact-1',NULL,'{"revision":2,"phone":"+56900000000","name":"Other"}'))->>'result'='ignored_stale','equal revision is stale');
SELECT pg_temp.assert_true((SELECT phone='+56977776666' AND name='Carla' FROM whatsapp_contacts WHERE contact_id='wa-t-contact-1'),'stale changes nothing');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-u1','contact.upserted','wa-t-contact-1',NULL,'{"revision":2,"phone":"+56977776666","name":"Carla"}'))->>'result'='duplicate','replay is duplicate');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-u3','contact.upserted','wa-t-contact-1',NULL,'{"revision":3,"phone":"+56977776666","name":null}'))->>'result'='applied','name removed');
SELECT pg_temp.assert_true((SELECT name IS NULL AND revision=3 FROM whatsapp_contacts WHERE contact_id='wa-t-contact-1'),'null name stored');
SELECT pg_temp.reject(pg_temp.e13('c13-ur1','contact.upserted','wa-t-contact-1',NULL,'{"revision":4,"phone":"977776666"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.e13('c13-ur2','contact.upserted','wa-t-contact-1','wa-t-conv-1','{"revision":4,"phone":"+56977776666"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.e13('c13-ur3','contact.upserted','wa-t-contact-1',NULL,'{"revision":4,"phone":"+56977776666","email":"x"}'),'invalid_event');
-- Unknown revision and unknown type stay rejected.
SELECT pg_temp.reject(jsonb_set(pg_temp.e13('c13-ur4','contact.upserted','wa-t-contact-1',NULL,'{"revision":4,"phone":"+56977776666"}'),'{protocol_revision}','"1.4"'),'invalid_event');
SELECT pg_temp.reject(pg_temp.e13('c13-ur5','contact.deleted','wa-t-contact-1',NULL,'{}'),'invalid_event');
-- contact_id is required in 1.3.
SELECT pg_temp.reject(pg_temp.msg13('c13-ur6','c13-m-r','not valid!','wa-t-conv-1'),'invalid_event');
SELECT pg_temp.reject(pg_temp.msg13('c13-ur7','c13-m-r',NULL,'wa-t-conv-1'),'invalid_event');

-- contact.state: ordered only by state_version.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-s1','contact.state','wa-t-contact-1',NULL,
  '{"state_version":7,"state":"qualifying","progress":40,"stage":"quantity","conversation_id":"wa-t-conv-1","changed_at":"2026-11-26T15:00:00Z"}'))
  = '{"event_id":"c13-s1","result":"applied"}'::jsonb,'state applied');
SELECT pg_temp.assert_true((SELECT state='qualifying' AND state_version=7 AND progress=40 AND stage='quantity' AND state_conversation_id='wa-t-conv-1'
  AND state_changed_at='2026-11-26T15:00:00Z' FROM whatsapp_contacts WHERE contact_id='wa-t-contact-1'),'state stored');
SELECT pg_temp.assert_true((SELECT contact_id='wa-t-contact-1' FROM whatsapp_contact_conversations WHERE conversation_id='wa-t-conv-1'),'state conversation registered');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-s2','contact.state','wa-t-contact-1',NULL,
  '{"state_version":6,"state":"idle","progress":0,"stage":null,"conversation_id":null,"changed_at":"2026-11-26T16:00:00Z"}'))->>'result'='ignored_stale','older state is stale');
SELECT pg_temp.assert_true((SELECT state='qualifying' FROM whatsapp_contacts WHERE contact_id='wa-t-contact-1'),'stale state changes nothing');
-- An unknown stage id is stored as-is.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-s3','contact.state','wa-t-contact-1',NULL,
  '{"state_version":8,"state":"ready_to_quote","progress":100,"stage":"brand_new_stage","conversation_id":"wa-t-conv-1","changed_at":"2026-11-26T17:00:00Z"}'))->>'result'='applied','unknown stage accepted');
SELECT pg_temp.reject(pg_temp.e13('c13-sr1','contact.state','wa-t-contact-1',NULL,'{"state_version":9,"state":"sleeping","changed_at":"2026-11-26T17:00:00Z"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.e13('c13-sr2','contact.state','wa-t-contact-1',NULL,'{"state_version":9,"state":"idle","progress":101,"changed_at":"2026-11-26T17:00:00Z"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.e13('c13-sr3','contact.state','wa-t-contact-1',NULL,'{"state_version":9,"state":"idle","stage":"Bad Stage","changed_at":"2026-11-26T17:00:00Z"}'),'invalid_event');

-- First sight: an event for an unknown contact creates the thread without phone or name.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.msg13('c13-m1','c13-m-1','wa-t-contact-2','wa-t-conv-2'))->>'status'='created','first sight message');
SELECT pg_temp.assert_true((SELECT phone IS NULL AND name IS NULL AND revision IS NULL FROM whatsapp_contacts WHERE contact_id='wa-t-contact-2'),'thread created on first sight');
SELECT pg_temp.assert_true((SELECT NOT historical FROM whatsapp_messages WHERE external_message_id='c13-m-1'),'live message is not historical');

-- contact_mismatch: a conversation belongs to one contact only.
SELECT pg_temp.reject(pg_temp.msg13('c13-mm','c13-m-x','wa-t-contact-1','wa-t-conv-2'),'contact_mismatch');
SELECT pg_temp.reject(pg_temp.e13('c13-mm2','contact.state','wa-t-contact-1',NULL,
  '{"state_version":20,"state":"qualifying","conversation_id":"wa-t-conv-2","changed_at":"2026-11-26T18:00:00Z"}'),'contact_mismatch');

-- Live lead: as in 1.2, and the contact is linked to the CRM customer.
SELECT pg_temp.receive(pg_temp.lead13('c13-l1','c13-lead-1','wa-t-contact-1','wa-t-conv-1')) AS live \gset
SELECT pg_temp.assert_true((:'live'::jsonb)->>'status'='created' AND (:'live'::jsonb) ? 'crm_opportunity_id','live lead created: '||:'live');
SELECT pg_temp.assert_true((SELECT customer_id=((:'live'::jsonb)->>'crm_customer_id')::uuid FROM whatsapp_contacts WHERE contact_id='wa-t-contact-1'),'contact linked to customer');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM notificaciones WHERE link_url='/ventas/'||((:'live'::jsonb)->>'crm_opportunity_id')),'live lead notifies');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.lead13('c13-l1','c13-lead-1','wa-t-contact-1','wa-t-conv-1'))->>'status'='duplicate','live lead replay');

-- Historical open lead: an opportunity, and nobody is notified.
SELECT pg_temp.receive(pg_temp.lead13('c13-l2','c13-lead-2','wa-t-contact-3','wa-t-conv-3','{"historical":true,"outcome":"open"}')) AS hopen \gset
SELECT pg_temp.assert_true((:'hopen'::jsonb)->>'status'='created' AND (:'hopen'::jsonb) ? 'crm_opportunity_id','historical open lead created');
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM notificaciones WHERE link_url='/ventas/'||((:'hopen'::jsonb)->>'crm_opportunity_id')),'historical open lead notifies nobody');
SELECT pg_temp.assert_true(coalesce(current_setting('whatsapp.quiet',true),'')<>'on','quiet setting does not leak');

-- Historical closed leads: history only, no customer or opportunity.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.lead13('c13-l3','c13-lead-3','wa-t-contact-4','wa-t-conv-4','{"historical":true,"outcome":"won","closed_at":"2026-10-15T10:00:00Z"}'))
  = '{"event_id":"c13-l3","status":"historical","crm_customer_id":null,"crm_opportunity_id":null}'::jsonb,'won lead is historical');
SELECT pg_temp.assert_true((SELECT outcome='won' AND closed_at='2026-10-15T10:00:00Z' AND contact_id='wa-t-contact-4' AND conversation_id='wa-t-conv-4'
  AND content->>'title'='Ventana' AND NOT content ? 'historical' FROM whatsapp_historical_leads WHERE external_lead_id='c13-lead-3'),'closed lead stored');
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM whatsapp_lead_links WHERE external_lead_id='c13-lead-3'),'closed lead creates no link');
SELECT pg_temp.assert_true((SELECT customer_id IS NULL FROM whatsapp_contacts WHERE contact_id='wa-t-contact-4'),'closed lead links no customer');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.lead13('c13-l3','c13-lead-3','wa-t-contact-4','wa-t-conv-4','{"historical":true,"outcome":"won","closed_at":"2026-10-15T10:00:00Z"}'))->>'status'='duplicate','closed lead replay');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.lead13('c13-l3b','c13-lead-3','wa-t-contact-4','wa-t-conv-4','{"historical":true,"outcome":"won","closed_at":"2026-10-15T10:00:00Z"}'))->>'status'='historical','closed lead redelivery');
SELECT pg_temp.reject(pg_temp.lead13('c13-l3c','c13-lead-3','wa-t-contact-4','wa-t-conv-4','{"historical":true,"outcome":"lost","closed_at":"2026-10-15T10:00:00Z"}'),'identity_conflict');
SELECT pg_temp.reject(pg_temp.lead13('c13-lr1','c13-lead-r','wa-t-contact-5','wa-t-conv-5','{"outcome":"open"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.lead13('c13-lr2','c13-lead-r','wa-t-contact-5','wa-t-conv-5','{"historical":true}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.lead13('c13-lr3','c13-lead-r','wa-t-contact-5','wa-t-conv-5','{"historical":true,"outcome":"lost"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.lead13('c13-lr4','c13-lead-r','wa-t-contact-5','wa-t-conv-5','{"historical":true,"outcome":"open","closed_at":"2026-10-15T10:00:00Z"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.lead13('c13-lr5','c13-lead-r','wa-t-contact-5','wa-t-conv-5','{"historical":false,"outcome":"open"}'),'invalid_event');

-- Historical resolved handoff: stored resolved, no routing key, no notification.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-h1','handoff.created','wa-t-contact-4','wa-t-conv-4',
  '{"handoff_id":"c13-hand-1","kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"Wants a person","historical":true,"resolved_at":"2026-10-16T10:00:00Z"}'))
  = '{"event_id":"c13-h1","external_handoff_id":"c13-hand-1","crm_case_id":null,"crm_opportunity_id":null,"status":"historical"}'::jsonb,'historical handoff result');
SELECT pg_temp.assert_true((SELECT state='resolved' AND state_changed_at='2026-10-16T10:00:00Z' AND routed_seller_id IS NULL AND NOT content ? 'historical'
  FROM whatsapp_handoffs WHERE external_handoff_id='c13-hand-1'),'historical handoff stored resolved');
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM whatsapp_handoff_notifications WHERE external_handoff_id='c13-hand-1'),'historical handoff notifies nobody');
SELECT pg_temp.reject(pg_temp.e13('c13-hr1','handoff.created','wa-t-contact-4','wa-t-conv-4',
  '{"handoff_id":"c13-hand-2","kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"x","resolved_at":"2026-10-16T10:00:00Z"}'),'invalid_event');
-- A historical handoff without resolved_at is live: the 1.2d routing rules apply.
SELECT pg_temp.reject(pg_temp.e13('c13-hr2','handoff.created','wa-t-contact-4','wa-t-conv-4',
  '{"handoff_id":"c13-hand-3","kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"x","historical":true}'),'invalid_event');

-- Historical message: stored and marked, content unchanged.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.msg13('c13-m2','c13-m-2','wa-t-contact-4','wa-t-conv-4','{"historical":true}'))->>'status'='created','historical message');
SELECT pg_temp.assert_true((SELECT historical AND NOT content ? 'historical' FROM whatsapp_messages WHERE external_message_id='c13-m-2'),'historical message marked');

-- Ownership in 1.3: the conversation row and the per-contact counter.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-o1','ownership.taken','wa-t-contact-1','wa-t-conv-1',
  '{"version":12,"crm_seller_id":"10000000-0000-4000-8000-000000000001","source":"crm"}'))->>'ownership_version'='12','taken');
SELECT pg_temp.assert_true((SELECT version=12 AND owner='human' FROM whatsapp_ownership WHERE conversation_id='wa-t-conv-1'),'conversation ownership');
SELECT pg_temp.assert_true((SELECT version=12 AND owner='human' AND crm_seller_id='10000000-0000-4000-8000-000000000001' AND source='crm'
  FROM whatsapp_contact_ownership WHERE contact_id='wa-t-contact-1'),'contact ownership');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-o2','ownership.released','wa-t-contact-1','wa-t-conv-1','{"version":13,"reason":"seller_released"}'))->>'owner'='bot','released');
SELECT pg_temp.assert_true((SELECT version=13 AND owner='bot' AND release_reason='seller_released' FROM whatsapp_contact_ownership WHERE contact_id='wa-t-contact-1'),'contact released');
-- The customer's counter decides, whatever the conversation: a lower version on a new conversation is stale.
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-o3','ownership.taken','wa-t-contact-1','wa-t-conv-1b',
  '{"version":9,"crm_seller_id":"10000000-0000-4000-8000-000000000001","source":"crm"}'))
  = '{"event_id":"c13-o3","ownership_version":13,"owner":"bot","crm_seller_id":null,"source":null}'::jsonb,'stale take answers the contact state');
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM whatsapp_ownership WHERE conversation_id='wa-t-conv-1b'),'stale take writes no conversation row');
SELECT pg_temp.assert_true((SELECT version=13 AND owner='bot' FROM whatsapp_contact_ownership WHERE contact_id='wa-t-contact-1'),'stale take keeps the contact state');
SELECT pg_temp.reject(pg_temp.e13('c13-o4','ownership.taken','wa-t-contact-1','wa-t-conv-1b',
  '{"version":13,"crm_seller_id":"10000000-0000-4000-8000-000000000001","source":"crm"}'),'ownership_conflict');
SELECT pg_temp.assert_true(pg_temp.receive(pg_temp.e13('c13-o5','ownership.taken','wa-t-contact-1','wa-t-conv-1b',
  '{"version":14,"crm_seller_id":"10000000-0000-4000-8000-000000000001","source":"crm"}'))->>'ownership_version'='14','newer take on another conversation');
SELECT pg_temp.assert_true((SELECT version=14 AND owner='human' FROM whatsapp_contact_ownership WHERE contact_id='wa-t-contact-1'),'contact follows the newer take');
SELECT pg_temp.assert_true((SELECT version=14 AND owner='human' FROM whatsapp_ownership WHERE conversation_id='wa-t-conv-1b'),'conversation row of the newer take');
-- Backfill fields on a type that does not take them are rejected, not dropped.
SELECT pg_temp.reject(pg_temp.msg13('c13-x1','c13-m-x1','wa-t-contact-2','wa-t-conv-2','{"outcome":"won"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.msg13('c13-x2','c13-m-x2','wa-t-contact-2','wa-t-conv-2','{"historical":true,"resolved_at":"2026-10-01T12:00:00Z"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.lead13('c13-x3','c13-lead-x','wa-t-contact-5','wa-t-conv-5','{"historical":true,"outcome":"open","resolved_at":"2026-10-01T12:00:00Z"}'),'invalid_event');
SELECT pg_temp.reject(pg_temp.lead13('c13-x4','c13-lead-x','wa-t-contact-5','wa-t-conv-5','{"historical":true,"outcome":"won","closed_at":"2026-10-15T10:00:00Z","title":5}'),'invalid_event');
RESET ROLE;
