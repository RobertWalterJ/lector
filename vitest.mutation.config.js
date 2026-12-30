import { defineConfig } from 'vitest/config';

// The unit tests and property tests (fast-check, a few runs each) that cover the three modules mutated by Stryker (stryker.config.json), and nothing else, so a run is fast.
export default defineConfig({
  test: {
    include: ['test/sentences.test.js', 'test/chunker.test.js', 'test/chunker-limit.test.js', 'test/safety.test.js', 'test/url-safety-ranges.test.js', 'test/adversarial.test.js', 'test/fuzz/text.fuzz.js', 'test/fuzz/url.fuzz.js'],
    environment: 'node',
    env: { FUZZ_RUNS: '40' }, // few runs per property: Stryker runs the suite once per mutant
  },
});
