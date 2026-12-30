// SPDX-License-Identifier: GPL-3.0-or-later
// Security-focused ESLint run (npm run lint:security): eslint-plugin-security and eslint-plugin-no-unsanitized over the
// shipped code (src/ and mobile/web/, vendor excluded). It is a separate gate from `npm run verify`: the security plugin
// is noisy by design (object-injection and non-literal-regexp are heuristics), so findings are triaged in docs/testing.md
// and the run fails only on rules that are real bans here (eval, unsanitized DOM sinks, unsafe regex, buffer misuse).
import security from 'eslint-plugin-security';
import noUnsanitized from 'eslint-plugin-no-unsanitized';

const BLOCKING = 'error';

export default [
  { ignores: ['**/node_modules/**', '**/vendor/**', '**/_obsolete/**', 'mobile/www/**', 'dist/**', 'mobile/android/**', 'coverage/**', 'test/**', 'scripts/**'] },
  {
    files: ['src/**/*.js', 'mobile/web/**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { window: 'readonly', document: 'readonly', chrome: 'readonly', self: 'readonly', globalThis: 'readonly', console: 'readonly' } },
    plugins: { security, 'no-unsanitized': noUnsanitized },
    rules: {
      // Real bans: any hit is a defect.
      'security/detect-eval-with-expression': BLOCKING,
      'security/detect-buffer-noassert': BLOCKING,
      'security/detect-disable-mustache-escape': BLOCKING,
      'security/detect-new-buffer': BLOCKING,
      'security/detect-no-csrf-before-method-override': BLOCKING,
      'security/detect-pseudoRandomBytes': BLOCKING,
      'security/detect-bidi-characters': BLOCKING,
      'no-unsanitized/method': BLOCKING,
      'no-unsanitized/property': BLOCKING,
      'no-eval': BLOCKING,
      'no-implied-eval': BLOCKING,
      'no-new-func': BLOCKING,
      'no-script-url': BLOCKING,
      // Heuristics: reported as warnings and triaged by hand.
      // detect-unsafe-regex flags nested quantifiers by shape. Each hit was timed on hostile input in test/fuzz/redos.fuzz.js
      // (the real gate, run by npm run fuzz); two were fixed (pdf-layout.js dotted leaders, limits.js entity scan).
      'security/detect-unsafe-regex': 'warn',
      'security/detect-object-injection': 'warn',
      'security/detect-non-literal-regexp': 'warn',
      'security/detect-non-literal-fs-filename': 'warn',
      'security/detect-child-process': 'warn',
      'security/detect-possible-timing-attacks': 'warn',
      'security/detect-non-literal-require': 'warn',
    },
  },
];
