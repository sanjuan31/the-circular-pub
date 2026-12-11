create table if not exists public.session_memory_compaction_attempts (
  session_id uuid primary key references public.sessions(id) on delete cascade,
  last_attempt_at timestamptz not null default now(),
  last_error_code text,
  attempted_through_sequence bigint not null default 0
);

alter table public.session_memory_compaction_attempts enable row level security;
revoke all on table public.session_memory_compaction_attempts from anon, authenticated;
