# Held Together Binder

A web viewer for *Held Together*. You open the manila lab folder, pull the slide-bound book out of its pocket, and turn it leaf by leaf.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/ — host anywhere (Vercel, Netlify, Framer embed)
```

## Updating the book
When the PDF changes, re-export the pages (macOS, uses PDFKit). The script trims to the trim box and splits each spread into left and right pages:

```bash
swiftc -O scripts/export-pages.swift -o /tmp/export-pages
/tmp/export-pages "path/to/thoughts on thesis.pdf" public/pages 2.5
cp "path/to/thoughts on thesis.pdf" public/held-together.pdf
```

Section links and alt text live in `src/data.js`.

## Controls
- Click the folder to open it. The book waits in the pocket on the right inside panel: click it, or drag it up, to take it out
- **Put back** (or `P`) slides the book back into the pocket; **Close folder** puts it away and shuts the cover
- Click or drag a page corner, swipe, use the ← → keys, or click the side arrows
- `C` contents · `Z` zoom · `F` present full screen · `Home` / `End`
- Each spread has its own link, e.g. `/#/24-25`, `/#/cover` or `/#/back` (links open the folder with the book already out)

## Drawing and stickers
- Each dashed answer box (Lexicon, M–R and Weeks 1–6) has a **Draw** button. The editor has pen colors, three sizes, an eraser (`E`), undo (`⌘Z`), Clear, and **Save page as PNG**. Drawings are kept in the viewer's own browser (localStorage), not shared.
- Click any character (the Character page, plus Lub, Bloom, Bop and Ember elsewhere) to peel it off as a sticker. The artwork is in `public/stickers/`.
- Box and character positions are in `src/data.js` (`DRAW_BOXES`, `STICKERS`), measured in page points (576 × 756) from the PDF.
