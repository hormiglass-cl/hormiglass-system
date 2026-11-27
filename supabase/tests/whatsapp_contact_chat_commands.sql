-- Isolated app users and bot events for the public command RPC tests.
INSERT INTO usuarios(id, auth_id, nombre, email, rol, activo) VALUES
 ('73000000-0000-4000-8000-000000000001','73100000-0000-4000-8000-000000000001','Seller 1','cc1@example.invalid','user',true),
 ('73000000-0000-4000-8000-000000000002','73100000-0000-4000-8000-000000000002','Seller 2','cc2@example.invalid','user',true),
 ('73000000-0000-4000-8000-000000000003','73100000-0000-4000-8000-000000000003','Admin','cc3@example.invalid','admin',true),
 ('73000000-0000-4000-8000-000000000004','73100000-0000-4000-8000-000000000004','Worker','cc4@example.invalid','mano_obra',true),
 ('73000000-0000-4000-8000-000000000005','73100000-0000-4000-8000-000000000005','Inactive seller','cc5@example.invalid','user',false);
SET ROLE service_role;
WITH events(e) AS (VALUES
 ('{"event_id":"cc-legacy","type":"ownership.released","conversation_id":"cc-episode-2","protocol_revision":"1.2","data":{"version":8,"reason":"seller_released"}}'::jsonb),
 ('{"event_id":"cc-state1","type":"contact.state","contact_id":"cc-main","protocol_revision":"1.3","data":{"state_version":1,"state":"qualifying","conversation_id":"cc-episode-2","changed_at":"2026-11-27T12:00:00Z"}}'),
 ('{"event_id":"cc-state2","type":"contact.state","contact_id":"cc-other","protocol_revision":"1.3","data":{"state_version":1,"state":"qualifying","changed_at":"2026-11-27T12:00:00Z"}}'))
SELECT whatsapp_receive_event(e||'{"schema_version":1}'::jsonb,repeat(md5(e::text),2)) FROM events;
SELECT whatsapp_receive_event('{"schema_version":1,"event_id":"cc-lead","type":"lead.qualified","contact_id":"cc-main","conversation_id":"cc-episode-1","protocol_revision":"1.3","data":{"lead_id":"cc-lead","revision":1,"phone":"+56955551111","rut":"cc-rut","name":"Test","title":"Contact command fixture","requirement":"Glass","crm_seller_id":"73000000-0000-4000-8000-000000000001"}}',repeat('a',64));
-- Independent mapped opportunities for the list and automatic acknowledgement regressions.
WITH fixtures(kind,phone) AS (VALUES ('list','+56955551112'),('ack','+56955551113')),
leads AS MATERIALIZED (
  SELECT kind, whatsapp_receive_event(jsonb_build_object('schema_version',1,'protocol_revision','1.3',
    'event_id','cc-fix-lead-'||kind,'type','lead.qualified','contact_id','cc-fix-'||kind,'conversation_id','cc-fix-episode-'||kind,
    'data',jsonb_build_object('lead_id','cc-fix-lead-'||kind,'revision',1,'phone',phone,'rut','cc-fix-rut-'||kind,
      'name','Test','title','Contact fix '||kind,'requirement','Glass','crm_seller_id','73000000-0000-4000-8000-000000000001')),
    repeat(md5('fix-lead-'||kind),2)) AS response FROM fixtures
)
SELECT whatsapp_receive_event(jsonb_build_object('schema_version',1,'protocol_revision','1.3',
  'event_id','cc-fix-handoff-'||kind,'type','handoff.created','contact_id','cc-fix-'||kind,'conversation_id','cc-fix-episode-'||kind,
  'data',jsonb_build_object('handoff_id','cc-fix-handoff-'||kind,'kind','commercial','area','sales','reason','human_requested',
    'priority','alta','description','Wants a person','crm_opportunity_id',response->>'crm_opportunity_id')),
  repeat(md5('fix-handoff-'||kind),2)) FROM leads;
RESET ROLE;
