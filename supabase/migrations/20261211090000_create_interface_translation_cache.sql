create table if not exists public.interface_translations (
  locale text not null check (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  source_version text not null,
  translations jsonb not null check (jsonb_typeof(translations) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (locale, source_version)
);

alter table public.interface_translations enable row level security;
revoke all on table public.interface_translations from anon, authenticated;
grant all on table public.interface_translations to service_role;
