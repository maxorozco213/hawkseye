// @ts-check
import { defineConfig } from 'astro/config';

import react from '@astrojs/react';

const backendHost = process.env.BACKEND_HOST ?? 'localhost';
const backendPort = process.env.BACKEND_PORT ?? '4000';

// https://astro.build/config
export default defineConfig({
  integrations: [react()],
  server: {
    port: 3000,
  },
  vite: {
    server: {
      proxy: {
        '/api': {
          target: `http://${backendHost}:${backendPort}`,
          changeOrigin: true,
        },
      },
    },
  },
});
