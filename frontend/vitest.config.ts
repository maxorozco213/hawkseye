/// <reference types="vitest/config" />

import { getViteConfig } from 'astro/config'

export default getViteConfig({
   test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      coverage: {
         provider: 'v8',
         include: ['src/**/*.{ts,tsx}'],
         exclude: [
            'src/**/*.test.{ts,tsx}',
            'src/test/**',
            'src/env.d.ts',
            'src/content.config.ts',
            'src/scripts/**',
         ],
         reporter: ['text', 'html', 'json-summary'],
         reportsDirectory: './coverage',
         thresholds: {
            statements: 60,
            branches: 50,
            functions: 65,
            lines: 60,
         },
      },
   },
})
