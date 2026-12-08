-- Conversation turn ledger and server-authoritative writes.
-- User messages enter through narrowly scoped authenticated RPCs.
-- Assistant messages and turn completion are server-only.

create table public.conversation_turns (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key uuid not null,
  user_message_id uuid not null references public.messages(id) on delete cascade,
  assistant_message_id uuid unique references public.messages(id) on delete set null,
  status text not null default 'received'
    check (status in ('received', 'processing', 'completed', 'failed_retryable', 'failed_terminal')),
  participant_role text,
  traveler_id uuid references public.travelers(id) on delete set null,
  error_code text,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint conversation_turns_participant_check check (
    (participant_role is null and traveler_id is null)
    or (participant_role = 'host' and traveler_id is null)
    or (participant_role = 'traveler' and traveler_id is not null)
  ),
  constraint conversation_turns_session_idempotency_unique unique (session_id, idempotency_key),
  constraint conversation_turns_user_message_unique unique (user_message_id)
);

create index conversation_turns_user_created_idx
  on public.conversation_turns (user_id, created_at desc);
create index conversation_turns_status_created_idx
  on public.conversation_turns (status, created_at)
  where status in ('received', 'failed_retryable', 'processing');

alter table public.conversation_turns enable row level security;
revoke all on table public.conversation_turns from public, anon, authenticated;
grant select, insert, update on table public.conversation_turns to service_role;

comment on table public.conversation_turns is
  'Server-managed idempotent processing ledger for one user message and its assistant response.';

-- Do not allow clients to insert forged host/traveler messages or mutate
-- server-managed session state. Reads remain available under existing RLS.
revoke insert, update, delete, truncate, references, trigger
  on table public.messages from authenticated;
revoke insert, update, delete, truncate, references, trigger
  on table public.session_events from authenticated;
revoke insert, update, delete, truncate, references, trigger
  on table public.session_memory_snapshots from authenticated;
revoke insert, update, delete, truncate, references, trigger
  on table public.session_travelers from authenticated;
revoke insert, update, delete, truncate, references, trigger
  on table public.concept_threads from authenticated;
revoke insert, update, delete, truncate, references, trigger
  on table public.concept_thread_travelers from authenticated;
revoke insert, update, delete, truncate, references, trigger
  on table public.traveler_connections from authenticated;

-- Preserve the existing user-message API, but move its INSERT behind a
-- tightly scoped function. SECURITY DEFINER is safe here because the function
-- checks auth.uid(), verifies ownership, uses a fixed search_path and performs
-- no dynamic SQL.
create or replace function public.append_session_user_message(
  p_session_id uuid,
  p_content text,
  p_idempotency_key uuid default null,
  p_metadata jsonb default '{}'::jsonb
)
returns public.messages
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_session public.sessions;
  v_existing public.messages;
  v_next_sequence bigint;
  v_message public.messages;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_content is null or pg_catalog.length(pg_catalog.btrim(p_content)) = 0
     or pg_catalog.length(p_content) > 20000 then
    raise exception 'Message content is invalid' using errcode = '22023';
  end if;

  select * into v_session
  from public.sessions
  where id = p_session_id and user_id = auth.uid()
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
      if v_existing.role <> 'user' or v_existing.content <> p_content then
        raise exception 'Idempotency key already used with different content' using errcode = '22023';
      end if;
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
    p_session_id, v_next_sequence, 'user', p_content, '{}'::jsonb, p_idempotency_key
  )
  returning * into v_message;

  update public.sessions
  set updated_at = pg_catalog.now()
  where id = p_session_id;

  return v_message;
end;
$function$;

revoke all on function public.append_session_user_message(uuid, text, uuid, jsonb) from public, anon;
grant execute on function public.append_session_user_message(uuid, text, uuid, jsonb) to authenticated, service_role;

-- Atomically create the user message and its processing ledger row.
create or replace function public.begin_conversation_turn(
  p_session_id uuid,
  p_content text,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_session public.sessions;
  v_existing_turn public.conversation_turns;
  v_message public.messages;
  v_turn public.conversation_turns;
  v_next_sequence bigint;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_idempotency_key is null then
    raise exception 'Idempotency key is required' using errcode = '22023';
  end if;

  if p_content is null or pg_catalog.length(pg_catalog.btrim(p_content)) = 0
     or pg_catalog.length(p_content) > 20000 then
    raise exception 'Message content is invalid' using errcode = '22023';
  end if;

  select * into v_session
  from public.sessions
  where id = p_session_id and user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Session not found' using errcode = 'P0002';
  end if;

  if v_session.status <> 'active' then
    raise exception 'Session is not active' using errcode = '55000';
  end if;

  select * into v_existing_turn
  from public.conversation_turns
  where session_id = p_session_id and idempotency_key = p_idempotency_key;

  if found then
    select * into v_message
    from public.messages
    where id = v_existing_turn.user_message_id;

    if v_message.content <> p_content then
      raise exception 'Idempotency key already used with different content' using errcode = '22023';
    end if;

    return pg_catalog.jsonb_build_object(
      'turn', pg_catalog.to_jsonb(v_existing_turn),
      'user_message', pg_catalog.to_jsonb(v_message),
      'replayed', true
    );
  end if;

  -- Recover safely if this key was previously used through the legacy
  -- append_user_message action before a turn row existed.
  select * into v_message
  from public.messages
  where session_id = p_session_id and idempotency_key = p_idempotency_key;

  if found then
    if v_message.role <> 'user' or v_message.content <> p_content then
      raise exception 'Idempotency key already used with different content' using errcode = '22023';
    end if;
  else
    select coalesce(pg_catalog.max(sequence_number), 0) + 1
      into v_next_sequence
    from public.messages
    where session_id = p_session_id;

    insert into public.messages (
      session_id, sequence_number, role, content, metadata, idempotency_key
    ) values (
      p_session_id, v_next_sequence, 'user', p_content, '{}'::jsonb, p_idempotency_key
    )
    returning * into v_message;
  end if;

  insert into public.conversation_turns (
    session_id, user_id, idempotency_key, user_message_id, status
  ) values (
    p_session_id, auth.uid(), p_idempotency_key, v_message.id, 'received'
  )
  returning * into v_turn;

  update public.sessions
  set updated_at = pg_catalog.now()
  where id = p_session_id;

  return pg_catalog.jsonb_build_object(
    'turn', pg_catalog.to_jsonb(v_turn),
    'user_message', pg_catalog.to_jsonb(v_message),
    'replayed', false
  );
end;
$function$;

revoke all on function public.begin_conversation_turn(uuid, text, uuid) from public, anon;
grant execute on function public.begin_conversation_turn(uuid, text, uuid) to authenticated;

-- Server-only atomic finalization: append the assistant message and mark the
-- turn completed in the same transaction. Execution is granted only to the
-- backend service role; this function intentionally remains SECURITY INVOKER.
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

  if p_role not in ('host', 'traveler')
     or (p_role = 'host' and p_traveler_id is not null)
     or (p_role = 'traveler' and p_traveler_id is null) then
    raise exception 'Assistant participant is invalid' using errcode = '22023';
  end if;

  select * into v_turn
  from public.conversation_turns
  where id = p_turn_id
  for update;

  if not found then
    raise exception 'Turn not found' using errcode = 'P0002';
  end if;

  if v_turn.status <> 'processing' then
    raise exception 'Turn is not processing' using errcode = '55000';
  end if;

  select * into v_session
  from public.sessions
  where id = v_turn.session_id
  for update;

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

  insert into public.messages (
    session_id, sequence_number, role, traveler_id, content, metadata
  ) values (
    v_turn.session_id, v_next_sequence, p_role, p_traveler_id, p_content,
    coalesce(p_metadata, '{}'::jsonb)
  )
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

  update public.sessions
  set updated_at = pg_catalog.now()
  where id = v_turn.session_id;

  return pg_catalog.jsonb_build_object(
    'turn', (select pg_catalog.to_jsonb(t) from public.conversation_turns t where t.id = p_turn_id),
    'assistant_message', pg_catalog.to_jsonb(v_message)
  );
end;
$function$;

revoke all on function public.complete_conversation_turn(uuid, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.complete_conversation_turn(uuid, text, text, uuid, jsonb) to service_role;
