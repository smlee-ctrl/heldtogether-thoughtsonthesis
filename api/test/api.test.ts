// HTTP-level security tests for the API, using an in-memory backend.
import { deflateSync, crc32 } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { checkPng } from '../src/png.js';
import type { Backend, BoxId, MyWallPost, Reader } from '../src/types.js';

// ---------------------------------------------------------------- helpers --
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(Buffer.from(type, 'ascii'), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function makePng(w = 4, h = 3, extra: Uint8Array[] = [], trailing = new Uint8Array()) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w); v.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = new Uint8Array(h * (1 + w * 4));
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), ...extra, chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array()), trailing,
  ];
  return Buffer.concat(parts);
}

const ALICE: Reader = { id: '00000000-0000-4000-8000-00000000000a', isAnonymous: true };
const ADMIN_TOKEN = 'a'.repeat(48);

function fakeBackend() {
  const state = {
    drawings: new Map<string, Uint8Array>(),
    posts: [] as (MyWallPost & { owner: string })[],
    events: [] as unknown[],
    notes: [] as unknown[],
    hits: new Map<string, number>(),
    limiterDown: false,
    explode: false,
  };
  const backend: Backend = {
    async verifyToken(token) { return token === 'good-token-for-alice-0000' ? ALICE : null; },
    readerStore(_token, reader) {
      return {
        async listDrawings() {
          if (state.explode) throw new Error('db password=hunter2 leaked?');
          return [...state.drawings.keys()].filter((k) => k.startsWith(reader.id)).map((k) => ({
            box: k.split('/')[1] as BoxId, bytes: 1, updatedAt: 'now', url: 'signed',
          }));
        },
        async putDrawing(box, png) { state.drawings.set(`${reader.id}/${box}`, png); return { updatedAt: 'now' }; },
        async deleteDrawing(box) { state.drawings.delete(`${reader.id}/${box}`); },
        async createWallPost(box, caption) {
          if (!state.drawings.has(`${reader.id}/${box}`)) return null;
          const post = { id: crypto.randomUUID(), box, caption, createdAt: 'now', url: 'signed', status: 'pending' as const, owner: reader.id };
          state.posts.push(post);
          return post;
        },
        async listMyWallPosts() { return state.posts.filter((p) => p.owner === reader.id); },
        async deleteWallPost(id) {
          const i = state.posts.findIndex((p) => p.id === id && p.owner === reader.id);
          if (i < 0) return false;
          state.posts.splice(i, 1); return true;
        },
        async recordEvents(sessionId, events) { state.events.push({ sessionId, events }); },
        async sendNote(name, body) { state.notes.push({ name, body }); },
      };
    },
    publicStore: () => ({ async listWall(box) { return state.posts.filter((p) => p.box === box && p.status === 'visible'); } }),
    adminStore: () => ({
      async listNotes() { return state.notes as never; },
      async listWall(status) { return state.posts.filter((p) => p.status === status); },
      async setWallStatus(id, status) {
        const p = state.posts.find((x) => x.id === id);
        if (!p) return false;
        p.status = status; return true;
      },
      async stats() { return []; },
    }),
    async rateLimit(key, max) {
      if (state.limiterDown) throw new Error('down');
      const n = (state.hits.get(key) ?? 0) + 1;
      state.hits.set(key, n);
      return n <= max;
    },
  };
  return { backend, state };
}

let app: ReturnType<typeof createApp>;
let state: ReturnType<typeof fakeBackend>['state'];
const AUTH = { authorization: 'Bearer good-token-for-alice-0000' };
const call = (path: string, init: RequestInit = {}) => app.request(`http://binder.test/api${path}`, init);

beforeEach(() => {
  const f = fakeBackend();
  state = f.state;
  app = createApp(f.backend, { adminToken: ADMIN_TOKEN, allowedOrigins: [] });
});

// ------------------------------------------------------------------ tests --
describe('PNG check', () => {
  it('accepts a normal canvas PNG', () => expect(checkPng(makePng())).toMatchObject({ ok: true, width: 4, height: 3 }));
  it('rejects non-PNG data', () => expect(checkPng(Buffer.from('<script>alert(1)</script>'.repeat(4)))).toMatchObject({ ok: false }));
  it('rejects data hidden after the image', () =>
    expect(checkPng(makePng(4, 3, [], Buffer.from('<html>payload</html>')))).toEqual({ ok: false, reason: 'trailing_data' }));
  it('rejects unexpected chunks such as text', () =>
    expect(checkPng(makePng(4, 3, [chunk('tEXt', Buffer.from('Comment\0hi'))]))).toEqual({ ok: false, reason: 'unexpected_chunk' }));
  it('rejects corrupted chunks', () => {
    const png = makePng(); png[40] ^= 0xff;
    expect(checkPng(png)).toMatchObject({ ok: false });
  });
  it('rejects oversized images', () => expect(checkPng(makePng(5000, 3))).toEqual({ ok: false, reason: 'bad_dimensions' }));
});

describe('basics', () => {
  it('health check works, is never cached and sends security headers', async () => {
    const res = await call('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('unknown routes are 404', async () => expect((await call('/nope')).status).toBe(404));

  it('internal errors do not leak details', async () => {
    state.explode = true;
    const res = await call('/drawings', { headers: AUTH });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain('internal_error');
    expect(text).not.toContain('hunter2');
  });
});

describe('sign-in', () => {
  it('reader routes need a token', async () => {
    for (const [path, method] of [['/drawings', 'GET'], ['/drawings/6L', 'PUT'], ['/wall/6L', 'POST'], ['/events', 'POST'], ['/notes', 'POST'], ['/wall/mine', 'GET']]) {
      expect((await call(path, { method })).status, `${method} ${path}`).toBe(401);
    }
  });
  it('invalid or malformed tokens are refused', async () => {
    expect((await call('/drawings', { headers: { authorization: 'Bearer not-a-real-token-123456' } })).status).toBe(401);
    expect((await call('/drawings', { headers: { authorization: 'Basic abc' } })).status).toBe(401);
  });
});

describe('drawings', () => {
  const put = (body: BodyInit, headers: Record<string, string> = {}, box = '6L') =>
    call(`/drawings/${box}`, { method: 'PUT', body, headers: { ...AUTH, 'content-type': 'image/png', ...headers } });

  it('saves a valid drawing for the signed-in reader', async () => {
    const res = await put(makePng());
    expect(res.status).toBe(200);
    expect(state.drawings.has(`${ALICE.id}/6L`)).toBe(true);
  });
  it('only accepts real boxes', async () => expect((await put(makePng(), {}, '99Z')).status).toBe(404));
  it('only accepts PNG uploads', async () => {
    expect((await put(makePng(), { 'content-type': 'image/svg+xml' })).status).toBe(415);
    expect((await put(Buffer.from('<svg onload=alert(1)>'.padEnd(80)))).status).toBe(400);
    expect((await put(makePng(4, 3, [], Buffer.from('<html>'))))).toMatchObject({ status: 400 });
  });
  it('refuses huge uploads', async () => {
    expect((await put(new Uint8Array(3_100_000))).status).toBe(413);
  });
  it('refuses writes from other websites', async () => {
    expect((await put(makePng(), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await put(makePng(), { origin: 'http://binder.test' })).status).toBe(200);
  });
  it('rate limits heavy writers', async () => {
    for (let i = 0; i < 60; i++) await put(makePng());
    const res = await put(makePng());
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('600');
  });
  it('fails closed when the rate limiter is unavailable', async () => {
    state.limiterDown = true;
    expect((await put(makePng())).status).toBe(503);
    expect(state.drawings.size).toBe(0);
  });
});

describe('answer wall', () => {
  const post = (body: unknown, box = '6L') =>
    call(`/wall/${box}`, { method: 'POST', body: JSON.stringify(body), headers: { ...AUTH, 'content-type': 'application/json' } });

  it('needs a saved drawing first', async () => expect((await post({})).status).toBe(404));

  it('new posts are pending and not public until approved', async () => {
    await call('/drawings/6L', { method: 'PUT', body: makePng(), headers: { ...AUTH, 'content-type': 'image/png' } });
    const res = await post({ caption: 'my answer' });
    expect(res.status).toBe(201);
    const { post: created } = await res.json() as { post: MyWallPost };
    expect(created.status).toBe('pending');
    expect((await (await call('/wall/6L')).json() as { posts: unknown[] }).posts).toHaveLength(0);

    const approve = await call(`/admin/wall/${created.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'visible' }),
      headers: { authorization: `Bearer ${ADMIN_TOKEN}`, 'content-type': 'application/json' },
    });
    expect(approve.status).toBe(200);
    expect((await (await call('/wall/6L')).json() as { posts: unknown[] }).posts).toHaveLength(1);
  });

  it('validates captions and refuses unknown fields', async () => {
    await call('/drawings/6L', { method: 'PUT', body: makePng(), headers: { ...AUTH, 'content-type': 'image/png' } });
    expect((await post({ caption: 'x'.repeat(141) })).status).toBe(400);
    expect((await post({ caption: 'hi', status: 'visible' })).status).toBe(400);
  });
});

describe('events and notes', () => {
  const send = (path: string, body: unknown) =>
    call(path, { method: 'POST', body: JSON.stringify(body), headers: { ...AUTH, 'content-type': 'application/json' } });
  const sessionId = '20000000-0000-4000-8000-000000000001';

  it('accepts a valid batch of events', async () => {
    expect((await send('/events', { sessionId, events: [{ type: 'page_view', page: 5 }] })).status).toBe(204);
  });
  it('rejects unknown event types, bad pages and oversized batches', async () => {
    expect((await send('/events', { sessionId, events: [{ type: 'hack' }] })).status).toBe(400);
    expect((await send('/events', { sessionId, events: [{ type: 'page_view', page: 999 }] })).status).toBe(400);
    expect((await send('/events', { sessionId, events: Array(26).fill({ type: 'page_view' }) })).status).toBe(400);
  });
  it('accepts a note and validates it', async () => {
    expect((await send('/notes', { name: 'Sam', body: 'Thank you' })).status).toBe(204);
    expect((await send('/notes', { body: '   ' })).status).toBe(400);
    expect((await send('/notes', { body: 'x'.repeat(1001) })).status).toBe(400);
  });
  it('limits notes to 3 an hour per reader', async () => {
    for (let i = 0; i < 3; i++) await send('/notes', { body: `note ${i}` });
    expect((await send('/notes', { body: 'one more' })).status).toBe(429);
  });
  it('requires JSON bodies', async () => {
    expect((await call('/notes', { method: 'POST', body: 'body=hi', headers: { ...AUTH, 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(415);
  });
});

describe('admin', () => {
  it('refuses missing or wrong tokens', async () => {
    expect((await call('/admin/notes')).status).toBe(401);
    expect((await call('/admin/notes', { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await call('/admin/notes', { headers: AUTH })).status).toBe(401); // a reader token is not an admin token
  });
  it('works with the right token', async () => {
    expect((await call('/admin/notes', { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } })).status).toBe(200);
  });
  it('is switched off entirely when no admin token is configured', async () => {
    const off = createApp(fakeBackend().backend, { adminToken: null, allowedOrigins: [] });
    expect((await off.request('http://binder.test/api/admin/notes', { headers: { authorization: 'Bearer anything' } })).status).toBe(404);
  });
});
