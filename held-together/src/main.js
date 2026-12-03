import { PageFlip } from 'page-flip/dist/js/page-flip.module.js';
import {
  PAGE_COUNT, TOTAL_BOOK_PAGES, SPREADS, SECTIONS,
  pdfToIndex, indexToPdf, bookPages, sectionOf,
} from './data.js';
import {
  decoratePage, initDrawing, initStickers, setReducedMotionGetter, inkOverlayFor, editorOpen, stickerOpen,
} from './interactive.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const stage = $('stage');
let bookEl = $('book');
const bookFade = $('bookFade');
const flap = $('flap');
const counter = $('counter');
const live = $('live');

const LAST = PAGE_COUNT - 1;
const FLIP_MS = 700; // PRD: 0.6–0.8 s per turn
const OPEN_MS = 1150; // PRD R2: under 1.5 s
const src = (i) => `/pages/page-${String(i).padStart(2, '0')}.jpg`;

// --------------------------------------------------------------------------
// Preferences
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reduced = localStorage.getItem('ht-reduced') !== null
  ? localStorage.getItem('ht-reduced') === '1'
  : motionQuery.matches;
let soundOn = localStorage.getItem('ht-sound') === '1';

// --------------------------------------------------------------------------
// Layout: everything is measured in folder-SVG units (1803 × 1294).
const STAGE_W = 1803;
const STAGE_H = 1294;
// The whole open folder always fits the window (no single-page mode), and the
// closed folder scales up to fill narrow screens.
const isMobile = false;

function layout() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const narrow = vw < 720;
  const side = narrow ? 10 : vw < 1000 ? 64 : 104;
  const bottom = narrow ? 120 : 76;
  const u = Math.max(0.05, Math.min((vw - side * 2) / STAGE_W, (vh - bottom) / STAGE_H));
  // closed folder (921 units wide) is allowed to grow until it fills the window
  const uClosed = Math.min((vw - Math.max(side, 24) * 2) / 921, (vh - bottom) / STAGE_H);
  const closedScale = Math.max(1, uClosed / u);
  const root = document.documentElement.style;
  root.setProperty('--u', `${u}px`);
  root.setProperty('--closed-scale', closedScale.toFixed(4));
  app.classList.toggle('is-narrow', narrow);
}
window.addEventListener('resize', layout);
layout();

// --------------------------------------------------------------------------
// Pages
function stitchSvg(side, cover) {
  // Japanese four-hole stab binding. Page space is 576 × 756 (the trim size in pt).
  const x = side === 'right' ? 24 : 552; // hole line, ~⅓" from the spine
  const spine = side === 'right' ? 0 : 576;
  const ys = [92, 282, 474, 664];
  const holes = ys.map((y) => `<circle class="hole" cx="${x}" cy="${y}" r="3.6"/>`).join('');
  if (!cover) return `<svg class="stitch stitch--inner" viewBox="0 0 576 756" preserveAspectRatio="none" aria-hidden="true">${holes}</svg>`;
  const wraps = ys.map((y) => `<path d="M${x} ${y} H${spine}"/>`).join('');
  const thread = `
    <g class="thread">
      <path d="M${x} 0 V756"/>
      ${wraps}
      <path d="M${x} ${ys[0]} V0" />
      <path d="M${x} ${ys[3]} V756" />
    </g>`;
  return `<svg class="stitch stitch--cover" viewBox="0 0 576 756" preserveAspectRatio="none" aria-hidden="true">
    ${holes}${thread}${holes.replaceAll('class="hole"', 'class="hole hole--top"')}
  </svg>`;
}

function pageAlt(i) {
  const pdf = indexToPdf(i);
  const s = SPREADS[pdf];
  if (pdf === 1 || pdf === 29) return s.alt;
  return `${s.alt} (${i % 2 === 1 ? 'left' : 'right'} page)`;
}

function buildPages() {
  bookEl.innerHTML = '';
  const pages = [];
  for (let i = 0; i < PAGE_COUNT; i++) {
    const side = i === 0 ? 'right' : i % 2 === 1 ? 'left' : 'right';
    const cover = i === 0 || i === LAST;
    const hard = i <= 1 || i >= LAST - 1;
    const el = document.createElement('div');
    el.className = `page page--${side}${cover ? ' page--cover' : ''}`;
    if (hard) el.dataset.density = 'hard';
    el.dataset.index = i;
    el.innerHTML = `
      <img data-src="${src(i)}" alt="${pageAlt(i).replaceAll('"', '&quot;')}" draggable="false" decoding="async" />
      <span class="gutter" aria-hidden="true"></span>
      ${stitchSvg(side, cover)}`;
    decoratePage(el, i);
    bookEl.appendChild(el);
    pages.push(el);
  }
  return pages;
}

let pageEls = [];
const loaded = new Set();
function ensureLoaded(center) {
  // current spread plus the next two spreads (R15), and one behind
  for (let j = center - 3; j <= center + 6; j++) {
    if (j < 0 || j > LAST || loaded.has(j)) continue;
    const img = pageEls[j]?.querySelector('img');
    if (img) { img.src = img.dataset.src; loaded.add(j); }
  }
  // always have the back cover ready so End jumps feel instant
  if (!loaded.has(LAST) && pageEls[LAST]) {
    const img = pageEls[LAST].querySelector('img');
    img.src = img.dataset.src; loaded.add(LAST);
  }
}

// --------------------------------------------------------------------------
// Flip book
let flip = null;
let current = 0;

function initFlip(startPage = 0) {
  if (flip) { flip.destroy(); flip = null; }
  loaded.clear();
  // destroy() removes the block; recreate the mount
  const mount = document.createElement('div');
  mount.className = 'book';
  mount.id = 'book';
  bookFade.innerHTML = '';
  bookFade.appendChild(mount);
  bookEl = mount;

  pageEls = buildPages();
  ensureLoaded(startPage);

  flip = new PageFlip(bookEl, {
    width: 576,
    height: 756,
    size: 'stretch',
    minWidth: isMobile ? 160 : 40,
    maxWidth: 4000,
    minHeight: 40,
    maxHeight: 6000,
    showCover: true,
    usePortrait: isMobile,
    drawShadow: true,
    maxShadowOpacity: 0.45,
    flippingTime: reduced ? 260 : FLIP_MS,
    mobileScrollSupport: false,
    swipeDistance: 24,
    showPageCorners: true,
    startPage,
    autoSize: true,
  });
  flip.loadFromHTML(pageEls);

  flip.on('flip', (e) => onPage(e.data));
  flip.on('changeState', (e) => {
    if (e.data === 'flipping') playTurn();
    app.classList.toggle('is-flipping', e.data !== 'read');
  });
  onPage(flip.getCurrentPageIndex(), true);
}

function spreadLabel(i) {
  const pdf = indexToPdf(i);
  if (pdf === 1) return 'Cover';
  if (pdf === 29) return 'Back cover';
  const [a, b] = bookPages(pdf);
  if (isMobile) return `${i % 2 === 1 ? a : b} of ${TOTAL_BOOK_PAGES}`;
  if (pdf === 2) return `Title page · ${a}–${b} of ${TOTAL_BOOK_PAGES}`;
  return `${a}–${b} of ${TOTAL_BOOK_PAGES}`;
}

function hashFor(i) {
  const pdf = indexToPdf(i);
  if (pdf === 1) return '#/cover';
  if (pdf === 29) return '#/back';
  const [a, b] = bookPages(pdf);
  return `#/${a}-${b}`;
}

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '').toLowerCase();
  if (!h) return null;
  if (h === 'cover') return 0;
  if (h === 'back') return LAST;
  const m = h.match(/^(?:p|pages?-?)?(\d+)/);
  if (!m) return null;
  const n = Number(m[1]);
  if (n <= 1) return 0;
  if (n >= 56) return LAST;
  const pdf = Math.floor(n / 2) + 1;
  return pdfToIndex(pdf) + (isMobile && n % 2 === 1 ? 1 : 0);
}

function onPage(i, silent = false) {
  current = i;
  ensureLoaded(i);
  const pdf = indexToPdf(i);
  counter.textContent = spreadLabel(i);
  app.classList.toggle('at-start', i === 0);
  app.classList.toggle('at-end', i >= LAST);
  $('endcard').hidden = !(i >= LAST && state === 'open');
  if (state === 'open') history.replaceState(null, '', hashFor(i));
  markActiveSection(pdf);
  if (!silent) live.textContent = `${spreadLabel(i)}. ${SPREADS[pdf].alt}`;
}

// --------------------------------------------------------------------------
// Folder open / close
let state = 'closed'; // closed | opening | open | closing

function setState(s) {
  state = s;
  app.classList.remove('is-closed', 'is-opening', 'is-open', 'is-closing');
  app.classList.add(`is-${s}`);
  flap.tabIndex = s === 'closed' ? 0 : -1;
  flap.setAttribute('aria-hidden', s === 'closed' ? 'false' : 'true');
  bookFade.toggleAttribute('inert', s !== 'open');
}

function openFolder({ instant = false } = {}) {
  if (state !== 'closed') return Promise.resolve();
  $('after').hidden = true;
  playTurn(0.6);
  if (instant || reduced) {
    app.classList.add('no-anim');
    setState('open');
    requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove('no-anim')));
    onPage(current, true);
    live.textContent = 'Folder open. ' + spreadLabel(current);
    return Promise.resolve();
  }
  setState('opening');
  return new Promise((res) => setTimeout(() => {
    setState('open');
    onPage(current, true);
    $('nextBtn').focus({ preventScroll: true });
    live.textContent = 'Folder open. The book cover is showing. Use the arrow keys to turn pages.';
    res();
  }, OPEN_MS));
}

async function closeFolder() {
  if (state !== 'open') return;
  closeContents();
  $('endcard').hidden = true;
  if (current !== 0) await fadeTo(0);
  history.replaceState(null, '', location.pathname);
  if (reduced) {
    app.classList.add('no-anim');
    setState('closed');
    requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove('no-anim')));
  } else {
    setState('closing');
    await wait(OPEN_MS);
    setState('closed');
  }
  $('after').hidden = false;
  flap.focus({ preventScroll: true });
  live.textContent = 'Folder closed.';
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function fadeTo(index) {
  bookFade.classList.add('is-faded');
  await wait(180);
  ensureLoaded(index);
  flip.turnToPage(index);
  onPage(flip.getCurrentPageIndex());
  await wait(30);
  bookFade.classList.remove('is-faded');
  await wait(180);
}

// --------------------------------------------------------------------------
// Navigation
function next() {
  if (state === 'closed') return openFolder();
  if (state !== 'open') return;
  if (current >= LAST) return closeFolder();
  if (reduced && !isMobile) return fadeTo(Math.min(LAST, current === 0 ? 1 : current + 2));
  flip.flipNext('bottom');
}

function prev() {
  if (state !== 'open' || current <= 0) return;
  if (reduced && !isMobile) return fadeTo(Math.max(0, current === LAST || current <= 1 ? current - 1 : current - 2));
  flip.flipPrev('bottom');
}

function goTo(index) {
  if (state !== 'open') return;
  if (index === current || (!isMobile && index === current + 1 && current % 2 === 1)) return;
  if (reduced && !isMobile) return fadeTo(index);
  flip.flip(index, 'bottom');
}

flap.addEventListener('click', () => openFolder());
$('nextBtn').addEventListener('click', next);
$('prevBtn').addEventListener('click', prev);
$('closeFolderBtn').addEventListener('click', closeFolder);
$('restartBtn').addEventListener('click', () => { $('endcard').hidden = true; goTo(0); });
$('readAgainBtn').addEventListener('click', () => openFolder());

// --------------------------------------------------------------------------
// Contents (R7)
const contents = $('contents');
const contentsBtn = $('contentsBtn');
function renderContents() {
  const list = $('contentsList');
  list.innerHTML = SECTIONS.map((s) => `
    <li class="sec" data-sec="${s.name}">
      <span class="sec-name">${s.name}</span>
      <ul>${s.items.map((it) => {
        const label = it.pdf === 1 ? 'cover' : it.pdf === 29 ? 'back' : bookPages(it.pdf).join('–');
        return `<li><button type="button" data-pdf="${it.pdf}"><span>${it.label}</span><span class="pg">${label}</span></button></li>`;
      }).join('')}</ul>
    </li>`).join('');
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-pdf]');
    if (!b) return;
    const target = pdfToIndex(Number(b.dataset.pdf));
    closeContents();
    if (state === 'closed') await openFolder({ instant: true });
    goTo(target);
  });
}
function markActiveSection(pdf) {
  const sec = sectionOf(pdf).name;
  document.querySelectorAll('.contents .sec').forEach((el) => el.classList.toggle('is-active', el.dataset.sec === sec));
  document.querySelectorAll('.contents button[data-pdf]').forEach((b) => {
    const p = Number(b.dataset.pdf);
    b.classList.toggle('is-current', p === pdf || (p < pdf && !nextItemStartsBy(p, pdf)));
  });
}
function nextItemStartsBy(p, pdf) {
  const all = SECTIONS.flatMap((s) => s.items.map((i) => i.pdf)).sort((a, b) => a - b);
  const nxt = all.find((x) => x > p);
  return nxt !== undefined && nxt <= pdf;
}
function openContents() {
  contents.hidden = false;
  contentsBtn.setAttribute('aria-expanded', 'true');
  app.classList.add('menu-open');
  (contents.querySelector('button.is-current') || contents.querySelector('button[data-pdf]')).focus();
}
function closeContents() {
  if (contents.hidden) return;
  contents.hidden = true;
  contentsBtn.setAttribute('aria-expanded', 'false');
  app.classList.remove('menu-open');
}
contentsBtn.addEventListener('click', () => (contents.hidden ? openContents() : (closeContents(), contentsBtn.focus())));
$('contentsClose').addEventListener('click', () => { closeContents(); contentsBtn.focus(); });
document.addEventListener('pointerdown', (e) => {
  if (!contents.hidden && !contents.contains(e.target) && e.target !== contentsBtn) closeContents();
});
$('copyLinkBtn').addEventListener('click', async (e) => {
  const url = location.origin + location.pathname + hashFor(current);
  try { await navigator.clipboard.writeText(url); e.target.textContent = 'Link copied'; }
  catch { e.target.textContent = url; }
  setTimeout(() => (e.target.textContent = 'Copy link to this spread'), 1800);
});

// --------------------------------------------------------------------------
// Zoom (R9)
const zoom = $('zoom');
function visibleIndices() {
  if (isMobile) return [current];
  if (current === 0 || current === LAST) return [current];
  const left = current % 2 === 1 ? current : current - 1;
  return [left, left + 1];
}
function openZoom() {
  if (state !== 'open') return;
  closeContents();
  const ids = visibleIndices();
  const spread = $('zoomSpread');
  spread.classList.remove('is-magnified');
  spread.classList.toggle('is-single', ids.length === 1);
  spread.innerHTML = ids.map((i) => `<div class="zoom-page"><img src="${src(i)}" alt="${pageAlt(i).replaceAll('"', '&quot;')}" />${inkOverlayFor(i)}</div>`).join('');
  $('zoomTitle').textContent = `${SPREADS[indexToPdf(current)].title} · ${spreadLabel(current)}`;
  zoom.hidden = false;
  app.classList.add('zoom-open');
  $('zoomClose').focus();
}
function closeZoom() {
  zoom.hidden = true;
  app.classList.remove('zoom-open');
  $('zoomBtn').focus({ preventScroll: true });
}
$('zoomBtn').addEventListener('click', openZoom);
$('zoomClose').addEventListener('click', closeZoom);
$('zoomSpread').addEventListener('click', (e) => {
  const spread = e.currentTarget;
  const scroller = $('zoomScroll');
  const r = spread.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width;
  const fy = (e.clientY - r.top) / r.height;
  spread.classList.toggle('is-magnified');
  if (spread.classList.contains('is-magnified')) {
    requestAnimationFrame(() => {
      const r2 = spread.getBoundingClientRect();
      scroller.scrollLeft = fx * r2.width - scroller.clientWidth / 2;
      scroller.scrollTop = fy * r2.height - scroller.clientHeight / 2;
    });
  }
});

// --------------------------------------------------------------------------
// Presenting (R10), sound (R13), motion (R14)
const fsBtn = $('fsBtn');
function toggleFullscreen() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.();
}
fsBtn.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => app.classList.toggle('is-fullscreen', !!document.fullscreenElement));

let audio = null;
function playTurn(gain = 1) {
  if (!soundOn) return;
  audio ??= new (window.AudioContext || window.webkitAudioContext)();
  const ctx = audio;
  const dur = 0.42;
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) {
    const t = i / d.length;
    const env = Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 2 * (1 - t);
    d[i] = (Math.random() * 2 - 1) * env * (0.6 + 0.4 * Math.random());
  }
  const n = ctx.createBufferSource();
  n.buffer = buf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 0.7;
  bp.frequency.setValueAtTime(2600, ctx.currentTime);
  bp.frequency.exponentialRampToValueAtTime(900, ctx.currentTime + dur);
  const g = ctx.createGain();
  g.gain.value = 0.22 * gain;
  n.connect(bp).connect(g).connect(ctx.destination);
  n.start();
}
const soundBtn = $('soundBtn');
function syncSound() {
  soundBtn.setAttribute('aria-pressed', String(soundOn));
  soundBtn.classList.toggle('is-on', soundOn);
  soundBtn.title = soundOn ? 'Sound on' : 'Sound off';
}
soundBtn.addEventListener('click', () => {
  soundOn = !soundOn;
  localStorage.setItem('ht-sound', soundOn ? '1' : '0');
  syncSound();
  playTurn(0.7);
});

const motionBtn = $('motionBtn');
function syncMotion() {
  motionBtn.setAttribute('aria-pressed', String(reduced));
  motionBtn.classList.toggle('is-on', reduced);
  motionBtn.title = reduced ? 'Reduced motion: on (pages fade)' : 'Reduced motion: off';
  app.classList.toggle('reduced', reduced);
  if (flip) flip.getSettings().flippingTime = reduced ? 260 : FLIP_MS;
}
motionBtn.addEventListener('click', () => {
  reduced = !reduced;
  localStorage.setItem('ht-reduced', reduced ? '1' : '0');
  syncMotion();
});

// --------------------------------------------------------------------------
// Keyboard (R14)
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (editorOpen() || stickerOpen()) return;
  if (!zoom.hidden) {
    if (e.key === 'Escape' || e.key.toLowerCase() === 'z') { e.preventDefault(); closeZoom(); }
    return;
  }
  const inMenu = !contents.hidden && contents.contains(document.activeElement);
  switch (e.key) {
    case 'ArrowRight':
    case 'PageDown':
      e.preventDefault(); closeContents(); next(); break;
    case 'ArrowLeft':
    case 'PageUp':
      e.preventDefault(); closeContents(); prev(); break;
    case ' ':
      if (document.activeElement?.tagName === 'BUTTON' || document.activeElement?.tagName === 'A') return;
      e.preventDefault(); e.shiftKey ? prev() : next(); break;
    case 'Home':
      if (inMenu) return; e.preventDefault(); goTo(0); break;
    case 'End':
      if (inMenu) return; e.preventDefault(); goTo(LAST); break;
    case 'Escape':
      if (!contents.hidden) { closeContents(); contentsBtn.focus(); }
      break;
    case 'ArrowDown':
    case 'ArrowUp':
      if (inMenu) {
        e.preventDefault();
        const btns = [...contents.querySelectorAll('button[data-pdf]')];
        const k = btns.indexOf(document.activeElement);
        btns[(k + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus();
      }
      break;
    default: {
      const k = e.key.toLowerCase();
      if (k === 'c') { e.preventDefault(); contents.hidden ? openContents() : closeContents(); }
      else if (k === 'z') { e.preventDefault(); openZoom(); }
      else if (k === 'f') { e.preventDefault(); toggleFullscreen(); }
    }
  }
});

// --------------------------------------------------------------------------
// Controls fade when idle (PRD: interface)
let idleTimer;
function wake() {
  app.classList.remove('is-idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (state === 'open' && contents.hidden && zoom.hidden && !editorOpen() && !stickerOpen() && !app.matches(':has(.ui:hover, .ui:focus-visible)')) {
      app.classList.add('is-idle');
    }
  }, 3000);
}
['pointermove', 'pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, wake, { passive: true }));

// --------------------------------------------------------------------------
// Responsive re-init (phones show single pages, R16)
motionQuery.addEventListener('change', (e) => {
  if (localStorage.getItem('ht-reduced') === null) { reduced = e.matches; syncMotion(); }
});
window.addEventListener('hashchange', () => {
  const t = parseHash();
  if (t === null || t === current) return;
  if (state === 'closed') { openFolder({ instant: true }).then(() => goTo(t)); }
  else goTo(t);
});

// --------------------------------------------------------------------------
// Boot
setReducedMotionGetter(() => reduced);
initDrawing();
initStickers();
renderContents();
syncSound();
syncMotion();
const startAt = parseHash();
initFlip(startAt ?? 0);
setState('closed');
if (startAt !== null) {
  // Deep link (R11): skip the landing and go straight to the spread
  openFolder({ instant: true });
}
wake();
