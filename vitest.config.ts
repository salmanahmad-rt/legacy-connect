import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests read the same database passwords that docker compose reads from .env.
if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['test/unit/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      { test: { name: 'redteam', include: ['test/redteam/**/*.test.ts'] } },
    ],
  },
});
