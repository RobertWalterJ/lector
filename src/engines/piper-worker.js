// SPDX-License-Identifier: GPL-3.0-or-later
// The speech worker (the Natural voice): a packaged Web Worker spawned by the side
// panel. It loads one verified voice from the store, synthesizes one piece of
// text at a time, and sends the audio back transferred, not copied. It never touches the network
// (see net-guard.js, imported first).
import './net-guard.js';
import * as ort from 'onnxruntime-web/wasm';
import { piperStoreFor } from './model-store.js';
import { PiperPipeline, TooLongError } from './piper-pipeline.js';
import { piperFiles } from '../constants.js';

const here = (path) => new URL(path, globalThis.location.href).href;

let pipeline = null;
const queue = [];
let running = false;

const post = (message, transfer) => globalThis.postMessage(message, transfer ?? []);

async function init({ voice }) {
  // Packaged runtime files, never a CDN (spec 2.5). The processor-only build: no graphics code.
  ort.env.wasm.wasmPaths = { mjs: here('ort/ort-wasm-simd-threaded.mjs'), wasm: here('ort/ort-wasm-simd-threaded.wasm') };
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error'; // routine runtime notices are not problems; keep the Errors page meaningful
  const threads = globalThis.crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency ?? 2) / 2))) : 1;
  const store = piperStoreFor(voice);
  const [configFile, modelFile] = piperFiles(voice);
  const t0 = performance.now();
  const config = JSON.parse(new TextDecoder().decode(await store.readFile(configFile.path)));
  const model = await store.readFile(modelFile.path);
  pipeline = await PiperPipeline.create({ ort, model, config, numThreads: threads });
  post({ type: 'ready', threads, loadMs: Math.round(performance.now() - t0) });
}

async function runQueue() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    const t0 = performance.now();
    try {
      const { pcm, sampleRate, ids } = await pipeline.synthesize(job.text, job.speed);
      post({ type: 'audio', id: job.id, pcm, sampleRate, tokens: ids, ms: Math.round(performance.now() - t0) }, [pcm.buffer]);
    } catch (e) {
      post({ type: 'error', id: job.id, code: e instanceof TooLongError ? 'too-long' : 'synthesis-failed' });
    }
  }
  running = false;
}

globalThis.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') await init(data);
    else if (data.type === 'synth') {
      if (!pipeline) return post({ type: 'error', id: data.id, code: 'not-loaded' });
      queue.push({ id: data.id, text: String(data.text), speed: Number(data.speed) || 1 });
      runQueue();
    } else if (data.type === 'cancel') {
      const drop = new Set(data.ids);
      for (let i = queue.length - 1; i >= 0; i--) if (drop.has(queue[i].id)) queue.splice(i, 1);
    }
  } catch (e) {
    post({ type: 'init-error', code: e?.message === 'voice-missing' ? 'voice-missing' : 'load-failed', detail: String(e?.message ?? e).slice(0, 200) });
  }
};
