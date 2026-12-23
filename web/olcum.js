// Bağlantı ölçümü ("Yamur'un sayıları"). Odaya girince bir kez ("giris") ve film
// bitince bir kez ("son") hesaba küçük bir rapor bırakır: sayfanın açılış süresi,
// odaya giriş süresi, ağ türü, cihazın gücü, oynarken kaç kez takıldığı. Ayarlar >
// "Bağlantı sayıları" kendinin ve arkadaşlarının son kayıtlarını gösterir; hız işleri
// bu gerçek sayılara göre seçilsin diye. Ad, film adı, IP gönderilmez.
// Film bitmeden sayfa kapanırsa (en az 2 dk izlendiyse) "cikis" kaydı bırakılır.
//
// app.js'e dokunmaz: genel `connect` ve `onMessage` işlevlerini sarar (ikisi de
// çağrıldıkları anda genel addan bulunur). Kullandıkları: video, ws, myFile, nativeApp, desktopApp.
"use strict";

(function () {
  if (typeof connect !== "function" || typeof onMessage !== "function" || typeof video === "undefined") return;

  const now = () => performance.now();
  let joinAt = 0, wsMs = null, odaMs = null, girisGitti = false;

  // ---------- Odaya giriş ----------
  const asilConnect = connect;
  connect = function () {
    const ilk = !joinAt;
    if (ilk) joinAt = now();
    const r = asilConnect.apply(this, arguments);
    if (ilk && ws) ws.addEventListener("open", () => { if (wsMs == null) wsMs = Math.round(now() - joinAt); }, { once: true });
    return r;
  };
  const asilOnMessage = onMessage;
  onMessage = function (m) {
    const r = asilOnMessage.apply(this, arguments);
    if (m && m.type === "welcome" && joinAt && !girisGitti) {
      girisGitti = true;
      odaMs = Math.round(now() - joinAt);
      // Açılışın ilk saniyelerini meşgul etmesin.
      setTimeout(() => gonder("giris"), 1500);
    }
    return r;
  };

  // ---------- Oynatma: takılma, bekleme, izlenen süre ----------
  // Sayaçlar video kaynağı başına (yeni film açılınca sıfırlanır).
  let s = null;
  const yeni = () => ({ oynadi: false, takilma: 0, beklemeMs: 0, sarBekleme: 0, izlenenMs: 0, sonGitti: false, bekleAt: 0, sayilir: false, sarAt: 0, tuAt: 0 });
  s = yeni();
  let kaynak = "";

  function bekleBitti() {
    if (!s.bekleAt) return;
    if (s.sayilir) s.beklemeMs += now() - s.bekleAt;
    s.bekleAt = 0;
  }
  // Film değişti mi? İlk "playing"de bakılır (myFile o an yenidir). Aynı film akıştan asıl
  // dosyaya geçince (dlstream.js) adres değişir ama ad + boyut aynı kalır: sayaçlar sürer.
  function kaynakBak() {
    const f = typeof myFile !== "undefined" && myFile;
    const k = f ? f.name + "|" + f.size : (video.currentSrc || video.src || "");
    if (k !== kaynak) { cikisGonder(); kaynak = k; s = yeni(); }
  }
  video.addEventListener("loadstart", () => { bekleBitti(); s.oynadi = false; });
  video.addEventListener("seeking", () => { bekleBitti(); s.sarAt = now(); });
  video.addEventListener("seeked", () => { s.sarAt = now(); });
  video.addEventListener("waiting", () => {
    if (s.bekleAt || video.paused) return;
    // İlk oynatmadan önceki yükleme takılma sayılmaz; sarmadan hemen sonraki bekleme ayrı sayılır.
    if (!s.oynadi) return;
    s.bekleAt = now();
    s.sayilir = !(video.seeking || now() - s.sarAt < 1500);
    if (s.sayilir) s.takilma++;
    else s.sarBekleme++;
  });
  video.addEventListener("playing", () => { if (!s.oynadi) kaynakBak(); s.oynadi = true; bekleBitti(); s.tuAt = now(); });
  video.addEventListener("pause", () => { bekleBitti(); s.tuAt = 0; });
  video.addEventListener("emptied", () => { bekleBitti(); s.tuAt = 0; });
  video.addEventListener("timeupdate", () => {
    const t = now();
    if (!video.paused && !video.seeking && !s.bekleAt && s.tuAt) {
      const d = t - s.tuAt;
      if (d > 0 && d < 3000) s.izlenenMs += d;
    }
    s.tuAt = video.paused ? 0 : t;
  });
  video.addEventListener("ended", () => {
    bekleBitti();
    // Süresi yazmayan dosyalarda gerçek süreyi bulmak için sona atlanıyor: o sayılmaz (endask.js gibi).
    if (!(video.duration > 0) || !isFinite(video.duration) || s.sonGitti || s.izlenenMs < 30_000) return;
    s.sonGitti = true;
    gonder("son");
  });
  function cikisGonder() {
    if (!s || s.sonGitti || s.izlenenMs < 120_000) return;
    bekleBitti();
    s.sonGitti = true;
    gonder("cikis", true);
  }
  window.addEventListener("pagehide", cikisGonder);

  // ---------- Rapor ----------
  function cihaz() {
    if (document.documentElement.classList.contains("tv")) return "tv";
    const ua = navigator.userAgent;
    if (/Android|iPhone|iPad|iPod|Mobi/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "telefon";
    return "pc";
  }
  function acilisMs() {
    try {
      const n = performance.getEntriesByType("navigation")[0];
      if (n && n.domContentLoadedEventEnd > 0) return Math.round(n.domContentLoadedEventEnd);
    } catch {}
    return undefined;
  }
  function rapor(an) {
    const c = navigator.connection || {};
    const r = {
      an, cihaz: cihaz(),
      uyg: !!((typeof nativeApp !== "undefined" && nativeApp) || (typeof desktopApp !== "undefined" && desktopApp)),
      acilisMs: acilisMs(),
      odaMs: odaMs == null ? undefined : odaMs,
      wsMs: wsMs == null ? undefined : wsMs,
      net: c.effectiveType, rtt: c.rtt, downlink: c.downlink,
      bellek: navigator.deviceMemory, cekirdek: navigator.hardwareConcurrency,
    };
    if (an !== "giris") {
      Object.assign(r, {
        takilma: s.takilma, beklemeMs: Math.round(s.beklemeMs), sarBekleme: s.sarBekleme,
        izlenenSn: Math.round(s.izlenenMs / 1000),
      });
    }
    return r;
  }
  function gonder(an, kapanirken) {
    const body = JSON.stringify(rapor(an));
    try {
      if (kapanirken && navigator.sendBeacon) {
        navigator.sendBeacon("/api/olcum", new Blob([body], { type: "application/json" }));
        return;
      }
      fetch("/api/olcum", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
    } catch {}
  }
})();
