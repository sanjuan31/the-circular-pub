create index concept_threads_origin_message_idx on public.concept_threads(origin_message_id) where origin_message_id is not null;
create index concept_threads_last_message_idx on public.concept_threads(last_relevant_message_id) where last_relevant_message_id is not null;
create index session_events_source_message_idx on public.session_events(source_message_id) where source_message_id is not null;
create index user_preferences_source_message_idx on public.user_preferences(source_message_id) where source_message_id is not null;
