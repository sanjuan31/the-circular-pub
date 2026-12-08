create or replace function public.complete_conversation_turn(
  p_turn_id uuid,
  p_content text,
  p_role text,
  p_traveler_id uuid default null,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_turn public.conversation_turns;
  v_session public.sessions;
  v_next_sequence bigint;
  v_message public.messages;
begin
  if p_content is null or pg_catalog.length(pg_catalog.btrim(p_content)) = 0
     or pg_catalog.length(p_content) > 20000 then
    raise exception 'Assistant content is invalid' using errcode = '22023';
  end if;

  if p_role is null or p_role not in ('host', 'traveler')
     or (p_role = 'host' and p_traveler_id is not null)
     or (p_role = 'traveler' and p_traveler_id is null) then
    raise exception 'Assistant participant is invalid' using errcode = '22023';
  end if;

  select * into v_turn from public.conversation_turns where id = p_turn_id for update;
  if not found then
    raise exception 'Turn not found' using errcode = 'P0002';
  end if;
  if v_turn.status <> 'processing' then
    raise exception 'Turn is not processing' using errcode = '55000';
  end if;

  select * into v_session from public.sessions where id = v_turn.session_id for update;
  if not found or v_session.status <> 'active' then
    raise exception 'Session is not active' using errcode = '55000';
  end if;

  if p_role = 'traveler' and not exists (
    select 1 from public.session_travelers st
    where st.session_id = v_turn.session_id
      and st.traveler_id = p_traveler_id
      and st.status = 'present'
  ) then
    raise exception 'Traveler is not present in this session' using errcode = '22023';
  end if;

  select coalesce(pg_catalog.max(sequence_number), 0) + 1
    into v_next_sequence
  from public.messages
  where session_id = v_turn.session_id;

  insert into public.messages (session_id, sequence_number, role, traveler_id, content, metadata)
  values (v_turn.session_id, v_next_sequence, p_role, p_traveler_id, p_content, coalesce(p_metadata, '{}'::jsonb))
  returning * into v_message;

  update public.conversation_turns
  set status = 'completed',
      assistant_message_id = v_message.id,
      participant_role = p_role,
      traveler_id = p_traveler_id,
      error_code = null,
      completed_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  where id = p_turn_id;

  update public.sessions set updated_at = pg_catalog.now() where id = v_turn.session_id;

  return pg_catalog.jsonb_build_object(
    'turn', (select pg_catalog.to_jsonb(t) from public.conversation_turns t where t.id = p_turn_id),
    'assistant_message', pg_catalog.to_jsonb(v_message)
  );
end;
$function$;
