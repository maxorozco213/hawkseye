// @ts-check
import { defineConfig } from 'astro/config';

import node from '@astrojs/node';
import react from '@astrojs/react';

const apiProxy = {
  // Match production Nginx: preserve encoded object keys before Astro routing.
  '/media': {
    target: process.env.API_PROXY_TARGET ?? 'http://localhost:4000',
    changeOrigin: true,
  },
  '/api': {
    target: process.env.API_PROXY_TARGET ?? 'http://localhost:4000',
    changeOrigin: true,
  },
  '/access': {
    target: process.env.API_PROXY_TARGET ?? 'http://localhost:4000',
    changeOrigin: true,
  },
};

/** @typedef {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, next: () => void) => Promise<void>} AccessMiddleware */

const accessGate = {
  name: 'portfolio-access-gate',
  /** @param {{ middlewares: { use: (middleware: AccessMiddleware) => void } }} server */
  configureServer(server) {
    /** @type {AccessMiddleware} */
    const requireAccess = async (request, response, next) => {
      const path = request.url?.split('?')[0] ?? '/';
      if (path === '/healthz' || path.startsWith('/access/')) {
        next();
        return;
      }

      try {
        const result = await fetch(
          `${process.env.API_PROXY_TARGET ?? 'http://localhost:4000'}/access/check`,
          { headers: { cookie: request.headers.cookie ?? '' } },
        );
        if (result.ok) {
          next();
          return;
        }
      } catch {
        response.statusCode = 503;
        response.end('Access service unavailable');
        return;
      }

      response.statusCode = 302;
      response.setHeader('Location', '/access/login');
      response.end();
    };

    server.middlewares.use(requireAccess);
  },
};

// https://astro.build/config
export default defineConfig({
   integrations: [react()],
   output: 'server',
   adapter: node({ mode: 'standalone' }),
   security: {
      checkOrigin: true,
      allowedDomains: [
         {
            hostname: 'photos.bighawk.net',
            protocol: 'https',
         },
      ],
   },
  server: {
    port: 3000,
  },
  vite: {
    plugins: [accessGate],
    server: {
      proxy: apiProxy,
      // Bind mounts can miss native filesystem events on Docker/Podman hosts.
      // Polling keeps Markdown and component edits hot-reloadable in dev.
      watch: {
        usePolling: process.env.ASTRO_USE_POLLING !== 'false',
        interval: 100,
      },
    },
  },
});
