// ---------- FFmpeg oynatıcısı ----------
// yedek.js'in ikinci seçeneği: libmedia'nın açamadığı kapsayıcı ve kodekler (WMV/ASF,
// RealMedia, VOB/MPG, DV, MXF, ProRes, Theora, DVD sesi ...) FFmpeg'in kendi
// okuyucularıyla açılır. Dosya okuma ve çözme ffoynat-isci.js içinde (ayrı iş
// parçacığı); burada kareler zamanı gelince tuvale çizilir, ses Web Audio ile çalar.
// Dışarıya libmedia'nın AVPlayer'ı ile aynı işlevleri verir (yedek.js ikisini de sürer).
(() => {
  const BASE = "/vendor/ffmpeg/8.0.1-1";
  const VQ = 8;           // önden çözülen görüntü karesi
  const AHEAD = 1.2;      // önden çözülen ses (sn)
  const SCHED = 0.6;      // Web Audio'ya önden verilen ses (sn)
  let ctx = null;         // tek ses bağlamı (tarayıcı sayısını sınırlar)

  class FfOynat {
    constructor({ container }) {
      this.box = container;
      this.ev = {};
      this.hemenSar = true; // yeni sarma öncekini keser (yedek.js)
      this.canvas = document.createElement("canvas");
      this.canvas.style.cssText = "width:100%;height:100%;object-fit:contain";
      this.g = this.canvas.getContext("2d", { alpha: false });
      this.box.appendChild(this.canvas);
      this.vq = [];         // {pts, frame}
      this.aq = [];         // {pts, end, buf, node}
      this.gen = 0;
      this.pos = 0;         // saat durunca kaldığı yer (sn)
      this.playing = false; // kullanıcı oynattı mı
      this.waiting = false; // veri bekleniyor (saat durur)
      this.on_ = false;     // saat işliyor mu
      this.rate = 1;
      this.vEof = this.aEof = false;
      this.seekWait = null;
      this.lastV = -1;
      this.vol = 1;
      this.hurry = 0;
    }
    on(type, fn) { (this.ev[type] ||= []).push(fn); }
    emit(type, x) { for (const fn of this.ev[type] || []) fn(x); }

    // ---------- Açma ----------
    async load(src, { name = "", size = 0 } = {}) {
      this.src = src; this.name = name; this.size = size;
      this.info = await this.spawn();
      const i = this.info;
      const turn = i.rot === 90 || i.rot === 270;
      const w = Math.round(i.w * i.sar);
      this.w = turn ? i.h : w; this.h = turn ? w : i.h;
      this.canvas.width = this.w; this.canvas.height = this.h;
      this.aEof = !i.ses;
      return i;
    }
    spawn() {
      return new Promise((ok, no) => {
        if (this.dead) { no(new Error("durdu")); return; }
        const w = this.worker = new Worker("/ffoynat-isci.js");
        w.onerror = (e) => no(new Error(e.message || "işçi açılamadı"));
        w.onmessage = (e) => {
          if (w !== this.worker) { if (e.data.frame) e.data.frame.close(); return; }
          const m = e.data;
          if (m.t === "acildi") ok(m);
          else if (m.t === "acilamadi") no(new Error(m.text));
          else this.msg(m);
        };
        w.postMessage({ t: "ac", src: this.src, name: this.name, size: this.size, base: location.origin + BASE });
        this.refuse = no;
      });
    }
    msg(m) {
      if (m.t === "hata") { this.emit("error", new Error(m.text)); this.vEof = this.aEof = true; if (this.seekWait) this.seekDone(); return; }
      if (m.gen !== this.gen) { if (m.frame) m.frame.close(); return; }
      if (m.t === "sariyor") this.seekStarted = true;
      else if (m.t === "v") {
        this.vq.push({ pts: m.pts, frame: m.frame });
        if (this.seekWait) { this.draw(this.vq.shift()); this.ask(1); this.seekDone(); }
      } else if (m.t === "a") {
        const last = this.aq[this.aq.length - 1];
        // Damga yuvarlamaları yüzünden parçalar arasında çıtırtı olmasın.
        const pts = last && Math.abs(m.pts - last.end) < 0.03 ? last.end : m.pts;
        const c = FfOynat.ctx();
        const buf = c.createBuffer(2, m.n, 48000);
        buf.copyToChannel(m.l, 0); buf.copyToChannel(m.r, 1);
        this.aq.push({ pts, end: pts + m.n / 48000, buf, node: null });
      } else if (m.t === "vson") { this.vEof = true; if (this.seekWait) this.seekDone(); }
      else if (m.t === "ason") this.aEof = true;
      if (this.playing) this.tick();
    }
    ask(credit) {
      this.worker.postMessage({ t: "iste", gen: this.gen, credit, until: this.time() + AHEAD, acele: this.hurry });
    }

    // ---------- Saat ----------
    static ctx() {
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
      return ctx;
    }
    useAudio() { return !!(this.info && this.info.ses && ctx && ctx.state === "running"); }
    raw() { return this.byAudio ? ctx.currentTime : performance.now() / 1000; }
    time() { return this.on_ ? this.pos + Math.max(0, this.raw() - this.t0) * this.rate : this.pos; }
    clock(on) { // saati durdur / (yeniden) başlat
      this.pos = this.time();
      this.on_ = false;
      for (const a of this.aq) if (a.node) { try { a.node.stop(); } catch {} a.node.disconnect(); a.node = null; }
      if (!on) return;
      this.byAudio = this.useAudio();
      this.t0 = this.raw() + (this.byAudio ? 0.04 : 0);
      this.on_ = true;
      this.sched();
    }
    sched() {
      if (!this.byAudio) return;
      const t = this.time(), now = ctx.currentTime;
      if (!this.gain) { this.gain = ctx.createGain(); this.gain.gain.value = this.vol; this.gain.connect(ctx.destination); }
      while (this.aq.length && this.aq[0].end < t - 0.1) { const a = this.aq.shift(); if (a.node) a.node.disconnect(); }
      for (const a of this.aq) {
        if (a.node) continue;
        if (a.pts > t + SCHED) break;
        let when = this.t0 + (a.pts - this.pos) / this.rate, off = 0;
        if (when < now) { off = (now - when) * this.rate; when = now; }
        if (off >= a.buf.duration) continue;
        a.node = ctx.createBufferSource();
        a.node.buffer = a.buf;
        a.node.playbackRate.value = this.rate;
        a.node.connect(this.gain);
        a.node.start(when, off);
      }
    }
    tick() {
      if (!this.playing || this.seekWait || this.dead) return;
      const t = this.time();
      const aEnd = this.aq.length ? this.aq[this.aq.length - 1].end : -1;
      const vNew = this.vq.length ? this.vq[this.vq.length - 1].pts : this.lastV;
      if (this.on_) {
        if (this.byAudio !== this.useAudio()) this.clock(true); // ses açıldı / askıya alındı
        const dry = !this.aEof && aEnd < t + 0.02;
        // Çözücü yetişemiyor: önce kare atlat, çok geride kalınca bekle (ses kaçmasın).
        const lag = this.vEof || this.vq.length ? 0 : t - vNew;
        const h = lag > 0.6 ? 2 : lag > 0.2 ? 1 : lag > 0 ? this.hurry : 0;
        if (h !== this.hurry) { this.hurry = h; this.ask(0); }
        if (dry || lag > 2) { this.waiting = true; this.clock(false); this.ask(0); this.emit("waiting"); }
      } else if ((this.aEof || aEnd > t + 0.4) && (this.vEof || this.vq.length >= 3 || (this.vq.length && this.vq[0].pts > t))) {
        this.waiting = false;
        this.clock(true);
      }
      this.sched();
      // Ses hoparlöre (özellikle Bluetooth'ta) gecikmeli ulaşır: görüntüyü de o kadar geciktir.
      const tv = this.byAudio ? t - Math.min(ctx.outputLatency || 0, 0.4) * this.rate : t;
      let show = null, used = 0;
      while (this.vq.length && this.vq[0].pts <= tv + 0.004) { if (show) show.frame.close(); show = this.vq.shift(); used++; }
      if (show) this.draw(show);
      if (used || (!this.aEof && aEnd < t + AHEAD - 0.3 && performance.now() - (this.asked || 0) > 80)) { this.asked = performance.now(); this.ask(used); }
      if (this.on_ && this.vEof && this.aEof && !this.vq.length && t >= Math.max(this.lastV, aEnd, this.info.dur > 0 ? Math.min(this.info.dur, Math.max(this.lastV, aEnd) + 1) : 0)) {
        this.clock(false);
        this.playing = false;
        this.loop(false);
        this.emit("ended");
      }
    }
    loop(on) {
      cancelAnimationFrame(this.raf); clearInterval(this.iv);
      if (!on) return;
      const f = () => { this.tick(); if (this.playing) this.raf = requestAnimationFrame(f); };
      this.raf = requestAnimationFrame(f);
      this.iv = setInterval(() => this.tick(), 100); // sekme gizliyken de ses sürsün
    }
    draw(v) {
      const { g, w, h, info } = this;
      if (info.rot) {
        const turn = info.rot === 90 || info.rot === 270;
        g.save(); g.translate(w / 2, h / 2); g.rotate(info.rot * Math.PI / 180);
        const a = turn ? h : w, b = turn ? w : h;
        g.drawImage(v.frame, -a / 2, -b / 2, a, b); g.restore();
      } else g.drawImage(v.frame, 0, 0, w, h);
      v.frame.close();
      this.lastV = v.pts;
      if (!this.first) { this.first = true; this.emit("firstVideoRendered"); }
    }

    // ---------- AVPlayer ile aynı işlevler ----------
    get currentTime() { return this.time() * 1000; }
    seek(ms) {
      const at = Math.max(0, Number(ms) / 1000);
      this.clock(false);
      this.pos = at;
      for (const v of this.vq) v.frame.close();
      this.vq = []; this.aq = []; this.lastV = at;
      this.vEof = false; this.aEof = !this.info.ses;
      this.gen++;
      if (this.seekWait) this.seekDone();
      this.seekStarted = false;
      this.worker.postMessage({ t: "sar", gen: this.gen, at, credit: VQ, until: at + AHEAD });
      // İşçi henüz inmemiş bir yeri okurken takılıysa sarmayı göremez: yenisini aç.
      const g = this.gen;
      setTimeout(() => { if (g === this.gen && !this.seekStarted && !this.dead) this.respawn(at); }, 2500);
      return new Promise((ok) => { this.seekWait = ok; });
    }
    respawn(at) {
      const g = this.gen;
      this.worker.terminate();
      this.spawn().then(() => {
        if (g !== this.gen) at = this.pos;
        this.seekStarted = true;
        this.worker.postMessage({ t: "sar", gen: this.gen, at, credit: VQ, until: at + AHEAD });
      }, (err) => { if (this.dead) return; this.emit("error", err); this.vEof = this.aEof = true; if (this.seekWait) this.seekDone(); });
    }
    seekDone() {
      const ok = this.seekWait;
      this.seekWait = null;
      if (ok) ok();
    }
    async play() {
      if (this.playing) return;
      this.playing = true;
      if (this.info.ses) { const c = FfOynat.ctx(); if (c.state === "suspended") c.resume().catch(() => {}); }
      this.loop(true);
    }
    async pause() { this.playing = false; this.waiting = false; this.loop(false); this.clock(false); }
    setVolume(v) { this.vol = v; if (this.gain) this.gain.gain.value = v; }
    setPlaybackRate(r) { if (r === this.rate) return; const on = this.on_; this.pos = this.time(); this.t0 = on ? this.raw() : 0; this.rate = r; if (on) this.clock(true); }
    isSuspended() { return !!(this.info && this.info.ses && ctx && ctx.state === "suspended"); }
    async resume() { if (ctx) await ctx.resume(); }
    resize() {}
    async destroy() {
      if (this.dead) return;
      this.playing = false;
      this.loop(false);
      this.clock(false);
      this.dead = true;
      if (this.worker) this.worker.terminate();
      if (this.refuse) this.refuse(new Error("durdu"));
      for (const v of this.vq) v.frame.close();
      this.vq = []; this.aq = [];
      if (this.seekWait) this.seekDone();
      if (this.gain) this.gain.disconnect();
      if (ctx && ctx.state === "running") ctx.suspend().catch(() => {});
      this.canvas.remove();
    }
  }
  // Yalnızca ses: görüntüyü tarayıcı oynatır, sesi sescoz.js buradan parça parça alır
  // (mediabunny'nin AudioBufferSink'i gibi: buffers(t) -> {buffer, timestamp, duration}).
  class FfSes {
    constructor(src, name, size) {
      this.gen = 0;
      this.q = [];
      this.worker = new Worker("/ffoynat-isci.js");
      this.ready = new Promise((ok, no) => {
        this.worker.onerror = (e) => no(new Error(e.message || "işçi açılamadı"));
        this.worker.onmessage = (e) => {
          const m = e.data;
          if (m.t === "acildi") ok(m);
          else if (m.t === "acilamadi") no(new Error(m.text));
          else if (m.t === "hata") { this.err = new Error(m.text); this.wake(); }
          else if (m.gen !== this.gen) return;
          else if (m.t === "a") { this.q.push(m); this.wake(); }
          else if (m.t === "ason") { this.end = true; this.wake(); }
        };
      });
      this.worker.postMessage({ t: "ac", src, name, size, base: location.origin + BASE, yalnizSes: true });
    }
    wake() { const w = this.wait; this.wait = null; if (w) w(); }
    async *buffers(at) {
      await this.ready;
      const g = ++this.gen;
      this.wake();
      this.q = []; this.end = false;
      this.worker.postMessage({ t: "sar", gen: g, at, credit: 0, until: at + AHEAD, yalnizSes: true });
      while (g === this.gen && !this.dead) {
        const m = this.q.shift();
        if (!m) {
          if (this.err) throw this.err;
          if (this.end) return;
          await new Promise((r) => { this.wait = r; });
          continue;
        }
        const buffer = new AudioBuffer({ length: m.n, numberOfChannels: 2, sampleRate: 48000 });
        buffer.copyToChannel(m.l, 0); buffer.copyToChannel(m.r, 1);
        this.worker.postMessage({ t: "iste", gen: g, credit: 0, until: m.pts + AHEAD * 2 });
        yield { buffer, timestamp: m.pts, duration: buffer.duration };
      }
    }
    dispose() { this.dead = true; this.worker.terminate(); this.wake(); }
  }
  window.FfSes = typeof Worker === "function" && typeof WebAssembly === "object" ? FfSes : null;
  window.FfOynat = typeof VideoFrame === "function" && typeof Worker === "function" ? FfOynat : null;
})();
