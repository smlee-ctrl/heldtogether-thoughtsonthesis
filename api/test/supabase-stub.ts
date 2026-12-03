// A small stand-in for the parts of a Supabase database the migration relies on:
// the anon / authenticated / service_role roles, auth.users + auth.uid(), and the
// storage.buckets / storage.objects tables. It lets the real migration and its
// row-level security run on an in-process Postgres (PGlite) without Docker.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = fileURLToPath(
  new URL('../../supabase/migrations/20261202120000_binder_backend.sql', import.meta.url),
);

const STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create schema storage;
create table storage.buckets (
  id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text not null,
  owner uuid default auth.uid(),
  unique (bucket_id, name)
);
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;

-- Supabase grants everything in public to the API roles by default;
-- the migration has to take that back explicitly.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

export type Db = PGlite & {
  as<T>(role: 'anon' | 'authenticated' | 'service_role', uid: string | null, fn: (db: PGlite) => Promise<T>): Promise<T>;
};

export async function createDb(): Promise<Db> {
  const pg = new PGlite();
  await pg.exec(STUB);
  await pg.exec(readFileSync(MIGRATION, 'utf8'));
  const db = pg as Db;
  db.as = async (role, uid, fn) => {
    await pg.exec(`set role ${role}`);
    await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? '']);
    try {
      return await fn(pg);
    } finally {
      await pg.exec('reset role');
      await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
    }
  };
  return db;
}
