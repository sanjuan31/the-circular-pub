-- Atomic turn claiming and failure recording for the server orchestrator.

create or replace function public.claim_conversation_turn(
  p_turn_id uuid,
  p_stale_after_seconds integer default 120
)
returns jsonb
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_turn public.conversation_turns;
  v_session public.sessions;
  v_stale_after integer := greatest(30, least(coalesce(p_stale_after_seconds, 120), 600));
begin
  select * into v_turn
  from public.conversation_turns
  where id = p_turn_id
  for update;

  if not found then
    raise exception 'Turn not found' using errcode = 'P0002';
  end if;

  if v_turn.status = 'completed' or v_turn.status = 'failed_terminal' then
    return pg_catalog.jsonb_build_object('claimed', false, 'reason', v_turn.status, 'turn', pg_catalog.to_jsonb(v_turn));
  end if;

  if v_turn.status = 'processing'
     and v_turn.started_at is not null
     and v_turn.started_at > pg_catalog.now() - pg_catalog.make_interval(secs => v_stale_after) then
    return pg_catalog.jsonb_build_object('claimed', false, 'reason', 'already_processing', 'turn', pg_catalog.to_jsonb(v_turn));
  end if;

  if v_turn.status not in ('received', 'failed_retryable', 'processing') then
    return pg_catalog.jsonb_build_object('claimed', false, 'reason', 'not_claimable', 'turn', pg_catalog.to_jsonb(v_turn));
  end if;

  select * into v_session
  from public.sessions
  where id = v_turn.session_id
  for update;

  if not found or v_session.status <> 'active' then
    return pg_catalog.jsonb_build_object('claimed', false, 'reason', 'session_not_active', 'turn', pg_catalog.to_jsonb(v_turn));
  end if;

  update public.conversation_turns
  set status = 'processing',
      attempt_count = attempt_count + 1,
      started_at = pg_catalog.now(),
      error_code = null,
      updated_at = pg_catalog.now()
  where id = p_turn_id
  returning * into v_turn;

  return pg_catalog.jsonb_build_object('claimed', true, 'turn', pg_catalog.to_jsonb(v_turn));
end;
$function$;

revoke all on function public.claim_conversation_turn(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_conversation_turn(uuid, integer) to service_role;

create or replace function public.fail_conversation_turn(
  p_turn_id uuid,
  p_error_code text,
  p_retryable boolean default true
)
returns public.conversation_turns
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_turn public.conversation_turns;
  v_safe_error_code text;
begin
  v_safe_error_code := pg_catalog.left(
    pg_catalog.regexp_replace(coalesce(p_error_code, 'internal_error'), '[^a-zA-Z0-9_.-]', '_', 'g'),
    80
  );

  update public.conversation_turns
  set status = case when coalesce(p_retryable, true) then 'failed_retryable' else 'failed_terminal' end,
      error_code = v_safe_error_code,
      updated_at = pg_catalog.now()
  where id = p_turn_id and status = 'processing'
  returning * into v_turn;

  if not found then
    raise exception 'Turn is not processing' using errcode = '55000';
  end if;

  return v_turn;
end;
$function$;

revoke all on function public.fail_conversation_turn(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.fail_conversation_turn(uuid, text, boolean) to service_role;
