import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests read the same database passwords that docker compose reads from .env.
if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  test: {
    projects: [
      // Acceptance tests that need the sample databases are named *.int.test.ts.
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts', 'tests/acceptance/**/*.test.ts'],
          exclude: ['**/*.int.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts', 'tests/acceptance/**/*.int.test.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      { test: { name: 'redteam', include: ['tests/redteam/**/*.test.ts'] } },
    ],
  },
});
