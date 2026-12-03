-- Held Together binder: readers' drawings, the shared answer wall,
-- anonymous reading analytics and notes to the author.
--
-- Security model
--   * Readers sign in with Supabase anonymous auth, so every request carries a
--     real user JWT (role "authenticated"). Logged-out visitors are "anon".
--   * Row-level security is on for every table. Policies are the last line of
--     defence even if the API service has a bug.
--   * Table privileges are trimmed to exactly what each role needs (column
--     grants stop readers from approving their own wall posts, etc.).
--   * Analytics and notes are write-only for readers; only the service role
--     (used by the API's admin routes) can read them.
--   * Rate-limit state lives in the unexposed "private" schema.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- --------------------------------------------------------------------------
-- Allowed drawing boxes (mirrors DRAW_BOXES in src/data.js)
create or replace function private.is_draw_box(box text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select box = any (array['6L','7R','10L','11R','13L','14R','16L','17R']);
$$;

-- --------------------------------------------------------------------------
-- Drawings: one private PNG per reader per box
create table public.drawings (
  user_id      uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  box_id       text        not null check (private.is_draw_box(box_id)),
  storage_path text        not null,
  bytes        integer     not null check (bytes between 1 and 3000000),
  updated_at   timestamptz not null default now(),
  primary key (user_id, box_id),
  constraint drawings_path_matches check (storage_path = user_id::text || '/' || box_id || '.png')
);

alter table public.drawings enable row level security;

create policy "Readers see their own drawings"
  on public.drawings for select to authenticated
  using (user_id = (select auth.uid()));
create policy "Readers add their own drawings"
  on public.drawings for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "Readers update their own drawings"
  on public.drawings for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy "Readers delete their own drawings"
  on public.drawings for delete to authenticated
  using (user_id = (select auth.uid()));

-- --------------------------------------------------------------------------
-- Answer wall: readers publish a drawing; the author approves it first
create table public.wall_posts (
  id           uuid        primary key default gen_random_uuid(),
  user_id      uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  box_id       text        not null check (private.is_draw_box(box_id)),
  storage_path text        not null,
  caption      text        check (char_length(caption) <= 140),
  status       text        not null default 'pending' check (status in ('pending', 'visible', 'hidden')),
  created_at   timestamptz not null default now(),
  reviewed_at  timestamptz,
  constraint wall_path_matches check (storage_path = user_id::text || '/' || id::text || '.png')
);
create index wall_posts_visible_idx on public.wall_posts (box_id, created_at desc) where status = 'visible';
create index wall_posts_user_idx on public.wall_posts (user_id);

alter table public.wall_posts enable row level security;

create policy "Anyone sees approved posts; readers see their own"
  on public.wall_posts for select to anon, authenticated
  using (status = 'visible' or user_id = (select auth.uid()));
create policy "Readers submit posts as themselves, pending review"
  on public.wall_posts for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending');
create policy "Readers delete their own posts"
  on public.wall_posts for delete to authenticated
  using (user_id = (select auth.uid()));
-- No update policy: only the author (service role) changes status.

-- --------------------------------------------------------------------------
-- Reading analytics: write-only for readers
create table public.reading_events (
  id         bigint      generated always as identity primary key,
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  session_id uuid        not null,
  type       text        not null check (type in (
               'folder_open', 'book_out', 'page_view', 'sticker_open',
               'drawing_saved', 'wall_post', 'book_finished', 'folder_closed')),
  pdf_page   smallint    check (pdf_page between 1 and 29),
  detail     text        check (detail ~ '^[a-z0-9-]{1,24}$'),
  created_at timestamptz not null default now()
);
create index reading_events_type_idx on public.reading_events (type, created_at);

alter table public.reading_events enable row level security;

create policy "Readers record their own events"
  on public.reading_events for insert to authenticated
  with check (user_id = (select auth.uid()));

-- --------------------------------------------------------------------------
-- Notes to the author: write-only for readers
create table public.author_notes (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  name       text        check (char_length(name) between 1 and 60),
  body       text        not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);

alter table public.author_notes enable row level security;

create policy "Readers send notes as themselves"
  on public.author_notes for insert to authenticated
  with check (user_id = (select auth.uid()));

-- --------------------------------------------------------------------------
-- Privileges: start from nothing, grant only what the policies need
revoke all on public.drawings, public.wall_posts, public.reading_events, public.author_notes
  from anon, authenticated;

grant select, delete on public.drawings to authenticated;
grant insert (box_id, storage_path, bytes, updated_at) on public.drawings to authenticated;
grant update (storage_path, bytes, updated_at) on public.drawings to authenticated;

grant select (id, box_id, storage_path, caption, status, created_at) on public.wall_posts to anon;
grant select (id, user_id, box_id, storage_path, caption, status, created_at) on public.wall_posts to authenticated;
grant insert (id, box_id, storage_path, caption) on public.wall_posts to authenticated;
grant delete on public.wall_posts to authenticated;

grant insert (session_id, type, pdf_page, detail) on public.reading_events to authenticated;
grant insert (name, body) on public.author_notes to authenticated;

grant all on public.drawings, public.wall_posts, public.reading_events, public.author_notes to service_role;

-- --------------------------------------------------------------------------
-- Storage: private buckets, one folder per reader
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('drawings', 'drawings', false, 3000000, array['image/png']),
  ('wall',     'wall',     false, 3000000, array['image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "Readers read their own drawing files"
  on storage.objects for select to authenticated
  using (bucket_id = 'drawings' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Readers upload their own drawing files"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'drawings' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Readers replace their own drawing files"
  on storage.objects for update to authenticated
  using (bucket_id = 'drawings' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'drawings' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Readers delete their own drawing files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'drawings' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Wall images: approved ones are public, owners see their own"
  on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'wall' and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or exists (
        select 1 from public.wall_posts p
        where p.storage_path = storage.objects.name and p.status = 'visible'
      )
    )
  );
create policy "Readers upload wall images into their own folder"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'wall' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Readers delete their own wall images"
  on storage.objects for delete to authenticated
  using (bucket_id = 'wall' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- The wall image policy reads wall_posts as the calling role, so anon and
-- authenticated need SELECT on storage_path and status (granted above).

-- --------------------------------------------------------------------------
-- Rate limiting (fixed window), callable only by the service role
create table private.rate_limits (
  key          text        primary key,
  window_start timestamptz not null,
  hits         integer     not null
);

create or replace function public.check_rate_limit(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hits integer;
begin
  if p_key is null or length(p_key) > 200 or p_max < 1 or p_window_seconds < 1 then
    raise exception 'invalid rate limit arguments';
  end if;

  insert into private.rate_limits as r (key, window_start, hits)
  values (p_key, now(), 1)
  on conflict (key) do update
    set hits = case when r.window_start <= now() - make_interval(secs => p_window_seconds)
                    then 1 else r.hits + 1 end,
        window_start = case when r.window_start <= now() - make_interval(secs => p_window_seconds)
                            then now() else r.window_start end
  returning hits into v_hits;

  return v_hits <= p_max;
end;
$$;

revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;

-- Old windows can be cleared by a scheduled job:
--   delete from private.rate_limits where window_start < now() - interval '1 day';

-- --------------------------------------------------------------------------
-- Reading statistics for the author (service role only)
create or replace function public.reading_stats(p_since timestamptz default now() - interval '30 days')
returns table (type text, pdf_page smallint, detail text, events bigint, readers bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select e.type, e.pdf_page, e.detail, count(*) as events, count(distinct e.user_id) as readers
  from public.reading_events e
  where e.created_at >= p_since
  group by e.type, e.pdf_page, e.detail
  order by e.type, e.pdf_page nulls first, e.detail nulls first;
$$;

revoke all on function public.reading_stats(timestamptz) from public, anon, authenticated;
grant execute on function public.reading_stats(timestamptz) to service_role;
