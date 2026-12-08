-- Server-only, append-only model usage ledger. Never store prompts or completions here.
create table public.model_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  turn_id uuid not null references public.conversation_turns(id) on delete cascade,
  provider text not null check (provider = 'deepseek'),
  model text not null,
  call_kind text not null check (call_kind in ('main', 'memory', 'verification', 'other')),
  prompt_tokens integer check (prompt_tokens is null or prompt_tokens >= 0),
  completion_tokens integer check (completion_tokens is null or completion_tokens >= 0),
  total_tokens integer check (total_tokens is null or total_tokens >= 0),
  prompt_cache_hit_tokens integer check (prompt_cache_hit_tokens is null or prompt_cache_hit_tokens >= 0),
  prompt_cache_miss_tokens integer check (prompt_cache_miss_tokens is null or prompt_cache_miss_tokens >= 0),
  pricing_tier text not null check (pricing_tier in ('off_peak', 'peak', 'unknown')),
  estimated_cost_usd numeric(14,8),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default now()
);

create index model_usage_events_user_created_idx
  on public.model_usage_events (user_id, created_at desc);
create index model_usage_events_session_created_idx
  on public.model_usage_events (session_id, created_at desc);
create index model_usage_events_turn_idx
  on public.model_usage_events (turn_id);

alter table public.model_usage_events enable row level security;
revoke all on table public.model_usage_events from public, anon, authenticated;
grant select, insert on table public.model_usage_events to service_role;

comment on table public.model_usage_events is
  'Server-only token and estimated cost telemetry. Deliberately stores no prompt or completion content.';
