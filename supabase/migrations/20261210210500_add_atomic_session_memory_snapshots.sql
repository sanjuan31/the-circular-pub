-- Atomic, server-only persistence for periodic semantic session-memory snapshots.
create or replace function public.save_session_memory_snapshot(
  p_session_id uuid,
  p_expected_version integer,
  p_summary text,
  p_current_thread text,
  p_open_questions jsonb,
  p_active_travelers jsonb,
  p_recent_events jsonb,
  p_source_message_range jsonb
)
returns integer
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_current_version integer;
  v_next_version integer;
begin
  if p_summary is null or pg_catalog.length(pg_catalog.btrim(p_summary)) = 0
     or pg_catalog.length(p_summary) > 6000 then
    raise exception 'Memory summary is invalid' using errcode = '22023';
  end if;

  select memory_version into v_current_version
  from public.sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'Session not found' using errcode = 'P0002';
  end if;

  if v_current_version <> p_expected_version then
    return v_current_version;
  end if;

  v_next_version := v_current_version + 1;

  insert into public.session_memory_snapshots (
    session_id, version, summary, current_thread, open_questions,
    active_travelers, recent_events, source_message_range
  ) values (
    p_session_id, v_next_version, pg_catalog.btrim(p_summary),
    nullif(pg_catalog.btrim(coalesce(p_current_thread, '')), ''),
    coalesce(p_open_questions, '[]'::jsonb),
    coalesce(p_active_travelers, '[]'::jsonb),
    coalesce(p_recent_events, '[]'::jsonb),
    coalesce(p_source_message_range, '{}'::jsonb)
  );

  update public.sessions
  set memory_version = v_next_version
  where id = p_session_id;

  return v_next_version;
end;
$function$;

revoke all on function public.save_session_memory_snapshot(uuid, integer, text, text, jsonb, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_session_memory_snapshot(uuid, integer, text, text, jsonb, jsonb, jsonb, jsonb)
  to service_role;
