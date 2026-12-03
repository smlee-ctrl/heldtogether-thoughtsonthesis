// The answer wall and the note-to-the-author dialog. Both only appear when the
// Supabase backend is configured (see cloud.js).
import { cloudEnabled, shareToWall, loadWall, sendNote, track } from './cloud.js';

const $ = (id) => document.getElementById(id);

let returnFocus = null;
function show(el, focusEl) {
  returnFocus = document.activeElement;
  el.hidden = false;
  focusEl?.focus({ preventScroll: true });
}
function hide(el) {
  if (el.hidden) return;
  el.hidden = true;
  returnFocus?.focus?.({ preventScroll: true });
}

// Dialogs swallow keys so the book's shortcuts don't fire while typing.
function trapKeys(el, close) {
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  el.addEventListener('click', (e) => { if (e.target === el) close(); });
}

const MESSAGES = {
  rate_limited: 'You have shared a lot in a short time. Please try again later.',
  no_drawing: 'Draw something in this box first.',
  sign_in_required: 'Could not connect. Please try again.',
  unavailable: 'The wall is busy right now. Please try again shortly.',
};
const say = (e) => MESSAGES[e?.code] ?? 'Something went wrong. Please try again.';

// ---------------------------------------------------------------- the wall
let wallBox = null; // { id, prompt, hasDrawing, upload }

export async function openWall(box) {
  wallBox = box;
  $('wallTitle').textContent = box.prompt;
  $('wallCaption').value = '';
  $('wallStatus').textContent = '';
  $('wallShare').hidden = !box.hasDrawing;
  show($('wall'), box.hasDrawing ? $('wallCaption') : $('wallClose'));
  await renderWall();
}

async function renderWall() {
  const grid = $('wallGrid');
  grid.replaceChildren();
  grid.setAttribute('aria-busy', 'true');
  try {
    const posts = await loadWall(wallBox.id);
    if (!posts.length) {
      const li = document.createElement('li');
      li.className = 'wall-empty';
      li.textContent = 'No answers here yet. Shared drawings appear once the author approves them.';
      grid.append(li);
    }
    for (const p of posts) {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.src = p.url; // short-lived signed URL from our API
      img.alt = p.caption ? `Reader drawing: ${p.caption}` : 'Reader drawing';
      img.loading = 'lazy';
      li.append(img);
      if (p.caption) {
        const cap = document.createElement('p');
        cap.textContent = p.caption; // textContent: captions are never parsed as HTML
        li.append(cap);
      }
      grid.append(li);
    }
  } catch {
    const li = document.createElement('li');
    li.className = 'wall-empty';
    li.textContent = 'The wall could not be loaded right now.';
    grid.append(li);
  } finally {
    grid.removeAttribute('aria-busy');
  }
}

async function submitWall(e) {
  e.preventDefault();
  const btn = e.submitter ?? $('wallShare').querySelector('button[type=submit]');
  const status = $('wallStatus');
  btn.disabled = true;
  status.textContent = 'Sharing…';
  try {
    await wallBox.upload(); // make sure the latest drawing is stored first
    await shareToWall(wallBox.id, $('wallCaption').value.trim());
    track('wall_post', { detail: wallBox.id.toLowerCase() });
    status.textContent = 'Thanks! Your drawing will appear here once the author approves it.';
    $('wallCaption').value = '';
  } catch (err) {
    status.textContent = say(err);
  } finally {
    btn.disabled = false;
  }
}

// ------------------------------------------------------------------- notes
function openNote() {
  $('noteStatus').textContent = '';
  show($('noteDialog'), $('noteName'));
}

async function submitNote(e) {
  e.preventDefault();
  const body = $('noteBody').value.trim();
  const status = $('noteStatus');
  if (!body) { status.textContent = 'Write a few words first.'; return; }
  const btn = $('noteSend');
  btn.disabled = true;
  status.textContent = 'Sending…';
  try {
    await sendNote($('noteName').value.trim(), body);
    $('noteBody').value = '';
    status.textContent = 'Sent. Thank you for reading.';
  } catch (err) {
    status.textContent = say(err);
  } finally {
    btn.disabled = false;
  }
}

export function initCommunity() {
  if (!cloudEnabled) return;
  document.querySelectorAll('[data-cloud]').forEach((el) => { el.hidden = false; });

  trapKeys($('wall'), () => hide($('wall')));
  $('wallClose').addEventListener('click', () => hide($('wall')));
  $('wallShare').addEventListener('submit', submitWall);

  trapKeys($('noteDialog'), () => hide($('noteDialog')));
  $('noteCancel').addEventListener('click', () => hide($('noteDialog')));
  $('noteForm').addEventListener('submit', submitNote);
  document.querySelectorAll('[data-open-note]').forEach((b) => b.addEventListener('click', openNote));
}
