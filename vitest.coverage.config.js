import { defineConfig } from 'vitest/config';

// Coverage (npm run coverage): the normal unit tests with V8 coverage over the shared core and the app's lib/ folder.
export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    testTimeout: 60_000, // coverage instrumentation makes the corpus tests slower
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js', 'mobile/web/lib/**/*.js'],
      exclude: ['**/_obsolete/**', '**/vendor/**', 'src/**/*.html', 'src/engines/piper-worker.js'],
      reporter: ['text-summary', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage',
      all: true,
    },
  },
});
