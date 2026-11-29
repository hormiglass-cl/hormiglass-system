-- Only the quote schema slice required by the RPC; other tables come from existing migrations.
CREATE TABLE public.cotizaciones (
  id uuid PRIMARY KEY, numero_cotizacion text NOT NULL UNIQUE,
  cliente_id uuid NOT NULL REFERENCES public.clientes(id), oportunidad_id uuid REFERENCES public.oportunidades(id),
  estado text NOT NULL CHECK (estado IN ('borrador','enviada','aprobada','declinada','rechazada')),
  monto_total numeric NOT NULL DEFAULT 999, pdf_url text DEFAULT 'must-not-leak.pdf',
  comentario_publico text DEFAULT 'must-not-leak',
  created_at timestamptz NOT NULL DEFAULT '2026-11-27 12:00:00+00'
);
ALTER TABLE public.cotizaciones ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.cotizaciones TO service_role;

INSERT INTO clientes (id,nombre,rut,telefono) VALUES
  ('10000000-0000-4000-8000-000000000001','Same Name','A','+56900000000'),
  ('10000000-0000-4000-8000-000000000002','Same Name','B','+56900000000'),
  ('10000000-0000-4000-8000-000000000003','No quotes','C',NULL);
INSERT INTO whatsapp_contacts (contact_id,customer_id,phone,name) VALUES
  ('wa-prod-contact-30','10000000-0000-4000-8000-000000000001',NULL,NULL),
  ('episode-only',NULL,NULL,NULL),
  ('unlinked',NULL,'+56900000000','Same Name'),
  ('empty','10000000-0000-4000-8000-000000000003',NULL,NULL),
  ('conflict','10000000-0000-4000-8000-000000000001',NULL,NULL),
  ('conflict-episodes',NULL,NULL,NULL),
  ('conflict-opportunity','10000000-0000-4000-8000-000000000001',NULL,NULL);
INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES
  ('agree-1','wa-prod-contact-30'), ('agree-2','wa-prod-contact-30'), ('bound','episode-only'),
  ('conflict-now','conflict'), ('conflict-a','conflict-episodes'), ('conflict-b','conflict-episodes'),
  ('reassigned','conflict-opportunity');
WITH sales(n, episode, customer, current_customer, superseded) AS (VALUES
  (1,'agree-1',1,1,false), (2,'agree-2',1,1,false), (3,'bound',1,1,false),
  (4,'conflict-now',1,1,false), (5,'conflict-now',2,2,true),
  (6,'conflict-a',1,1,false), (7,'conflict-b',2,2,false), (8,'reassigned',1,2,false),
  (9,'legacy-unmapped',1,1,false)
), opportunities AS (
  INSERT INTO oportunidades (id,codigo,titulo,cliente_id)
  SELECT ('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid, episode||n, episode,
    ('10000000-0000-4000-8000-'||lpad(current_customer::text,12,'0'))::uuid FROM sales
  RETURNING id,codigo
)
INSERT INTO whatsapp_lead_links (external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash,superseded)
SELECT 'lead-'||n,episode,'+56900000000',('10000000-0000-4000-8000-'||lpad(customer::text,12,'0'))::uuid,id,1,'{}',repeat('a',64),superseded
FROM sales JOIN opportunities ON codigo=episode||n;

INSERT INTO cotizaciones (id,numero_cotizacion,cliente_id,oportunidad_id,estado) VALUES
  ('847bea8a-fad7-4e44-a19e-7007a106965f','COT-0042','10000000-0000-4000-8000-000000000001',NULL,'enviada'),
  ('30000000-0000-4000-8000-000000000001','COT-0043','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','borrador'),
  ('30000000-0000-4000-8000-000000000002','COT-0044','10000000-0000-4000-8000-000000000001',NULL,'aprobada'),
  ('30000000-0000-4000-8000-000000000003','COT-0045','10000000-0000-4000-8000-000000000001',NULL,'declinada'),
  ('30000000-0000-4000-8000-000000000004','COT-0046','10000000-0000-4000-8000-000000000001',NULL,'rechazada'),
  ('30000000-0000-4000-8000-000000000005','COT-0047','10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','enviada');

CREATE TABLE public.catalogo_productos (id uuid PRIMARY KEY, categoria text NOT NULL CHECK (categoria IN ('producto','servicio','insumo')), activo boolean NOT NULL, nombre text NOT NULL);
CREATE TABLE public.cotizacion_items (cotizacion_id uuid REFERENCES public.cotizaciones(id), producto_catalogo_id uuid REFERENCES public.catalogo_productos(id), producto text NOT NULL);
ALTER TABLE public.catalogo_productos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cotizacion_items ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.catalogo_productos, public.cotizacion_items TO service_role;
INSERT INTO public.catalogo_productos VALUES
  ('40000000-0000-4000-8000-000000000001','producto',true,'Not approved: COT-0042'),
  ('40000000-0000-4000-8000-000000000002','servicio',true,'Not approved: private PDF');
INSERT INTO public.cotizacion_items VALUES
  ('847bea8a-fad7-4e44-a19e-7007a106965f','40000000-0000-4000-8000-000000000001','Do not echo this item text'),
  ('30000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000002','Do not echo this item text');
