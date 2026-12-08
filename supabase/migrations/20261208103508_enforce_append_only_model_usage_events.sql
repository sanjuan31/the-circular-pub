-- Explicitly remove inherited/default mutation grants from the usage ledger.
-- The backend may append and inspect usage rows, but cannot rewrite or erase them.
revoke all on table public.model_usage_events from public, anon, authenticated, service_role;
grant select, insert on table public.model_usage_events to service_role;
