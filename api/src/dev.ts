// Local development server: `npm run dev` (reads api/.env if it exists).
import { serve } from '@hono/node-server';

const { default: app } = await import('./index.js');
const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port });
console.log(`API listening on http://localhost:${port}/api/health`);
