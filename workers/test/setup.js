import { env } from 'cloudflare:test';
import { beforeEach } from 'vitest';

// Apply schema.sql (all IF NOT EXISTS) before each test.
beforeEach(async () => {
  const statements = env.SCHEMA_SQL
    .split('\n').map((l) => l.replace(/--.*$/, '')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
});
