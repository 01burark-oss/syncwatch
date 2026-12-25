// Tarayıcının çalamadığı AC3 / E-AC3 / DTS / TrueHD sesi uygulama içinde çözüp çalar.
// Diğer biçimlerde (MP2, ALAC, WMA, ADPCM, WavPack, TTA, Speex ...) sesi ffoynat.js'teki
// FFmpeg çözer (FfSes).
// Video sessiz oynar; ses dosyadan ayrıca okunur (mediabunny), WASM ile çözülür
// ve Web Audio ile videonun saatine bağlı çalınır. Kitaplıklar yalnızca böyle
// bir dosya açılınca, yalnızca gereken çözücü yüklenir. Cihazdaki dosyada da
// inerken izlenen akışta da çalışır.
const SC_AHEAD = 1.2;   // sn: en fazla bu kadar ileriyi sıraya koy
const SC_DRIFT = 0.12;  // sn: ses videodan bu kadar saparsa yeniden hizala
const SC_CHUNK = 0.2;   // sn: kısa çözülen parçalar bu uzunlukta birleştirilip çalınır
let scLibs = null;      // kitaplıkların yüklenme sözü
let scCtx = null;
let scGain = null;
let sc = null;          // açık oturum
let scProbe = null;     // akışta "ses geliyor mu" yoklaması
let scWarned = null;    // akış için gösterdiğimiz uyarı (kaynak değişince kalkar)
let scOther = "";       // son denemede çalınamayan ses izinin biçimi

function scDiag(t) { try { if (typeof diag === "function") diag("ses çözücü: " + t); } catch {} }

function scScript(src) {
  return new Promise((res, rej) => {
    const el = document.createElement("script");
    el.src = src;
    el.onload = res;
    el.onerror = () => rej(new Error("yüklenemedi " + src));
    document.head.appendChild(el);
  });
}
// Ses biçimi -> çözücü eklentisi (web/vendor/mediabunny/, hepsi FFmpeg tabanlı).
const SC_EXT = {
  ac3: ["mediabunny-ac3", "MediabunnyAc3", "registerAc3Decoder"],
  eac3: ["mediabunny-ac3", "MediabunnyAc3", "registerAc3Decoder"],
  dts: ["mediabunny-dts", "MediabunnyDts", "registerDtsDecoder"],
  truehd: ["mediabunny-truehd", "MediabunnyTrueHd", "registerTrueHdDecoder"],
};
const scExtLoad = {};    // eklenti adı -> yüklenme sözü
// app.js'in bulduğu ad ("E-AC3", "DTS", "TrueHD") -> mediabunny'nin adı
function scCodecKey(name) { return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }

// Çekirdek kitaplığı, codec verilirse onun çözücüsünü de yükler.
function sesCozHazirla(codec) {
  if (!scLibs) {
    scLibs = scScript("vendor/mediabunny/mediabunny.min.js");
    scLibs.catch(() => { scLibs = null; });
  }
  const ext = codec && SC_EXT[scCodecKey(codec)];
  if (!ext) return scLibs;
  const [file, global, fn] = ext;
  if (!scExtLoad[file]) {
    scExtLoad[file] = scLibs.then(() => scScript(`vendor/mediabunny/${file}.min.js`)).then(() => { window[global][fn](); });
    scExtLoad[file].catch(() => { delete scExtLoad[file]; });
  }
  return scExtLoad[file];
}

// Kısa ses parçalarını tek bir tampona ekler.
function scJoin(list, len) {
  if (list.length === 1) return list[0].buffer;
  const b0 = list[0].buffer;
  const out = scCtx.createBuffer(b0.numberOfChannels, len, b0.sampleRate);
  for (let c = 0; c < b0.numberOfChannels; c++) {
    const d = out.getChannelData(c);
    let at = 0;
    for (const w of list) { d.set(w.buffer.getChannelData(c), at); at += w.buffer.length; }
  }
  return out;
}

// Web Audio 1, 2, 4 ve 6 kanalı hoparlöre göre karıştırır; 3, 5, 7, 8 kanalda
// yalnızca ilk ikisini tutar ve orta kanaldaki konuşma kaybolur. Bunları
// FFmpeg'in kanal sırasına göre 5.1'e katlayıp karıştırmayı ona bırakırız.
function scFold(buf) {
  const n = buf.numberOfChannels;
  if (n <= 2 || n === 4 || n === 6 || n > 8) return buf;
  const out = scCtx.createBuffer(6, buf.length, buf.sampleRate);
  const ch = (i) => buf.getChannelData(i);
  const put = (i, ...src) => {
    const d = out.getChannelData(i);
    const k = src.length > 1 ? Math.SQRT1_2 : 1;
    for (const c of src) { const a = ch(c); for (let j = 0; j < a.length; j++) d[j] += a[j] * k; }
  };
  put(0, 0); put(1, 1); put(2, 2);                       // ön sol, ön sağ, orta
  if (n === 5) { put(4, 3); put(5, 4); }                 // 5.0: arka sol / sağ
  if (n >= 7) put(3, 3);                                 // bas (LFE)
  if (n === 7) { put(4, 4, 5); put(5, 4, 6); }           // 6.1: arka orta iki yana
  if (n === 8) { put(4, 4, 6); put(5, 5, 7); }           // 7.1: arka + yan
  return out;
}

// Akış adresinden (uygulamanın swstream'i ya da /akis/v) bayt aralığı okur.
// Uygulama her yanıtta en fazla 1 MB verir; istenen aralık dolana kadar sürer.
function swAuxUrl(url) {
  try { const u = new URL(url, location.href); u.searchParams.set("aux", "1"); return u.href; } catch { return url; }
}
// Adres "aux=1" taşır: uygulama bunu yan okuma sayar (oynatılan yeri değiştirmez,
// uzun beklemez; TV önbelleği dağılıp görüntü donmasın).
function scUrlSource(url, size) {
  const ctrl = new AbortController();
  url = swAuxUrl(url);
  return new Mediabunny.CustomSource({
    getSize: () => size,
    read: async (start, end) => {
      const out = new Uint8Array(end - start);
      let got = 0, fails = 0;
      while (got < out.length) {
        let chunk = null;
        try {
          const r = await fetch(url, { headers: { Range: `bytes=${start + got}-${end - 1}` }, cache: "no-store", signal: ctrl.signal });
          if (r.status === 206 || (r.status === 200 && start + got === 0)) chunk = new Uint8Array(await r.arrayBuffer());
        } catch (e) { if (ctrl.signal.aborted) throw e; }
        if (!chunk || !chunk.length) {
          // O kısım henüz inmemiş olabilir: biraz bekleyip yeniden dene.
          if (++fails > 40) throw new Error("akış okunamadı");
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        fails = 0;
        const n = Math.min(chunk.length, out.length - got);
        out.set(chunk.subarray(0, n), got);
        got += n;
      }
      return out;
    },
    dispose: () => ctrl.abort(),
  });
}

function scPos(s) { return s.aMedia + (scCtx.currentTime - s.aCtx) * s.rate; }

function scStopNodes(s) {
  s.run++;
  for (const n of s.nodes) { try { n.node.onended = null; n.node.stop(); n.node.disconnect(); } catch {} }
  s.nodes = [];
  s.playing = false;
}

function scPlace(s, n) {
  const now = scCtx.currentTime;
  const when = s.aCtx + (n.ts - s.aMedia) / s.rate;
  const off = when < now ? (now - when) * s.rate : 0;
  if (off >= n.buf.duration - 0.002) return false;
  const node = scCtx.createBufferSource();
  node.buffer = n.buf;
  node.playbackRate.value = s.rate;
  node.connect(scGain);
  node.start(Math.max(when, now), off);
  node.onended = () => { const i = s.nodes.indexOf(n); if (i >= 0) s.nodes.splice(i, 1); try { node.disconnect(); } catch {} };
  n.node = node;
  n.when = when;
  return true;
}

// Videonun şu anki yerinden çalmaya başla (oynamıyorsa yalnızca sus).
async function scRun(s) {
  if (!s.sink || !scCtx) return; // hâlâ açılıyor (çözücü iniyor)
  scStopNodes(s);
  if (sc !== s || video.paused || video.seeking || video.ended || video.readyState < 3) return;
  const run = s.run;
  s.busy = run;
  s.rate = video.playbackRate || 1;
  if (scCtx.state !== "running") { try { await scCtx.resume(); } catch {} }
  let first = true;
  let pend = [], pendLen = 0;
  const flush = () => {
    if (!pend.length) return;
    const n = { buf: scFold(scJoin(pend, pendLen)), ts: pend[0].timestamp };
    pend = []; pendLen = 0;
    if (scPlace(s, n)) s.nodes.push(n);
  };
  try {
    for await (const w of s.sink.buffers(Math.max(0, video.currentTime - 0.05))) {
      if (sc !== s || s.run !== run) return;
      if (first) {
        // Çözme süresince video ilerledi: saati ilk ses geldiği anda kur.
        first = false;
        s.aMedia = video.currentTime;
        s.aCtx = scCtx.currentTime + 0.03;
        s.playing = true;
        if (!s.heard) { s.heard = true; scDiag(`çalıyor ${s.codec} ${w.buffer.numberOfChannels}k ${w.buffer.sampleRate}Hz`); }
      }
      // TrueHD parçaları çok kısa (40 örnek): ardışık olanları birleştirip öyle çal.
      const last = pend[pend.length - 1];
      if (last && (last.buffer.numberOfChannels !== w.buffer.numberOfChannels || last.buffer.sampleRate !== w.buffer.sampleRate
        || Math.abs(last.timestamp + last.duration - w.timestamp) > 0.002)) flush();
      pend.push(w);
      pendLen += w.buffer.length;
      if (pendLen >= w.buffer.sampleRate * SC_CHUNK) flush();
      while (w.timestamp - scPos(s) > SC_AHEAD) {
        await new Promise((r) => setTimeout(r, 80));
        if (sc !== s || s.run !== run) return;
      }
    }
    if (sc === s && s.run === run) flush();
  } catch (e) {
    if (sc === s && s.run === run) {
      scDiag("okuma hatası " + (e && e.message));
      // Geçici olabilir (ör. o kısım inmedi): biraz sonra yeniden dene.
      s.playing = false;
      setTimeout(() => { if (sc === s && s.run === run) scRun(s); }, 2000);
    }
  }
}

// Senkron döngüsünün küçük hız ayarları: sırada bekleyen parçaları yeni hıza göre yeniden diz.
function scRate(s) {
  const rate = video.playbackRate || 1;
  if (!s.playing || rate === s.rate) return;
  const now = scCtx.currentTime;
  s.aMedia = scPos(s);
  s.aCtx = now;
  s.rate = rate;
  for (const n of s.nodes) {
    if (n.when <= now) { try { n.node.playbackRate.value = rate; } catch {} continue; }
    try { n.node.onended = null; n.node.stop(); n.node.disconnect(); } catch {}
    n.dead = !scPlace(s, n);
  }
  s.nodes = s.nodes.filter((n) => !n.dead);
}

function scVolume() {
  if (scGain) scGain.gain.value = video.muted ? 0 : video.volume;
}

function sesCozKapat() {
  const s = sc;
  if (!s) return;
  sc = null;
  scStopNodes(s);
  try { s.input.dispose(); } catch {}
}

// mediabunny'nin tanımadığı ses biçimi: FFmpeg ile yalnızca sesi çöz.
async function scFf(src) {
  if (!window.FfSes) return null;
  const f = new FfSes(src.file || swAuxUrl(src.url), src.file ? src.file.name : "", src.size || 0);
  try { f.bilgi = (await f.ready).bilgi; return f; } catch (e) { scDiag("FFmpeg " + (e && e.message)); f.dispose(); return null; }
}

// src: { file } ya da { url, size }. Ses çalınabiliyorsa true döner.
async function sesCoz(src) {
  if (!window.AudioContext && !window.webkitAudioContext) return false;
  const key = src.file || src.url;
  if (sc && sc.key === key) return true;
  sesCozKapat();
  scOther = "";
  const s = sc = { key, nodes: [], run: 0, playing: false, rate: 1, aMedia: 0, aCtx: 0, input: null, sink: null, codec: "" };
  try {
    await sesCozHazirla();
    if (sc !== s) return false;
    const source = src.file ? new Mediabunny.BlobSource(src.file) : scUrlSource(src.url, src.size);
    s.input = new Mediabunny.Input({ source, formats: Mediabunny.ALL_FORMATS });
    const tracks = await s.input.getAudioTracks();
    // Dosyadaki sıraya göre (ilk iz genelde varsayılan dil) çözebildiğimiz ilk iz.
    let track = null;
    for (const t of tracks) {
      if (!SC_EXT[t.codec]) continue;
      try { await sesCozHazirla(t.codec); } catch (e) { scDiag("çözücü yüklenemedi " + t.codec); continue; }
      if (sc !== s) break;
      if (await t.canDecode()) { track = t; break; }
    }
    if (sc !== s) { try { s.input.dispose(); } catch {} return false; }
    let ff = null;
    if (!track && tracks.length) {
      ff = await scFf(src);
      if (sc !== s) { if (ff) ff.dispose(); return false; }
    }
    if (!track && !ff) {
      scDiag("uygun ses izi yok: " + tracks.map((t) => t.codec).join(","));
      scOther = tracks.length ? String(tracks[0].codec || "bilinmeyen") : "";
      sc = null;
      try { s.input.dispose(); } catch {}
      return false;
    }
    if (ff) {
      try { s.input.dispose(); } catch {}
      s.input = s.sink = ff;
      s.codec = ff.bilgi;
    } else {
      s.codec = track.codec;
      s.sink = new Mediabunny.AudioBufferSink(track);
    }
    if (!scCtx) {
      scCtx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "playback" });
      scGain = scCtx.createGain();
      scGain.connect(scCtx.destination);
    }
    scVolume();
    scRun(s);
    return true;
  } catch (e) {
    scDiag("açılamadı " + (e && e.message));
    if (sc === s) sc = null;
    try { s.input && s.input.dispose(); } catch {}
    return false;
  }
}

for (const ev of ["playing", "seeked"]) video.addEventListener(ev, () => { if (sc) scRun(sc); });
for (const ev of ["pause", "waiting", "seeking", "ended"]) video.addEventListener(ev, () => { if (sc) scStopNodes(sc); });
video.addEventListener("ratechange", () => { if (sc) scRate(sc); });
video.addEventListener("volumechange", scVolume);
video.addEventListener("timeupdate", () => {
  const s = sc;
  if (s) {
    if (video.paused || video.seeking) return;
    // Ses hiç başlamadıysa (ör. tarayıcı ilk dokunuşu bekliyordu) ya da kaydıysa yeniden hizala.
    if (!s.playing) { if (s.busy !== s.run) scRun(s); return; }
    if (scCtx.state !== "running") { scCtx.resume().catch(() => {}); return; }
    if (Math.abs(scPos(s) - video.currentTime) > SC_DRIFT) scRun(s);
    return;
  }
  scStreamCheck();
});
// Ses motoru kullanıcı dokunmadan açılmayabilir: ilk dokunuşta aç.
document.addEventListener("pointerdown", () => { if (sc && scCtx && scCtx.state !== "running") scCtx.resume().catch(() => {}); }, true);

// Kaynak değişti (başka dosya, link, kapatma): eski oturumu bırak.
function scSameSource() {
  if (!sc) return false;
  if (typeof sc.key !== "string") return typeof myFileObj !== "undefined" && myFileObj === sc.key;
  const cur = video.currentSrc || video.src || "";
  return typeof linkMode !== "undefined" && linkMode === "stream" && cur.split("?")[0] === sc.key.split("?")[0];
}
video.addEventListener("emptied", () => {
  scProbe = null;
  if (scWarned && codecWarn === scWarned) { codecWarn = null; scWarned = null; if (typeof checkFiles === "function") checkFiles(); }
  setTimeout(() => { if (sc && !scSameSource()) sesCozKapat(); }, 0); });
video.addEventListener("loadedmetadata", () => { scProbe = null; if (sc && !scSameSource()) sesCozKapat(); });

// İnerken izlenen akışta dosya nesnesi yok: birkaç saniye oynadıktan sonra
// tarayıcı hiç ses çözmediyse sesi akış adresinden okuyup çalmayı dene.
function scStreamCheck() {
  if (typeof linkMode === "undefined" || linkMode !== "stream" || video.paused) return;
  if (!("webkitAudioDecodedByteCount" in video)) return;
  const cur = video.currentSrc || video.src || "";
  if (!/^https?:/.test(cur)) return;
  const base = cur.split("?")[0];
  if (!scProbe || scProbe.base !== base) { scProbe = { base, from: video.currentTime, done: false }; return; }
  if (scProbe.done || video.currentTime - scProbe.from < 1.5) return;
  scProbe.done = true;
  if (video.webkitAudioDecodedByteCount !== 0 || !(video.webkitVideoDecodedByteCount > 0)) return;
  const size = (typeof tStream !== "undefined" && tStream && tStream.size) || (typeof dls !== "undefined" && dls && dls.size) || 0;
  if (!size) return;
  const probe = scProbe;
  sesCoz({ url: `${base}?n=ses&aux=1`, size }).then((ok) => {
    if (ok || scProbe !== probe || !scOther) return; // ses izi hiç yoksa uyarma
    scDiag("akışta ses çalınamıyor " + scOther);
    if (typeof setCodecWarn === "function") {
      setCodecWarn(`Bu videonun sesi (${scOther.toUpperCase()}) bu tarayıcıda çalınamıyor: görüntü oynar ama ses gelmez. Sesli izlemek için sesi AAC olan bir sürüm kullan.`, null);
      scWarned = codecWarn;
    }
  });
}
