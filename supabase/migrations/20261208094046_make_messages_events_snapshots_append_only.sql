drop policy "Owners can manage messages in their sessions" on public.messages;
create policy "Owners can read messages in their sessions"
on public.messages for select to authenticated
using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can append messages to their sessions"
on public.messages for insert to authenticated
with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
revoke update, delete on public.messages from authenticated;

drop policy "Owners can manage session events" on public.session_events;
create policy "Owners can read session events"
on public.session_events for select to authenticated
using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can append session events"
on public.session_events for insert to authenticated
with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
revoke update, delete on public.session_events from authenticated;

drop policy "Owners can manage memory snapshots" on public.session_memory_snapshots;
create policy "Owners can read memory snapshots"
on public.session_memory_snapshots for select to authenticated
using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "Owners can append memory snapshots"
on public.session_memory_snapshots for insert to authenticated
with check (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = (select auth.uid())));
revoke update, delete on public.session_memory_snapshots from authenticated;

grant select, insert on public.messages, public.session_events, public.session_memory_snapshots to authenticated;
