// Book data. "pdf" is the page number in thoughts-on-thesis.pdf (1–29).
// Each PDF spread (2–28) is split into a left and right leaf for the flip.

export const TOTAL_BOOK_PAGES = 55;
export const PAGE_COUNT = 56; // cover + 27 spreads × 2 + back cover

// One line of alt text per PDF page (R14). Edit freely.
export const SPREADS = {
  1: { title: 'Cover', alt: 'Front cover: "Inspired by your emotions — Held Together [Illustration || Therapeutic Book]" with a red DOCUMENT stamp, Vol 01.' },
  2: { title: 'Title page', alt: 'Dedication "To my loved ones, your mental health matters" and the title page: Held Together, Thoughts on Thesis, Seung Min Lee.' },
  3: { title: 'Contents', alt: '"Held Together" set vertically, facing the table of contents.' },
  4: { title: 'Character Sample Test', alt: '"Choose your Character" with an arrow pointing to six emotion characters: Puff, Lub, Ember, Drip, Bop and Bloom.' },
  5: { title: 'Thesis Statement', alt: 'Thesis Statement [Heal Together] with the heart character Lub, facing the thesis text.' },
  6: { title: 'Lexicon A–F', alt: 'Lexicon [A–Z] opener asking "What alphabet letters resemble your mental health?", facing A–F: Understanding the invisible.' },
  7: { title: 'Lexicon G–R', alt: 'Lexicon G–L: Human experience, and M–R: The psychology of the mind.' },
  8: { title: 'Lexicon S–Z', alt: 'Lexicon S–Z: The language of design, facing brain illustrations.' },
  9: { title: 'Research Posts', alt: 'Research Posts: Weekly Inquiries opener with the Bloom character, facing reference images.' },
  10: { title: 'Week 1: Visual Systems', alt: 'Week 1: Visual Systems, "What do you think of it?", facing the article research on the Stripe website.' },
  11: { title: 'Week 1 / Week 2: Human Decisions', alt: 'Stripe field notes, facing the Week 2 opener: Human Decisions, "Most memorable decision you made?"' },
  12: { title: 'Week 2: Human Decisions', alt: 'Week 2 research: "What about human decisions?", facing Cursor imagery and the Bop character.' },
  13: { title: 'Week 3: Invisible or Cool', alt: 'Week 3: Invisible or Cool, "Have you felt like you are not seen?", facing Screenless Wearables.' },
  14: { title: 'Week 4: Designing from Lived Experience', alt: 'Photos of Samuel Ross, facing the Week 4 opener: Designing from Lived Experience.' },
  15: { title: 'Week 4: Smallest Details', alt: 'Week 4 research: Smallest Details in Design, facing Cadence x 247 imagery.' },
  16: { title: 'Week 5: Beyond the Screen', alt: 'Week 5: Beyond the Screen, "What do you imagine beyond the screen?", facing Connection with humans.' },
  17: { title: 'Week 5 / Week 6: Designing for Growth', alt: "Apple's screenless band imagery, facing the Week 6 opener: Designing For Growth, \"Draw a moment that helped you grow\"." },
  18: { title: 'Week 6: Growing with your Mental Health', alt: 'Week 6 research: Growing with your Mental Health, facing Nest Egg imagery.' },
  19: { title: 'Previous Work · Sight of Sounds', alt: 'Previous Work: Design Archive opener with the Ember character, facing Sight of Sounds.' },
  20: { title: 'Sight of Sounds', alt: 'Sight of Sounds process and printed work.' },
  21: { title: 'Impact and Empathy', alt: 'Impact and Empathy exhibition, with sketches and a QR code.' },
  22: { title: 'Neary', alt: 'Neary – XC475 campus social app, with logo explorations.' },
  23: { title: 'Neary (cont.)', alt: 'Neary app screens and team photos.' },
  24: { title: 'Future Projects · Acorn Labs', alt: 'Future Projects Ideas: "Coming soon…" with the Bop character, facing Acorn Labs.' },
  25: { title: 'Acorn Labs / Ákwa', alt: 'Acorn Labs onboarding and illustrations, facing Ákwa Hydration concept.' },
  26: { title: 'Ákwa / Myo', alt: 'Ákwa packaging and colour palette, facing Myo wearable feature concept.' },
  27: { title: 'Myo / Bibliography', alt: 'Myo body map interface, facing the Bibliography.' },
  28: { title: "Author's Note", alt: "The Author's Note on a torn sheet, facing the colophon: author, course details and typefaces (Clarendon Text Pro, Courier), © 2026 Min Therapy." },
  29: { title: 'Back cover', alt: 'Back cover: "Your voice and mental health matters".' },
};

// Contents menu (R7). `pdf` = PDF page whose spread contains the section start.
export const SECTIONS = [
  { name: 'Cover', items: [{ label: 'Held Together', pdf: 1 }] },
  { name: 'Front matter', items: [{ label: 'Title page', pdf: 2 }, { label: 'Contents', pdf: 3 }] },
  { name: 'Characters', items: [{ label: 'Choose your Character', pdf: 4 }] },
  { name: 'Thesis', items: [{ label: 'Heal Together', pdf: 5 }] },
  { name: 'Lexicon', items: [{ label: 'A–F', pdf: 6 }, { label: 'G–R', pdf: 7 }, { label: 'S–Z', pdf: 8 }] },
  {
    name: 'Research Posts',
    items: [
      { label: 'Weekly Inquiries', pdf: 9 },
      { label: 'Week 1 · Visual Systems', pdf: 10 },
      { label: 'Week 2 · Human Decisions', pdf: 11 },
      { label: 'Week 3 · Invisible or Cool', pdf: 13 },
      { label: 'Week 4 · Lived Experience', pdf: 14 },
      { label: 'Week 5 · Beyond the Screen', pdf: 16 },
      { label: 'Week 6 · Designing for Growth', pdf: 17 },
    ],
  },
  {
    name: 'Previous Work',
    items: [
      { label: 'Sight of Sounds', pdf: 19 },
      { label: 'Impact and Empathy', pdf: 21 },
      { label: 'Neary', pdf: 22 },
    ],
  },
  {
    name: 'Future Projects',
    items: [{ label: 'Acorn Labs', pdf: 24 }, { label: 'Ákwa', pdf: 25 }, { label: 'Myo', pdf: 26 }],
  },
  { name: 'Back matter', items: [{ label: 'Bibliography', pdf: 27 }, { label: "Author's Note", pdf: 28 }, { label: 'Back cover', pdf: 29 }] },
];

// ---- index helpers -------------------------------------------------------
// Flip-library page index (0–55) <-> PDF page (1–29)

export function pdfToIndex(pdf) {
  if (pdf <= 1) return 0;
  if (pdf >= 29) return PAGE_COUNT - 1;
  return 2 * pdf - 3; // left leaf of the spread
}

export function indexToPdf(i) {
  if (i <= 0) return 1;
  if (i >= PAGE_COUNT - 1) return 29;
  return Math.floor((i - 1) / 2) + 2;
}

// Printed page numbers for a spread, e.g. PDF 11 -> [20, 21]
export function bookPages(pdf) {
  return [2 * pdf - 2, 2 * pdf - 1];
}

export function sectionOf(pdf) {
  let found = SECTIONS[0];
  for (const s of SECTIONS) for (const it of s.items) if (it.pdf <= pdf) found = s;
  return found;
}

// ---- Interactive layers --------------------------------------------------
// Coordinates are in page points (a page is 576 × 756), measured from the PDF.

// Dashed answer / drawing boxes (R: future phase → now)
export const DRAW_BOXES = [
  { pdf: 6, side: 'L', x: 72.5, y: 455.5, w: 431, h: 264, prompt: 'What alphabet letters resemble your mental health?' },
  { pdf: 7, side: 'R', x: 72.5, y: 455.5, w: 431, h: 265, prompt: 'M–R · free space' },
  { pdf: 10, side: 'L', x: 72.5, y: 457.4, w: 431, h: 262.1, prompt: 'Week 1 · What do you think of it?' },
  { pdf: 11, side: 'R', x: 72.5, y: 455.5, w: 431, h: 264, prompt: 'Week 2 · Most memorable decision you made?' },
  { pdf: 13, side: 'L', x: 72.5, y: 456.2, w: 431, h: 263.2, prompt: 'Week 3 · Have you felt like you are not seen?' },
  { pdf: 14, side: 'R', x: 72.5, y: 456.5, w: 431, h: 264, prompt: 'Week 4 · Most memorable decision you made?' },
  { pdf: 16, side: 'L', x: 72.5, y: 456.5, w: 431, h: 264, prompt: 'Week 5 · What do you imagine beyond the screen?' },
  { pdf: 17, side: 'R', x: 72.5, y: 456.5, w: 431.3, h: 264, prompt: 'Week 6 · Draw a moment that helped you grow' },
];

export const CHARACTERS = {
  puff: { name: 'Puff', subject: '01', color: '#76c6eb' },
  lub: { name: 'Lub', subject: '02', color: '#fc96bb' },
  ember: { name: 'Ember', subject: '03', color: '#ecad0d' },
  drip: { name: 'Drip', subject: '04', color: '#6c9bff' },
  bop: { name: 'Bop', subject: '05', color: '#b4ce4f' },
  bloom: { name: 'Bloom', subject: '06', color: '#d651a2' },
};

// Every place a character appears; the box is the sticker's white die-cut edge.
export const STICKERS = [
  { pdf: 4, side: 'R', id: 'puff', x: 101.0, y: 177.1, w: 155.0, h: 113.4 },
  { pdf: 4, side: 'R', id: 'lub', x: 344.8, y: 184.8, w: 110.6, h: 97.9 },
  { pdf: 4, side: 'R', id: 'ember', x: 100.7, y: 336.2, w: 139.8, h: 146.4 },
  { pdf: 4, side: 'R', id: 'drip', x: 349.3, y: 329.0, w: 116.7, h: 156.4 },
  { pdf: 4, side: 'R', id: 'bop', x: 97.0, y: 536.3, w: 153.1, h: 145.3 },
  { pdf: 4, side: 'R', id: 'bloom', x: 336.8, y: 539.8, w: 145.7, h: 143.8 },
  { pdf: 5, side: 'L', id: 'lub', x: 144.9, y: 459.5, w: 279.7, h: 247.5, note: 'Being kind to yourself and reaching out.' },
  { pdf: 9, side: 'L', id: 'bloom', x: 154.3, y: 457.4, w: 256.4, h: 253.1, note: 'Excitement increased over extensive research of passion.' },
  { pdf: 12, side: 'R', id: 'bop', file: 'bop-teal', x: 80.6, y: 481.4, w: 238.1, h: 225.6, note: 'Change in color due to increase in happiness.' },
  { pdf: 19, side: 'L', id: 'ember', x: 155.9, y: 469.0, w: 229.5, h: 240.3, note: 'Grumpy but honest, reflecting on past work with honesty though there are things to improve on.' },
  { pdf: 24, side: 'L', id: 'bop', x: 156.6, y: 485.7, w: 225.8, h: 214.3, note: 'Excitement and curiosity increased over exploration of passionate design topics.' },
];
