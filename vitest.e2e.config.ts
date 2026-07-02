import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/e2e.test.ts'],
    testTimeout: 120000, // 2 minutes for E2E tests
    hookTimeout: 30000,
  },
});
