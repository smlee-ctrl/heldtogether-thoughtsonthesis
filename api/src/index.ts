// Vercel entrypoint for the "api" service (public at /api/*).
import { z } from 'zod';
import { createApp } from './app.js';
import { createSupabaseBackend } from './supabase-backend.js';

const env = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_ANON_KEY: z.string().min(20),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  // Long random secret for the author's /api/admin routes; admin is disabled when unset.
  ADMIN_API_TOKEN: z.string().min(32).optional(),
  // Extra origins allowed to send writes (e.g. http://localhost:5173 in development).
  ALLOWED_ORIGINS: z.string().optional(),
}).parse(process.env);

const app = createApp(
  createSupabaseBackend({
    url: env.SUPABASE_URL,
    anonKey: env.SUPABASE_ANON_KEY,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  }),
  {
    adminToken: env.ADMIN_API_TOKEN ?? null,
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  },
);

export default app;
