// DEV ONLY: shows the sounds the Natural voice will make for some text, without making audio.
//   node scripts/dev/phonemes.mjs "text one" "text two" ...
import { toPiperPhonemes } from '../../src/engines/piper-frontend.js';

for (const text of process.argv.slice(2)) console.log(`${text.padEnd(40)} ${await toPiperPhonemes(text)}`);
