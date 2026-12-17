-- Translation sessions and transcripts stored in Supabase Postgres.
-- Uses RLS scoped to authenticated users (including Supabase anonymous auth).

create table if not exists public.translation_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  source_language text not null default 'vi',
  target_language text not null,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);

create index if not exists idx_translation_sessions_user_created
  on public.translation_sessions (user_id, created_at desc);

alter table public.translation_sessions enable row level security;

create policy "Users can view own translation sessions"
  on public.translation_sessions
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can insert own translation sessions"
  on public.translation_sessions
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update own translation sessions"
  on public.translation_sessions
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table if not exists public.translations (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references public.translation_sessions (id) on delete cascade,
  user_id uuid not null default auth.uid(),
  target_language text not null,
  translated_text text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_translations_user_created
  on public.translations (user_id, created_at desc);

create index if not exists idx_translations_session_id
  on public.translations (session_id);

alter table public.translations enable row level security;

create policy "Users can view own translations"
  on public.translations
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can insert own translations"
  on public.translations
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can delete own translations"
  on public.translations
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);
