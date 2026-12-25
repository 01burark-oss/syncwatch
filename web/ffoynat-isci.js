// ffoynat.js'in işçisi (Web Worker): dosyayı FFmpeg'in kendi okuyucularıyla açar,
// görüntü ve ses karelerini istendikçe çözüp sayfaya yollar.
// Kitaplık: web/vendor/ffmpeg (scripts/ffmpeg-wasm ile derlenir, LGPL).
let M = null;             // ffoku.wasm
let src = null;           // File/Blob ya da adres
let size = 0;
let gen = 0;              // sarma sayacı: eski istekler ve kareler ayırt edilsin
let credit = 0;           // sayfanın alabileceği görüntü karesi
let until = 0;            // sesi bu ana (sn) kadar hazırla
let vEof = false, aEof = true, aEnd = 0;
let looping = false;

// ---------- Okuma (eşzamanlı) ----------
const BLOCK = 1048576;
const blocks = new Map(); // blok no -> Uint8Array (en son kullanılanlar)
const reader = new FileReaderSync();
// İşçiyi uyut (okuma eşzamanlı olduğu için setTimeout kullanılamaz).
let cell = null;
function nap(ms) {
  try {
    if (!cell) cell = new Int32Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer);
    Atomics.wait(cell, 0, 0, ms);
  } catch { const t = performance.now() + ms; while (performance.now() < t); }
}
function fetchRange(a, b) {
  const stop = Date.now() + (size ? 60000 : 20000); // hiç okunamıyorsa çabuk vazgeç
  for (let wait = 100; ; wait = Math.min(wait * 2, 800)) {
    let x = null;
    try {
      x = new XMLHttpRequest();
      x.open("GET", src, false);
      x.responseType = "arraybuffer";
      x.setRequestHeader("Range", `bytes=${a}-${b - 1}`);
      x.send();
    } catch { x = null; }
    if (x && x.status === 206) {
      const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(x.getResponseHeader("content-range") || "");
      if (m) size = Number(m[3]);
      return new Uint8Array(x.response);
    }
    if (x && x.status === 200) { // aralık desteklenmiyor: tamamı geldi
      src = new Blob([x.response]);
      size = src.size;
      return new Uint8Array(x.response).subarray(a, b);
    }
    if (x && x.status === 416) return new Uint8Array(0);
    if (Date.now() > stop) throw new Error("okunamadı " + (x ? x.status : "ağ"));
    nap(wait); // henüz inmemiş kısım (503) ya da ağ hatası
  }
}
function range(a, b) {
  if (typeof src !== "string") return new Uint8Array(reader.readAsArrayBuffer(src.slice(a, b)));
  // Akış sunucuları istenenden az verebilir: kalanını yeniden iste.
  let got = fetchRange(a, b);
  while (got.length && a + got.length < Math.min(b, size)) {
    const more = fetchRange(a + got.length, b);
    if (!more.length) break;
    const all = new Uint8Array(got.length + more.length);
    all.set(got); all.set(more, got.length);
    got = all;
  }
  return got;
}
function read(pos, ptr, n) {
  if (size && pos >= size) return 0;
  const k = Math.floor(pos / BLOCK);
  let b = blocks.get(k);
  if (b) blocks.delete(k);
  else {
    try { b = range(k * BLOCK, size ? Math.min((k + 1) * BLOCK, size) : (k + 1) * BLOCK); } catch { return -1; }
    if (blocks.size >= 12) blocks.delete(blocks.keys().next().value);
  }
  blocks.set(k, b);
  const off = pos - k * BLOCK;
  const len = Math.min(n, b.length - off);
  if (len <= 0) return 0;
  M.HEAPU8.set(b.subarray(off, off + len), ptr);
  return len;
}

// ---------- Kareler ----------
const MATRIX = { 1: "bt709", 5: "bt470bg", 6: "smpte170m", 9: "bt2020-ncl" };
function videoStep() {
  const r = M._ff_video();
  if (r <= 0) { vEof = true; postMessage({ t: "vson", gen }); return; }
  const w = M._ff_vw(), h = M._ff_vh();
  const p = [0, 1, 2].map((i) => M._ff_vplane(i)), s = [0, 1, 2].map((i) => M._ff_vstride(i));
  const pts = M._ff_vpts();
  const frame = new VideoFrame(M.HEAPU8.subarray(p[0], p[2] + s[2] * (h / 2)), {
    format: "I420", codedWidth: w, codedHeight: h, timestamp: Math.round(pts * 1e6),
    layout: p.map((x, i) => ({ offset: x - p[0], stride: s[i] })),
    colorSpace: { matrix: MATRIX[M._ff_vmatrix()] || (h >= 720 ? "bt709" : "smpte170m"), primaries: "bt709", transfer: "bt709", fullRange: !!M._ff_vfull() },
  });
  credit--;
  postMessage({ t: "v", gen, pts, frame }, [frame]);
}
function audioStep() {
  // Küçük parçaları ~0,2 sn'de birleştir.
  const L = [], R = [];
  let n = 0, pts = 0;
  while (n < 9600) {
    const k = M._ff_audio();
    if (k <= 0) { aEof = true; break; }
    const a = M._ff_apts();
    if (!n) pts = a;
    const l = M._ff_abuf(0) >> 2, r = M._ff_abuf(1) >> 2;
    L.push(M.HEAPF32.slice(l, l + k)); R.push(M.HEAPF32.slice(r, r + k));
    n += k;
    aEnd = a + k / 48000;
  }
  if (n) {
    const l = new Float32Array(n), r = new Float32Array(n);
    let o = 0;
    L.forEach((x, i) => { l.set(x, o); r.set(R[i], o); o += x.length; });
    postMessage({ t: "a", gen, pts, n, l, r }, [l.buffer, r.buffer]);
  }
  if (aEof) postMessage({ t: "ason", gen });
}

// Her adımdan sonra sayfadan gelen iletiler (sarma, kapatma) okunabilsin.
const chan = new MessageChannel();
chan.port1.onmessage = () => { looping = false; step(); };
function kick() { if (!looping) { looping = true; chan.port2.postMessage(0); } }
function step() {
  if (!M) return;
  try {
    if (!aEof && aEnd < until) audioStep();
    else if (!vEof && credit > 0) videoStep();
    else return;
  } catch (err) { postMessage({ t: "hata", text: String(err && err.message || err) }); M = null; return; }
  kick();
}

async function open(m) {
  src = m.src;
  size = m.size || 0;
  importScripts(m.base + "/ffoku.js");
  const mod = await ffokuModul({ locateFile: (f) => m.base + "/" + f, oku: read, boyut: () => size, printErr: () => {}, print: () => {} });
  M = mod;
  if (typeof src === "string") { blocks.set(0, range(0, BLOCK)); if (!size) size = blocks.get(0).length; }
  else size = src.size;
  const name = M._malloc(1024);
  M.stringToUTF8(m.name || "video", name, 1024);
  const r = M._ff_open(name, m.yalnizSes ? 1 : 0);
  if (r < 0) throw new Error(M.UTF8ToString(M._ff_err(r)));
  aEof = !M._ff_has_audio();
  if (m.yalnizSes) { vEof = true; postMessage({ t: "acildi", bilgi: M.UTF8ToString(M._ff_info()) }); return; }
  // Süre yazmıyor (yarıda kalmış kayıt): cihazdaki dosyada baştan sona bakıp bul.
  if (!(M._ff_duration() > 0) && typeof src !== "string") M._ff_scan(20000);
  postMessage({ t: "acildi", w: M._ff_width(), h: M._ff_height(), sar: M._ff_sar(), rot: M._ff_rotation(), dur: M._ff_duration(),
    ses: !aEof, sesVar: M._ff_audio_streams() > 0, bilgi: M.UTF8ToString(M._ff_info()) });
}

onmessage = (e) => {
  const m = e.data;
  if (m.t === "ac") { open(m).catch((err) => postMessage({ t: "acilamadi", text: String(err && err.message || err) })); return; }
  if (!M) return;
  if (m.t === "sar") {
    postMessage({ t: "sariyor", gen: m.gen });
    gen = m.gen;
    try { M._ff_seek(m.at); } catch (err) { postMessage({ t: "hata", text: String(err && err.message || err) }); M = null; return; }
    vEof = !!m.yalnizSes; aEof = !M._ff_has_audio(); aEnd = m.at;
    credit = m.credit; until = m.until;
  } else if (m.t === "iste") {
    if (m.gen !== gen) return;
    credit += m.credit; until = m.until;
    if (m.acele != null) M._ff_hurry(m.acele);
  }
  kick();
};
