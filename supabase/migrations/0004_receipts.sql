-- Stage 4e: a private bucket for the photos of receipts, one file per photo at <budget id>/<photo id>.jpg.
-- Additive and re-runnable: a failed apply can simply be retried, and a bucket that was changed by hand is put right.
-- Which photos exist is in budget_settings (key receipt:<photo id>), so no table changes.

-- The Storage API refuses what is larger or of another type.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('receipts', 'receipts', false, 2097152, array['image/jpeg'])
  on conflict (id) do update set
    public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- The same rule as for the tables: only members of the budget, here the one that the first folder names. The ids are compared
-- as text: a cast of the path would fail on a name that is no uuid, and with it every query that meets such a name.
-- Row security is on for storage.objects in every project, and a table of the Storage API isn't ours to alter.
drop policy if exists receipts_select on storage.objects;
create policy receipts_select on storage.objects for select to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select budget_id::text from public.budget_members where user_id = (select auth.uid()))
  );
drop policy if exists receipts_insert on storage.objects;
create policy receipts_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select budget_id::text from public.budget_members where user_id = (select auth.uid()))
    and name ~ '^[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
  );
drop policy if exists receipts_update on storage.objects;
create policy receipts_update on storage.objects for update to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select budget_id::text from public.budget_members where user_id = (select auth.uid()))
  )
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select budget_id::text from public.budget_members where user_id = (select auth.uid()))
    and name ~ '^[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
  );
drop policy if exists receipts_delete on storage.objects;
create policy receipts_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select budget_id::text from public.budget_members where user_id = (select auth.uid()))
  );
