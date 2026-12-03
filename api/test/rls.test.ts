// Row-level security and privilege tests for the Supabase migration.
import { beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from './supabase-stub.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

let db: Db;
beforeAll(async () => {
  db = await createDb();
  await db.query('insert into auth.users (id) values ($1), ($2)', [A, B]);
});

const rows = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;

describe('drawings', () => {
  it('a reader can save and read their own drawing', async () => {
    await db.as('authenticated', A, (d) => d.query(
      `insert into drawings (box_id, storage_path, bytes) values ('6L', $1, 1200)`, [`${A}/6L.png`]));
    const mine = await db.as('authenticated', A, () => rows('select box_id from drawings'));
    expect(mine).toEqual([{ box_id: '6L' }]);
  });

  it("another reader cannot see, change or delete it", async () => {
    const seen = await db.as('authenticated', B, () => rows('select * from drawings'));
    expect(seen).toEqual([]);
    const upd = await db.as('authenticated', B, (d) => d.query(`update drawings set bytes = 1 where user_id = $1`, [A]));
    expect(upd.affectedRows).toBe(0);
    const del = await db.as('authenticated', B, (d) => d.query(`delete from drawings where user_id = $1`, [A]));
    expect(del.affectedRows).toBe(0);
  });

  it('a reader cannot write a drawing as someone else', async () => {
    await expect(db.as('authenticated', B, (d) => d.query(
      `insert into drawings (user_id, box_id, storage_path, bytes) values ($1, '7R', $2, 10)`, [A, `${A}/7R.png`])))
      .rejects.toThrow(/permission denied/);
  });

  it('only real boxes and matching file paths are accepted', async () => {
    await expect(db.as('authenticated', A, (d) => d.query(
      `insert into drawings (box_id, storage_path, bytes) values ('99Z', $1, 10)`, [`${A}/99Z.png`])))
      .rejects.toThrow(/check constraint/);
    await expect(db.as('authenticated', A, (d) => d.query(
      `insert into drawings (box_id, storage_path, bytes) values ('7R', $1, 10)`, [`${B}/7R.png`])))
      .rejects.toThrow(/drawings_path_matches/);
  });

  it('logged-out visitors cannot touch drawings', async () => {
    await expect(db.as('anon', null, () => rows('select * from drawings'))).rejects.toThrow(/permission denied/);
  });
});

describe('answer wall', () => {
  const postA = '10000000-0000-4000-8000-000000000001';
  const postB = '10000000-0000-4000-8000-000000000002';

  it('readers submit posts that start out pending', async () => {
    await db.as('authenticated', A, (d) => d.query(
      `insert into wall_posts (id, box_id, storage_path, caption) values ($1, '6L', $2, 'hello')`, [postA, `${A}/${postA}.png`]));
    const [p] = await rows('select status from wall_posts where id = $1', [postA]);
    expect(p.status).toBe('pending');
  });

  it('readers cannot approve their own post', async () => {
    await expect(db.as('authenticated', B, (d) => d.query(
      `insert into wall_posts (id, box_id, storage_path, status) values ($1, '6L', $2, 'visible')`, [postB, `${B}/${postB}.png`])))
      .rejects.toThrow(/permission denied/);
    await expect(db.as('authenticated', A, (d) => d.query(
      `update wall_posts set status = 'visible' where id = $1`, [postA])))
      .rejects.toThrow(/permission denied/);
  });

  it('pending posts are hidden from everyone but their owner', async () => {
    expect(await db.as('anon', null, () => rows('select id from wall_posts'))).toEqual([]);
    expect(await db.as('authenticated', B, () => rows('select id from wall_posts'))).toEqual([]);
    expect(await db.as('authenticated', A, () => rows('select id from wall_posts'))).toEqual([{ id: postA }]);
  });

  it('approved posts are public, without exposing who wrote them to visitors', async () => {
    await db.query(`update wall_posts set status = 'visible' where id = $1`, [postA]);
    expect(await db.as('anon', null, () => rows('select id, caption from wall_posts'))).toEqual([{ id: postA, caption: 'hello' }]);
    await expect(db.as('anon', null, () => rows('select user_id from wall_posts'))).rejects.toThrow(/permission denied/);
  });

  it("readers cannot delete someone else's post", async () => {
    const del = await db.as('authenticated', B, (d) => d.query('delete from wall_posts where id = $1', [postA]));
    expect(del.affectedRows).toBe(0);
  });
});

describe('analytics and notes are write-only', () => {
  it('readers can record events but not read any back', async () => {
    await db.as('authenticated', A, (d) => d.query(
      `insert into reading_events (session_id, type, pdf_page) values (gen_random_uuid(), 'page_view', 4)`));
    await expect(db.as('authenticated', A, () => rows('select * from reading_events'))).rejects.toThrow(/permission denied/);
    await expect(db.as('anon', null, () => rows('select * from reading_events'))).rejects.toThrow(/permission denied/);
  });

  it('events are validated', async () => {
    await expect(db.as('authenticated', A, (d) => d.query(
      `insert into reading_events (session_id, type) values (gen_random_uuid(), 'drop_table')`)))
      .rejects.toThrow(/check constraint/);
  });

  it('readers can send notes but not read them', async () => {
    await db.as('authenticated', B, (d) => d.query(`insert into author_notes (name, body) values ('Sam', 'Loved it')`));
    await expect(db.as('authenticated', B, () => rows('select * from author_notes'))).rejects.toThrow(/permission denied/);
  });

  it('notes cannot be forged as another reader', async () => {
    await expect(db.as('authenticated', B, (d) => d.query(
      `insert into author_notes (user_id, body) values ($1, 'hi')`, [A]))).rejects.toThrow(/permission denied/);
  });

  it('the author (service role) can read stats', async () => {
    const stats = await db.as('service_role', null, () => rows('select * from reading_stats()'));
    expect(stats).toEqual([expect.objectContaining({ type: 'page_view', pdf_page: 4 })]);
    await expect(db.as('authenticated', A, () => rows('select * from reading_stats()'))).rejects.toThrow(/permission denied/);
  });
});

describe('storage', () => {
  it('readers can only write files into their own folder', async () => {
    await db.as('authenticated', A, (d) => d.query(`insert into storage.objects (bucket_id, name) values ('drawings', $1)`, [`${A}/6L.png`]));
    await expect(db.as('authenticated', A, (d) => d.query(
      `insert into storage.objects (bucket_id, name) values ('drawings', $1)`, [`${B}/6L.png`])))
      .rejects.toThrow(/row-level security/);
  });

  it("readers cannot see other readers' drawings", async () => {
    expect(await db.as('authenticated', B, () => rows(`select name from storage.objects where bucket_id = 'drawings'`))).toEqual([]);
    expect(await db.as('anon', null, () => rows(`select name from storage.objects where bucket_id = 'drawings'`))).toEqual([]);
  });

  it('wall images become public only once the post is approved', async () => {
    const pending = '10000000-0000-4000-8000-000000000003';
    const path = `${B}/${pending}.png`;
    await db.as('authenticated', B, async (d) => {
      await d.query(`insert into storage.objects (bucket_id, name) values ('wall', $1)`, [path]);
      await d.query(`insert into wall_posts (id, box_id, storage_path) values ($1, '7R', $2)`, [pending, path]);
    });
    const look = () => db.as('anon', null, () => rows(`select name from storage.objects where bucket_id = 'wall'`));
    expect(await look()).toEqual([]);
    await db.query(`update wall_posts set status = 'visible' where id = $1`, [pending]);
    expect(await look()).toEqual([{ name: path }]);
  });
});

describe('rate limiting', () => {
  it('is only callable by the service role', async () => {
    await expect(db.as('authenticated', A, () => rows(`select check_rate_limit('x', 1, 60)`))).rejects.toThrow(/permission denied/);
    await expect(db.as('anon', null, () => rows(`select check_rate_limit('x', 1, 60)`))).rejects.toThrow(/permission denied/);
  });

  it('allows up to the limit within a window', async () => {
    const hit = async () => (await db.as('service_role', null, () => rows(`select check_rate_limit('k', 3, 60) as ok`)))[0].ok;
    expect([await hit(), await hit(), await hit(), await hit()]).toEqual([true, true, true, false]);
  });

  it('keeps its state out of reach', async () => {
    await expect(db.as('authenticated', A, () => rows('select * from private.rate_limits'))).rejects.toThrow(/permission denied/);
  });
});
