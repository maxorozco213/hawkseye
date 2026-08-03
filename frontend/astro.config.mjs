// @ts-check
import { defineConfig } from 'astro/config';

import react from '@astrojs/react';

const apiProxy = {
  '/api': {
    target: process.env.API_PROXY_TARGET ?? 'http://localhost:4000',
    changeOrigin: true,
  },
};

// https://astro.build/config
export default defineConfig({
  integrations: [react()],
  server: {
    port: 3000,
  },
  vite: {
    server: { proxy: apiProxy },
  },
});
