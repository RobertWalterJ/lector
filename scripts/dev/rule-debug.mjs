// DEV ONLY: quick manual check of pronunciation rules.  node scripts/dev/rule-debug.mjs
import { compileRules, applyPronunciations } from '../../src/pronunciation/dictionary.js';

const rules = [
  { pattern: 's\\.\\s*(?<a>\\d+)\\((?<b>\\d+)\\)', to: 'section {a}, subsection {b}' },
  { from: 'CA', to: 'conservation authority', caseSensitive: true },
];
const c = compileRules([rules]);
console.log(c.regex?.source);
console.log(applyPronunciations('See s. 34(1) and the CA, ca.', c).text);
