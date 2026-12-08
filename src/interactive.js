// Drawing boxes and character stickers layered on top of the page images.
import {
  DRAW_BOXES, STICKERS, CHARACTERS, PAGE_COUNT, indexToPdf, bookPages,
} from './data.js';
import { cloudEnabled, saveDrawing, track } from './cloud.js';
import { openWall } from './community.js';

const PW = 576;
const PH = 756;
const $ = (id) => document.getElementById(id);
const pct = (v, of) => `${(v / of) * 100}%`;
const pageSrc = (i) => `/pages/page-${String(i).padStart(2, '0')}.jpg`;
const boxId = (b) => `${b.pdf}${b.side}`;
const storeKey = (id) => `ht-draw-${id}`;

/** Which PDF page / side a flip-index page shows (null for the covers). */
function locate(i) {
  if (i === 0 || i === PAGE_COUNT - 1) return null;
  return { pdf: indexToPdf(i), side: i % 2 === 1 ? 'L' : 'R' };
}
const pageIndexFor = (pdf, side) => 2 * pdf - 3 + (side === 'R' ? 1 : 0);

// Stop the page-flip library from treating a press on our controls as a page turn.
function shield(el) {
  ['mousedown', 'touchstart', 'pointerdown'].forEach((ev) =>
    el.addEventListener(ev, (e) => e.stopPropagation(), { passive: true }));
}

let reducedMotion = () => false;
export function setReducedMotionGetter(fn) { reducedMotion = fn; }

// ==========================================================================
// Page decoration (called for every page when the book is built)
// ==========================================================================
export function decoratePage(el, i) {
  renderPlaced(el, i);
  const loc = locate(i);
  if (!loc) return;

  for (const b of DRAW_BOXES.filter((d) => d.pdf === loc.pdf && d.side === loc.side)) {
    const id = boxId(b);
    const wrap = document.createElement('div');
    wrap.className = 'drawbox';
    wrap.dataset.box = id;
    Object.assign(wrap.style, { left: pct(b.x, PW), top: pct(b.y, PH), width: pct(b.w, PW), height: pct(b.h, PH) });
    wrap.innerHTML = `
      <canvas class="ink" width="${Math.round(b.w * 2)}" height="${Math.round(b.h * 2)}" aria-hidden="true"></canvas>
      <button class="draw-open" type="button" aria-label="Draw in this box: ${b.prompt}">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 16 l1-4 L13.5 3.5 a1.8 1.8 0 0 1 2.5 0 l.5.5 a1.8 1.8 0 0 1 0 2.5 L8 15 z M12 5 l3 3"/></svg>
        <span>Draw</span>
      </button>`;
    shield(wrap);
    wrap.addEventListener('click', () => openEditor(b));
    el.appendChild(wrap);
    paintInk(id, [wrap]);
  }

  for (const s of STICKERS.filter((d) => d.pdf === loc.pdf && d.side === loc.side)) {
    const c = CHARACTERS[s.id];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sticker-spot';
    btn.setAttribute('aria-label', `${c.name}, subject ${c.subject}. Open sticker`);
    Object.assign(btn.style, { left: pct(s.x, PW), top: pct(s.y, PH), width: pct(s.w, PW), height: pct(s.h, PH) });
    btn.innerHTML = `<img src="/stickers/${s.file || s.id}.svg" alt="" draggable="false" />`;
    shield(btn);
    btn.addEventListener('click', () => openSticker(s, btn));
    el.appendChild(btn);
  }
}

/** Copy each saved drawing onto every in-book canvas showing that box. */
export function paintInk(id, wraps = document.querySelectorAll(`.drawbox[data-box="${id}"]`)) {
  const data = localStorage.getItem(storeKey(id));
  wraps.forEach((wrap) => {
    const cv = wrap.querySelector('canvas');
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    wrap.classList.toggle('has-ink', !!data);
    if (!data) return;
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, cv.width, cv.height);
    img.src = data;
  });
}

// ==========================================================================
// Drawing editor
// ==========================================================================
const COLORS = [
  { name: 'Ink', value: '#1d1c1a' },
  { name: 'Red', value: '#b5203b' },
  { name: 'Puff', value: '#4aadd6' },
  { name: 'Lub', value: '#fc6f9f' },
  { name: 'Ember', value: '#e0901a' },
  { name: 'Drip', value: '#6c9bff' },
  { name: 'Bop', value: '#8fb33a' },
  { name: 'Bloom', value: '#d651a2' },
];
const SIZES = ['Fine', 'Medium', 'Bold'];
// Drawing materials. Widths are in page points for Fine / Medium / Bold.
const MATERIALS = {
  pen: { name: 'Pen', widths: [2.2, 4.5, 10] },
  pencil: { name: 'Pencil', widths: [1.4, 2.8, 5.5] },
  marker: { name: 'Marker', widths: [5, 9, 16] },
};
const MARKER_ALPHA = 0.55; // a marker stroke is see-through; overlapping strokes darken
const SCALE = 3; // canvas pixels per page point

const ed = {
  box: null, canvas: null, ctx: null, layer: null, lctx: null, color: COLORS[0].value, sizeIndex: 1,
  material: 'pen', tool: 'pen', undo: [], drawing: false, last: null, lastMid: null, dirty: false, returnFocus: null,
};
const width = () => MATERIALS[ed.material].widths[ed.sizeIndex];

// Pencil grain: a fixed paper-tooth texture, tinted per color and laid down in canvas space,
// so strokes look grainy and build up where they are layered.
let grain = null;
const grainCache = new Map();
function grainMask() {
  if (grain) return grain;
  const small = document.createElement('canvas');
  small.width = small.height = 64;
  const sc = small.getContext('2d');
  const img = sc.createImageData(64, 64);
  for (let k = 0; k < img.data.length; k += 4) {
    const r = Math.random();
    img.data[k + 3] = r < 0.5 ? 235 : r < 0.75 ? 120 : r < 0.9 ? 40 : 0;
  }
  sc.putImageData(img, 0, 0);
  grain = document.createElement('canvas');
  grain.width = grain.height = 128; // scaled up 2x: tooth about 2 canvas pixels
  const g = grain.getContext('2d');
  g.imageSmoothingEnabled = true;
  g.drawImage(small, 0, 0, 128, 128);
  return grain;
}
function pencilPaint(ctx, color) {
  if (!grainCache.has(color)) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 128;
    const t = tile.getContext('2d');
    t.fillStyle = color;
    t.fillRect(0, 0, 128, 128);
    t.globalCompositeOperation = 'destination-in';
    t.drawImage(grainMask(), 0, 0);
    grainCache.set(color, tile);
  }
  return ctx.createPattern(grainCache.get(color), 'repeat');
}

export function initDrawing() {
  const editor = $('drawEditor');
  ed.canvas = $('drawCanvas');
  ed.ctx = ed.canvas.getContext('2d');

  // tool palette
  const swatches = $('drawColors');
  swatches.innerHTML = COLORS.map((c, k) => `
    <button type="button" class="swatch${k === 0 ? ' is-active' : ''}" data-color="${c.value}" style="--c:${c.value}" aria-label="${c.name}" aria-pressed="${k === 0}" title="${c.name}"></button>`).join('');
  swatches.addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    ed.color = b.dataset.color;
    if (ed.tool === 'eraser') setTool(ed.material);
    swatches.querySelectorAll('.swatch').forEach((s) => { s.classList.toggle('is-active', s === b); s.setAttribute('aria-pressed', String(s === b)); });
  });
  const sizes = $('drawSizes');
  sizes.innerHTML = SIZES.map((name, k) => `
    <button type="button" class="size${k === 1 ? ' is-active' : ''}" data-size="${k}" aria-label="${name}" aria-pressed="${k === 1}" title="${name}"><i></i></button>`).join('');
  sizes.addEventListener('click', (e) => {
    const b = e.target.closest('[data-size]');
    if (!b) return;
    ed.sizeIndex = Number(b.dataset.size);
    sizes.querySelectorAll('.size').forEach((s) => { s.classList.toggle('is-active', s === b); s.setAttribute('aria-pressed', String(s === b)); });
  });
  updateSizeDots();
  ed.layer = $('drawLayer');
  ed.lctx = ed.layer.getContext('2d');
  for (const m of Object.keys(MATERIALS)) {
    $('tool' + m[0].toUpperCase() + m.slice(1)).addEventListener('click', () => setTool(m));
  }
  $('toolEraser').addEventListener('click', () => setTool('eraser'));
  $('drawUndo').addEventListener('click', undo);
  $('drawClear').addEventListener('click', clearAll);
  $('drawDownload').addEventListener('click', downloadPage);
  $('drawDone').addEventListener('click', closeEditor);
  $('drawCancel').addEventListener('click', () => closeEditor({ save: false }));
  if (cloudEnabled) {
    $('drawWall').addEventListener('click', () => {
      if (ed.dirty) save();
      const id = boxId(ed.box);
      openWall({
        id,
        prompt: ed.box.prompt,
        hasDrawing: !!localStorage.getItem(storeKey(id)),
        upload: () => pendingUpload,
      });
    });
  }

  // strokes
  const c = ed.canvas;
  c.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    c.setPointerCapture(e.pointerId);
    pushUndo();
    ed.drawing = true;
    const p = point(e);
    ed.last = p; ed.lastMid = p;
    // a dot for a single tap
    stroke(p, p, p, e.pressure);
    e.preventDefault();
  });
  c.addEventListener('pointermove', (e) => {
    if (!ed.drawing) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) {
      const p = point(ev);
      const mid = { x: (ed.last.x + p.x) / 2, y: (ed.last.y + p.y) / 2 };
      stroke(ed.lastMid, ed.last, mid, ev.pressure);
      ed.last = p; ed.lastMid = mid;
    }
    e.preventDefault();
  });
  const end = () => {
    if (!ed.drawing) return;
    ed.drawing = false;
    if (ed.tool === 'marker') commitMarker();
  };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);

  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeEditor(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'e') setTool(ed.tool === 'eraser' ? ed.material : 'eraser');
    e.stopPropagation(); // keep book shortcuts (arrows, Z, F) out of the editor
  });
}

function point(e) {
  const r = ed.canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * ed.canvas.width, y: ((e.clientY - r.top) / r.height) * ed.canvas.height };
}

function stroke(from, ctrl, to, pressure) {
  const tool = ed.tool;
  // the marker draws onto a see-through layer that is laid down when the stroke ends
  const ctx = tool === 'marker' ? ed.lctx : ed.ctx;
  const hasPressure = pressure && pressure !== 0.5; // pens get pressure, mice don't
  const pr = hasPressure && tool !== 'marker' ? 0.55 + pressure * 0.9 : 1;
  ctx.save();
  if (tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineWidth = MATERIALS.pen.widths[ed.sizeIndex] * 3.2 * SCALE;
  } else {
    ctx.lineWidth = width() * SCALE * pr;
  }
  if (tool === 'pencil') {
    ctx.strokeStyle = pencilPaint(ctx, ed.color);
    ctx.globalAlpha = hasPressure ? Math.min(1, 0.45 + pressure * 0.6) : 0.85;
  } else {
    ctx.strokeStyle = ed.color;
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.quadraticCurveTo(ctrl.x, ctrl.y, to.x, to.y);
  if (from === to) ctx.lineTo(to.x + 0.01, to.y);
  ctx.stroke();
  ctx.restore();
  ed.dirty = true;
}

function commitMarker() {
  const ctx = ed.ctx;
  ctx.save();
  ctx.globalAlpha = MARKER_ALPHA;
  ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(ed.layer, 0, 0);
  ctx.restore();
  ed.lctx.clearRect(0, 0, ed.layer.width, ed.layer.height);
}

function setTool(t) {
  ed.tool = t;
  if (t !== 'eraser') ed.material = t;
  for (const m of Object.keys(MATERIALS)) {
    $('tool' + m[0].toUpperCase() + m.slice(1)).setAttribute('aria-pressed', String(t === m));
  }
  $('toolEraser').setAttribute('aria-pressed', String(t === 'eraser'));
  const editor = $('drawEditor');
  editor.classList.toggle('is-erasing', t === 'eraser');
  editor.dataset.material = ed.material;
  updateSizeDots();
}

function updateSizeDots() {
  const tool = ed.tool === 'eraser' ? 'pen' : ed.material;
  document.querySelectorAll('#drawSizes .size').forEach((b, k) => {
    b.style.setProperty('--d', `${Math.min(18, 3 + MATERIALS[tool].widths[k] * 1.1)}px`);
    b.setAttribute('aria-label', `${SIZES[k]} ${ed.tool === 'eraser' ? 'eraser' : MATERIALS[tool].name.toLowerCase()}`);
  });
}

function pushUndo() {
  ed.undo.push(ed.ctx.getImageData(0, 0, ed.canvas.width, ed.canvas.height));
  if (ed.undo.length > 15) ed.undo.shift();
  $('drawUndo').disabled = false;
}
function undo() {
  const snap = ed.undo.pop();
  if (!snap) return;
  ed.ctx.putImageData(snap, 0, 0);
  ed.dirty = true;
  $('drawUndo').disabled = ed.undo.length === 0;
}
function clearAll() {
  pushUndo();
  ed.ctx.clearRect(0, 0, ed.canvas.width, ed.canvas.height);
  ed.dirty = true;
}

function isBlank(cv) {
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  for (let k = 3; k < d.length; k += 16) if (d[k]) return false;
  return true;
}

function openEditor(b) {
  ed.box = b;
  ed.undo = [];
  ed.dirty = false;
  ed.returnFocus = document.activeElement;
  $('drawUndo').disabled = true;
  setTool(ed.material); // keeps the reader's last material

  const editor = $('drawEditor');
  const sheet = $('drawSheet');
  $('drawPrompt').textContent = b.prompt;
  const [lp, rp] = bookPages(b.pdf);
  $('drawPage').textContent = `Page ${b.side === 'L' ? lp : rp}`;

  // the printed box (with its dashed border and ruled lines) is the paper you draw on
  const i = pageIndexFor(b.pdf, b.side);
  Object.assign(sheet.style, {
    aspectRatio: `${b.w} / ${b.h}`,
    backgroundImage: `url(${pageSrc(i)})`,
    backgroundSize: `${(PW / b.w) * 100}% ${(PH / b.h) * 100}%`,
    backgroundPosition: `${(b.x / (PW - b.w)) * 100}% ${(b.y / (PH - b.h)) * 100}%`,
  });
  ed.canvas.width = Math.round(b.w * SCALE);
  ed.canvas.height = Math.round(b.h * SCALE);
  ed.layer.width = ed.canvas.width;
  ed.layer.height = ed.canvas.height;
  ed.ctx.clearRect(0, 0, ed.canvas.width, ed.canvas.height);
  const data = localStorage.getItem(storeKey(boxId(b)));
  if (data) {
    const img = new Image();
    img.onload = () => ed.ctx.drawImage(img, 0, 0, ed.canvas.width, ed.canvas.height);
    img.src = data;
  }

  editor.hidden = false;
  document.getElementById('app').classList.add('drawing-open');
  if (!reducedMotion()) editor.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
  $('drawDone').focus({ preventScroll: true });
}

let pendingUpload = Promise.resolve();

function save() {
  const id = boxId(ed.box);
  let data = null;
  if (isBlank(ed.canvas)) localStorage.removeItem(storeKey(id));
  else {
    data = ed.canvas.toDataURL('image/png');
    try { localStorage.setItem(storeKey(id), data); }
    catch { alert('This drawing is too large to keep in the browser. Try clearing another box.'); }
  }
  ed.dirty = false;
  paintInk(id);
  // Also keep a copy in the reader's private cloud folder (no-op without a backend).
  pendingUpload = pendingUpload.then(() => saveDrawing(id, data));
  if (data) track('drawing_saved', { detail: id.toLowerCase() });
}

function closeEditor({ save: doSave = true } = {}) {
  if (!ed.box) return;
  if (doSave && ed.dirty) save();
  $('drawEditor').hidden = true;
  document.getElementById('app').classList.remove('drawing-open');
  ed.box = null;
  ed.returnFocus?.focus?.({ preventScroll: true });
}

/** Save the whole printed page with every drawing on it as a PNG. */
async function downloadPage() {
  if (ed.dirty) save();
  const b = ed.box;
  const i = pageIndexFor(b.pdf, b.side);
  const k = 2.5;
  const out = document.createElement('canvas');
  out.width = PW * k; out.height = PH * k;
  const ctx = out.getContext('2d');
  const load = (url) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
  ctx.drawImage(await load(pageSrc(i)), 0, 0, out.width, out.height);
  for (const box of DRAW_BOXES.filter((d) => d.pdf === b.pdf && d.side === b.side)) {
    const data = localStorage.getItem(storeKey(boxId(box)));
    if (data) ctx.drawImage(await load(data), box.x * k, box.y * k, box.w * k, box.h * k);
  }
  const [lp, rp] = bookPages(b.pdf);
  const a = document.createElement('a');
  a.download = `held-together-page-${b.side === 'L' ? lp : rp}.png`;
  a.href = out.toDataURL('image/png');
  a.click();
}

/** Copies of the drawings for the zoom view. */
export function inkOverlayFor(i) {
  const loc = locate(i);
  if (!loc) return '';
  return DRAW_BOXES.filter((d) => d.pdf === loc.pdf && d.side === loc.side).map((b) => {
    const data = localStorage.getItem(storeKey(boxId(b)));
    if (!data) return '';
    return `<img class="zoom-ink" src="${data}" alt="" style="left:${pct(b.x, PW)};top:${pct(b.y, PH)};width:${pct(b.w, PW)};height:${pct(b.h, PH)}" />`;
  }).join('');
}

export const editorOpen = () => !!ed.box;

// ==========================================================================
// Stickers
// ==========================================================================
let stickerFrom = null;

export function initStickers() {
  const layer = $('stickerLayer');
  const tilt = $('stickerTilt');
  layer.addEventListener('click', (e) => { if (!e.target.closest('.sticker-tilt')) closeSticker(); });
  $('stickerClose').addEventListener('click', closeSticker);
  layer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeSticker(); }
    else e.stopPropagation();
  });
  // tilt + light follow the pointer
  layer.addEventListener('pointermove', (e) => {
    if (reducedMotion() || layer.hidden) return;
    const r = tilt.getBoundingClientRect();
    const px = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    const py = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    tilt.style.setProperty('--rx', `${(-py * 16).toFixed(2)}deg`);
    tilt.style.setProperty('--ry', `${(px * 18).toFixed(2)}deg`);
    tilt.style.setProperty('--mx', `${((px + 1) * 50).toFixed(1)}%`);
    tilt.style.setProperty('--my', `${((py + 1) * 50).toFixed(1)}%`);
  });
  layer.addEventListener('pointerleave', () => {
    tilt.style.setProperty('--rx', '0deg'); tilt.style.setProperty('--ry', '0deg');
    tilt.style.setProperty('--mx', '30%'); tilt.style.setProperty('--my', '20%');
  });
  // a tap on the sticker gives it a little flick
  tilt.addEventListener('click', () => {
    if (reducedMotion()) return;
    $('stickerArt').animate([
      { transform: 'scale(1) rotate(0)' }, { transform: 'scale(1.06) rotate(-4deg)' },
      { transform: 'scale(0.98) rotate(2deg)' }, { transform: 'scale(1) rotate(0)' },
    ], { duration: 520, easing: 'cubic-bezier(.3,1.4,.5,1)' });
  });
}

function openSticker(s, spot) {
  const c = CHARACTERS[s.id];
  const layer = $('stickerLayer');
  const art = $('stickerArt');
  const img = $('stickerImg');
  const file = `/stickers/${s.file || s.id}.svg`;
  img.src = file;
  img.alt = `${c.name} sticker`;
  $('stickerTilt').style.setProperty('--mask', `url(${file})`);
  layer.style.setProperty('--accent', c.color);
  $('stickerName').textContent = c.name;
  $('stickerSubject').textContent = `[SUBJECT ${c.subject} · ${c.name.toUpperCase()}]`;
  $('stickerNote').textContent = s.note || '';
  $('stickerNote').hidden = !s.note;
  stickerFrom = spot;
  track('sticker_open', { detail: String(s.id).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) || undefined });

  layer.hidden = false;
  document.getElementById('app').classList.add('sticker-open');
  $('stickerClose').focus({ preventScroll: true });

  if (reducedMotion()) return;
  // Peel off the page: start exactly where the printed character sits, lift, then land in the middle.
  const from = spot.getBoundingClientRect();
  const to = art.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sc = from.width / to.width;
  art.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${sc}) rotateX(0deg) rotate(0deg)`, filter: 'drop-shadow(0 0 0 rgba(0,0,0,0))', offset: 0 },
    { transform: `translate(${dx * 0.85}px, ${dy * 0.85 - 30}px) scale(${sc * 1.15}) rotateX(38deg) rotate(-10deg)`, offset: 0.22 },
    { transform: 'translate(0, -14px) scale(1.07) rotateX(6deg) rotate(5deg)', offset: 0.72 },
    { transform: 'translate(0, 0) scale(1) rotateX(0deg) rotate(-2deg)', offset: 1 },
  ], { duration: 720, easing: 'cubic-bezier(.2,.75,.25,1)' });
  $('stickerCaption').animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 420, fill: 'backwards', easing: 'ease-out' });
  layer.animate([{ backgroundColor: 'rgba(235,234,229,0)' }, { backgroundColor: 'rgba(235,234,229,0.86)' }], { duration: 300, fill: 'none' });
}

function closeSticker() {
  const layer = $('stickerLayer');
  if (layer.hidden) return;
  const done = () => {
    layer.hidden = true;
    document.getElementById('app').classList.remove('sticker-open');
    stickerFrom?.focus({ preventScroll: true });
  };
  if (reducedMotion() || !stickerFrom) return done();
  const art = $('stickerArt');
  const from = stickerFrom.getBoundingClientRect();
  const to = art.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sc = from.width / to.width;
  art.animate([
    { transform: 'translate(0,0) scale(1) rotate(-2deg)' },
    { transform: `translate(${dx}px, ${dy}px) scale(${sc}) rotate(0deg)` },
  ], { duration: 360, easing: 'cubic-bezier(.5,0,.75,0)' }).onfinish = done;
  layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 360, easing: 'ease-in' });
}

export const stickerOpen = () => !$('stickerLayer').hidden;

// ==========================================================================
// Placed stickers: readers drag characters from the tray onto any page.
// Saved per flip-index page on this device, in page fractions so they scale.
// ==========================================================================
const PLACED_KEY = 'ht-stickers-v1';
const TRAY = Object.keys(CHARACTERS);
const PLACED_W = 0.24; // sticker width as a share of the page width

function loadPlaced() {
  try { return JSON.parse(localStorage.getItem(PLACED_KEY)) || {}; } catch { return {}; }
}
function savePlaced(all) {
  try { localStorage.setItem(PLACED_KEY, JSON.stringify(all)); } catch { /* storage full or blocked */ }
}
const placedOn = (i) => loadPlaced()[i] || [];
const newId = () => Math.random().toString(36).slice(2, 9);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function placedStyle(p) {
  return `left:${(p.x * 100).toFixed(3)}%;top:${(p.y * 100).toFixed(3)}%;width:${(p.w * 100).toFixed(3)}%;--r:${p.r}deg`;
}

/** Draw the reader's stickers onto one page element of the book. */
function renderPlaced(el, i) {
  el.querySelectorAll('.placed').forEach((n) => n.remove());
  for (const p of placedOn(i)) {
    const c = CHARACTERS[p.k];
    if (!c) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'placed';
    b.dataset.id = p.id;
    b.setAttribute('style', placedStyle(p));
    b.setAttribute('aria-label', `${c.name} sticker you placed. Arrow keys move it, Delete peels it off.`);
    b.innerHTML = `<img src="/stickers/${p.k}.svg" alt="" draggable="false" />`;
    shield(b);
    b.addEventListener('pointerdown', (e) => startDrag(e, { key: p.k, from: { page: i, id: p.id }, source: b }));
    b.addEventListener('keydown', (e) => nudgePlaced(e, i, p.id));
    el.appendChild(b);
  }
}
function refreshPage(i) {
  document.querySelectorAll(`#book .page[data-index="${i}"]`).forEach((el) => renderPlaced(el, i));
}

/** Stickers for the zoom view. */
export function placedOverlayFor(i) {
  return placedOn(i).filter((p) => CHARACTERS[p.k]).map((p) =>
    `<img class="placed zoom-placed" src="/stickers/${p.k}.svg" alt="${CHARACTERS[p.k].name} sticker" style="${placedStyle(p)}" />`).join('');
}

function updatePlaced(i, id, fn) {
  const all = loadPlaced();
  const list = all[i] || [];
  const at = list.findIndex((p) => p.id === id);
  if (at < 0) return null;
  const out = fn(list[at]);
  if (out) list[at] = out; else list.splice(at, 1);
  if (list.length) all[i] = list; else delete all[i];
  savePlaced(all);
  refreshPage(i);
  return out;
}
function addPlaced(i, p) {
  const all = loadPlaced();
  (all[i] ||= []).push(p);
  savePlaced(all);
  refreshPage(i);
}

function nudgePlaced(e, i, id) {
  const step = e.shiftKey ? 0.05 : 0.01;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault(); e.stopPropagation();
    updatePlaced(i, id, () => null);
    announce('Sticker peeled off.');
    return;
  }
  const m = moves[e.key];
  if (!m) return;
  e.preventDefault(); e.stopPropagation();
  updatePlaced(i, id, (p) => ({ ...p, x: clamp(p.x + m[0], -0.1, 1.1 - p.w), y: clamp(p.y + m[1], -0.1, 1) }));
  document.querySelector(`#book .page[data-index="${i}"] .placed[data-id="${id}"]`)?.focus({ preventScroll: true });
}

function announce(msg) {
  const live = $('live');
  if (live) live.textContent = msg;
}

/** The book page under a screen point, if any (ignores the dragged ghost). */
function pageAt(x, y) {
  if (document.getElementById('app').classList.contains('book-flipped')) return null;
  for (const n of document.elementsFromPoint(x, y)) {
    const pg = n.closest?.('#book .page');
    if (pg) return pg;
  }
  return null;
}

let drag = null;
let allowPlace = () => true;

function startDrag(e, { key, from = null, source }) {
  if (e.button > 0 || drag) return;
  if (!allowPlace()) return;
  e.preventDefault();
  const r = source.getBoundingClientRect();
  drag = {
    key, from, source, pointer: e.pointerId, moved: false,
    sx: e.clientX, sy: e.clientY,
    // where on the sticker it was grabbed, as fractions of its size
    gx: r.width ? (e.clientX - r.left) / r.width : 0.5,
    gy: r.height ? (e.clientY - r.top) / r.height : 0.5,
    ghost: null, w: r.width,
  };
  try { source.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
  source.addEventListener('pointermove', moveDrag);
  source.addEventListener('pointerup', endDrag);
  source.addEventListener('pointercancel', cancelDrag);
}

function ghostWidth(pg) {
  return pg ? pg.getBoundingClientRect().width * PLACED_W : drag.w;
}

function moveDrag(e) {
  if (!drag || e.pointerId !== drag.pointer) return;
  if (!drag.moved) {
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return;
    drag.moved = true;
    const g = document.createElement('img');
    g.className = 'sticker-ghost';
    g.src = `/stickers/${drag.key}.svg`;
    g.alt = '';
    document.body.appendChild(g);
    drag.ghost = g;
    if (drag.from) drag.source.classList.add('is-lifted');
    document.getElementById('app').classList.add('sticker-dragging');
  }
  const pg = pageAt(e.clientX, e.clientY);
  // a sticker taken off a page keeps its size; a fresh one grows to page size over a page
  const w = drag.from ? drag.w : ghostWidth(pg);
  const g = drag.ghost;
  g.style.width = `${w}px`;
  const h = g.naturalWidth ? (w * g.naturalHeight) / g.naturalWidth : w;
  g.style.transform = `translate(${e.clientX - drag.gx * w}px, ${e.clientY - drag.gy * h}px) rotate(-4deg)`;
  g.classList.toggle('is-off', !pg);
}

function stopListening() {
  const s = drag.source;
  s.removeEventListener('pointermove', moveDrag);
  s.removeEventListener('pointerup', endDrag);
  s.removeEventListener('pointercancel', cancelDrag);
  try { s.releasePointerCapture(drag.pointer); } catch { /* released */ }
  drag.ghost?.remove();
  s.classList.remove('is-lifted');
  document.getElementById('app').classList.remove('sticker-dragging');
}
function cancelDrag() {
  if (!drag) return;
  stopListening();
  drag = null;
}

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointer) return;
  const d = drag;
  stopListening();
  drag = null;
  if (!d.moved) {
    // a tap on a tray sticker drops it in the middle of the visible page
    if (!d.from) placeCentered(d.key);
    return;
  }
  const pg = pageAt(e.clientX, e.clientY);
  if (!pg) {
    if (d.from) {
      updatePlaced(d.from.page, d.from.id, () => null);
      announce(`${CHARACTERS[d.key].name} peeled off the page.`);
    }
    return;
  }
  const i = Number(pg.dataset.index);
  const r = pg.getBoundingClientRect();
  const w = d.from ? d.w / r.width : PLACED_W;
  const wpx = w * r.width;
  const ratio = d.ghost?.naturalWidth ? d.ghost.naturalHeight / d.ghost.naturalWidth : 0.8;
  const x = (e.clientX - d.gx * wpx - r.left) / r.width;
  const y = (e.clientY - d.gy * wpx * ratio - r.top) / r.height;
  if (d.from) {
    const old = placedOn(d.from.page).find((p) => p.id === d.from.id);
    updatePlaced(d.from.page, d.from.id, () => null);
    addPlaced(i, { ...(old || { k: d.key, r: 0 }), id: d.from.id, x, y, w });
  } else {
    addPlaced(i, { id: newId(), k: d.key, x, y, w, r: Math.round(Math.random() * 14 - 7) });
    announce(`${CHARACTERS[d.key].name} stuck on the page.`);
  }
}

function placeCentered(key) {
  const pages = [...document.querySelectorAll('#book .page')].filter((pg) => {
    const r = pg.getBoundingClientRect();
    return r.width > 20 && r.right > 0 && r.left < innerWidth && getComputedStyle(pg).display !== 'none';
  });
  const pg = pageAt(innerWidth / 2 + 40, innerHeight / 2 - 40) || pages[pages.length - 1];
  if (!pg) return;
  const i = Number(pg.dataset.index);
  const n = placedOn(i).length;
  addPlaced(i, {
    id: newId(), k: key, w: PLACED_W, r: Math.round(Math.random() * 14 - 7),
    x: clamp(0.38 + ((n * 0.07) % 0.3) - 0.1, 0, 1 - PLACED_W), y: clamp(0.36 + ((n * 0.09) % 0.3) - 0.1, 0, 0.8),
  });
  announce(`${CHARACTERS[key].name} stuck on the page.`);
}

/** Wire the tray. `canPlace` says whether the book is open and readable. */
export function initStickerTray({ canPlace }) {
  allowPlace = canPlace;
  const tray = $('tray');
  const btn = $('stickersBtn');
  const items = $('trayItems');
  items.innerHTML = TRAY.map((k) => `
    <button class="tray-item" type="button" data-key="${k}" style="--accent:${CHARACTERS[k].color}" aria-label="Stick ${CHARACTERS[k].name} on the page">
      <img src="/stickers/${k}.svg" alt="" draggable="false" />
      <span>${CHARACTERS[k].name}</span>
    </button>`).join('');
  items.querySelectorAll('.tray-item').forEach((b) => {
    shield(b);
    b.addEventListener('pointerdown', (e) => startDrag(e, { key: b.dataset.key, source: b.querySelector('img') }));
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); placeCentered(b.dataset.key); }
    });
  });
  const setOpen = (on) => {
    tray.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    document.getElementById('app').classList.toggle('tray-open', on);
  };
  btn.addEventListener('click', () => setOpen(tray.hidden));
  tray.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.focus(); }
  });
  return { toggle: () => setOpen(tray.hidden), close: () => setOpen(false), isOpen: () => !tray.hidden };
}
