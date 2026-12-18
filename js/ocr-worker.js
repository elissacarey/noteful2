// Runs the TrOCR handwriting model off the main thread. Everything stays on the device.
import * as ort from '../vendor/ocr/ort.wasm.min.mjs';
const DIR = new URL('../vendor/ocr/', import.meta.url), CACHE = 'ocr-model-v1', SIDE = 384, START = 2, END = 2, LAYERS = 6, HEADS = 8, DIM = 32;
const FILES = { 'encoder.onnx': 23082942, 'decoder.onnx': 40527613, 'ort-wasm-simd-threaded.wasm': 14848852, 'vocab.json': 734527 };
const TOTAL = Object.values(FILES).reduce((a, b) => a + b);
let encoder, decoder, vocab, got = 0;

async function file(name) {
  const url = new URL(name, DIR).href, cache = await caches.open(CACHE).catch(() => null), hit = await cache?.match(url);
  if (hit) { got += FILES[name]; postMessage({ progress: got / TOTAL }); return new Uint8Array(await hit.arrayBuffer()); }
  const r = await fetch(url); if (!r.ok) throw new Error(`The handwriting model could not be downloaded (${r.status})`);
  const out = new Uint8Array(FILES[name]); let at = 0;
  for (const reader = r.body.getReader(); ;) {
    const { done, value } = await reader.read(); if (done) break;
    if (at + value.length > out.length) throw new Error('The handwriting model download was the wrong size');
    out.set(value, at); at += value.length; got += value.length; postMessage({ progress: got / TOTAL });
  }
  if (at !== out.length) throw new Error('The handwriting model download was cut short');
  await cache?.put(url, new Response(out)).catch(() => {}); // without room to keep it, it still works this time
  return out;
}
async function load() {
  // One at a time, so memory never holds more than it must.
  ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = DIR.href;
  ort.env.wasm.wasmBinary = (await file('ort-wasm-simd-threaded.wasm')).buffer;
  vocab = JSON.parse(new TextDecoder().decode(await file('vocab.json')));
  const opts = { executionProviders: ['wasm'], enableMemPattern: false };
  encoder = await ort.InferenceSession.create(await file('encoder.onnx'), opts);
  decoder = await ort.InferenceSession.create(await file('decoder.onnx'), opts);
}
async function read(gray) {
  const n = SIDE * SIDE, px = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) px[i] = px[n + i] = px[2 * n + i] = gray[i] / 127.5 - 1;
  const enc = await encoder.run({ [encoder.inputNames[0]]: new ort.Tensor('float32', px, [1, 3, SIDE, SIDE]) });
  const hidden = enc[encoder.outputNames[0]], past = {};
  for (let i = 0; i < LAYERS; i++) for (const side of ['decoder', 'encoder']) for (const k of ['key', 'value']) past[`past_key_values.${i}.${side}.${k}`] = new ort.Tensor('float32', new Float32Array(0), [1, HEADS, 0, DIM]);
  const ids = []; let token = START;
  for (let step = 0; step < 64; step++) {
    const feed = { input_ids: new ort.Tensor('int64', BigInt64Array.of(BigInt(token)), [1, 1]), encoder_hidden_states: hidden, use_cache_branch: new ort.Tensor('bool', [step > 0], [1]), ...past };
    for (const k in feed) if (!decoder.inputNames.includes(k)) delete feed[k];
    const out = await decoder.run(feed), p = out.logits.data; token = 0;
    for (let i = 1; i < p.length; i++) if (p[i] > p[token]) token = i;
    if (token === END) break; ids.push(token);
    // The picture never changes, so its cache is kept from the first step.
    for (const k in out) if (k.startsWith('present') && (step === 0 || k.includes('.decoder.'))) past[k.replace('present', 'past_key_values')] = out[k];
  }
  return ids.map(i => vocab[i] || '').join('').replace(/\u2581/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();
}
onmessage = async ({ data }) => {
  try {
    if (data.load) { await load(); postMessage({ ready: true }); }
    else postMessage({ id: data.id, text: await read(data.gray) });
  } catch (e) { postMessage({ id: data.id, error: e?.message || String(e) }); }
};
