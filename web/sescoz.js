// Tarayıcının çalamadığı AC3 / E-AC3 sesi uygulama içinde çözüp çalar.
// Video sessiz oynar; ses dosyadan ayrıca okunur (mediabunny), WASM ile çözülür
// ve Web Audio ile videonun saatine bağlı çalınır. Kitaplıklar yalnızca böyle
// bir dosya açılınca yüklenir. Cihazdaki dosyada da inerken izlenen akışta da çalışır.
const SC_AHEAD = 1.2;   // sn: en fazla bu kadar ileriyi sıraya koy
const SC_DRIFT = 0.12;  // sn: ses videodan bu kadar saparsa yeniden hizala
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
function sesCozHazirla() {
  if (!scLibs) {
    scLibs = (async () => {
      await scScript("vendor/mediabunny/mediabunny.min.js");
      await scScript("vendor/mediabunny/mediabunny-ac3.min.js");
      MediabunnyAc3.registerAc3Decoder();
    })();
    scLibs.catch(() => { scLibs = null; });
  }
  return scLibs;
}

// Akış adresinden (uygulamanın swstream'i ya da /akis/v) bayt aralığı okur.
// Uygulama her yanıtta en fazla 1 MB verir; istenen aralık dolana kadar sürer.
// Adres "aux=1" taşır: uygulama bunu yan okuma sayar (oynatılan yeri değiştirmez,
// uzun beklemez; TV önbelleği dağılıp görüntü donmasın).
function scUrlSource(url, size) {
  const ctrl = new AbortController();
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
  scStopNodes(s);
  if (sc !== s || video.paused || video.seeking || video.ended || video.readyState < 3) return;
  const run = s.run;
  s.busy = run;
  s.rate = video.playbackRate || 1;
  if (scCtx.state !== "running") { try { await scCtx.resume(); } catch {} }
  let first = true;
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
      const n = { buf: w.buffer, ts: w.timestamp };
      if (scPlace(s, n)) s.nodes.push(n);
      while (w.timestamp - scPos(s) > SC_AHEAD) {
        await new Promise((r) => setTimeout(r, 80));
        if (sc !== s || s.run !== run) return;
      }
    }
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
    let track = null;
    for (const t of tracks) {
      if ((t.codec === "ac3" || t.codec === "eac3") && await t.canDecode()) { track = t; break; }
    }
    if (sc !== s) { try { s.input.dispose(); } catch {} return false; }
    if (!track) {
      scDiag("uygun ses izi yok: " + tracks.map((t) => t.codec).join(","));
      scOther = tracks.length ? String(tracks[0].codec || "bilinmeyen") : "";
      sc = null;
      try { s.input.dispose(); } catch {}
      return false;
    }
    s.codec = track.codec;
    s.sink = new Mediabunny.AudioBufferSink(track);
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
