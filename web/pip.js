// Küçük pencere (resim içinde resim, PiP).
//
// Android uygulaması: video oynarken uygulamadan çıkınca (ana ekran) video köşede küçük
// pencerede oynamaya devam eder. Pencereyi Android açar (MainActivity.kt, köprü SyncWatchPip);
// sayfa yalnızca "şu an video oynuyor mu, en/boy ne" bilgisini verir ve küçük pencerede
// videodan başka her şeyi gizler (html.pipMode). Senkron, ses ve sohbet balonları sürer.
// Tarayıcı / masaüstü: oynatıcıdaki düğme videoyu tarayıcının kendi küçük penceresine alır.
// Oradaki oynat / durdur da normal oynat / durdur gibi karşı tarafa gider (app.js play/pause).
//
// app.js'teki genel şeyleri kullanır: $, video, toast. player.js: togglePlay.
"use strict";

(function () {
  const root = document.documentElement;
  const onTv = / SyncWatchTV/.test(navigator.userAgent) || /[?&]tv=1/.test(location.search);
  const bridge = !onTv && window.SyncWatchPip ? window.SyncWatchPip : null;
  const webPip = !bridge && !onTv && !!(document.pictureInPictureEnabled && video.requestPictureInPicture);
  const wrap = $("videoWrap");
  const ytOn = () => { const b = $("ytBox"); return b && !b.hidden; };
  const hasVideo = () => !wrap.classList.contains("empty") && !ytOn() && video.videoWidth > 0;

  // ---------- Düğme (tam ekranın yanında) ----------
  const btn = document.createElement("button");
  btn.id = "pipBtn";
  btn.className = "cBtn";
  btn.type = "button";
  btn.title = "Küçük pencere";
  btn.setAttribute("aria-label", "Küçük pencerede izle");
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/>' +
    '<rect x="12" y="11.5" width="6.5" height="5" rx="1.5" class="fill"/></svg>';
  btn.hidden = !(bridge || webPip);
  const fs = $("fsBtn");
  fs.parentNode.insertBefore(btn, fs);

  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!hasVideo()) { toast(ytOn() ? "YouTube videosu küçük pencereye alınamıyor" : "Önce bir video aç"); return; }
    if (bridge) {
      let ok = false;
      try { ok = !!bridge.enter(); } catch {}
      if (!ok) toast("Bu telefonda küçük pencere kapalı (Ayarlar > Uygulamalar > SyncWatch > Pencere içinde pencere)");
      return;
    }
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      toast("Küçük pencere açılamadı");
    }
  });

  // ---------- Android uygulaması ----------
  if (bridge) {
    let last = "";
    function report() {
      const active = hasVideo();
      const w = video.videoWidth || 16, h = video.videoHeight || 9;
      const key = `${active}|${!video.paused}|${w}|${h}`;
      if (key === last) return;
      last = key;
      try { bridge.state(active, !video.paused, w, h); } catch {}
    }
    for (const ev of ["play", "playing", "pause", "ended", "loadedmetadata", "emptied"]) video.addEventListener(ev, report);
    new MutationObserver(report).observe(wrap, { attributes: true, attributeFilter: ["class"] });
    const yt = $("ytBox");
    if (yt) new MutationObserver(report).observe(yt, { attributes: true, attributeFilter: ["hidden"] });
    report();

    // Uygulama küçük pencereye girince / çıkınca çağırır.
    // closed: kullanıcı küçük pencereyi kapattı (sürükleyip attı ya da X): izlemeyi bırakmış sayılır, durdur.
    window.swPipMode = function (on, closed) {
      root.classList.toggle("pipMode", !!on);
      if (!on && closed && !video.paused) video.pause();
    };
    // Küçük penceredeki oynat / durdur düğmesi.
    window.swPipToggle = function () {
      if (!hasVideo()) return;
      if (typeof togglePlay === "function") togglePlay();
      else if (video.paused) video.play().catch(() => {}); else video.pause();
    };
    return;
  }

  // ---------- Tarayıcı ----------
  if (!webPip) return;
  // Sekmeden çıkınca tarayıcı izin veriyorsa kendiliğinden küçük pencereye alsın.
  try { video.autoPictureInPicture = true; } catch {}
  try {
    navigator.mediaSession.setActionHandler("enterpictureinpicture", () => {
      if (hasVideo()) video.requestPictureInPicture().catch(() => {});
    });
  } catch {}

  // Altyazı sayfada ayrı bir katmanda çiziliyor; küçük pencere yalnızca videoyu gösterir.
  // Pencere açıkken görünen satırı videonun kendi altyazı izine de yazarız
  // (Safari ve Firefox küçük pencerede gösterir).
  let track = null, cue = null, subObs = null;
  const subLayer = $("subLayer");
  function syncCue() {
    if (!track) return;
    if (cue) { try { track.removeCue(cue); } catch {} cue = null; }
    const text = subLayer && !subLayer.hidden ? subLayer.innerText.trim() : "";
    if (!text || typeof VTTCue !== "function") return;
    const t = video.currentTime || 0;
    cue = new VTTCue(Math.max(0, t - 0.05), t + 3600, text);
    try { track.addCue(cue); } catch { cue = null; }
  }

  video.addEventListener("enterpictureinpicture", () => {
    btn.classList.add("on");
    try {
      if (!track) track = video.addTextTrack("subtitles", "Altyazı", "tr");
      track.mode = "showing";
      syncCue();
      if (subLayer && !subObs) {
        subObs = new MutationObserver(syncCue);
        subObs.observe(subLayer, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
      }
    } catch {}
  });
  video.addEventListener("leavepictureinpicture", () => {
    btn.classList.remove("on");
    if (subObs) { subObs.disconnect(); subObs = null; }
    if (track) {
      if (cue) { try { track.removeCue(cue); } catch {} cue = null; }
      track.mode = "disabled"; // sayfadaki katmanla üst üste binmesin
    }
  });
  // Video kapatılırsa (odadan çıkış, dosyayı kaldırma) küçük pencere de kapansın.
  new MutationObserver(() => {
    if (document.pictureInPictureElement === video && !hasVideo()) document.exitPictureInPicture().catch(() => {});
  }).observe(wrap, { attributes: true, attributeFilter: ["class"] });
})();
