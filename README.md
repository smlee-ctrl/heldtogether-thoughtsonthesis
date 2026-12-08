# Held Together Binder

A web viewer for *Held Together*. You open the manila lab folder, find the slide-bound book lying inside, and turn it leaf by leaf.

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
- Click the folder to open it. The book lies on the right inside panel, ready to read
- **Close folder** puts the book back to its cover and shuts the folder
- Click or drag a page corner, swipe, use the ← → keys, or click the side arrows
- **Flip** (or `B`) turns the book over to show the back cover and the two loop staples on its spine
- `C` contents · `Z` zoom · `F` present full screen · `Home` / `End`
- Each spread has its own link, e.g. `/#/24-25`, `/#/cover` or `/#/back` (links open the folder with the book already out)

## Drawing and stickers
- Each dashed answer box (Lexicon, M–R and Weeks 1–6) has a **Draw** button. The editor has three materials (pen, pencil with a grainy paper texture, and a see-through marker that darkens where strokes overlap), eight colors, three sizes tuned to each material, an eraser (`E`), undo (`⌘Z`), Clear, and **Save page as PNG**. Drawings are kept in the viewer's own browser (localStorage). With the optional backend below, they are also saved to the reader's private cloud folder.
- Click any character (the Character page, plus Lub, Bloom, Bop and Ember elsewhere) to peel it off as a sticker. The artwork is in `public/stickers/`.
- **Stickers** (or the S key) opens a tray of the six characters. Drag one onto any page, or tap it to drop it in the middle of the page. Drag a placed sticker to move it, or drag it off the page to peel it away; with the keyboard, arrow keys move it and Delete removes it. Placements are saved on the reader's device only (`localStorage` key `ht-stickers-v1`) and also show in the zoom view.
- Box and character positions are in `src/data.js` (`DRAW_BOXES`, `STICKERS`), measured in page points (576 × 756) from the PDF.

## Optional backend (Supabase)
Without any settings the book works exactly as before. With a Supabase project connected it adds:
- **Saved drawings**: each reader gets an anonymous account the first time they open the folder, and their drawings follow them across visits on that browser.
- **Answer wall**: the editor's **Answer wall** button shows approved drawings from other readers, and lets a reader share their own with a caption.
- **Reading analytics**: anonymous events (folder opened, pages viewed, stickers opened, finished).
- **Notes**: **Leave a note** on the last page and after closing the folder.

Everything goes through the `api/` service (Hono, deployed at `/api` by `vercel.json`). The browser only has the public anon key; the API checks each reader's token and queries the database *as that reader*, so row-level security still protects the data if the API has a bug.

### Set up
1. **Database.** Run `supabase/migrations/20261202120000_binder_backend.sql` (Supabase CLI: `supabase db push`, or paste it into the SQL editor). It creates the tables, row-level security policies, the two private storage buckets, and the rate-limit function.
2. **Auth.** In Authentication → Sign In / Providers, turn on **Allow anonymous sign-ins**. Keep the anonymous sign-in rate limit low (Authentication → Rate Limits), and consider turning on CAPTCHA protection.
3. **Environment variables** (Vercel → Project → Settings → Environment Variables):

   | Name | Where | Secret? |
   | --- | --- | --- |
   | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | app | no, public |
   | `SUPABASE_URL`, `SUPABASE_ANON_KEY` | api | no |
   | `SUPABASE_SERVICE_ROLE_KEY` | api | **yes**: bypasses row-level security. Never give it a `VITE_` prefix |
   | `ADMIN_API_TOKEN` | api | **yes**, optional. `openssl rand -base64 48` |
   | `ALLOWED_ORIGINS` | api | no, optional extra origins (comma-separated) |

### Run locally
```bash
cp .env.example .env.local        # fill in the public values
cp api/.env.example api/.env      # fill in the server values
cd api && npm install && npm run dev   # http://localhost:8787/api/health
npm run dev                            # in another terminal; /api is proxied to 8787
```

Tests (no Supabase needed; they run the real migration in an in-memory Postgres):
```bash
cd api && npm test && npm run typecheck
```

### Moderating the wall
New wall posts start as `pending` and are only visible to the reader who shared them. Approve or hide them with the admin token:

```bash
curl -H "Authorization: Bearer $ADMIN_API_TOKEN" "https://YOUR-SITE/api/admin/wall?status=pending"
curl -X PATCH -H "Authorization: Bearer $ADMIN_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"status":"visible"}' "https://YOUR-SITE/api/admin/wall/POST_ID"
curl -H "Authorization: Bearer $ADMIN_API_TOKEN" "https://YOUR-SITE/api/admin/notes"
curl -H "Authorization: Bearer $ADMIN_API_TOKEN" "https://YOUR-SITE/api/admin/stats?days=30"
```

### Limits
| What | Limit |
| --- | --- |
| Drawing uploads | PNG only, up to 3 MB and 1300 × 800 px; 60 per 10 min per reader |
| Wall posts | 5 per hour per reader, 20 per hour per IP; captions up to 140 characters |
| Notes | 3 per hour per reader; up to 1000 characters |
| Analytics | 120 requests per minute per reader |

If the rate-limit check can't reach the database, the API refuses the request (503) instead of letting it through.
