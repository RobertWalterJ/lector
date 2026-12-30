import { defineConfig } from 'vitest/config';

// Property-based and fuzz suites (npm run fuzz). Not part of `npm run verify`.
export default defineConfig({
  test: {
    include: ['test/fuzz/**/*.fuzz.js'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
