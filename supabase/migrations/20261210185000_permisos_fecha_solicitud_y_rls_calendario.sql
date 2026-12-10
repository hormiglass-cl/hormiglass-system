-- 1. Agregar fecha_solicitud a trabajador_permisos_ausencias
ALTER TABLE public.trabajador_permisos_ausencias
  ADD COLUMN IF NOT EXISTS fecha_solicitud DATE NOT NULL DEFAULT CURRENT_DATE;

UPDATE public.trabajador_permisos_ausencias
SET fecha_solicitud = (created_at AT TIME ZONE 'America/Santiago')::date
WHERE created_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_trabajador_permisos_fechas
  ON public.trabajador_permisos_ausencias (fecha_inicio, fecha_fin);

-- 2. Permitir lectura de ausencias y permisos en el Calendario General a usuarios activos autenticados
DROP POLICY IF EXISTS trabajador_permisos_lectura_calendario ON public.trabajador_permisos_ausencias;
CREATE POLICY trabajador_permisos_lectura_calendario
  ON public.trabajador_permisos_ausencias
  FOR SELECT
  TO authenticated
  USING (public.current_usuario_id() IS NOT NULL);

DROP POLICY IF EXISTS trabajador_asistencia_lectura_calendario ON public.trabajador_asistencia;
CREATE POLICY trabajador_asistencia_lectura_calendario
  ON public.trabajador_asistencia
  FOR SELECT
  TO authenticated
  USING (public.current_usuario_id() IS NOT NULL);
