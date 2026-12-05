// DEV ONLY: renders an audio sample of a Piper voice in Node so voice quality can be judged by ear
// on real planning text. Never shipped.
//   node scripts/dev/make-piper-samples.mjs <voiceDir> <outDir> [name]
// <voiceDir> holds the voice's .onnx and .onnx.json files (the pinned ones). Text goes through the
// same pronunciation packs and sentence splitting as the reader.
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ort from 'onnxruntime-web/wasm';
import { compileRules, applyPronunciations } from '../../src/pronunciation/dictionary.js';
import { splitSentences } from '../../src/playback/sentences.js';
import { PiperPipeline } from '../../src/engines/piper-pipeline.js';

const [voiceDir, outDir, nameArg] = process.argv.slice(2);
if (!voiceDir || !outDir) throw new Error('usage: make-piper-samples.mjs <voiceDir> <outDir> [name]');
const onnx = readdirSync(voiceDir).find((f) => f.endsWith('.onnx'));
const name = nameArg ?? onnx.replace(/^en_GB-/, '').replace(/-medium\.onnx$/, '');

const planning = (await import('../../src/pronunciation/packs/ontario-planning-legal.json', { with: { type: 'json' } })).default;
const general = (await import('../../src/pronunciation/packs/general.json', { with: { type: 'json' } })).default;
const rules = compileRules([general.entries, planning.entries]);

const TEXT = [
  'The applicant proposes a nine storey mixed-use building with 140 residential units. The proposal requires an amendment to the Official Plan and a ZBA under s. 34 of the Planning Act.',
  'Staff recommend that Council approve the application, subject to the conditions in Attachment 1. See ss. 34 to 36 and O. Reg. 543/06 for the process, e.g. notice and appeal rights. The OLT may hear any appeal.',
  'The site is approx. 0.4 ha and fronts Dufferin Ave. and the rail corridor. Dr. Smith presented the planning rationale for the applicant, Acme Inc. and its consultants.',
].join(' ');
const sentences = splitSentences(TEXT).map((s) => TEXT.slice(s.start, s.end));

function wav(float32, rate) {
  const pcm = Buffer.alloc(float32.length * 2);
  float32.forEach((v, i) => pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const config = JSON.parse(readFileSync(join(voiceDir, `${onnx}.json`), 'utf8'));
const model = readFileSync(join(voiceDir, onnx));
const pipe = await PiperPipeline.create({ ort, model: model.buffer.slice(model.byteOffset, model.byteOffset + model.byteLength), config });

mkdirSync(outDir, { recursive: true });
const parts = [];
let audioSeconds = 0;
const start = Date.now();
for (const s of sentences) {
  const spoken = applyPronunciations(s, rules).text;
  const { pcm, sampleRate } = await pipe.synthesize(spoken, 1);
  parts.push(pcm, new Float32Array(Math.round(sampleRate * 0.25)));
  audioSeconds += pcm.length / sampleRate;
}
const merged = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
let o = 0;
for (const p of parts) { merged.set(p, o); o += p.length; }
writeFileSync(join(outDir, `${name}.wav`), wav(merged, config.audio.sample_rate));
const took = (Date.now() - start) / 1000;
console.log(`${name}: ${audioSeconds.toFixed(1)} s of audio in ${took.toFixed(1)} s (real-time factor ${(took / audioSeconds).toFixed(2)}, Node, processor)`);
console.log('spoken text sample:\n' + applyPronunciations(sentences[1], rules).text);
