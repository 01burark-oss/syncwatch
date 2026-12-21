// Altyazı eşitleme işçisi: ses parçasında konuşma olan anları bulur (RNNoise'un
// konuşma olasılığı, 10 ms'lik dilimler). Ana sayfayı yormamak için ayrı iş
// parçacığında çalışır; subvad.js birkaç tanesini aynı anda kullanır.
// Gelen: { id, pcm: Float32Array (mono), rate }  Giden: { id, probs } ya da { id, error }
"use strict";

let isciMod = null;

function isciWasm() {
  if (!isciMod) {
    isciMod = (async () => {
      const simd = WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11]));
      const r = await fetch(simd ? "vendor/rnnoise/rnnoise_simd.wasm" : "vendor/rnnoise/rnnoise.wasm");
      if (!r.ok) throw new Error("rnnoise yüklenemedi");
      return WebAssembly.compile(await r.arrayBuffer());
    })();
    isciMod.catch(() => { isciMod = null; });
  }
  return isciMod;
}

async function isciRnnoise() {
  const mod = await isciWasm();
  let mem = null;
  const inst = await WebAssembly.instantiate(mod, { env: {
    emscripten_memcpy_big: (d, s, n) => { new Uint8Array(mem.buffer).copyWithin(d, s, s + n); },
    emscripten_resize_heap: (size) => {
      try { mem.grow(Math.ceil((size - mem.buffer.byteLength) / 65536)); return 1; } catch { return 0; }
    },
    __assert_fail: () => { throw new Error("rnnoise assert"); },
  } });
  const e = inst.exports;
  mem = e.memory;
  if (e.__wasm_call_ctors) e.__wasm_call_ctors();
  if (e.emscripten_stack_init) e.emscripten_stack_init();
  return e;
}

// Mono PCM (herhangi örnekleme hızı) -> 10 ms'lik konuşma olasılıkları (0..1).
async function isciProbs(pcm, rate) {
  const e = await isciRnnoise();
  const st = e.rnnoise_create(0);
  const FR = 480; // 48 kHz'de 10 ms
  const inP = e.malloc(FR * 4), outP = e.malloc(FR * 4);
  const step = rate / 48000;
  const frames = Math.floor(pcm.length / step / FR);
  const probs = new Float32Array(frames);
  try {
    let t = 0;
    for (let f = 0; f < frames; f++) {
      const heap = new Float32Array(e.memory.buffer, inP, FR);
      for (let i = 0; i < FR; i++, t += step) {
        const j = Math.floor(t), a = t - j;
        heap[i] = (pcm[j] * (1 - a) + (pcm[j + 1] || 0) * a) * 32768;
      }
      probs[f] = e.rnnoise_process_frame(st, outP, inP);
    }
  } finally {
    e.free(inP); e.free(outP); e.rnnoise_destroy(st);
  }
  return probs;
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.onmessage = async (ev) => {
    const { id, pcm, rate } = ev.data;
    try {
      const probs = await isciProbs(pcm, rate);
      self.postMessage({ id, probs }, [probs.buffer]);
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message || err) });
    }
  };
}
