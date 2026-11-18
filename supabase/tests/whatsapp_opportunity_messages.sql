\set ON_ERROR_STOP on
-- WhatsApp history of an opportunity: the stored message.new events, read through a checked RPC.
CREATE FUNCTION pg_temp.ok(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'assertion: %',label; END IF; END $$;
CREATE FUNCTION pg_temp.ev(eid text, typ text, conv text, data jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.whatsapp_receive_event(jsonb_build_object('schema_version',1,'protocol_revision','1.2','event_id',eid,'type',typ,'conversation_id',conv,'data',data),repeat(md5(eid),2)) $$;
INSERT INTO usuarios(id,nombre,email,rol,activo,auth_id) VALUES
  ('21000000-0000-4000-8000-000000000001','History seller','history-seller@example.invalid','user',true,'31000000-0000-4000-8000-000000000001'),
  ('21000000-0000-4000-8000-000000000002','History finance','history-finance@example.invalid','finanzas',true,'31000000-0000-4000-8000-000000000002'),
  ('21000000-0000-4000-8000-000000000003','History inactive','history-inactive@example.invalid','user',false,'31000000-0000-4000-8000-000000000003');

-- A lead, its messages out of order, a seller message and a message of another conversation.
SET ROLE service_role;
SELECT (pg_temp.ev('history-lead','lead.qualified','history-chat','{"lead_id":"history-lead","revision":1,"phone":"+56977777791","name":"History Buyer","crm_seller_id":"21000000-0000-4000-8000-000000000001","title":"Fence","requirement":"Panels"}')->>'crm_opportunity_id') AS op \gset
SELECT pg_temp.ev('history-m2','message.new','history-chat','{"message_id":"history-m2","direction":"outbound","sender":"bot","text":"How many meters?","sent_at":"2026-11-18T10:00:05Z"}');
SELECT pg_temp.ev('history-m1','message.new','history-chat','{"message_id":"history-m1","direction":"inbound","sender":"customer","text":"I need a fence","sent_at":"2026-11-18T10:00:00Z"}');
SELECT pg_temp.ev('history-m3','message.new','history-chat','{"message_id":"history-m3","direction":"outbound","sender":"seller","crm_seller_id":"21000000-0000-4000-8000-000000000001","text":"I will call you","sent_at":"2026-11-18T10:05:00Z"}');
SELECT pg_temp.ev('history-other','message.new','other-chat','{"message_id":"history-other","direction":"inbound","sender":"customer","text":"Not this one","sent_at":"2026-11-18T09:00:00Z"}');
RESET ROLE;
INSERT INTO oportunidades(cliente_id,codigo,titulo)
  SELECT cliente_id,'HISTORY-UNLINKED','Unlinked' FROM oportunidades WHERE id=:'op' RETURNING id AS unlinked \gset

-- Browsers never read the table directly; anonymous callers cannot execute the RPC.
SET ROLE authenticated;
DO $$ BEGIN PERFORM 1 FROM public.whatsapp_messages; RAISE EXCEPTION 'expected denial'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN PERFORM public.whatsapp_opportunity_messages(gen_random_uuid()); RAISE EXCEPTION 'expected denial'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
RESET ROLE;

CREATE FUNCTION pg_temp.as_user(auth_id text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub',auth_id,false); $$;

-- An inactive user is refused.
SELECT pg_temp.as_user('31000000-0000-4000-8000-000000000003');
SET ROLE authenticated;
DO $$ BEGIN PERFORM public.whatsapp_opportunity_messages(gen_random_uuid()); RAISE EXCEPTION 'expected forbidden'; EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'forbidden' THEN RAISE; END IF; END $$;
RESET ROLE;

-- Any active user (same visibility as the lead panel) gets the history in sent order, with the sender.
SELECT pg_temp.as_user('31000000-0000-4000-8000-000000000002');
SET ROLE authenticated;
SELECT public.whatsapp_opportunity_messages(:'op') AS history \gset
SELECT public.whatsapp_opportunity_messages(:'unlinked') IS NULL AS unlinked_is_null \gset
RESET ROLE;
SELECT pg_temp.ok(jsonb_array_length(:'history'::jsonb)=3,'only the opportunity''s conversation, three messages');
SELECT pg_temp.ok((SELECT jsonb_agg(m->>'message_id') FROM jsonb_array_elements(:'history'::jsonb) m)='["history-m1","history-m2","history-m3"]'::jsonb,'ordered by sent_at, not by arrival');
SELECT pg_temp.ok((:'history'::jsonb)->0 = '{"message_id":"history-m1","direction":"inbound","sender":"customer","text":"I need a fence","sent_at":"2026-11-18T10:00:00Z","crm_seller_id":null,"seller_name":null}'::jsonb,'customer message shape');
SELECT pg_temp.ok((:'history'::jsonb)->2->>'seller_name'='History seller' AND (:'history'::jsonb)->2->>'crm_seller_id'='21000000-0000-4000-8000-000000000001','seller message names the seller');
SELECT pg_temp.ok(:'unlinked_is_null','an opportunity without WhatsApp returns null');
