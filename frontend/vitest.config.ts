/// <reference types="vitest/config" />

import { getViteConfig } from 'astro/config'

export default getViteConfig({
   test: {
      environment: 'jsdom',
      include: ['tests/**/*.test.{ts,tsx}'],
      setupFiles: ['./tests/setup.ts'],
      coverage: {
         provider: 'v8',
         include: ['src/**/*.{ts,tsx}'],
         exclude: [
            'src/env.d.ts',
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
