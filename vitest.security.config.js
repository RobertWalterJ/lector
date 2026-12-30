import { defineConfig } from 'vitest/config';

// Local security suite (npm run security): static checks of the Android project, CSP, workflows and the repository.
export default defineConfig({
  test: {
    include: ['test/security/**/*.sec.js'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
