// Shared types. The routes only talk to these interfaces, so the HTTP layer can
// be tested without a live Supabase project (see test/api.test.ts).

export const DRAW_BOXES = ['6L', '7R', '10L', '11R', '13L', '14R', '16L', '17R'] as const;
export type BoxId = (typeof DRAW_BOXES)[number];

export const EVENT_TYPES = [
  'folder_open', 'book_out', 'page_view', 'sticker_open',
  'drawing_saved', 'wall_post', 'book_finished', 'folder_closed',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type WallStatus = 'pending' | 'visible' | 'hidden';

export interface Reader {
  id: string;
  isAnonymous: boolean;
}

export interface DrawingInfo {
  box: BoxId;
  bytes: number;
  updatedAt: string;
  url: string; // short-lived signed URL
}

export interface WallPost {
  id: string;
  box: BoxId;
  caption: string | null;
  createdAt: string;
  url: string; // short-lived signed URL
}

export interface MyWallPost extends WallPost {
  status: WallStatus;
}

export interface ReadingEvent {
  type: EventType;
  page?: number;
  detail?: string;
}

/** Everything a signed-in reader can do. Implementations act *as that reader*, so RLS applies. */
export interface ReaderStore {
  listDrawings(): Promise<DrawingInfo[]>;
  putDrawing(box: BoxId, png: Uint8Array): Promise<{ updatedAt: string }>;
  deleteDrawing(box: BoxId): Promise<void>;
  createWallPost(box: BoxId, caption: string | null): Promise<MyWallPost | null>;
  listMyWallPosts(): Promise<MyWallPost[]>;
  deleteWallPost(id: string): Promise<boolean>;
  recordEvents(sessionId: string, events: ReadingEvent[]): Promise<void>;
  sendNote(name: string | null, body: string): Promise<void>;
}

export interface PublicStore {
  listWall(box: BoxId, before: string | null, limit: number): Promise<WallPost[]>;
}

/** Author-only operations; implemented with the service role. */
export interface AdminStore {
  listNotes(limit: number): Promise<{ id: string; name: string | null; body: string; createdAt: string }[]>;
  listWall(status: WallStatus, limit: number): Promise<MyWallPost[]>;
  setWallStatus(id: string, status: Exclude<WallStatus, 'pending'>): Promise<boolean>;
  stats(sinceIso: string): Promise<{ type: string; page: number | null; detail: string | null; events: number; readers: number }[]>;
}

export interface Backend {
  /** Verify a Supabase access token with Supabase Auth. Returns null when invalid. */
  verifyToken(token: string): Promise<Reader | null>;
  readerStore(token: string, reader: Reader): ReaderStore;
  publicStore(): PublicStore;
  adminStore(): AdminStore;
  /** True if the hit is within the limit. Must fail closed (throw) if the limiter is unavailable. */
  rateLimit(key: string, max: number, windowSeconds: number): Promise<boolean>;
}

export interface Config {
  adminToken: string | null;
  allowedOrigins: string[];
}
