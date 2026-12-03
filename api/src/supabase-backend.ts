// Supabase implementation of the Backend interface.
//
// Reader operations use a client that forwards the reader's own JWT, so every
// query and storage call is checked by row-level security. The service-role
// client is used only for: verifying tokens, rate limiting, and the author's
// admin routes. It never touches reader requests' data paths.
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  AdminStore, Backend, BoxId, DrawingInfo, MyWallPost, PublicStore, Reader, ReaderStore, WallPost, WallStatus,
} from './types.js';

const SIGNED_URL_SECONDS = 600;

export interface SupabaseSettings {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

class DbError extends Error {
  constructor(where: string, cause: { message?: string; code?: string } | null) {
    super(`${where}: ${cause?.code ?? ''} ${cause?.message ?? 'unknown error'}`.trim());
  }
}
function check<T>(where: string, res: { data: T; error: { message?: string; code?: string } | null }): T {
  if (res.error) throw new DbError(where, res.error);
  return res.data;
}

async function signAll(client: SupabaseClient, bucket: string, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (paths.length === 0) return out;
  const signed = check('sign', await client.storage.from(bucket).createSignedUrls(paths, SIGNED_URL_SECONDS));
  for (const s of signed ?? []) if (s.path && s.signedUrl && !s.error) out.set(s.path, s.signedUrl);
  return out;
}

type WallRow = { id: string; box_id: BoxId; caption: string | null; created_at: string; storage_path: string; status?: WallStatus };

async function toPosts(client: SupabaseClient, rows: WallRow[]): Promise<MyWallPost[]> {
  const urls = await signAll(client, 'wall', rows.map((r) => r.storage_path));
  return rows
    .filter((r) => urls.has(r.storage_path))
    .map((r) => ({
      id: r.id, box: r.box_id, caption: r.caption, createdAt: r.created_at,
      url: urls.get(r.storage_path)!, status: r.status ?? 'visible',
    }));
}

class SupabaseReaderStore implements ReaderStore {
  constructor(private db: SupabaseClient, private reader: Reader) {}

  private drawingPath(box: BoxId) { return `${this.reader.id}/${box}.png`; }

  async listDrawings(): Promise<DrawingInfo[]> {
    const rows = check('list drawings', await this.db
      .from('drawings').select('box_id, bytes, updated_at, storage_path').order('box_id')) as
      { box_id: BoxId; bytes: number; updated_at: string; storage_path: string }[];
    const urls = await signAll(this.db, 'drawings', rows.map((r) => r.storage_path));
    return rows
      .filter((r) => urls.has(r.storage_path))
      .map((r) => ({ box: r.box_id, bytes: r.bytes, updatedAt: r.updated_at, url: urls.get(r.storage_path)! }));
  }

  async putDrawing(box: BoxId, png: Uint8Array) {
    const path = this.drawingPath(box);
    check('upload drawing', await this.db.storage.from('drawings')
      .upload(path, png, { contentType: 'image/png', upsert: true, cacheControl: '0' }));
    const updatedAt = new Date().toISOString();
    check('save drawing', await this.db.from('drawings').upsert(
      { box_id: box, storage_path: path, bytes: png.byteLength, updated_at: updatedAt },
      { onConflict: 'user_id,box_id' },
    ));
    return { updatedAt };
  }

  async deleteDrawing(box: BoxId) {
    check('delete drawing', await this.db.from('drawings').delete().eq('box_id', box));
    check('remove drawing file', await this.db.storage.from('drawings').remove([this.drawingPath(box)]));
  }

  async createWallPost(box: BoxId, caption: string | null): Promise<MyWallPost | null> {
    const file = await this.db.storage.from('drawings').download(this.drawingPath(box));
    if (file.error || !file.data) return null;

    const id = randomUUID();
    const path = `${this.reader.id}/${id}.png`;
    check('upload wall image', await this.db.storage.from('wall')
      .upload(path, file.data, { contentType: 'image/png', upsert: false, cacheControl: '0' }));
    const inserted = await this.db.from('wall_posts')
      .insert({ id, box_id: box, storage_path: path, caption })
      .select('id, box_id, caption, created_at, storage_path, status')
      .single();
    if (inserted.error) {
      await this.db.storage.from('wall').remove([path]);
      throw new DbError('create wall post', inserted.error);
    }
    const [post] = await toPosts(this.db, [inserted.data as WallRow]);
    return post ?? null;
  }

  async listMyWallPosts() {
    const rows = check('my wall posts', await this.db.from('wall_posts')
      .select('id, box_id, caption, created_at, storage_path, status')
      .eq('user_id', this.reader.id)
      .order('created_at', { ascending: false })
      .limit(100)) as WallRow[];
    return toPosts(this.db, rows);
  }

  async deleteWallPost(id: string) {
    const removed = check('delete wall post', await this.db.from('wall_posts')
      .delete().eq('id', id).eq('user_id', this.reader.id).select('storage_path')) as { storage_path: string }[];
    if (removed.length === 0) return false;
    await this.db.storage.from('wall').remove(removed.map((r) => r.storage_path));
    return true;
  }

  async recordEvents(sessionId: string, events: { type: string; page?: number; detail?: string }[]) {
    check('record events', await this.db.from('reading_events').insert(events.map((e) => ({
      session_id: sessionId, type: e.type, pdf_page: e.page ?? null, detail: e.detail ?? null,
    }))));
  }

  async sendNote(name: string | null, body: string) {
    check('send note', await this.db.from('author_notes').insert({ name, body }));
  }
}

class SupabasePublicStore implements PublicStore {
  constructor(private db: SupabaseClient) {}

  async listWall(box: BoxId, before: string | null, limit: number): Promise<WallPost[]> {
    let q = this.db.from('wall_posts')
      .select('id, box_id, caption, created_at, storage_path')
      .eq('box_id', box).eq('status', 'visible')
      .order('created_at', { ascending: false }).limit(limit);
    if (before) q = q.lt('created_at', before);
    const rows = check('list wall', await q) as WallRow[];
    return (await toPosts(this.db, rows)).map(({ status: _s, ...p }) => p);
  }
}

class SupabaseAdminStore implements AdminStore {
  constructor(private db: SupabaseClient) {}

  async listNotes(limit: number) {
    const rows = check('list notes', await this.db.from('author_notes')
      .select('id, name, body, created_at').order('created_at', { ascending: false }).limit(limit)) as
      { id: string; name: string | null; body: string; created_at: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, body: r.body, createdAt: r.created_at }));
  }

  async listWall(status: WallStatus, limit: number) {
    const rows = check('admin wall', await this.db.from('wall_posts')
      .select('id, box_id, caption, created_at, storage_path, status')
      .eq('status', status).order('created_at', { ascending: true }).limit(limit)) as WallRow[];
    return toPosts(this.db, rows);
  }

  async setWallStatus(id: string, status: 'visible' | 'hidden') {
    const rows = check('review wall post', await this.db.from('wall_posts')
      .update({ status, reviewed_at: new Date().toISOString() }).eq('id', id).select('id')) as { id: string }[];
    return rows.length > 0;
  }

  async stats(sinceIso: string) {
    const rows = check('stats', await this.db.rpc('reading_stats', { p_since: sinceIso })) as
      { type: string; pdf_page: number | null; detail: string | null; events: number; readers: number }[];
    return rows.map((r) => ({ type: r.type, page: r.pdf_page, detail: r.detail, events: Number(r.events), readers: Number(r.readers) }));
  }
}

export function createSupabaseBackend(s: SupabaseSettings): Backend {
  const service = createClient(s.url, s.serviceRoleKey, clientOptions);
  const anon = createClient(s.url, s.anonKey, clientOptions);
  const publicStore = new SupabasePublicStore(anon);
  const adminStore = new SupabaseAdminStore(service);

  return {
    async verifyToken(token) {
      const { data, error } = await service.auth.getUser(token);
      if (error || !data.user) return null;
      return { id: data.user.id, isAnonymous: Boolean(data.user.is_anonymous) };
    },
    readerStore(token, reader) {
      const asReader = createClient(s.url, s.anonKey, {
        ...clientOptions,
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      return new SupabaseReaderStore(asReader, reader);
    },
    publicStore: () => publicStore,
    adminStore: () => adminStore,
    async rateLimit(key, max, windowSeconds) {
      const { data, error } = await service.rpc('check_rate_limit', { p_key: key, p_max: max, p_window_seconds: windowSeconds });
      if (error) throw new DbError('rate limit', error);
      return data === true;
    },
  };
}
