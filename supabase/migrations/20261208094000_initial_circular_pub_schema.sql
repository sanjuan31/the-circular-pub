create schema if not exists private;
revoke all on schema private from public;

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.travelers (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  canonical_name text not null,
  traveler_type text not null check (traveler_type in ('person','fictional_character','animal','civilization','work','idea','object','phenomenon','other')),
  disambiguation text,
  time_context text,
  knowledge_profile jsonb not null default '{}'::jsonb,
  source_status text not null default 'unverified' check (source_status in ('unverified','partially_verified','verified','fictional','interpretive')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.traveler_sources (
  id uuid primary key default gen_random_uuid(),
  traveler_id uuid not null references public.travelers(id) on delete cascade,
  source_type text not null check (source_type in ('book','article','archive','interview','website','other')),
  title text not null,
  author text,
  url text,
  publication_date date,
  accessed_at timestamptz,
  reliability text check (reliability in ('primary','academic','reputable_secondary','community','uncertain')),
  notes text,
  created_at timestamptz not null default now()
);

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text,
  status text not null default 'active' check (status in ('active','paused','completed')),
  mode text not null default 'simulation' check (mode in ('simulation','analysis')),
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz,
  active_state jsonb not null default '{}'::jsonb,
  memory_version integer not null default 0 check (memory_version >= 0)
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  sequence_number bigint not null check (sequence_number > 0),
  role text not null check (role in ('user','host','traveler','system')),
  traveler_id uuid references public.travelers(id) on delete set null,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  constraint messages_role_traveler_check check ((role = 'traveler' and traveler_id is not null) or (role <> 'traveler' and traveler_id is null)),
  constraint messages_session_sequence_unique unique (session_id, sequence_number),
  constraint messages_session_idempotency_unique unique (session_id, idempotency_key)
);

create table public.session_travelers (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  traveler_id uuid not null references public.travelers(id) on delete restrict,
  status text not null check (status in ('present','departed','rejected')),
  arrival_reason text,
  conversation_contribution text,
  topics jsonb not null default '[]'::jsonb,
  introduced_at timestamptz not null default now(),
  departed_at timestamptz,
  source_message_ids uuid[] not null default '{}',
  constraint session_travelers_once unique (session_id, traveler_id)
);

create table public.session_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  event_type text not null check (event_type in ('traveler_arrived','traveler_departed','traveler_rejected','traveler_invoked_traveler','topic_opened','topic_resolved','user_correction','user_requested_pause','user_requested_new_session','session_resumed','mode_changed','memory_rebuilt')),
  payload jsonb not null default '{}'::jsonb,
  source_message_id uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.concept_threads (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  label text not null,
  description text,
  status text not null default 'active' check (status in ('active','dormant','resolved')),
  origin_message_id uuid references public.messages(id) on delete set null,
  last_relevant_message_id uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.concept_thread_travelers (
  concept_thread_id uuid not null references public.concept_threads(id) on delete cascade,
  traveler_id uuid not null references public.travelers(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (concept_thread_id, traveler_id)
);

create table public.traveler_connections (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  from_traveler_id uuid not null references public.travelers(id) on delete restrict,
  to_traveler_id uuid not null references public.travelers(id) on delete restrict,
  connection_type text not null,
  explanation text not null,
  initiated_by text not null check (initiated_by in ('traveler','host','user')),
  source_message_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  constraint traveler_connections_distinct check (from_traveler_id <> to_traveler_id)
);

create table public.session_memory_snapshots (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  version integer not null check (version > 0),
  summary text not null default '',
  current_thread text,
  open_questions jsonb not null default '[]'::jsonb,
  active_travelers jsonb not null default '[]'::jsonb,
  recent_events jsonb not null default '[]'::jsonb,
  source_message_range jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint session_memory_snapshots_version_unique unique (session_id, version)
);

create table public.user_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  preference_key text not null,
  preference_value jsonb not null,
  source_message_id uuid references public.messages(id) on delete set null,
  confidence numeric(4,3) check (confidence >= 0 and confidence <= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_preferences_key_unique unique (user_id, preference_key)
);

create index sessions_user_updated_idx on public.sessions(user_id, updated_at desc);
create index messages_session_created_idx on public.messages(session_id, created_at, id);
create index messages_traveler_idx on public.messages(traveler_id) where traveler_id is not null;
create index session_travelers_session_status_idx on public.session_travelers(session_id, status);
create index session_travelers_traveler_idx on public.session_travelers(traveler_id);
create index session_events_session_created_idx on public.session_events(session_id, created_at desc);
create index concept_threads_session_status_idx on public.concept_threads(session_id, status);
create index concept_thread_travelers_traveler_idx on public.concept_thread_travelers(traveler_id);
create index traveler_connections_session_idx on public.traveler_connections(session_id, created_at);
create index traveler_connections_from_idx on public.traveler_connections(from_traveler_id);
create index traveler_connections_to_idx on public.traveler_connections(to_traveler_id);
create index snapshots_session_created_idx on public.session_memory_snapshots(session_id, created_at desc);
create index traveler_sources_traveler_idx on public.traveler_sources(traveler_id);

create trigger travelers_set_updated_at before update on public.travelers for each row execute function private.set_updated_at();
create trigger sessions_set_updated_at before update on public.sessions for each row execute function private.set_updated_at();
create trigger concept_threads_set_updated_at before update on public.concept_threads for each row execute function private.set_updated_at();
create trigger user_preferences_set_updated_at before update on public.user_preferences for each row execute function private.set_updated_at();

alter table public.travelers enable row level security;
alter table public.traveler_sources enable row level security;
alter table public.sessions enable row level security;
alter table public.messages enable row level security;
alter table public.session_travelers enable row level security;
alter table public.session_events enable row level security;
alter table public.concept_threads enable row level security;
alter table public.concept_thread_travelers enable row level security;
alter table public.traveler_connections enable row level security;
alter table public.session_memory_snapshots enable row level security;
alter table public.user_preferences enable row level security;

create policy "Authenticated users can read active travelers" on public.travelers for select to authenticated using (is_active = true);
create policy "Authenticated users can read traveler sources" on public.traveler_sources for select to authenticated using (exists (select 1 from public.travelers t where t.id = traveler_id and t.is_active = true));

create policy "Owners can manage their sessions" on public.sessions for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Owners can manage messages in their sessions" on public.messages for all to authenticated using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid()))) with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can manage session travelers" on public.session_travelers for all to authenticated using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid()))) with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can manage session events" on public.session_events for all to authenticated using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid()))) with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can manage concept threads" on public.concept_threads for all to authenticated using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid()))) with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can manage thread traveler links" on public.concept_thread_travelers for all to authenticated using (exists (select 1 from public.concept_threads ct join public.sessions s on s.id = ct.session_id where ct.id = concept_thread_id and s.user_id = (select auth.uid()))) with check (exists (select 1 from public.concept_threads ct join public.sessions s on s.id = ct.session_id where ct.id = concept_thread_id and s.user_id = (select auth.uid())));
create policy "Owners can manage traveler connections" on public.traveler_connections for all to authenticated using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid()))) with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can manage memory snapshots" on public.session_memory_snapshots for all to authenticated using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid()))) with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can manage their preferences" on public.user_preferences for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant usage on schema public to authenticated;
grant select on public.travelers, public.traveler_sources to authenticated;
grant select, insert, update, delete on public.sessions, public.messages, public.session_travelers, public.session_events, public.concept_threads, public.concept_thread_travelers, public.traveler_connections, public.session_memory_snapshots, public.user_preferences to authenticated;
