-- Add compare-and-prepare overloads. The two-argument RPCs keep their exact legacy behavior.
BEGIN;
DO $migration$
DECLARE
  legacy regprocedure;
  definition text;
  signature text;
  prepare_at constant text := '  RETURN public.whatsapp_handoff_prepare(';
BEGIN
  FOREACH legacy IN ARRAY ARRAY[
    'public.whatsapp_handoff_command(uuid,text)'::regprocedure,
    'public.whatsapp_conversation_handoff_command(text,text)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(legacy);
    signature := '(' || pg_get_function_identity_arguments(legacy) || ')';
    IF position(signature IN definition)=0 OR position(prepare_at IN definition)=0
      OR position(prepare_at IN substring(definition FROM position(prepare_at IN definition)+length(prepare_at)))>0
    THEN RAISE EXCEPTION 'whatsapp guarded handoff command prerequisite drift'; END IF;

    -- Reuse the actual authorization, selector and transaction lock from each legacy command.
    -- Compare after those checks, but before prepare can update, abandon or claim any outbox row.
    definition := replace(definition,signature,left(signature,-1) || ', p_expected_handoff_id text)');
    definition := replace(definition,prepare_at,$guard$  IF p_expected_handoff_id IS NULL OR p_expected_handoff_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' THEN
    RAISE EXCEPTION 'invalid_command';
  END IF;
  IF h.external_handoff_id IS DISTINCT FROM p_expected_handoff_id THEN
    RAISE EXCEPTION 'handoff_changed';
  END IF;
$guard$ || prepare_at);
    EXECUTE definition;
  END LOOP;
END $migration$;
REVOKE ALL ON FUNCTION public.whatsapp_handoff_command(uuid,text,text),
  public.whatsapp_conversation_handoff_command(text,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_handoff_command(uuid,text,text),
  public.whatsapp_conversation_handoff_command(text,text,text) TO authenticated;
COMMIT;
