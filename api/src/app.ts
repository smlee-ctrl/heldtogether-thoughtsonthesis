// HTTP layer for the binder API, mounted at /api by the Vercel "api" service.
//
// Defence in depth:
//   1. Every reader route requires a Supabase access token, verified with Supabase Auth.
//   2. Reader data is read and written *as that reader* (their JWT is forwarded),
//      so the database's row-level security still applies if this code has a bug.
//   3. Inputs are validated with strict schemas; drawings must be well-formed PNGs.
//   4. Per-reader and per-IP rate limits, backed by Postgres (fail closed).
//   5. Admin routes need a long random token, compared in constant time.
//   6. Cross-site writes are refused, responses are never cached, and errors
//      never leak internal details.
import { timingSafeEqual, createHash, randomUUID } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { checkPng, MAX_PNG_BYTES } from './png.js';
import {
  DRAW_BOXES, EVENT_TYPES,
  type Backend, type BoxId, type Config, type Reader,
} from './types.js';

type Env = { Variables: { reader: Reader; token: string; requestId: string } };

const boxSchema = z.enum(DRAW_BOXES);
const uuidSchema = z.uuid();
const JSON_LIMIT = 16 * 1024;

const wallPostBody = z.object({
  caption: z.string().trim().max(140).optional().transform((v) => (v ? v : null)),
}).strict();

const eventsBody = z.object({
  sessionId: uuidSchema,
  events: z.array(z.object({
    type: z.enum(EVENT_TYPES),
    page: z.number().int().min(1).max(29).optional(),
    detail: z.string().regex(/^[a-z0-9-]{1,24}$/).optional(),
  }).strict()).min(1).max(25),
}).strict();

const noteBody = z.object({
  name: z.string().trim().max(60).optional().transform((v) => (v ? v : null)),
  body: z.string().trim().min(1).max(1000),
}).strict();

const wallStatusBody = z.object({ status: z.enum(['visible', 'hidden']) }).strict();

function fail(status: 400 | 401 | 403 | 404 | 413 | 415 | 429 | 503, error: string, headers: Record<string, string> = {}): never {
  throw new HTTPException(status, {
    res: Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store', ...headers } }),
  });
}

function clientIp(c: Context): string {
  // On Vercel, x-real-ip is set by the platform and cannot be spoofed by the client.
  return c.req.header('x-real-ip')
    ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown';
}

async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) fail(415, 'expected_json');
  let raw: unknown;
  try { raw = await c.req.json(); } catch { fail(400, 'invalid_json'); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) fail(400, 'invalid_request');
  return parsed.data;
}

function param<T extends z.ZodType>(c: Context, name: string, schema: T): z.infer<T> {
  const parsed = schema.safeParse(c.req.param(name));
  if (!parsed.success) fail(404, 'not_found');
  return parsed.data;
}

function sameToken(given: string, expected: string): boolean {
  // Hash both so lengths match and timing does not reveal the token length.
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function createApp(backend: Backend, config: Config) {
  const app = new Hono<Env>().basePath('/api');

  const limit = (name: string, max: number, windowSeconds: number, by: 'reader' | 'ip'): MiddlewareHandler<Env> =>
    async (c, next) => {
      const who = by === 'reader' ? `u:${c.get('reader').id}` : `ip:${clientIp(c)}`;
      let ok: boolean;
      try {
        ok = await backend.rateLimit(`${name}:${who}`, max, windowSeconds);
      } catch {
        fail(503, 'unavailable');
      }
      if (!ok) fail(429, 'rate_limited', { 'Retry-After': String(windowSeconds) });
      await next();
    };

  const requireReader: MiddlewareHandler<Env> = async (c, next) => {
    const auth = c.req.header('authorization') ?? '';
    const match = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(auth);
    if (!match) fail(401, 'sign_in_required');
    const reader = await backend.verifyToken(match[1]);
    if (!reader) fail(401, 'sign_in_required');
    c.set('reader', reader);
    c.set('token', match[1]);
    await next();
  };

  const requireAdmin: MiddlewareHandler<Env> = async (c, next) => {
    const expected = config.adminToken;
    if (!expected) fail(404, 'not_found'); // admin API is off until a token is configured
    const auth = c.req.header('authorization') ?? '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!given || !sameToken(given, expected)) fail(401, 'unauthorized');
    await next();
  };

  const jsonLimit = bodyLimit({ maxSize: JSON_LIMIT, onError: () => fail(413, 'too_large') });

  // -- global middleware ----------------------------------------------------
  app.use('*', async (c, next) => {
    c.set('requestId', randomUUID());
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Request-Id', c.get('requestId'));
  });
  app.use('*', secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    crossOriginResourcePolicy: 'same-origin',
  }));
  // Refuse state-changing requests from other websites. The API sends no CORS
  // headers, so browsers will not let other origins read responses either.
  app.use('*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin) {
        const self = new URL(c.req.url).origin;
        const host = c.req.header('x-forwarded-host') ?? c.req.header('host');
        const allowed = origin === self
          || (host && origin === `https://${host}`)
          || config.allowedOrigins.includes(origin);
        if (!allowed) fail(403, 'forbidden_origin');
      }
    }
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(JSON.stringify({ level: 'error', requestId: c.get('requestId'), path: c.req.path, message: String(err) }));
    return c.json({ error: 'internal_error', requestId: c.get('requestId') }, 500);
  });
  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.get('/health', (c) => c.json({ ok: true }));

  // -- drawings --------------------------------------------------------------
  app.get('/drawings', requireReader, limit('drawings-read', 120, 60, 'reader'), async (c) => {
    const drawings = await backend.readerStore(c.get('token'), c.get('reader')).listDrawings();
    return c.json({ drawings });
  });

  app.put('/drawings/:box',
    requireReader,
    limit('drawings-write', 60, 600, 'reader'),
    limit('drawings-write-ip', 300, 600, 'ip'),
    bodyLimit({ maxSize: MAX_PNG_BYTES, onError: () => fail(413, 'too_large') }),
    async (c) => {
      const box = param(c, 'box', boxSchema) as BoxId;
      if (c.req.header('content-type')?.toLowerCase() !== 'image/png') fail(415, 'expected_png');
      const png = new Uint8Array(await c.req.arrayBuffer());
      const check = checkPng(png);
      if (!check.ok) fail(400, `invalid_png:${check.reason}`);
      const saved = await backend.readerStore(c.get('token'), c.get('reader')).putDrawing(box, png);
      return c.json({ box, bytes: png.byteLength, updatedAt: saved.updatedAt });
    });

  app.delete('/drawings/:box', requireReader, limit('drawings-write', 60, 600, 'reader'), async (c) => {
    const box = param(c, 'box', boxSchema) as BoxId;
    await backend.readerStore(c.get('token'), c.get('reader')).deleteDrawing(box);
    return c.body(null, 204);
  });

  // -- answer wall -------------------------------------------------------------
  app.get('/wall/mine', requireReader, limit('wall-read', 120, 60, 'reader'), async (c) => {
    const posts = await backend.readerStore(c.get('token'), c.get('reader')).listMyWallPosts();
    return c.json({ posts });
  });

  app.get('/wall/:box', limit('wall-read-ip', 120, 60, 'ip'), async (c) => {
    const box = param(c, 'box', boxSchema) as BoxId;
    const q = z.object({
      before: z.iso.datetime({ offset: true }).optional(),
      limit: z.coerce.number().int().min(1).max(48).default(24),
    }).safeParse(c.req.query());
    if (!q.success) fail(400, 'invalid_request');
    const posts = await backend.publicStore().listWall(box, q.data.before ?? null, q.data.limit);
    return c.json({ posts });
  });

  app.post('/wall/:box',
    requireReader,
    limit('wall-post', 5, 3600, 'reader'),
    limit('wall-post-ip', 20, 3600, 'ip'),
    jsonLimit,
    async (c) => {
      const box = param(c, 'box', boxSchema) as BoxId;
      const { caption } = await readJson(c, wallPostBody);
      const post = await backend.readerStore(c.get('token'), c.get('reader')).createWallPost(box, caption);
      if (!post) fail(404, 'no_drawing'); // save a drawing in this box first
      return c.json({ post }, 201);
    });

  app.delete('/wall/posts/:id', requireReader, limit('wall-post', 5, 3600, 'reader'), async (c) => {
    const id = param(c, 'id', uuidSchema);
    const removed = await backend.readerStore(c.get('token'), c.get('reader')).deleteWallPost(id);
    if (!removed) fail(404, 'not_found');
    return c.body(null, 204);
  });

  // -- analytics and notes -----------------------------------------------------
  app.post('/events', requireReader, limit('events', 120, 60, 'reader'), jsonLimit, async (c) => {
    const { sessionId, events } = await readJson(c, eventsBody);
    await backend.readerStore(c.get('token'), c.get('reader')).recordEvents(sessionId, events);
    return c.body(null, 204);
  });

  app.post('/notes',
    requireReader,
    limit('notes', 3, 3600, 'reader'),
    limit('notes-ip', 10, 3600, 'ip'),
    jsonLimit,
    async (c) => {
      const { name, body } = await readJson(c, noteBody);
      await backend.readerStore(c.get('token'), c.get('reader')).sendNote(name, body);
      return c.body(null, 204);
    });

  // -- author-only -------------------------------------------------------------
  const admin = new Hono<Env>();
  admin.use('*', limit('admin-ip', 60, 60, 'ip'), requireAdmin);

  admin.get('/notes', async (c) => {
    const n = z.coerce.number().int().min(1).max(200).catch(50).parse(c.req.query('limit'));
    return c.json({ notes: await backend.adminStore().listNotes(n) });
  });
  admin.get('/wall', async (c) => {
    const status = z.enum(['pending', 'visible', 'hidden']).catch('pending').parse(c.req.query('status'));
    return c.json({ posts: await backend.adminStore().listWall(status, 100) });
  });
  admin.patch('/wall/:id', jsonLimit, async (c) => {
    const id = param(c, 'id', uuidSchema);
    const { status } = await readJson(c, wallStatusBody);
    if (!(await backend.adminStore().setWallStatus(id, status))) fail(404, 'not_found');
    return c.json({ id, status });
  });
  admin.get('/stats', async (c) => {
    const days = z.coerce.number().int().min(1).max(365).catch(30).parse(c.req.query('days'));
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    return c.json({ since, rows: await backend.adminStore().stats(since) });
  });
  app.route('/admin', admin);

  return app;
}
