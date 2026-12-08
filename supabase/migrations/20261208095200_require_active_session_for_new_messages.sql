
create or replace function public.append_session_user_message(
  p_session_id uuid,
  p_content text,
  p_idempotency_key uuid default null,
  p_metadata jsonb default '{}'::jsonb
)
returns public.messages
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session public.sessions;
  v_existing public.messages;
  v_next_sequence bigint;
  v_message public.messages;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_content is null or pg_catalog.length(pg_catalog.btrim(p_content)) = 0 then
    raise exception 'Message content cannot be empty' using errcode = '22023';
  end if;

  select * into v_session
  from public.sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'Session not found' using errcode = 'P0002';
  end if;

  if v_session.status <> 'active' then
    raise exception 'Session is not active' using errcode = '55000';
  end if;

  if p_idempotency_key is not null then
    select * into v_existing
    from public.messages
    where session_id = p_session_id
      and idempotency_key = p_idempotency_key;

    if found then
      return v_existing;
    end if;
  end if;

  select coalesce(pg_catalog.max(sequence_number), 0) + 1
  into v_next_sequence
  from public.messages
  where session_id = p_session_id;

  insert into public.messages (
    session_id, sequence_number, role, content, metadata, idempotency_key
  ) values (
    p_session_id, v_next_sequence, 'user', p_content, coalesce(p_metadata, '{}'::jsonb), p_idempotency_key
  )
  returning * into v_message;

  update public.sessions
  set updated_at = pg_catalog.now()
  where id = p_session_id;

  return v_message;
end;
$$;

revoke execute on function public.append_session_user_message(uuid, text, uuid, jsonb) from public, anon;
grant execute on function public.append_session_user_message(uuid, text, uuid, jsonb) to authenticated;
