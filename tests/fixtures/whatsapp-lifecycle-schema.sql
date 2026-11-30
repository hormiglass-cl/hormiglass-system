-- Compact local base; the runner applies the real quote, lost, and WhatsApp migrations.
ALTER TABLE public.oportunidades ADD COLUMN fecha_limite date;
CREATE TABLE public.cotizaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), oportunidad_id uuid REFERENCES public.oportunidades(id),
  cliente_id uuid REFERENCES public.clientes(id), numero_cotizacion text,
  estado text NOT NULL DEFAULT 'borrador', version integer, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.catalogo_productos (id uuid PRIMARY KEY, nombre text NOT NULL, categoria text NOT NULL, activo boolean NOT NULL);
CREATE TABLE public.cotizacion_items (cotizacion_id uuid NOT NULL REFERENCES public.cotizaciones(id), producto_catalogo_id uuid REFERENCES public.catalogo_productos(id), producto text NOT NULL);
GRANT SELECT, UPDATE ON public.oportunidades,public.cotizaciones TO authenticated;
GRANT SELECT ON public.usuarios TO authenticated;
GRANT SELECT, UPDATE ON public.cotizaciones TO service_role;
UPDATE public.usuarios SET auth_id='90000000-0000-4000-8000-000000000001' WHERE id='10000000-0000-4000-8000-000000000001';
INSERT INTO public.usuarios(id,nombre,email,rol,auth_id) VALUES
 ('10000000-0000-4000-8000-000000000003','Admin','admin@example.invalid','admin','90000000-0000-4000-8000-000000000003'),
 ('10000000-0000-4000-8000-000000000004','Other seller','other@example.invalid','user','90000000-0000-4000-8000-000000000004');
INSERT INTO public.clientes(id,nombre,rut,telefono) VALUES ('20000000-0000-4000-8000-000000000001','Synthetic','12345678-9','+56911111111');
