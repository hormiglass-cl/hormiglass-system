-- Public receiver fixtures for the contact-wide inbox and history. Existing suites seed roles,
-- legacy inbox rows, the won historical lead and the first historical message for contact 4.
SET ROLE service_role;
WITH states(id,state,progress,episode) AS (VALUES
  ('ready','ready_to_quote',0,'a'), ('handoff','handed_off',100,'h'),
  ('held','seller_held',100,'s'), ('progress','qualifying',90,'p'),
  ('a','qualifying',40,'x'), ('b','qualifying',40,'y'), ('newer','qualifying',40,'n'),
  ('null','qualifying',40,'z'), ('low','qualifying',10,'l'), ('idle','idle',100,NULL)
), events(e) AS (
  SELECT jsonb_build_object('event_id','ci-state-'||id,'type','contact.state','contact_id','ci-'||id,
    'data',jsonb_build_object('state_version',1,'state',state,'progress',progress,
      'stage','unknown_stage','conversation_id','ci-ep-'||episode,'changed_at','2026-11-27T00:00:00Z')) FROM states
  UNION ALL SELECT '{"event_id":"ci-upsert","type":"contact.upserted","contact_id":"ci-upsert","data":{"revision":1,"name":"Solo contacto","phone":"+56912341234"}}'
  UNION ALL SELECT '{"event_id":"ci-notice-upsert","type":"contact.upserted","contact_id":"ci-notice","data":{"revision":1,"name":"Notice fixture","phone":"+56912341235"}}'
  UNION ALL SELECT '{"event_id":"ci-notice-state","type":"contact.state","contact_id":"ci-notice","data":{"state_version":1,"state":"idle","conversation_id":"ci-ep-notice","changed_at":"2026-11-27T00:00:00Z"}}'
)
SELECT whatsapp_receive_event(e||'{"schema_version":1,"protocol_revision":"1.3"}',repeat(md5(e::text),2)) FROM events;

-- Deliberately insert the inbound ties in reverse key order; legacy direction/sender still apply.
WITH messages(id,contact,episode,at) AS (VALUES
  ('ci-msg-b','ci-b','ci-ep-y2','2026-10-17T12:00:00Z'), ('ci-msg-a','ci-a','ci-ep-x','2026-10-17T12:00:00Z'),
  ('ci-msg-b-old','ci-b','ci-ep-y','2026-10-10T12:00:00Z'),
  ('ci-msg-newer','ci-newer','ci-ep-n','2026-10-17T12:00:00.123Z'), ('ci-msg-low','ci-low','ci-ep-l','2026-10-19T12:00:00Z'),
  ('ci-msg-progress','ci-progress','ci-ep-p','2026-10-01T12:00:00Z'),
  ('ci-msg-second','wa-t-contact-4','ci-ep-history','2026-10-17T12:00:00Z')
), events(e) AS (
  SELECT jsonb_build_object('event_id','evt-'||id,'type','message.new','contact_id',contact,'conversation_id',episode,
    'data',jsonb_build_object('message_id',id,'direction','inbound','sender','customer','text',id,'sent_at',at)) FROM messages
  UNION ALL SELECT '{"event_id":"ci-closed","type":"lead.qualified","contact_id":"wa-t-contact-4","conversation_id":"ci-ep-history","data":{"lead_id":"ci-closed-lead","revision":1,"historical":true,"outcome":"lost","closed_at":"2026-10-18T10:00:00Z","title":"Lost","requirement":"Closed requirement","phone":"+56912341236","rut":"private-fixture","name":"Private historical name","crm_seller_id":"73000000-0000-4000-8000-000000000002"}}'
)
SELECT whatsapp_receive_event(e||'{"schema_version":1,"protocol_revision":"1.3"}',repeat(md5(e::text),2)) FROM events;

-- A pre-1.3 message in an episode later mapped to a contact keeps the same seller attribution.
SELECT whatsapp_receive_event('{"schema_version":1,"protocol_revision":"1.2","event_id":"ci-legacy-seller-event",
  "type":"message.new","conversation_id":"wa-t-conv-1","data":{"message_id":"ci-legacy-seller","direction":"outbound",
  "sender":"seller","text":"Respuesta anterior","sent_at":"2026-10-01T12:00:00Z","crm_seller_id":"73000000-0000-4000-8000-000000000002"}}',
  repeat(md5('ci-legacy-seller-event'),2));
RESET ROLE;
