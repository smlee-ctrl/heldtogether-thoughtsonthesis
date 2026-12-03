import { defineConfig } from 'vite';

// In development, /api is served by the API service (cd api && npm run dev).
export default defineConfig({
  server: {
    proxy: { '/api': 'http://localhost:8787' },
  },
});
