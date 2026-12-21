// .ass / .ssa altyazıları gerçek haliyle (renk, konum, yazı tipi, efekt) çizer.
// Çizim JASSUB'la (libass'ın tarayıcı sürümü, web/vendor/jassub/) videonun
// üstündeki bir tuvalde yapılır. Kitaplık (~2 MB) yalnızca böyle bir altyazı
// açılınca yüklenir. Desteklenmeyen tarayıcıda düz yazı katmanı (subLayer) kalır.
// Videodaki (MKV) yazı tipleri varsa onlar kullanılır; yoksa kitaplığın
// varsayılan yazı tipi (Liberation Sans, Türkçe harfler var).
//
// app.js'teki video'yu kullanır.
"use strict";

const ASS_BASE = new URL("vendor/jassub/", document.baseURI).href;
let assMod = null;
let assInst = null;     // açık JASSUB
let assReady = false;
let assQueue = [];      // hazır olmadan gelen MKV satırları
let assRun = 0;         // her açılışta artar (eski açılışın işleri bırakılır)
let assFontsAdded = null;

function assSupported() {
  return typeof OffscreenCanvas !== "undefined" && typeof Worker !== "undefined" && typeof WebAssembly === "object"
    && "transferControlToOffscreen" in HTMLCanvasElement.prototype && "requestVideoFrameCallback" in HTMLVideoElement.prototype;
}

// content: ASS metninin tamamı (ya da MKV izinin başlığı, satırlar sonra assChunk ile gelir).
async function assShow(content) {
  assHide();
  if (!assSupported()) return false;
  const run = ++assRun;
  try {
    if (!assMod) assMod = import(ASS_BASE + "jassub.js");
    const JASSUB = (await assMod).default;
    if (run !== assRun) return false;
    const inst = new JASSUB({
      video,
      subContent: content,
      workerUrl: ASS_BASE + "worker.js",
      wasmUrl: ASS_BASE + "jassub-worker.wasm",
      wasmWorkerUrl: ASS_BASE + "jassub-worker.js",
      modernWasmUrl: ASS_BASE + "jassub-worker-modern.wasm",
      modernWasmWorkerUrl: ASS_BASE + "jassub-worker-modern.js",
      // Varsayılan yazı tipi baştan yüklenir: dosyadaki yazı tipi yoksa yerine o
      // kullanılır (sonradan yüklenirse duraklatılmış videoda yazı hiç çıkmıyordu).
      fonts: [ASS_BASE + "default.woff2"],
      availableFonts: { "liberation sans": ASS_BASE + "default.woff2" },
      defaultFont: "liberation sans",
      queryFonts: false,
      // TV: yazılar en fazla 720 satırlık tuvalde çizilir (1080'de zayıf işlemci her karede
      // daha çok piksel çiziyor, video takılıyordu). Ekranda büyütülür, fark pek görünmez.
      ...(document.documentElement.classList.contains("tv") ? { maxRenderHeight: 720, prescaleHeightLimit: 720 } : {}),
    });
    assInst = inst;
    inst._canvas.classList.add("assLayer");
    await inst.ready;
    if (run !== assRun) return false;
    assReady = true;
    const q = assQueue; assQueue = [];
    for (const ev of q) assChunk(ev);
    assApply();
    if (!assInst._lastDemandTime) assRepaint();
    return true;
  } catch (err) {
    console.warn("ass çizici açılamadı", err);
    if (run === assRun) assHide();
    return false;
  }
}

function assHide() {
  assRun++;
  assReady = false;
  assQueue = [];
  assFontsAdded = null;
  const inst = assInst;
  assInst = null;
  document.documentElement.classList.remove("assOn");
  if (inst) inst.destroy().catch(() => {});
}

// MKV'den gelen tek satır (ReadOrder,Layer,Style,… biçiminde).
function assChunk(ev) {
  if (!assInst) return;
  if (!assReady) { assQueue.push(ev); return; }
  assInst.renderer.processChunk(ev.data, ev.startMs, ev.durMs).catch(() => {});
}

async function assAddFonts(key, list) {
  if (!assInst || !list || !list.length || assFontsAdded === key) return;
  const run = assRun;
  try {
    await assInst.ready;
    if (run !== assRun) return;
    assFontsAdded = key;
    await assInst.renderer.addFonts(list.map((x) => x.slice()));
    assRepaint();
  } catch (err) { console.warn("ass yazı tipi", err); }
}

// Kaydırma, göster/gizle: subs.js çağırır.
function assApply() {
  if (!assInst) return;
  const on = assReady && subOn;
  document.documentElement.classList.toggle("assOn", on);
  assInst._canvas.hidden = !subOn;
  const off = -subOffset;
  if (assInst.timeOffset !== off) { assInst.timeOffset = off; assRepaint(); }
}
function assRepaint() {
  if (!assInst || !assReady) return;
  // Video dururken açılan altyazıya hiç kare olayı gelmez: durulan yerin yazısını biz çizdiririz.
  const at = assInst._lastDemandTime || (video.videoWidth
    ? { mediaTime: video.currentTime, width: video.videoWidth, height: video.videoHeight, expectedDisplayTime: performance.now() } : null);
  if (at) assInst.manualRender(at, true).catch(() => {});
}

// ---------- ASS metni ----------
function assTime(s) {
  const m = String(s).trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+(m[4] || "0").padEnd(3, "0")) / 1000;
}
function assFmtTime(t) {
  t = Math.max(0, t);
  const cs = Math.round(t * 100);
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s = Math.floor(cs / 100) % 60, c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}
// Çizim komutlarını ({\p1}) ve etiketleri at, düz yazıya çevir (küçük pencere,
// eşitleme ve desteklemeyen tarayıcılar için).
function assPlain(t) {
  if (/\{[^}]*\\p[1-9]/.test(t)) return "";
  return String(t).replace(/\{[^}]*\}/g, "").replace(/\\N/gi, "\n").replace(/\\h/g, " ").replace(/[ \t]+\n/g, "\n").trim();
}
function assIs(name, text) {
  return /\.(ass|ssa)$/i.test(name || "") || /^\s*\[Script Info\]/i.test(text.replace(/^\uFEFF/, "").slice(0, 200));
}
// Dialogue satırlarından [{start, end, text}].
function assCues(text) {
  const out = [];
  let fmt = null;
  let inEv = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) { inEv = /^\[events\]$/i.test(line); continue; }
    if (!inEv) continue;
    if (/^Format:/i.test(line)) { fmt = line.slice(7).split(",").map((x) => x.trim().toLowerCase()); continue; }
    if (!/^Dialogue:/i.test(line)) continue;
    const f = fmt || ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
    const parts = line.slice(9).split(",");
    const head = parts.slice(0, f.length - 1);
    const body = parts.slice(f.length - 1).join(",");
    const start = assTime(head[f.indexOf("start")]), end = assTime(head[f.indexOf("end")]);
    if (!(end > start)) continue;
    const t = assPlain(body);
    if (t) out.push({ start, end, text: t });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}
// MKV satırı (ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text) -> düz yazı.
function assChunkText(data) {
  const parts = data.split(",");
  return assPlain(parts.slice(8).join(","));
}
// Kare hızı düzeltmesi: tüm satır zamanlarını ölçekle.
function assRescale(text, scale) {
  let fmt = null, inEv = false;
  return text.split(/\r?\n/).map((raw) => {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) { inEv = /^\[events\]$/i.test(line); return raw; }
    if (!inEv) return raw;
    if (/^Format:/i.test(line)) { fmt = line.slice(7).split(",").map((x) => x.trim().toLowerCase()); return raw; }
    const m = raw.match(/^(\s*(?:Dialogue|Comment):\s*)(.*)$/i);
    if (!m) return raw;
    const f = fmt || ["layer", "start", "end"];
    const parts = m[2].split(",");
    for (const k of ["start", "end"]) {
      const i = f.indexOf(k);
      const t = assTime(parts[i]);
      if (i >= 0 && !isNaN(t)) parts[i] = assFmtTime(t * scale);
    }
    return m[1] + parts.join(",");
  }).join("\n");
}
// MKV izinin başlığında [Events] yoksa ekle (libass satırları ona göre okur).
function assHeader(h) {
  let s = String(h || "").replace(/^\uFEFF/, "");
  if (!/\[Script Info\]/i.test(s)) s = "[Script Info]\nScriptType: v4.00+\n" + s;
  if (!/\[Events\]/i.test(s)) s += "\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n";
  return s;
}

// ---------- Odaya gönderirken sıkıştırma ----------
async function assPack(text) {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const b = new Uint8Array(await new Response(s).arrayBuffer());
  let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function assUnpack(b64) {
  const bin = atob(b64);
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  const s = new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(s).text();
}
