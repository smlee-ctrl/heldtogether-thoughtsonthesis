// Talks to the binder API (/api, the Vercel "api" service).
//
// Readers get a private anonymous Supabase account the first time they open the
// folder; nothing is created for visitors who only land on the page. The browser
// only ever holds the public anon key; all reads and writes go through /api,
// which checks the reader's token and lets row-level security do the rest.
//
// When VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set, every function
// here is a harmless no-op and the book keeps drawings in localStorage only.
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const cloudEnabled = Boolean(SUPABASE_URL && SUPABASE_KEY);

const tsKey = (id) => `ht-draw-ts-${id}`;
const drawKey = (id) => `ht-draw-${id}`;

const AUTH_KEY = 'ht-auth';

// The Supabase client is loaded on first use, so visitors who never draw or
// share anything don't download it.
let supabase = null;
async function client() {
  supabase ??= import('@supabase/supabase-js').then(({ createClient }) => createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: AUTH_KEY },
  }));
  return supabase;
}

async function currentToken() {
  const { data } = await (await client()).auth.getSession();
  return data.session?.access_token ?? null;
}

let signingIn = null;
/** Returns an access token, signing the reader in anonymously if needed. */
async function token({ create = true } = {}) {
  if (!cloudEnabled) return null;
  if (!create && !localStorage.getItem(AUTH_KEY)) return null; // never signed in here
  const existing = await currentToken();
  if (existing || !create) return existing;
  signingIn ??= client().then((c) => c.auth.signInAnonymously())
    .then(({ error }) => { if (error) throw error; })
    .finally(() => { signingIn = null; });
  await signingIn;
  return currentToken();
}

class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

async function api(path, { method = 'GET', body, type, keepalive = false, create = true } = {}) {
  const t = await token({ create });
  if (!t) throw new ApiError(401, 'not_signed_in');
  const headers = { Authorization: `Bearer ${t}` };
  if (type) headers['Content-Type'] = type;
  const res = await fetch(`/api${path}`, { method, body, headers, keepalive, credentials: 'omit' });
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({ error: 'error' }));
    throw new ApiError(res.status, error);
  }
  return res.status === 204 ? null : res.json();
}

const dataUrlToBlob = async (dataUrl) => (await fetch(dataUrl)).blob();
const blobToDataUrl = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = rej;
  r.readAsDataURL(blob);
});

// ------------------------------------------------------------------ drawings
/** Upload (or delete, when dataUrl is null) one box's drawing. Fire-and-forget safe. */
export async function saveDrawing(id, dataUrl) {
  localStorage.setItem(tsKey(id), new Date().toISOString());
  if (!cloudEnabled) return;
  try {
    if (dataUrl) await api(`/drawings/${id}`, { method: 'PUT', body: await dataUrlToBlob(dataUrl), type: 'image/png' });
    else await api(`/drawings/${id}`, { method: 'DELETE' });
  } catch (e) {
    console.warn('Drawing kept in this browser only:', e.code ?? e);
  }
}

/**
 * For returning readers: pull drawings saved on other devices, and upload any
 * that so far exist only in this browser. Calls onChange(id) for each update.
 */
export async function syncDrawings(boxIds, onChange) {
  if (!cloudEnabled) return;
  try {
    const { drawings } = await api('/drawings', { create: false });
    const remote = new Map(drawings.map((d) => [d.box, d]));
    for (const id of boxIds) {
      const r = remote.get(id);
      const local = localStorage.getItem(drawKey(id));
      const localTs = Date.parse(localStorage.getItem(tsKey(id)) ?? '') || 0;
      if (r && (!local || Date.parse(r.updatedAt) > localTs)) {
        const res = await fetch(r.url);
        if (!res.ok) continue;
        localStorage.setItem(drawKey(id), await blobToDataUrl(await res.blob()));
        localStorage.setItem(tsKey(id), r.updatedAt);
        onChange(id);
      } else if (local && !r) {
        await saveDrawing(id, local);
      }
    }
  } catch (e) {
    if (e.status !== 401) console.warn('Could not sync drawings:', e.code ?? e);
  }
}

// ---------------------------------------------------------------- the wall
export async function shareToWall(boxId, caption) {
  return (await api(`/wall/${boxId}`, { method: 'POST', body: JSON.stringify({ caption }), type: 'application/json' })).post;
}

export async function loadWall(boxId) {
  const res = await fetch(`/api/wall/${boxId}?limit=24`, { credentials: 'omit' });
  if (!res.ok) throw new ApiError(res.status, 'wall_unavailable');
  return (await res.json()).posts;
}

// ------------------------------------------------------------------- notes
export async function sendNote(name, body) {
  await api('/notes', { method: 'POST', body: JSON.stringify({ name: name || undefined, body }), type: 'application/json' });
}

// --------------------------------------------------------------- analytics
const sessionId = crypto.randomUUID();
let queue = [];
let timer = null;
let started = false; // only after the reader opens the folder

export function track(type, { page, detail } = {}) {
  if (!cloudEnabled) return;
  if (type === 'folder_open') started = true;
  if (!started) return;
  queue.push({ type, ...(page ? { page } : {}), ...(detail ? { detail } : {}) });
  if (queue.length >= 20) flush();
  else timer ??= setTimeout(flush, 4000);
}

async function flush({ keepalive = false } = {}) {
  clearTimeout(timer);
  timer = null;
  if (!queue.length) return;
  const events = queue.splice(0, 25);
  try {
    await api('/events', { method: 'POST', body: JSON.stringify({ sessionId, events }), type: 'application/json', keepalive });
  } catch { /* analytics are best-effort */ }
  if (queue.length) flush({ keepalive });
}

if (cloudEnabled) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush({ keepalive: true });
  });
}
