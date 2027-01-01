-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Each person gets one row, and the policies let them reach only their own.
create table if not exists public.trackers (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 500000),
  rev integer not null default 1
);

alter table public.trackers enable row level security;

revoke all on public.trackers from anon, authenticated;
grant select, insert, update, delete on public.trackers to authenticated;

drop policy if exists "Own row: read" on public.trackers;
drop policy if exists "Own row: add" on public.trackers;
drop policy if exists "Own row: change" on public.trackers;
drop policy if exists "Own row: delete" on public.trackers;

create policy "Own row: read" on public.trackers for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Own row: add" on public.trackers for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "Own row: change" on public.trackers for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Own row: delete" on public.trackers for delete to authenticated
  using ((select auth.uid()) = user_id);
