// ---------- Yedek oynatıcı ----------
// Tarayıcının kendi oynatıcısı bir videoyu açamazsa (HEVC/H.265 görüntüsü
// çözülemiyor, AVI, MPEG-TS, MPEG-2, eski DivX/Xvid, WMV kodekli MKV ...) aynı
// kaynak libmedia ile açılır: donanım çözücüsü varsa o (WebCodecs), yoksa
// FFmpeg'in WASM çözücüleri. Görüntü <video>'nun üstündeki bir tuvale çizilir,
// ses Web Audio'dan çalar.
//
// Uygulamanın geri kalanı bunu fark etmez: <video> öğesinin currentTime, paused,
// duration, play(), pause() ... alanları yedek oynatıcıya bağlanır, olaylar
// (loadedmetadata, timeupdate, seeked, ended ...) aynı şekilde gelir. Tarayıcının
// "açamadım" olayları (error, görüntüsüz loadedmetadata) uygulamaya ulaşmadan
// yakalanır; yedek de açamazsa aynı olay bu kez uygulamaya iletilir ve eski
// uyarı çıkar. Yeni bir kaynak verilince (video.src = ...) yedek kendiliğinden
// kapanır.
// Kütüphane: web/vendor/libmedia (LGPL-3.0), yalnızca gerektiğinde yüklenir.
(() => {
  const LM_BASE = "/vendor/libmedia/1.4.0-2";
  const video = document.getElementById("video");
  if (!video) return;
  const P_MEDIA = HTMLMediaElement.prototype;
  const P_VIDEO = HTMLVideoElement.prototype;
  const P_EL = Element.prototype;
  const srcDesc = Object.getOwnPropertyDescriptor(P_MEDIA, "src");

  // WASM SIMD + BigInt yoksa (çok eski tarayıcı) yedek denenmez.
  const supported = (() => {
    try {
      return typeof BigInt === "function" && typeof WebAssembly === "object"
        && WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch { return false; }
  })();

  // blob: adreslerinin hangi dosyaya ait olduğu (yedek dosyayı doğrudan okur).
  const blobs = new Map();
  const origCreate = URL.createObjectURL.bind(URL);
  const origRevoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = function (o) {
    const u = origCreate(o);
    if (o instanceof Blob && o.size > 1048576) {
      blobs.set(u, o);
      if (blobs.size > 30) blobs.delete(blobs.keys().next().value);
    }
    return u;
  };
  URL.revokeObjectURL = function (u) { blobs.delete(u); return origRevoke(u); };

  let mode = 0;      // 0: kapalı, 1: yedek deneniyor, 2: yedek oynatıyor
  let trySrc = "";   // denenen kaynağın adresi (deneme sürerken kaynak değişti mi?)
  let run = 0;       // her denemede artar (eski denemenin işleri bırakılır)
  let P = null;      // libmedia AVPlayer
  let AV = null;     // AVPlayer sınıfı
  let modP = null;
  let box = null;    // görüntünün çizildiği katman
  let st = null;     // yedeğin oynatma durumu
  let ro = null;
  let ticker = 0;
  let pipVid = null;

  const fire = (type) => video.dispatchEvent(new Event(type));
  const log = (t) => { console.info("yedek oynatıcı: " + t); try { if (typeof diag === "function") diag("yedek oynatıcı: " + t); } catch {} };

  // Tarayıcının açamadığı kaynaklar: dosyanın kendisi ya da adresi.
  function sourceOf() {
    const s = srcDesc.get.call(video) || video.currentSrc || "";
    if (!s) return null;
    if (s.startsWith("blob:")) {
      const b = blobs.get(s);
      return b ? { src: b, url: s, name: b.name || "" } : null; // MediaSource (hls.js) değil
    }
    if (!/^https?:/.test(s)) return null;
    return { src: s, url: s, name: decodeURIComponent((s.split("?")[0].split("/").pop()) || "") };
  }
  const extOf = (name) => ((String(name).match(/\.([a-z0-9]{2,5})$/i) || [, ""])[1]).toLowerCase();

  // Tarayıcının kendi olayları: yedek çalışırken uygulamaya hiç ulaşmaz.
  const EVENTS = ["loadstart", "progress", "suspend", "abort", "error", "emptied", "stalled", "loadedmetadata",
    "loadeddata", "canplay", "canplaythrough", "playing", "waiting", "seeking", "seeked", "ended",
    "durationchange", "timeupdate", "play", "pause", "ratechange", "resize", "volumechange"];
  const onNative = (e) => {
    if (!e.isTrusted) return;
    dropIfChanged();
    if (mode) { e.stopImmediatePropagation(); return; }
    if (!supported) return;
    const noPicture = e.type === "loadedmetadata" && !video.videoWidth && !video.videoHeight;
    if (e.type !== "error" && !noPicture) return;
    const s = sourceOf();
    if (!s) return;
    // Yalnızca ses dosyaları (mp3, m4a ...) için deneme.
    if (noPicture && /^(mp3|m4a|aac|flac|wav|ogg|oga|opus)$/.test(extOf(s.name))) return;
    e.stopImmediatePropagation();
    takeOver(s, e.type);
  };
  for (const t of EVENTS) video.addEventListener(t, onNative, true);

  async function loadLib() {
    if (!modP) modP = import(LM_BASE + "/avplayer.js").then((m) => (AV = m.default));
    return modP;
  }

  // Yedek açılırken başka bir video seçildiyse (ya da video kapatıldıysa) denemeyi bırak.
  function dropIfChanged() { if (mode === 1 && srcDesc.get.call(video) !== trySrc) stop(); }

  const msOf = (sec, bas) => BigInt(Math.round(sec * 1000 + bas));

  async function takeOver(s, why) {
    const my = ++run;
    mode = 1;
    trySrc = srcDesc.get.call(video);
    try { P_MEDIA.pause.call(video); } catch {}
    const t0 = performance.now();
    let p = null;
    let layer = null;
    try {
      await loadLib();
      dropIfChanged();
      if (my !== run) return;
      layer = document.createElement("div");
      layer.className = "yedekKatman";
      video.after(layer);
      box = layer;
      p = new AV({
        container: layer,
        wasmBaseUrl: location.origin + LM_BASE,
        enableHardware: true,
        enableWebGPU: false,
      });
      const ext = extOf(s.name);
      // Adresler kendi okuyucumuzla okunur: akış sunucuları (inerken izleme,
      // torrent) her istekte en fazla 1 MB verir, takılınca 503 döner.
      const src = typeof s.src === "string" ? urlLoader(s.src, ext) : s.src;
      await p.load(src, ext ? { ext } : {});
      dropIfChanged();
      if (my !== run) throw new Error("vazgeçildi");
      const vs = p.getStreams().find((x) => x.mediaType === "Video" && !(x.disposition & 0x400)); // kapak resmi değil
      if (!vs) throw new Error("görüntü izi yok");
      const cp = vs && vs.codecparProxy;
      const w = (cp && cp.width) || 0, h = (cp && cp.height) || 0;
      const dur = Number(p.getDuration()) / 1000;
      if (!w || !h || !(dur > 0)) throw new Error(`boyut/süre yok ${w}x${h} ${dur}`);
      // MPEG-TS'de zaman 0'dan başlamaz (Blu-ray'de 10 dk, yayın kaydında saatler
      // olabilir): libmedia'nın saatinden bu başlangıç düşülür. 1 sn'nin altını
      // libmedia da 0 sayar.
      let bas = Infinity;
      for (const x of p.getStreams()) {
        if (x.mediaType !== "Video" && x.mediaType !== "Audio") continue;
        const v = Number(x.startTime) * 1000 * x.timeBase.num / x.timeBase.den;
        if (v >= 0 && v < bas) bas = v; // eksi: bilinmiyor
      }
      if (!(bas >= 1000 && bas < Infinity)) bas = 0;
      // Çözücüyü şimdiden yükle ve ilk kareyi çiz: oda "oynat" deyince
      // beklemeden başlasın (yoksa ilk oynatmada takılma sayılıyordu).
      let warm = false;
      try {
        p.setVolume(0);
        await Promise.race([p.play().then(() => p.pause()).then(() => p.seek(msOf(0, bas))).then(() => { warm = true; }),
          new Promise((r) => setTimeout(r, 8000))]);
      } catch (err) { log("ısınma " + (err && err.message || err)); }
      dropIfChanged();
      if (my !== run) throw new Error("vazgeçildi");
      // Tarayıcının açamadığı kaynağı bırak (olayları zaten gizli).
      const srcStr = srcDesc.get.call(video);
      const vol = video.volume, muted = video.muted, rate = video.playbackRate || 1;
      mode = 2;
      P = p;
      st = { srcStr, w, h, dur, bas, paused: true, ended: false, seeking: false, seekTo: 0, pos: 0, started: warm,
        vol, muted, rate, seekGen: 0, q: Promise.resolve(), frame: 0, dirty: true, raf: 0 };
      P_EL.removeAttribute.call(video, "src");
      P_MEDIA.load.call(video);
      install();
      p.setVolume(muted ? 0 : vol);
      if (rate !== 1) p.setPlaybackRate(rate);
      p.on("ended", onEnded);
      p.on("error", (err) => log("hata " + (err && err.message || err)));
      p.on("firstVideoRendered", () => { if (P === p) { st.dirty = true; kickRvfc(); } });
      place();
      ro = new ResizeObserver(place);
      ro.observe(video);
      log(`açıldı (${why}) ${s.name.slice(-40)} ${w}x${h} ${Math.round(dur)}sn ${Math.round(performance.now() - t0)}ms${warm ? "" : " (ısınmadı)"}`);
      for (const t of ["loadstart", "durationchange", "loadedmetadata", "loadeddata", "canplay", "canplaythrough"]) fire(t);
    } catch (err) {
      if (p) p.destroy().catch(() => {});
      if (layer) layer.remove();
      dropIfChanged();
      if (my !== run) return;
      mode = 0;
      box = null;
      log(`açamadı (${why}) ${s.name.slice(-40)}: ${err && err.message || err}`);
      // Tarayıcının asıl olayı şimdi uygulamaya gitsin (eski uyarı çıkar).
      fire(why);
    }
  }

  // Adresten parça parça okuyan kaynak (libmedia CustomIOLoader).
  const IO_END = -1048576, IO_ERR = -2;
  const CH = 1048576;
  function urlLoader(url, ext) {
    const L = class extends AV.IOLoader.CustomIOLoader {
      constructor() { super(); this.pos = 0; this.total = 0; this.chunks = []; this.pending = new Map(); this.ctrl = new AbortController(); this.dead = false; }
      get ext() { return ext || ""; }
      get name() { return "yedek-url"; }
      async get(start, end) {
        let wait = 300;
        const until = Date.now() + 90000;
        for (;;) {
          if (this.dead) throw new Error("durdu");
          let r = null;
          try {
            r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal: this.ctrl.signal, cache: "no-store" });
          } catch (err) { if (this.dead) throw err; }
          if (r && r.status === 206) {
            const m = /bytes (\d+)-(\d+)\/(\d+|\*)/.exec(r.headers.get("content-range") || "");
            if (m && m[3] !== "*") this.total = Number(m[3]);
            const buf = new Uint8Array(await r.arrayBuffer());
            return { a: m ? Number(m[1]) : start, buf };
          }
          if (r && r.status === 200) { // aralık desteklenmiyor: tamamı geldi
            const buf = new Uint8Array(await r.arrayBuffer());
            this.total = buf.length;
            return { a: 0, buf };
          }
          if (r && r.status === 416) return { a: start, buf: new Uint8Array(0) };
          // 503 (henüz inmedi / sırası geçti) ya da ağ hatası: biraz bekleyip yeniden.
          if (Date.now() > until) throw new Error("okunamadı " + (r ? r.status : "ağ"));
          await new Promise((res) => setTimeout(res, wait));
          wait = Math.min(wait * 2, 3000);
        }
      }
      fetchChunk(start) {
        if (this.pending.has(start)) return this.pending.get(start);
        const job = this.get(start, start + CH - 1).then((c) => {
          this.pending.delete(start);
          if (c.buf.length) {
            this.chunks.push(c);
            if (this.chunks.length > 6) this.chunks.shift();
          }
          return c;
        }, (err) => { this.pending.delete(start); throw err; });
        this.pending.set(start, job);
        return job;
      }
      find(pos) { return this.chunks.find((c) => pos >= c.a && pos < c.a + c.buf.length); }
      async open() {
        try {
          const c = await this.fetchChunk(0);
          if (!this.total) this.total = c.buf.length;
          return 0;
        } catch { return IO_ERR; }
      }
      async read(buffer) {
        if (this.total && this.pos >= this.total) return IO_END;
        let c = this.find(this.pos);
        if (!c) {
          try {
            const al = Math.floor(this.pos / CH) * CH;
            c = await this.fetchChunk(al);
            if (!(this.pos >= c.a && this.pos < c.a + c.buf.length)) c = await this.fetchChunk(this.pos);
          } catch { return this.dead ? IO_END : IO_ERR; }
          if (!c.buf.length || !(this.pos >= c.a && this.pos < c.a + c.buf.length)) return IO_END;
        }
        const off = this.pos - c.a;
        const n = Math.min(buffer.length, c.buf.length - off);
        buffer.set(c.buf.subarray(off, off + n), 0);
        this.pos += n;
        // Sıradaki parçayı önceden iste.
        const next = c.a + c.buf.length;
        if (next < this.total && !this.find(next) && !this.pending.has(next)) this.fetchChunk(next).catch(() => {});
        return n;
      }
      async seek(pos) { this.pos = Number(pos); return 0; }
      async size() { return BigInt(this.total || 0); }
      async stop() { this.dead = true; try { this.ctrl.abort(); } catch {} }
    };
    return new L();
  }

  // Görüntü katmanı videonun kapladığı yere oturur (sohbet açılınca daralır vb.).
  function place() {
    if (!box) return;
    box.style.left = video.offsetLeft + "px";
    box.style.top = video.offsetTop + "px";
    box.style.width = video.offsetWidth + "px";
    box.style.height = video.offsetHeight + "px";
    try { if (P && video.offsetWidth && video.offsetHeight) P.resize(video.offsetWidth, video.offsetHeight); } catch {}
  }

  // ---------- <video> öğesinin yerine geçen alanlar ----------
  const curTime = () => {
    if (!st) return 0;
    if (st.seeking) return st.seekTo;
    if (st.ended) return st.dur;
    if (!st.started) return st.pos;
    const t = (Number(P.currentTime) - st.bas) / 1000;
    return isFinite(t) && t >= 0 ? Math.min(t, st.dur) : st.pos;
  };
  function op(fn) {
    const r = st.q.then(fn);
    st.q = r.catch(() => {});
    return r;
  }
  function tick(on) {
    clearInterval(ticker);
    if (st) { st.lastT = -1; st.still = 0; }
    ticker = on ? setInterval(() => {
      if (!st || st.paused) return;
      // Sona çok yakınken libmedia bazen "ended" demeden durur: saat 2 sn
      // ilerlemezse film bitmiş say.
      const t = curTime();
      if (!st.seeking && t >= st.dur - 1.5 && Math.abs(t - st.lastT) < 0.01) {
        if (++st.still >= 8) { onEnded(); return; }
      } else st.still = 0;
      st.lastT = t;
      fire("timeupdate");
    }, 250) : 0;
    kickRvfc();
  }
  function onEnded() {
    if (!st || st.ended) return;
    // Sarma sürerken gelen "ended" (sarma sona yakın bir yere düştü ve çözümleyici
    // dosya sonuna değdi) filmin bittiği anlamına gelmez; sarma kendi sonucunu verir.
    if (st.seeking) return;
    st.ended = true;
    st.paused = true;
    tick(false);
    fire("timeupdate");
    fire("pause");
    fire("ended");
  }
  function resumeAudio() {
    try {
      if (P && P.isSuspended && P.isSuspended()) P.resume();
      else if (AV && AV.audioContext && AV.audioContext.state === "suspended") AV.audioContext.resume();
    } catch {}
  }
  for (const t of ["pointerdown", "keydown", "touchend"]) document.addEventListener(t, () => { if (mode === 2) resumeAudio(); }, true);

  function play() {
    if (!st) return Promise.resolve();
    if (!st.paused) return Promise.resolve();
    const restart = st.ended;
    st.paused = false;
    fire("play");
    resumeAudio();
    const p = P;
    return op(async () => {
      if (P !== p) return;
      if (restart) { await p.seek(msOf(0, st.bas)); st.pos = 0; st.ended = false; }
      if (st.paused) return; // bu arada durduruldu
      await p.play();
      st.started = true;
      resumeAudio();
    }).then(() => {
      if (P !== p || st.paused) return;
      fire("playing");
      tick(true);
    }, (err) => {
      if (P !== p) return;
      st.paused = true;
      tick(false);
      fire("pause");
      throw err;
    });
  }
  function pause() {
    if (!st || st.paused) return;
    st.paused = true;
    tick(false);
    const p = P;
    op(async () => { if (P === p && st.started) { st.pos = curTime(); await p.pause(); } });
    fire("pause");
  }
  function seek(v) {
    if (!st) return;
    v = Math.max(0, Math.min(Number(v) || 0, st.dur));
    st.seekTo = v;
    st.seeking = true;
    st.ended = false;
    const g = ++st.seekGen;
    fire("seeking");
    const p = P;
    op(async () => {
      if (P !== p || g !== st.seekGen) return; // daha yeni bir sarma var
      await p.seek(msOf(v, st.bas));
      st.pos = v;
    }).catch((err) => log("sarma " + (err && err.message || err))).finally(() => {
      if (P !== p || g !== st.seekGen) return;
      st.seeking = false;
      st.dirty = true;
      fire("seeked");
      fire("timeupdate");
      kickRvfc();
    });
  }

  // requestVideoFrameCallback (JASSUB altyazıları bununla çizer): oynarken her
  // karede, dururken sarmadan sonra bir kez. İstekler yedek kapalıyken de burada
  // tutulur: kaynak yedeğe geçince ya da yedekten çıkınca bekleyen istek kaybolup
  // altyazı donmasın.
  const frames = new Map();
  let frameId = 0;
  function nativeFrame(id) {
    P_VIDEO.requestVideoFrameCallback.call(video, (now, meta) => {
      const cb = frames.get(id);
      if (mode === 2 || !cb) return;
      frames.delete(id);
      cb(now, meta);
    });
  }
  if ("requestVideoFrameCallback" in P_VIDEO) {
    video.requestVideoFrameCallback = (cb) => {
      const id = ++frameId;
      frames.set(id, cb);
      if (mode === 2) kickRvfc(); else nativeFrame(id);
      return id;
    };
    video.cancelVideoFrameCallback = (id) => { frames.delete(id); };
  }
  function kickRvfc() {
    if (!st || st.raf || !frames.size) return;
    st.raf = requestAnimationFrame((now) => {
      if (!st) return;
      st.raf = 0;
      if (!frames.size) return;
      if (st.paused && !st.dirty) return;
      st.dirty = false;
      const cbs = [...frames.values()];
      frames.clear();
      const meta = { presentationTime: now, expectedDisplayTime: now, width: st.w, height: st.h,
        mediaTime: curTime(), presentedFrames: ++st.frame, processingDuration: 0 };
      for (const cb of cbs) { try { cb(now, meta); } catch (err) { console.error(err); } }
      if (!st.paused) kickRvfc();
    });
  }

  // Tuvalden alınan akış bırakılınca durdurulur (yoksa tuval her karede boşuna kopyalanır).
  function pipStream(ms) {
    const old = pipVid && pipVid.srcObject;
    if (old && old !== ms) for (const t of old.getTracks()) t.stop();
    if (pipVid) pipVid.srcObject = ms;
  }
  // Küçük pencere: görüntü tuvalinden bir akış, ses zaten sayfadan çalıyor.
  async function pip() {
    const c = box && box.querySelector("canvas");
    if (!c || !c.captureStream) throw new DOMException("Küçük pencere yok", "NotSupportedError");
    if (!pipVid) {
      pipVid = document.createElement("video");
      pipVid.muted = true;
      pipVid.playsInline = true;
      pipVid.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0";
      document.body.appendChild(pipVid);
      pipVid.addEventListener("enterpictureinpicture", () => video.dispatchEvent(new Event("enterpictureinpicture")));
      pipVid.addEventListener("leavepictureinpicture", () => {
        video.dispatchEvent(new Event("leavepictureinpicture"));
        if (pipVid) pipStream(null);
      });
    }
    pipStream(c.captureStream(30));
    await pipVid.play();
    return pipVid.requestPictureInPicture();
  }

  const timeRanges = () => {
    const end = st ? st.dur : 0;
    return { length: end ? 1 : 0, start: () => 0, end: () => end };
  };
  const props = {
    currentTime: { get: curTime, set: seek },
    duration: { get: () => (st ? st.dur : NaN) },
    paused: { get: () => (st ? st.paused : true) },
    ended: { get: () => !!(st && st.ended) },
    seeking: { get: () => !!(st && st.seeking) },
    readyState: { get: () => 4 },
    networkState: { get: () => 1 },
    videoWidth: { get: () => (st ? st.w : 0) },
    videoHeight: { get: () => (st ? st.h : 0) },
    error: { get: () => null },
    buffered: { get: timeRanges },
    seekable: { get: timeRanges },
    played: { get: timeRanges },
    // Uygulama "ses çözülmüyor mu?" diye bakıyor: yedek sesi kendisi çözer.
    webkitAudioDecodedByteCount: { get: () => 1e9 },
    webkitVideoDecodedByteCount: { get: () => 1e9 },
    volume: { get: () => (st ? st.vol : 1), set: (v) => { if (!st) return; st.vol = Math.max(0, Math.min(1, Number(v))); P.setVolume(st.muted ? 0 : st.vol); fire("volumechange"); } },
    muted: { get: () => !!(st && st.muted), set: (v) => { if (!st) return; st.muted = !!v; P.setVolume(st.muted ? 0 : st.vol); fire("volumechange"); } },
    playbackRate: { get: () => (st ? st.rate : 1), set: (v) => { if (!st) return; st.rate = Number(v) || 1; P.setPlaybackRate(st.rate); fire("ratechange"); } },
    src: { get: () => (st ? st.srcStr : ""), set: (v) => { stop(); srcDesc.set.call(video, v); } },
    currentSrc: { get: () => (st ? st.srcStr : "") },
  };
  const methods = {
    play,
    pause,
    load() { stop(); return P_MEDIA.load.call(video); },
    removeAttribute(n) { if (String(n).toLowerCase() === "src") stop(); return P_EL.removeAttribute.call(video, n); },
    setAttribute(n, v) { if (String(n).toLowerCase() === "src") stop(); return P_EL.setAttribute.call(video, n, v); },
    requestPictureInPicture: pip,
  };
  function install() {
    for (const [k, d] of Object.entries(props)) Object.defineProperty(video, k, { ...d, configurable: true, enumerable: true });
    for (const [k, fn] of Object.entries(methods)) Object.defineProperty(video, k, { value: fn, configurable: true, writable: true });
    video.classList.add("yedekte");
  }
  function uninstall() {
    for (const k of Object.keys(props)) delete video[k];
    for (const k of Object.keys(methods)) delete video[k];
    video.classList.remove("yedekte");
    for (const id of frames.keys()) nativeFrame(id);
  }

  // Yedeği kapat (yeni kaynak verildi ya da video kapatıldı).
  function stop() {
    run++;
    if (!mode) return;
    const wasPlaying = st && !st.paused;
    mode = 0;
    tick(false);
    if (st && st.raf) cancelAnimationFrame(st.raf);
    if (ro) { ro.disconnect(); ro = null; }
    if (pipVid && document.pictureInPictureElement === pipVid) document.exitPictureInPicture().catch(() => {});
    const p = P, b = box, s = st;
    P = null; box = null; st = null;
    uninstall();
    // Yedekteyken değişen ses düzeyi sonraki videoda da geçerli kalsın.
    if (s) { video.volume = s.vol; video.muted = s.muted; }
    if (p) p.destroy().catch(() => {});
    if (b) b.remove();
    if (wasPlaying) fire("pause");
  }

  // Ambiyans ışığı vb. görüntüyü buradan okur.
  window.yedekKaynak = () => (mode === 2 && box && box.querySelector("canvas")) || null;
  window.yedekAcik = () => mode === 2;
})();
