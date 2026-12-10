-- Stage 1 cloud schema. Mirrors src/data/schema.ts (local SQLite) in snake_case.
-- Local-only tables (settings, outbox) are not here.
-- Every synced row: id (UUIDv7), budget_id, updated_at (client clock), deleted (soft delete),
-- plus server_updated_at (server clock, maintained by trigger) used as the pull cursor.

-- ---------------------------------------------------------------- tables

create table public.budgets (
  id uuid primary key,
  -- Always equal to id; kept so budgets rows have the same shape as every other synced row.
  budget_id uuid not null check (budget_id = id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  name text not null,
  base_currency text not null default 'IQD' check (base_currency in ('IQD'))
);

create table public.budget_members (
  budget_id uuid not null references public.budgets(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner',
  primary key (budget_id, user_id)
);
create index budget_members_user_idx on public.budget_members (user_id);

create table public.accounts (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  name text not null,
  type text not null check (type in ('cash', 'card', 'wallet', 'liability')),
  currency text not null check (currency in ('IQD', 'USD', 'EUR', 'GBP', 'TRY', 'AED')),
  closed boolean not null default false,
  sort integer not null default 0,
  icon text
);

create table public.category_groups (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  name text not null,
  sort integer not null default 0,
  hidden boolean not null default false
);

create table public.categories (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  group_id uuid not null,
  name text not null,
  sort integer not null default 0,
  hidden boolean not null default false,
  icon text,
  color text,
  system_key text check (system_key in ('rta', 'bank_fees', 'fx_rate_change')),
  target jsonb
);

create table public.payees (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  name text not null,
  default_category_id uuid
);

create table public.transactions (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  account_id uuid not null,
  date text not null,
  time text,
  amount bigint not null,
  amount_iqd bigint not null,
  rate_milli bigint not null default 1000,
  payee_id uuid,
  category_id uuid,
  name text,
  kind text not null default 'normal'
    check (kind in ('normal', 'transfer', 'adjustment', 'revaluation', 'split')),
  transfer_peer_id uuid,
  transfer_account_id uuid,
  cleared text not null default 'uncleared' check (cleared in ('uncleared', 'cleared', 'reconciled')),
  approved boolean not null default true,
  category_source text not null default 'manual'
    check (category_source in ('manual', 'learned', 'captured')),
  flag text
);
create index transactions_account_date_idx on public.transactions (account_id, date);

create table public.subtransactions (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  transaction_id uuid not null,
  category_id uuid not null,
  amount bigint not null,
  amount_iqd bigint not null,
  name text
);
create index subtransactions_txn_idx on public.subtransactions (transaction_id);

create table public.assignments (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  category_id uuid not null,
  month text not null,
  amount_iqd bigint not null
);
create unique index assignments_category_month_uq
  on public.assignments (budget_id, category_id, month) where not deleted;

create table public.transfer_shortcuts (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  name text not null,
  from_account_id uuid not null,
  to_account_id uuid not null,
  amount bigint,
  fee bigint
);

create table public.rates (
  id uuid primary key,
  budget_id uuid not null references public.budgets(id),
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  currency text not null check (currency in ('IQD', 'USD', 'EUR', 'GBP', 'TRY', 'AED')),
  rate_milli bigint not null,
  source text not null check (source in ('live', 'manual')),
  effective_at text not null,
  cleared boolean not null default false
);

-- ---------------------------------------------------------------- triggers

-- Stamps the server clock on insert and on every effective update. If the row is unchanged
-- (e.g. lww_guard, which fires first by name order, rejected the update by returning OLD),
-- server_updated_at is left alone so pull cursors do not see a phantom change.
create function public.set_server_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new is not distinct from old then
    return new;
  end if;
  new.server_updated_at := now();
  return new;
end;
$$;

-- Last-write-wins on the client clock: an older write never overwrites a newer row.
-- Equal timestamps are accepted.
create function public.lww_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.updated_at < old.updated_at then
    return old;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- privileges

-- Hosted Supabase's default privileges grant ALL (incl. DELETE/TRUNCATE) on new public tables,
-- sequences and functions to anon and authenticated. Start from nothing; the grants below are
-- the complete client surface.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

-- ---------------------------------------------------------------- per-table setup

do $$
declare
  t text;
begin
  foreach t in array array[
    'budgets', 'accounts', 'category_groups', 'categories', 'payees', 'transactions',
    'subtransactions', 'assignments', 'transfer_shortcuts', 'rates'
  ] loop
    execute format(
      'create trigger lww_guard before update on public.%I
         for each row execute function public.lww_guard()', t);
    execute format(
      'create trigger set_server_updated_at before insert or update on public.%I
         for each row execute function public.set_server_updated_at()', t);
    execute format(
      'create index %I on public.%I (budget_id, server_updated_at)', t || '_pull_idx', t);

    execute format('alter table public.%I enable row level security', t);
    -- No delete policy: deletes are soft (deleted = true), so hard deletes match no rows.
    if t = 'budgets' then
      execute 'create policy budgets_select on public.budgets for select to authenticated
        using (id in (select budget_id from public.budget_members where user_id = (select auth.uid())))';
      execute 'create policy budgets_insert on public.budgets for insert to authenticated
        with check (id in (select budget_id from public.budget_members where user_id = (select auth.uid())))';
      execute 'create policy budgets_update on public.budgets for update to authenticated
        using (id in (select budget_id from public.budget_members where user_id = (select auth.uid())))
        with check (id in (select budget_id from public.budget_members where user_id = (select auth.uid())))';
    else
      execute format('create policy %I on public.%I for select to authenticated
        using (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())))',
        t || '_select', t);
      execute format('create policy %I on public.%I for insert to authenticated
        with check (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())))',
        t || '_insert', t);
      execute format('create policy %I on public.%I for update to authenticated
        using (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())))
        with check (budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid())))',
        t || '_update', t);
    end if;
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end;
$$;

-- Members see only their own membership rows; memberships are created only by create_budget.
alter table public.budget_members enable row level security;
create policy budget_members_select on public.budget_members for select to authenticated
  using (user_id = (select auth.uid()));
grant select on public.budget_members to authenticated;

-- ---------------------------------------------------------------- RPC

-- Creates a budget owned by the caller. Idempotent for an existing member; refuses to attach
-- the caller to someone else's budget.
create function public.create_budget(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'create_budget: not authenticated' using errcode = '42501';
  end if;
  if exists (select 1 from public.budgets where id = p_id) then
    if exists (select 1 from public.budget_members where budget_id = p_id and user_id = uid) then
      return;
    end if;
    raise exception 'create_budget: budget % already exists', p_id using errcode = '42501';
  end if;
  insert into public.budgets (id, budget_id, updated_at, name)
    values (p_id, p_id, now(), p_name);
  insert into public.budget_members (budget_id, user_id, role)
    values (p_id, uid, 'owner');
end;
$$;

-- Created after the blanket revoke above, so strip the default grants again.
revoke all on function public.create_budget(uuid, text) from public, anon, authenticated;
grant execute on function public.create_budget(uuid, text) to authenticated;
