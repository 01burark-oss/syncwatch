// Televizyon: kumandanın yön tuşlarıyla gezinme (Android TV / Google TV uygulaması).
// Uygulama TV'de açılınca tarayıcı kimliğine " SyncWatchTV" ekler. Tarayıcıda denemek
// ya da TV'nin kendi tarayıcısında açmak için adrese ?tv=1 eklenir (?tv=0 kapatır).
// Diğer dosyalara dokunmadan çalışır; TV değilse hiçbir şey yapmaz.
"use strict";

(function () {
  try {
    const q = new URLSearchParams(location.search).get("tv");
    if (q === "1") localStorage.setItem("sw-tv", "1");
    if (q === "0") localStorage.removeItem("sw-tv");
  } catch {}
  let stored = false;
  try { stored = localStorage.getItem("sw-tv") === "1"; } catch {}
  const UA = navigator.userAgent;
  if (/ SyncWatchTV/.test(UA) || stored) { tvStart(); return; }
  // Kendini TV olarak tanıtmayan Android kutuları: uygulamada ilk yön tuşuyla TV kipi açılır.
  if (!/ SyncWatchApp/.test(UA) || !/Android/i.test(UA)) return;
  const wake = (e) => {
    if (!/^Arrow/.test(e.key) || (e.target.closest && e.target.closest("input, textarea"))) return;
    window.removeEventListener("keydown", wake, true);
    try { localStorage.setItem("sw-tv", "1"); } catch {}
    tvStart();
    e.preventDefault(); e.stopPropagation();
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: e.key, bubbles: true }));
  };
  window.addEventListener("keydown", wake, true);

  function tvStart() {
  const root = document.documentElement;
  root.classList.add("tv");

  const FOCUSABLE = "button, a[href], input:not([type=hidden]), select, textarea, [tabindex], .frProf, [role=button]";
  // Açık bir pencere ya da menü varsa gezinme onun içinde kalır.
  const POPUPS = "[role=dialog], .voiceMenu, #reactPick, #readyOverlay";
  const DIRS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
  const $id = (id) => document.getElementById(id);

  function shown(el) {
    if (!el || !el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  }
  function scope() {
    const open = [...document.querySelectorAll(POPUPS)].filter(shown);
    return open.length ? open[open.length - 1] : document.body;
  }
  function candidates(sc) {
    return [...sc.querySelectorAll(FOCUSABLE)].filter((el) =>
      !el.disabled && el.tabIndex !== -2 && !el.closest("[inert], [aria-hidden=true]") && shown(el) &&
      (el.offsetWidth > 1 || el.offsetHeight > 1));
  }
  function focusEl(el) {
    if (!el) return;
    if (el.tabIndex < 0 && !el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: el.closest(POPUPS) ? "nearest" : "center", inline: "nearest", behavior: "smooth" });
  }

  // Bulunduğun öğeden o yöndeki en yakın öğe: yön eksenindeki uzaklık + yan kayma (ağır basar).
  function next(from, dir, list) {
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;
    for (const el of list) {
      if (el === from || el.contains(from) || from.contains(el)) continue;
      const b = el.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let main, side, overlap;
      if (dir === "right") { main = b.left - a.right; if (bx <= ax + 1) continue; side = Math.abs(by - ay); overlap = b.top < a.bottom && b.bottom > a.top; }
      else if (dir === "left") { main = a.left - b.right; if (bx >= ax - 1) continue; side = Math.abs(by - ay); overlap = b.top < a.bottom && b.bottom > a.top; }
      else if (dir === "down") { main = b.top - a.bottom; if (by <= ay + 1) continue; side = Math.abs(bx - ax); overlap = b.left < a.right && b.right > a.left; }
      else { main = a.top - b.bottom; if (by >= ay - 1) continue; side = Math.abs(bx - ax); overlap = b.left < a.right && b.right > a.left; }
      const score = Math.max(0, main) + side * (overlap ? 0.5 : 2.5) + (overlap ? 0 : 40);
      if (score < bestScore) { bestScore = score; best = el; }
    }
    return best;
  }
  // Odak yokken: ekranda görünen ilk öğe (soldan yukarıdan).
  function first(list) {
    const inView = list.filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; });
    const pool = inView.length ? inView : list;
    return pool.sort((x, y) => { const a = x.getBoundingClientRect(), b = y.getBoundingClientRect(); return (a.top - b.top) || (a.left - b.left); })[0];
  }

  const pWrap = $id("videoWrap");
  const playing = () => typeof fileLoaded !== "undefined" && fileLoaded && !$id("app").hidden && $id("readyOverlay").hidden;
  const inCtrls = (el) => !!(pWrap && el && pWrap.contains(el) && el !== pWrap);
  const idle = (el) => !el || el === document.body || el === root || (typeof video !== "undefined" && el === video) || el === pWrap;
  function playerFocus() {
    if (typeof showCtrls === "function") showCtrls();
    const b = [$id("cPlay"), $id("cBig")].find(shown);
    if (b) focusEl(b);
  }

  // Televizyonda video ekranı kaplar: sistem tam ekranı yerine sayfa içi tam ekran
  // (kumanda tuşları sayfada kalır, sohbet yandaki çekmecede durur). Geri tuşu çıkarır.
  function tvFull(on) {
    if (typeof updateImmersive !== "function" || typeof pseudoFs === "undefined") return;
    pseudoFs = on;
    updateImmersive();
  }
  const fsBtn = $id("fsBtn");
  if (fsBtn) fsBtn.addEventListener("click", (e) => {
    e.stopImmediatePropagation();
    tvFull(!(typeof immersive !== "undefined" && immersive));
  }, true);
  if (typeof video !== "undefined") video.addEventListener("play", () => {
    if (typeof immersive !== "undefined" && !immersive && !$id("app").hidden) tvFull(true);
  });

  function textCaret(el, dir) {
    // Yazı kutusunda sağ/sol imleci gezdirir; yalnızca ucundayken dışarı çıkar.
    if (!el.matches("input, textarea") || /^(button|checkbox|radio|submit|range)$/.test(el.type)) return false;
    if (dir === "up" || dir === "down") return el.tagName === "TEXTAREA" && el.value.includes("\n");
    let s, e;
    try { s = el.selectionStart; e = el.selectionEnd; } catch { return false; }
    if (s == null) return false;
    return dir === "left" ? !(s === 0 && e === 0) : !(s === el.value.length && e === el.value.length);
  }

  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const act = document.activeElement;
    // Bazı kumandaların Tamam tuşu sayfaya adsız gelir (Android DPAD_CENTER = 23).
    const k = (e.key === "Unidentified" || !e.key) && (e.keyCode === 23 || e.keyCode === 13) ? "Enter" : e.key;

    // Kumandanın medya tuşları
    if (/^Media(PlayPause|Play|Pause)$/.test(k) && playing()) {
      if (k === "MediaPlayPause" || (k === "MediaPlay") === video.paused) togglePlay();
      e.preventDefault(); return;
    }
    if ((k === "MediaFastForward" || k === "MediaRewind") && playing()) {
      skip(k === "MediaRewind" ? -10 : 10); e.preventDefault(); return;
    }

    const dir = DIRS[k];
    // Video açıkken ve odak hiçbir düğmede değilken: sağ/sol sarar (player.js),
    // yukarı/aşağı kontrolleri açar, Tamam oynatır / durdurur.
    if (playing() && idle(act) && scope() === document.body) {
      if (dir === "up" || dir === "down") { playerFocus(); e.preventDefault(); e.stopPropagation(); }
      else if (k === "Enter") { togglePlay(); if (typeof showCtrls === "function") showCtrls(); e.preventDefault(); e.stopPropagation(); }
      return;
    }

    if (k === "Enter" && act && act !== document.body && (e.key !== "Enter" ? !act.matches("input, textarea") : !act.matches("button, a, input, select, textarea, summary"))) {
      act.click(); e.preventDefault(); return;
    }
    if (!dir) return;
    if (act && act.matches("input[type=range]") && (dir === "left" || dir === "right")) { e.stopPropagation(); return; }
    if (act && act.id === "seek" && (dir === "left" || dir === "right")) return; // kendi sarma tuşları
    if (act && textCaret(act, dir)) { e.stopPropagation(); return; }

    // Gizlenmiş kontrol çubuğu: ilk tuş yalnızca çubuğu gösterir.
    if (inCtrls(act) && pWrap.classList.contains("cHidden")) { showCtrls(); e.preventDefault(); e.stopPropagation(); return; }
    if (inCtrls(act) && typeof showCtrls === "function") showCtrls();

    const sc = scope();
    const list = candidates(sc);
    e.preventDefault();
    e.stopPropagation(); // player.js okları sarma için kullanmasın
    if (!list.length) return;
    if (!act || act === document.body || !sc.contains(act) || !shown(act)) { focusEl(first(list)); return; }
    const to = next(act, dir, list);
    if (to) focusEl(to);
  }, true);

  // Kontrol çubuğu kendiliğinden gizlenince odak bırakılır; oklar yine sarar.
  if (pWrap) {
    new MutationObserver(() => {
      if (pWrap.classList.contains("cHidden") && inCtrls(document.activeElement)) document.activeElement.blur();
    }).observe(pWrap, { attributes: true, attributeFilter: ["class"] });
  }

  // Kumandadaki Geri tuşu (uygulama çağırır): açık pencereyi / menüyü / tam ekranı kapatır,
  // odadaysa odadan çıkar, ana sayfanın başka sekmesindeyse ana sekmeye döner.
  // Yapacak bir şey kalmadıysa false döner; uygulama o zaman arka plana geçer.
  const openState = () => [...document.querySelectorAll(POPUPS + ", #sheet")].filter(shown).length +
    (document.fullscreenElement ? 100 : 0) + (typeof pseudoFs !== "undefined" && pseudoFs ? 1000 : 0);
  window.swTvBack = function () {
    const before = openState();
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return true; }
    if (before) {
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      if (openState() !== before) { refocus(); return true; }
      const sc = scope();
      const close = sc !== document.body && sc.querySelector("[data-close], [id$=Close], [id$=Cancel], [aria-label=Kapat], .ghost");
      if (close) { close.click(); refocus(); return true; }
      const sheet = $id("sheet");
      if (sheet && !sheet.hidden && typeof closeSheet === "function") { closeSheet(); refocus(); return true; }
      if (scope() !== document.body) return true; // kapatılamayan pencere (ör. kurtarma kodu): yerinde kal
    }
    if (inCtrls(document.activeElement)) { document.activeElement.blur(); if (typeof hideCtrls === "function") hideCtrls(); return true; }
    const app = $id("app");
    if (app && !app.hidden) {
      // Önce odağı bırak (video modu: oklar sarar); ikinci Geri odadan çıkar.
      if (playing() && !idle(document.activeElement)) { document.activeElement.blur(); return true; }
      $id("leaveBtn").click(); return true;
    }
    const join = $id("join");
    if (join && !join.hidden && join.dataset.tab && join.dataset.tab !== "home" && typeof showTab === "function") { showTab("home"); return true; }
    return false;
  };
  let returnTo = null;
  function refocus() {
    setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body && shown(a) && scope().contains(a)) return;
      const sc = scope();
      if (sc === document.body && returnTo && returnTo.isConnected && shown(returnTo)) { focusEl(returnTo); returnTo = null; return; }
      const list = candidates(sc);
      if (list.length) focusEl(first(list));
    }, 60);
  }

  // Yeni bir pencere açılınca odak onun içine geçer (kumandayla dışarıda kalmasın).
  // Kapanınca odak, pencereyi açan öğeye (ör. afiş) geri döner.
  let lastScope = null;
  new MutationObserver(() => {
    const sc = scope();
    if (sc === lastScope) return;
    const prev = lastScope;
    lastScope = sc;
    if (sc !== document.body) {
      // Video başlarken (Hazırım) ya da yazı kutusundan açılan pencereden sonra odak geri gelmez:
      // video modunda oklar sarar, yazı kutusu da klavyeyi yeniden açmaz.
      if (prev === document.body || !prev) {
        const a = document.activeElement;
        returnTo = sc.id === "readyOverlay" || !a || a.matches("input, textarea") ? null : a;
      }
      if (!sc.contains(document.activeElement)) refocus();
    } else if (returnTo) {
      refocus();
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden", "class"], childList: true });
  }
})();
