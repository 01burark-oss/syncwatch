// Ambiyans ışığı: videonun renkleri çerçevenin siyah boşluklarına (tam ekranda
// üst/alt ya da yan bantlar) ve bilgisayarda oynatıcının çevresine yumuşak bir
// parlama olarak yansır. Görüntü 32×18'lik küçük bir tuvale saniyede birkaç kez
// çizilir, bulanıklığı CSS yapar; zayıf cihazlarda (TV) daha seyrek çizilir.
// Bant yoksa ve çevre parlaması görünmüyorsa hiç çizilmez. Tercih cihazda saklanır.
//
// app.js / player.js'ten kullanılanlar: $, video, pWrap, safeSet, showCtrls, closePlayerMenus
"use strict";

(function () {
  const KEY = "sw-ambi";
  const cIn = $("ambiIn");
  const cOut = $("ambiOut");
  const xIn = cIn.getContext("2d", { alpha: false });
  const xOut = cOut.getContext("2d", { alpha: false });
  const tv = () => document.documentElement.classList.contains("tv");
  const deskMq = matchMedia("(min-width: 821px)");

  // TV'de ve hafif kipte (zayıf cihaz, html.lite) varsayılan kapalı: zayıf işlemcide
  // görüntüyü yavaşlatıyor. Açan açık tutar.
  const tvUa = / SyncWatchTV/.test(navigator.userAgent);
  const lite = () => document.documentElement.classList.contains("lite");
  let on = !tvUa && !lite();
  try {
    const v = localStorage.getItem(KEY);
    on = v === "1" || (v !== "0" && !tvUa && !lite() && localStorage.getItem("sw-tv") !== "1");
  } catch {}
  let fresh = true; // sonraki çizim yumuşatmadan, tam olarak
  let still = 0;    // durmuşken üst üste kaç kez çizdik
  let shownIn = false, shownOut = false;

  function show(inner, outer) {
    if (inner !== shownIn) { shownIn = inner; pWrap.classList.toggle("ambiOn", inner); }
    if (outer !== shownOut) { shownOut = outer; cOut.classList.toggle("on", outer); }
    if (!inner && !outer) fresh = true;
  }

  // Video çerçeveyi tam doldurmuyorsa (siyah bant varsa) true.
  function hasBars() {
    const w = video.clientWidth, h = video.clientHeight;
    if (!w || !h || !video.videoWidth || !video.videoHeight) return false;
    const r = (video.videoWidth / video.videoHeight) / (w / h);
    return Math.abs(r - 1) > 0.02 || video.clientWidth < pWrap.clientWidth - 2;
  }

  // Işık videonun kenarında en güçlü, ekranın kenarına doğru söner (büyük
  // bantlarda, ör. telefonu dik tutarken, bütün ekran renge boğulmasın).
  const SCALE = 1.18; // ambi.css'teki .ambiIn büyütmesi
  let lastMask = "";
  function fadeMask() {
    const w = video.clientWidth, h = video.clientHeight;
    const vr = video.videoWidth / video.videoHeight;
    let dir = "to bottom", b = 0;
    if (vr > w / h) b = (1 - (w / vr) / h) / 2; // üst/alt bant
    else { dir = "to right"; b = (1 - (h * vr) / w) / 2; } // yan bant
    const loc = (x) => Math.round((0.5 + (x - 0.5) / SCALE) * 1000) / 10;
    const o = loc(0), v = loc(b);
    const m = `linear-gradient(${dir}, rgba(0,0,0,.12) ${o}%, #000 ${v}%, #000 ${100 - v}%, rgba(0,0,0,.12) ${100 - o}%)`;
    if (m !== lastMask) { lastMask = m; cIn.style.webkitMaskImage = m; cIn.style.maskImage = m; }
  }

  function placeOut() {
    const s = cOut.style;
    const t = pWrap.offsetTop + "px", l = pWrap.offsetLeft + "px";
    const w = pWrap.offsetWidth + "px", h = pWrap.offsetHeight + "px";
    if (s.top !== t) s.top = t;
    if (s.left !== l) s.left = l;
    if (s.width !== w) s.width = w;
    if (s.height !== h) s.height = h;
  }

  function tick() {
    const usable = on && !document.hidden && !pWrap.classList.contains("empty") &&
      $("ytBox").hidden && video.readyState >= 2 && video.videoWidth > 0;
    if (!usable) { show(false, false); return; }
    const immersive = document.body.classList.contains("immersive") || !!document.fullscreenElement;
    const outer = deskMq.matches && !immersive && !tv();
    const inner = hasBars();
    if (!inner && !outer) { show(false, false); return; }

    if (video.paused && still > 8) { show(inner, outer); return; }
    still = video.paused ? still + 1 : 0;
    try {
      xIn.globalAlpha = fresh ? 1 : 0.3; // yeni kare eskisinin üstüne yavaşça biner
      xIn.drawImage((window.yedekKaynak && window.yedekKaynak()) || video, 0, 0, cIn.width, cIn.height);
      if (inner) fadeMask();
      if (outer) { placeOut(); xOut.globalAlpha = 1; xOut.drawImage(cIn, 0, 0); }
    } catch { show(false, false); return; }
    fresh = false;
    show(inner, outer);
  }

  let timer = 0;
  function start() {
    clearInterval(timer);
    timer = setInterval(tick, tv() || lite() ? 220 : 120);
  }
  start();
  setTimeout(start, 1500); // tv.js sınıfı sonradan koyabilir
  for (const ev of ["seeked", "loadeddata", "play"]) {
    video.addEventListener(ev, () => { still = 0; if (ev !== "play") fresh = true; });
  }
  video.addEventListener("emptied", () => { fresh = true; show(false, false); });

  // ---------- Menü ----------
  const menu = $("setMenu");
  function render() { $("smAmbi").setAttribute("aria-checked", on ? "true" : "false"); }
  render();
  $("cSet").addEventListener("click", (e) => {
    e.stopPropagation();
    const open = menu.hidden;
    closePlayerMenus();
    if (open) { render(); menu.hidden = false; pWrap.classList.add("menuOpen"); showCtrls(); }
  });
  // Hafif kip değişince (Ayarlar) elle seçilmemişse varsayılan da değişir.
  window.addEventListener("swlite", () => {
    let v = null;
    try { v = localStorage.getItem(KEY); } catch {}
    if (v == null) { on = !tvUa && !lite() && !tv(); render(); fresh = true; tick(); }
    start();
  });
  $("smAmbi").addEventListener("click", (e) => {
    e.stopPropagation();
    on = !on;
    safeSet(KEY, on ? "1" : "0");
    render();
    fresh = true; still = 0;
    tick();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) closePlayerMenus();
  });
})();
