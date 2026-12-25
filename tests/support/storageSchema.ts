/**
 * A stand-in for the `storage` schema that a Supabase project has before our migrations run. Condensed from the tenant
 * migrations of github.com/supabase/storage (0002, 0007, 0008, 0013, 0014, 0016 to 0019, 0037, 0046, 0055, 0062, 0074, 0082),
 * to what they leave behind for buckets and objects: columns, indexes, row security that is on without a policy, all rights
 * for `anon` and `authenticated`, and the trigger that refuses a delete made without the Storage API.
 *
 * What it can't show: the size and type limits of a bucket are applied by the Storage API and not by the database (see
 * storageServer.ts, which imitates that); the bytes of a file; signed links and image rendering; the versions of an object;
 * and that a hosted project runs the SQL editor as `postgres`, which doesn't own these tables but may make policies on them.
 * Needs the roles anon and authenticated.
 */
export const STORAGE_SCHEMA = `
  create role supabase_storage_admin noinherit;
  create schema storage;
  grant usage on schema storage to anon, authenticated;
  grant all on schema storage to supabase_storage_admin;

  create table storage.buckets (
    id text primary key,
    name text not null,
    owner uuid,
    created_at timestamptz default now(),
    updated_at timestamptz default now(),
    public boolean default false,
    avif_autodetection boolean default false,
    file_size_limit bigint,
    allowed_mime_types text[],
    owner_id text,
    type text not null default 'STANDARD',
    versioning_status text not null default 'DISABLED'
  );
  create unique index bname on storage.buckets (name);
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets (id),
    name text,
    owner uuid,
    created_at timestamptz default now(),
    updated_at timestamptz default now(),
    last_accessed_at timestamptz default now(),
    metadata jsonb,
    path_tokens text[] generated always as (string_to_array(name, '/')) stored,
    version text,
    owner_id text,
    user_metadata jsonb,
    archived_at timestamptz,
    is_delete_marker boolean not null default false,
    is_versioned boolean not null default false
  );
  -- The present schema allows several versions of a name; without versions there is one, as before.
  create unique index bucketid_objname on storage.objects (bucket_id, name);

  create function storage.foldername(name text) returns text[] language sql immutable parallel safe as
    $$ select (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1] $$;

  create function storage.protect_delete() returns trigger language plpgsql as $$
  begin
    if coalesce(current_setting('storage.allow_delete_query', true), 'false') != 'true' then
      raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.' using errcode = '42501';
    end if;
    return null;
  end;
  $$;
  create trigger protect_buckets_delete before delete on storage.buckets for each statement execute function storage.protect_delete();
  create trigger protect_objects_delete before delete on storage.objects for each statement execute function storage.protect_delete();

  alter table storage.buckets enable row level security;
  alter table storage.objects enable row level security;
  grant all on storage.buckets, storage.objects to anon, authenticated;
  alter table storage.buckets owner to supabase_storage_admin;
  alter table storage.objects owner to supabase_storage_admin;
`;
