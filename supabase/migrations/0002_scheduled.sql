-- Stage 4a: scheduled (repeating) transactions. Additive and re-runnable: every statement is
-- `if not exists` or drops before it creates, so a failed apply can simply be retried.

-- Marks the rows a schedule created (drives the "Scheduled" tag and the "Edit schedule" link).
alter table public.transactions add column if not exists schedule_id uuid;

create table if not exists public.scheduled_transactions (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  account_id uuid not null,
  transfer_account_id uuid,
  category_id uuid,
  payee_id uuid,
  name text,
  -- Minor units in the account's currency, signed like transactions (a transfer: the from side).
  amount bigint not null,
  rule jsonb not null
    check (rule->>'freq' in ('day', 'week', 'month', 'year') and (rule->>'every')::int between 1 and 99),
  anchor_day smallint not null check (anchor_day between 1 and 31),
  start_date text not null,
  end_date text,
  max_count integer check (max_count >= 1),
  -- Occurrences passed (entered or skipped); the index of next_date.
  entered_count integer not null default 0,
  -- Null when the schedule is finished.
  next_date text,
  remind boolean not null default false
);

drop trigger if exists lww_guard on public.scheduled_transactions;
create trigger lww_guard before update on public.scheduled_transactions
  for each row execute function public.lww_guard();
drop trigger if exists set_server_updated_at on public.scheduled_transactions;
create trigger set_server_updated_at before insert or update on public.scheduled_transactions
  for each row execute function public.set_server_updated_at();
create index if not exists scheduled_transactions_pull_idx
  on public.scheduled_transactions (budget_id, server_updated_at);

alter table public.scheduled_transactions enable row level security;
-- No delete policy: deletes are soft (deleted = true), so hard deletes match no rows.
drop policy if exists scheduled_transactions_select on public.scheduled_transactions;
create policy scheduled_transactions_select on public.scheduled_transactions for select to authenticated
  using (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())));
drop policy if exists scheduled_transactions_insert on public.scheduled_transactions;
create policy scheduled_transactions_insert on public.scheduled_transactions for insert to authenticated
  with check (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())));
drop policy if exists scheduled_transactions_update on public.scheduled_transactions;
create policy scheduled_transactions_update on public.scheduled_transactions for update to authenticated
  using (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())))
  with check (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())));

-- Supabase's default privileges grant ALL on new public tables to anon and authenticated:
-- start from nothing, then grant the client surface.
revoke all on public.scheduled_transactions from anon, authenticated;
grant select, insert, update on public.scheduled_transactions to authenticated;
