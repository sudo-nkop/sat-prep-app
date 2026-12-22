import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

// Tests run inside workerd (the Workers runtime) with a local, throwaway D1. No Cloudflare
// account or network needed. Note: local workerd does NOT enforce the free plan's CPU limit.
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: './src/index.js',
      miniflare: {
        compatibilityDate: '2026-12-01',
        d1Databases: ['DB'],
        bindings: {
          SCHEMA_SQL: readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'),
          ALLOWED_ORIGINS: 'https://example.github.io',
          ADMIN_TOKEN: 'admin-secret',
          TOKEN_TTL_DAYS: '90',
          MAX_PROGRESS_BYTES: '4096',
          RATE_LIMIT_LOGIN: '3/60',
          RATE_LIMIT_SIGNUP: '4/60',
          RATE_LIMIT_REPORT: '3/60',
          PBKDF2_ITERATIONS: '100000',
        },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.js'],
    setupFiles: ['./test/setup.js'],
    testTimeout: 30000,
  },
});
