// Altyazı eşitleme, yapay zekâsız (ffsubsync yöntemi).
// 1) Videonun birkaç yerinden okunan seste konuşma olan anlar cihazda bulunur
//    (RNNoise'un konuşma olasılığı, 10 ms'lik dilimler).
// 2) Konuşma izi (+1 konuşma / -1 sessizlik) ile altyazı izi (+1 satır var /
//    -1 yok) FFT ile çapraz ilişkilendirilir; bütün parçaların skorları
//    toplanır, en yüksek tepe altyazının kaymasıdır. Kare hızı farkı için
//    altyazı birkaç ölçekle denenir.
// Sonuç emin değilse null döner; o zaman subs.js eski yoldan (Whisper) dener.
// Dil fark etmez: kelimelere değil, konuşmanın ne zaman olduğuna bakılır.
"use strict";

const VAD_HZ = 100;        // dilim/sn (RNNoise 48 kHz'de 480 örnek = 10 ms)
const VAD_SEARCH = 120;    // ±sn arama
const VAD_SCALES = [1, 25 / 23.976, 23.976 / 25, 25 / 24, 24 / 25, 24 / 23.976, 23.976 / 24];

// Konuşma olasılıkları subvad-isci.js işçilerinde hesaplanır (aynı anda birkaç parça).
// wins: [{ pcm: Float32Array mono, rate, t0 }]  ->  her biri için probs
async function vadProbsAll(wins) {
  const n = Math.max(1, Math.min(wins.length, 3, (navigator.hardwareConcurrency || 2) - 1));
  const workers = [];
  for (let i = 0; i < n; i++) workers.push(new Worker("subvad-isci.js"));
  try {
    const out = new Array(wins.length).fill(null);
    let next = 0;
    await Promise.all(workers.map((wk) => (async () => {
      while (next < wins.length) {
        const i = next++;
        const w = wins[i];
        out[i] = await new Promise((res, rej) => {
          wk.onmessage = (ev) => ev.data.error ? rej(new Error(ev.data.error)) : res(ev.data.probs);
          wk.onerror = (ev) => rej(new Error(ev.message || "işçi hatası"));
          // pcm kopyalanır (Whisper'a gerekirse asıl dizi sayfada kalsın)
          wk.postMessage({ id: i, pcm: w.pcm, rate: w.rate });
        });
      }
    })()));
    return out;
  } finally {
    for (const wk of workers) wk.terminate();
  }
}

// Olasılıkları ±1'e çevir. Kısa boşlukları kapat (kelime araları), çok kısa
// parlamaları at; altyazı satırları da cümle cümle sürer.
function vadSpeechSign(probs) {
  const n = probs.length;
  const on = new Uint8Array(n);
  // 50 ms'lik kayan ortalama, 0,5 eşik
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += probs[i] - (i >= 5 ? probs[i - 5] : 0);
    on[i] = s / Math.min(i + 1, 5) > 0.5 ? 1 : 0;
  }
  // 300 ms'den kısa boşlukları doldur
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (!on[i]) continue;
    if (last >= 0 && i - last > 1 && i - last <= 30) for (let k = last + 1; k < i; k++) on[k] = 1;
    last = i;
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = on[i] ? 1 : -1;
  return out;
}

// Yerinde, karmaşık, 2'nin kuvveti FFT (inv: ters, ölçeksiz).
function vadFft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inv ? 2 : -2) * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// Bir parçanın altyazı izi: [t0 - S, t0 + W + S) aralığı, +1 satır / -1 boş.
function vadSubSign(cues, scale, t0, len) {
  const S = VAD_SEARCH * VAD_HZ;
  const L = len + 2 * S;
  const a0 = t0 - VAD_SEARCH;
  const out = new Float64Array(L).fill(-1);
  for (const c of cues) {
    const st = c.start * scale, en = c.end * scale;
    if (en <= a0 || st >= a0 + L / VAD_HZ) continue;
    const i0 = Math.max(0, Math.round((st - a0) * VAD_HZ)), i1 = Math.min(L, Math.round((en - a0) * VAD_HZ));
    for (let i = i0; i < i1; i++) out[i] = 1;
  }
  return out;
}

// wins: [{ t0, probs }] (probs: vadProbs çıktısı). cues: kaydırmasız satırlar.
// Döner: { offset, scale, score, z, agree } ya da null (emin değil).
function vadSolve(wins, cues) {
  const S = VAD_SEARCH * VAD_HZ;
  const usable = [];
  for (const w of wins) {
    const sp = vadSpeechSign(w.probs);
    const speech = sp.reduce((n, x) => n + (x > 0 ? 1 : 0), 0);
    if (speech < 3 * VAD_HZ) continue; // 3 sn'den az konuşma: işe yaramaz
    const L = sp.length + 2 * S;
    let N = 1; while (N < L) N <<= 1;
    const re = new Float64Array(N), im = new Float64Array(N);
    re.set(sp);
    vadFft(re, im, false);
    usable.push({ t0: w.t0, len: sp.length, N, re, im });
  }
  if (!usable.length) return null;
  const total = usable.reduce((n, u) => n + u.len, 0);
  let best = null;
  for (const scale of VAD_SCALES) {
    const sum = new Float64Array(2 * S + 1);
    const per = [];
    for (const u of usable) {
      const c = vadSubSign(cues, scale, u.t0, u.len);
      const cr = new Float64Array(u.N), ci = new Float64Array(u.N);
      cr.set(c);
      vadFft(cr, ci, false);
      // conj(S) * C
      for (let i = 0; i < u.N; i++) {
        const ar = u.re[i], ai = -u.im[i], br = cr[i], bi = ci[i];
        cr[i] = ar * br - ai * bi; ci[i] = ar * bi + ai * br;
      }
      vadFft(cr, ci, true);
      // k = S - d*HZ  =>  d = (S - k) / HZ
      let pk = 0, pv = -Infinity;
      for (let k = 0; k <= 2 * S; k++) {
        const v = cr[k] / u.N;
        sum[k] += v;
        if (v > pv) { pv = v; pk = k; }
      }
      per.push((S - pk) / VAD_HZ);
    }
    let bk = 0;
    for (let k = 1; k <= 2 * S; k++) if (sum[k] > sum[bk]) bk = k;
    // Tepeden 2 sn'den uzak en iyi skor: ikinci aday.
    let second = -Infinity;
    for (let k = 0; k <= 2 * S; k++) if (Math.abs(k - bk) > 2 * VAD_HZ && sum[k] > second) second = sum[k];
    const offset = (S - bk) / VAD_HZ;
    const gap = (sum[bk] - second) / total;
    const r = {
      offset: Math.round(offset * 100) / 100,
      scale,
      score: sum[bk] / total,   // -1..1: uyuşan dilimler eksi uyuşmayanlar
      // Güven: ikinci adaya fark, ses uzunluğuyla (gürültü 1/√n küçülür) ölçeklenmiş.
      // Tears of Steel denemesinde doğru altyazı 2,1-2,4; rastgele altyazı en çok 1,0.
      conf: gap * Math.sqrt(total / VAD_HZ),
      agree: per.filter((p) => Math.abs(p - offset) <= 0.5).length,
      windows: usable.length,
    };
    // Kare hızı ölçeği ancak 1'den belirgin biçimde iyiyse seçilir. Birbirine
    // çok yakın ölçeklerde (25/23,976 ile 25/24 binde 1 farklı) listede önce
    // gelen, yani daha sık görülen kazanır; kısa seste ikisi neredeyse eşittir.
    if (!best || r.score > best.score + (best.scale === 1 ? 0.01 : 0.003)) best = r;
  }
  return best;
}

// Emin olunacak kadar net mi?
function vadConfident(r) {
  return !!r && r.conf >= 1.3;
}

// Hepsi bir arada: wins: [{ pcm, rate, t0 }], cues: kaydırmasız satırlar.
async function vadSync(wins, cues) {
  const probs = await vadProbsAll(wins);
  const r = vadSolve(wins.map((w, i) => ({ t0: w.t0, probs: probs[i] })), cues);
  return vadConfident(r) ? r : null;
}
