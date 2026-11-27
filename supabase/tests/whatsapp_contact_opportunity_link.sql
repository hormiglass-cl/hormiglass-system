-- Isolated fixture for contact.opportunity_linked (S3c). Runs after the contact chat command fixture.
-- Deployed schema: clientes.rut is nullable (20261110115941) and oportunidades has fecha_inicio/fecha_limite (schema.sql).
ALTER TABLE clientes ALTER COLUMN rut DROP NOT NULL;
ALTER TABLE oportunidades ADD COLUMN IF NOT EXISTS fecha_inicio date DEFAULT CURRENT_DATE, ADD COLUMN IF NOT EXISTS fecha_limite date;
-- A customer already known to the CRM, attached to its contact.
INSERT INTO clientes(id,nombre,apellido_razon_social,rut,telefono) VALUES
 ('75000000-0000-4000-8000-000000000001','Cliente Conocido','Cliente Conocido','co-rut','+56 9 6666 0002');
SET ROLE service_role;
WITH events(e) AS (VALUES
 -- New customer: a 1.3 contact with a commercial handoff and no opportunity.
 ('{"event_id":"co-new-upsert","type":"contact.upserted","contact_id":"co-new","protocol_revision":"1.3","data":{"revision":1,"phone":"+56966660001","name":"Nueva Cliente"}}'::jsonb),
 ('{"event_id":"co-new-handoff","type":"handoff.created","contact_id":"co-new","conversation_id":"co-episode-new","protocol_revision":"1.3","data":{"handoff_id":"co-new-handoff","kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"Wants a person","crm_seller_id":"73000000-0000-4000-8000-000000000001","phone":"+56966660001","name":"Nueva Cliente"}}'),
 -- Known customer: a 1.3 contact registered by its state, no opportunity yet.
 ('{"event_id":"co-known-state","type":"contact.state","contact_id":"co-known","protocol_revision":"1.3","data":{"state_version":1,"state":"qualifying","conversation_id":"co-episode-known","changed_at":"2026-11-27T12:00:00Z"}}'),
 -- Independent current notice for the fresh-load test.
 ('{"event_id":"co-retry-upsert","type":"contact.upserted","contact_id":"co-retry","protocol_revision":"1.3","data":{"revision":1,"phone":"+56966660004","name":"Retry"}}'),
 ('{"event_id":"co-retry-state","type":"contact.state","contact_id":"co-retry","protocol_revision":"1.3","data":{"state_version":1,"state":"qualifying","conversation_id":"co-episode-retry","changed_at":"2026-11-27T12:00:00Z"}}'),
 -- A conversation without a 1.3 contact.
 ('{"event_id":"co-legacy-handoff","type":"handoff.created","conversation_id":"co-legacy","protocol_revision":"1.2","data":{"handoff_id":"co-legacy-handoff","kind":"commercial","area":"sales","reason":"human_requested","priority":"alta","description":"Legacy","crm_seller_id":"73000000-0000-4000-8000-000000000001","phone":"+56966660003"}}'))
SELECT whatsapp_receive_event(e||'{"schema_version":1}'::jsonb,repeat(md5(e::text),2)) FROM events;
RESET ROLE;
UPDATE whatsapp_contacts SET customer_id='75000000-0000-4000-8000-000000000001' WHERE contact_id='co-known';
