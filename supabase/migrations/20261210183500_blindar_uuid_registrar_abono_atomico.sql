-- Blindar el parseo de UUID en registrar_abono_atomico para evitar errores 22P02
-- si un cliente envía un identificador no-UUID (ej. pago-<timestamp>).
CREATE OR REPLACE FUNCTION public.registrar_abono_atomico(
  p_oportunidad_id UUID,
  p_pago JSONB,
  p_operacion TEXT DEFAULT 'crear'::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_usuario_id UUID;
  v_usuario_nombre TEXT;
  v_op RECORD;
  v_operacion TEXT := lower(trim(coalesce(p_operacion, '')));
  v_raw_id TEXT;
  v_id UUID;
  v_monto NUMERIC;
  v_path TEXT;
  v_nombre TEXT;
  v_nota TEXT;
  v_total_validado NUMERIC;
  v_pagos_json JSONB;
BEGIN
  IF v_operacion NOT IN ('crear', 'editar', 'eliminar') THEN
    RAISE EXCEPTION 'Operación no soportada (crear, editar, eliminar)';
  END IF;

  v_usuario_id := public.current_usuario_id();
  IF v_usuario_id IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado o inactivo' USING ERRCODE = '42501';
  END IF;

  SELECT nombre INTO v_usuario_nombre FROM public.usuarios
  WHERE id = v_usuario_id AND activo = true;

  SELECT * INTO v_op FROM public.oportunidades
  WHERE id = p_oportunidad_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Oportunidad no encontrada';
  END IF;

  v_raw_id := nullif(trim(coalesce(p_pago->>'id', '')), '');

  IF v_operacion = 'crear' THEN
    IF v_raw_id IS NOT NULL AND v_raw_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_id := v_raw_id::uuid;
    ELSE
      v_id := gen_random_uuid();
    END IF;

    v_monto := (p_pago->>'monto')::numeric;
    IF v_monto IS NULL OR v_monto <= 0 THEN
      RAISE EXCEPTION 'El monto debe ser un valor positivo en CLP';
    END IF;

    v_path := nullif(trim(p_pago->>'comprobante_url'), '');
    v_nombre := nullif(trim(p_pago->>'comprobante_nombre'), '');
    IF v_path IS NULL OR v_nombre IS NULL THEN
      RAISE EXCEPTION 'Se requiere adjuntar el comprobante de pago';
    END IF;

    v_nota := coalesce(nullif(trim(p_pago->>'nota'), ''), 'Abono registrado');

    INSERT INTO public.abonos (
      id,
      oportunidad_id,
      monto,
      fecha,
      nota,
      comprobante_url,
      comprobante_nombre,
      estado,
      creado_por_id,
      creado_por_nombre,
      created_at
    ) VALUES (
      v_id,
      p_oportunidad_id,
      v_monto,
      now(),
      v_nota,
      v_path,
      v_nombre,
      'pendiente',
      v_usuario_id,
      v_usuario_nombre,
      now()
    );

    INSERT INTO public.actividades_op (
      oportunidad_id, usuario_id, usuario_nombre, tipo, contenido
    ) VALUES (
      p_oportunidad_id, v_usuario_id, v_usuario_nombre, 'abono',
      'Nuevo abono registrado por $' || v_monto::text || ' (pendiente de validación en Caja)'
    );

    INSERT INTO public.notificaciones (
      usuario_id,
      mensaje,
      tipo,
      leido,
      entidad_relacionada,
      fecha,
      link_url
    )
    SELECT
      u.id,
      'Nuevo abono de $' || v_monto::text || ' en ' || coalesce(v_op.codigo, 'NV') || ' (' || coalesce(v_op.titulo, 'Venta') || ') pendiente de validar en Caja',
      'info',
      false,
      'abono',
      now(),
      '/caja?tab=validacion&abono=' || v_id::text
    FROM public.usuarios u
    WHERE u.activo = true AND u.rol IN ('admin', 'finanzas') AND u.id <> v_usuario_id;

  ELSIF v_operacion = 'editar' THEN
    IF v_raw_id IS NULL OR v_raw_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Identificador de abono inválido';
    END IF;
    v_id := v_raw_id::uuid;

    v_monto := (p_pago->>'monto')::numeric;
    IF v_monto IS NULL OR v_monto <= 0 THEN
      RAISE EXCEPTION 'El monto debe ser positivo';
    END IF;

    v_nota := coalesce(nullif(trim(p_pago->>'nota'), ''), 'Abono editado');

    UPDATE public.abonos SET
      monto = v_monto,
      nota = v_nota,
      updated_at = now()
    WHERE id = v_id AND oportunidad_id = p_oportunidad_id;

    INSERT INTO public.actividades_op (
      oportunidad_id, usuario_id, usuario_nombre, tipo, contenido
    ) VALUES (
      p_oportunidad_id, v_usuario_id, v_usuario_nombre, 'abono',
      'Abono editado a $' || v_monto::text
    );

  ELSE -- 'eliminar'
    IF v_raw_id IS NULL OR v_raw_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Identificador de abono inválido';
    END IF;
    v_id := v_raw_id::uuid;

    UPDATE public.abonos SET
      estado = 'anulado',
      updated_at = now()
    WHERE id = v_id AND oportunidad_id = p_oportunidad_id;

    INSERT INTO public.actividades_op (
      oportunidad_id, usuario_id, usuario_nombre, tipo, contenido
    ) VALUES (
      p_oportunidad_id, v_usuario_id, v_usuario_nombre, 'abono',
      'Abono anulado por ' || v_usuario_nombre
    );
  END IF;

  SELECT coalesce(SUM(monto), 0) INTO v_total_validado
  FROM public.abonos
  WHERE oportunidad_id = p_oportunidad_id AND estado = 'validado';

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', a.id,
      'monto', a.monto,
      'fecha', to_char(a.fecha AT TIME ZONE 'America/Santiago', 'DD-MM-YYYY HH24:MI'),
      'fecha_iso', a.fecha,
      'nota', a.nota,
      'estado', a.estado,
      'motivo_rechazo', a.motivo_rechazo,
      'cuenta_bancaria_id', a.cuenta_bancaria_id,
      'comprobante_nombre', a.comprobante_nombre,
      'comprobante_url', a.comprobante_url,
      'creado_por', a.creado_por_nombre,
      'validado_por', a.validado_por_nombre,
      'validado_at', a.validado_at
    ) ORDER BY a.fecha ASC
  ), '[]'::jsonb)
  INTO v_pagos_json
  FROM public.abonos a
  WHERE a.oportunidad_id = p_oportunidad_id AND a.estado <> 'anulado';

  UPDATE public.oportunidades SET
    monto_abonado = v_total_validado,
    comprobantes_pago = v_pagos_json
  WHERE id = p_oportunidad_id;

  RETURN jsonb_build_object(
    'comprobantes_pago', v_pagos_json,
    'monto_abonado', v_total_validado
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.registrar_abono_atomico(UUID, JSONB, TEXT) TO authenticated;
