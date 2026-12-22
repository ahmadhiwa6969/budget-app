-- Stage 4c: synced per-budget key/value settings (first use: dismissed bill suggestions).
-- Additive and re-runnable: every statement is `if not exists` or drops before it creates, so a
-- failed apply can simply be retried.

create table if not exists public.budget_settings (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  key text not null,
  value text not null
);

drop trigger if exists lww_guard on public.budget_settings;
create trigger lww_guard before update on public.budget_settings
  for each row execute function public.lww_guard();
drop trigger if exists set_server_updated_at on public.budget_settings;
create trigger set_server_updated_at before insert or update on public.budget_settings
  for each row execute function public.set_server_updated_at();
create index if not exists budget_settings_pull_idx
  on public.budget_settings (budget_id, server_updated_at);

alter table public.budget_settings enable row level security;
-- No delete policy: deletes are soft (deleted = true), so hard deletes match no rows.
drop policy if exists budget_settings_select on public.budget_settings;
create policy budget_settings_select on public.budget_settings for select to authenticated
  using (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())));
drop policy if exists budget_settings_insert on public.budget_settings;
create policy budget_settings_insert on public.budget_settings for insert to authenticated
  with check (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())));
drop policy if exists budget_settings_update on public.budget_settings;
create policy budget_settings_update on public.budget_settings for update to authenticated
  using (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())))
  with check (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())));

-- Supabase's default privileges grant ALL on new public tables to anon and authenticated:
-- start from nothing, then grant the client surface.
revoke all on public.budget_settings from anon, authenticated;
grant select, insert, update on public.budget_settings to authenticated;
