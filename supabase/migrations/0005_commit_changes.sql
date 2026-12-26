-- Stage 4k: what an action of the web app writes, in one transaction: all of its rows, or none.
-- Additive and re-runnable: one new function. No table, policy or trigger changes, and the released apps don't call it.
-- Apply it before the web app that calls it.
--
-- p_expected: what the action read and decided on, as it was then. Times are milliseconds since 1970, as the apps know them.
--   rows: {table: {id: time, or null when there is no such row}}, also for each row that is written.
--   sets: [{table, where: {column: [values, null for none]}, count, sum}]: the live rows with these values, how many they were and
--         the sum of their times. A change only ever makes a row's time later, so another sum or count means that something changed,
--         also a row that joined them.
-- p_writes: [{table, is_new, rows}]: whole new rows, or stored ones with their id, updated_at and the columns that change. In this order.
--
-- W0001: something is not as it was read. Nothing is written, and this call never will be: times don't go back.
-- W0002: the same, but every row to be written is newer by now, so nobody can tell whether this call was done before that.
-- 55P03: another transaction held what this one needs for 0.9 seconds. Nothing is written; it can be sent again.
-- The same call again, after an answer that was lost, does nothing and ends like the first.
create or replace function public.commit_changes(p_budget_id uuid, p_expected jsonb, p_writes jsonb) returns void
language plpgsql security invoker set search_path = '' set lock_timeout = '900ms' as $$
declare
  -- All that the web app writes, in the order in which the rows are locked.
  tables constant text[] := array[
    'budgets', 'accounts', 'category_groups', 'categories', 'payees', 'scheduled_transactions', 'transactions',
    'subtransactions', 'assignments', 'transfer_shortcuts', 'rates', 'budget_settings'
  ];
  t text;
  expected jsonb;
  part jsonb;
  new_rows jsonb;
  cols text[];
  condition text;
  n bigint;
  is_so boolean;
  is_newer boolean;
  is_as_read boolean := true;
  is_all_newer boolean := true;
  is_any_mine boolean := false;
begin
  -- Only a member sees the budget. One call at a time for each budget; the phones' uploads don't wait for this.
  perform 1 from public.budgets b where b.id = p_budget_id for no key update;
  if not found then
    raise exception 'commit_changes: not a member of this budget' using errcode = '42501';
  end if;

  if jsonb_array_length(p_expected->'sets') > 1000 then
    raise exception 'commit_changes: too many lists' using errcode = '22023';
  end if;
  for t in
    select jsonb_object_keys(p_expected->'rows')
    union all select x->>'table' from jsonb_array_elements(p_expected->'sets') x
    union all select x->>'table' from jsonb_array_elements(p_writes) x
  loop
    if t is null or t <> all (tables) then
      raise exception 'commit_changes: unknown table' using errcode = '22023';
    end if;
  end loop;

  for part in select x from jsonb_array_elements(p_writes) x loop
    t := part->>'table';
    new_rows := part->'rows';
    expected := coalesce(p_expected->'rows'->t, '{}');
    cols := array(select k from jsonb_object_keys(new_rows->0) k order by k);
    if not cols @> array['id', 'updated_at']
      or exists (
        select from unnest(cols) c where c = 'server_updated_at' or not exists (
          select from pg_catalog.pg_attribute a
          where a.attrelid = format('public.%I', t)::regclass and a.attname = c and a.attnum > 0 and not a.attisdropped))
      or exists (
        select from jsonb_array_elements(new_rows) r
        where array(select k from jsonb_object_keys(r) k order by k) <> cols
          or coalesce((r->>'budget_id')::uuid, p_budget_id) <> p_budget_id
          or not expected ? (r->>'id')
          or (expected->>(r->>'id') is null) is distinct from (part->>'is_new')::boolean)
    then
      raise exception 'commit_changes: wrong columns, or a row without what was read of it' using errcode = '22023';
    end if;
  end loop;

  foreach t in array tables loop
    expected := p_expected->'rows'->t;
    continue when expected is null;
    execute format(
      'with e as materialized (select key::uuid as id, value::numeric as at from jsonb_each_text($2)),
            s as materialized (
              select t.id, floor(extract(epoch from t.updated_at) * 1000) as at from public.%I t
              where t.budget_id = $1 and t.id in (select e.id from e) order by t.id for update of t)
       select coalesce(bool_and(s.at is not distinct from e.at), true) from e left join s on s.id = e.id', t)
      into is_so using p_budget_id, expected;
    is_as_read := is_as_read and is_so;
  end loop;
  for part in select x from jsonb_array_elements(p_expected->'sets') x loop
    select coalesce(string_agg(format(
        ' and (t.%1$I::text in (select jsonb_array_elements_text($2->%1$L)) or (t.%1$I is null and $2->%1$L @> ''[null]''))', k), ''), '')
      into condition from jsonb_object_keys(part->'where') k;
    execute format(
      'select count(*) = $3 and coalesce(sum(floor(extract(epoch from t.updated_at) * 1000)), 0) = $4
       from public.%I t where t.budget_id = $1 and not t.deleted', part->>'table') || condition
      into is_so using p_budget_id, part->'where', (part->>'count')::bigint, (part->>'sum')::numeric;
    is_as_read := is_as_read and coalesce(is_so, false);
  end loop;

  if not is_as_read then
    -- This call was done before when no row is older than it left it, and one is still just so. Its time alone is no proof: two devices
    -- that change a row whose time lies ahead give it the same one.
    for part in select x from jsonb_array_elements(p_writes) x loop
      execute format(
        'select bool_and(coalesce(t.updated_at >= (r->>''updated_at'')::timestamptz, false)),
                bool_or(t.updated_at = (r->>''updated_at'')::timestamptz and to_jsonb(t) @> (r - ''updated_at''))
         from jsonb_array_elements($2) r left join public.%I t on t.id = (r->>''id'')::uuid and t.budget_id = $1', part->>'table')
        into is_newer, is_so using p_budget_id, part->'rows';
      is_all_newer := is_all_newer and is_newer;
      is_any_mine := is_any_mine or coalesce(is_so, false);
    end loop;
    if is_all_newer and is_any_mine then
      return;
    end if;
    raise exception 'commit_changes: changed since it was read' using errcode = case when is_all_newer then 'W0002' else 'W0001' end;
  end if;

  for part in select x from jsonb_array_elements(p_writes) x loop
    t := part->>'table';
    new_rows := part->'rows';
    cols := array(select k from jsonb_object_keys(new_rows->0) k where k <> 'id' and k <> 'budget_id' order by k);
    if (part->>'is_new')::boolean then
      cols := cols || array['id'];
      execute format(
        'insert into public.%1$I (budget_id, %2$s) select $2, %2$s from jsonb_populate_recordset(null::public.%1$I, $1)',
        t, (select string_agg(format('%I', c), ', ') from unnest(cols) c)) using new_rows, p_budget_id;
    else
      -- lww_guard would leave out a row whose time isn't later, and say nothing.
      execute format(
        'update public.%1$I t set %2$s from jsonb_populate_recordset(null::public.%1$I, $1) r
         where t.id = r.id and t.budget_id = $2 and r.updated_at > t.updated_at',
        t, (select string_agg(format('%1$I = r.%1$I', c), ', ') from unnest(cols) c)) using new_rows, p_budget_id;
    end if;
    get diagnostics n = row_count;
    if n <> jsonb_array_length(new_rows) then
      raise exception 'commit_changes: a row is given twice, or its time is not later' using errcode = '22023';
    end if;
  end loop;
end;
$$;

-- Supabase's default privileges give every new function to anon and authenticated.
revoke all on function public.commit_changes(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.commit_changes(uuid, jsonb, jsonb) to authenticated;
