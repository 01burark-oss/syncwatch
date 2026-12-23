// Telefonda Geri (alttaki geri tuşu ya da kenardan çekme hareketi).
// Uygulama Geri'yi önce sayfanın geçmişine sorar (WebView geri gidebiliyorsa geri gider,
// gidemiyorsa uygulamadan çıkar). Sayfa en üste tek bir "bekçi" geçmiş kaydı koyar;
// Geri o kaydı silince (popstate) sırayla şunu yapar:
//   açık pencere / menü / tam ekran kapanır → kategori sayfasından geri → Ayarlar'dan Profil'e
//   → başka sekmeden Ana sayfaya → odadaysa "tekrar geri" ile odadan çıkılır
//   → ana sayfada "Çıkmak için tekrar geri" yazar, ancak ikinci Geri uygulamadan çıkar.
// Televizyonda Geri tuşunu uygulama zaten kendisi yakalar (tv.js, swTvBack); orada bu dosya bir şey yapmaz.
"use strict";

(function () {
  const UA = navigator.userAgent;
  const standalone = matchMedia("(display-mode: standalone)").matches;
  if (!/Android/i.test(UA) || / SyncWatchTV/.test(UA)) return;
  if (!/ SyncWatchApp/.test(UA) && !standalone) return;

  const $id = (id) => document.getElementById(id);
  const isTv = () => document.documentElement.classList.contains("tv");
  function shown(el) {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  }

  // Açık pencereler (en üstteki en sonda). Ayarlar sayfası pencere değil, sekmedir.
  const POPUPS = ".linkDlg, [role=dialog]:not(#pgSettings), .voiceMenu, #reactPick, #subMenu, #setMenu, #sheet";
  const CLOSERS = "[data-close], [id$=Close], [id$=Cancel], [aria-label=Kapat], .filmClose";
  const openPopups = () => [...document.querySelectorAll(POPUPS)].filter((el) => !el.hidden && shown(el));

  function closeTopPopup() {
    const list = openPopups();
    if (!list.length) return false;
    const top = list[list.length - 1];
    const before = list.length;
    const closed = () => openPopups().length < before || !shown(top);
    // Önce pencerenin kendi kapat düğmesi (en güvenlisi: o pencerenin kendi kodu çalışır).
    const box = top.closest(".linkDlg") || top;
    const btn = [...box.querySelectorAll(CLOSERS)].find(shown);
    if (btn) { btn.click(); if (closed()) return true; }
    if (top.id === "sheet" && typeof closeSheet === "function") { closeSheet(); if (closed()) return true; }
    if (top.matches("#subMenu, #setMenu, #reactPick") && typeof closePlayerMenus === "function") {
      closePlayerMenus(); if (closed()) return true;
    }
    if (top.matches(".voiceMenu") && typeof closeMenus === "function") { closeMenus(); if (closed()) return true; }
    // Son çare: Esc (pencerelerin çoğu Esc ile kapanır). Sayfa içi tam ekran Esc'le kapanmasın.
    const fsWas = typeof pseudoFs !== "undefined" && pseudoFs;
    if (fsWas) pseudoFs = false;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    if (fsWas) pseudoFs = true;
    // Kapanamayan pencere (ör. kurtarma kodu) açık kalır; Geri yine de uygulamadan çıkarmaz.
    return true;
  }

  // ---------- Kısa yazı ("tekrar geri") ----------
  let hint = null, hintT = 0;
  function showHint(text) {
    if (!hint) {
      hint = document.createElement("div");
      hint.className = "backHint";
      hint.setAttribute("role", "status");
      document.body.appendChild(hint);
    }
    hint.textContent = text;
    hint.classList.remove("on");
    void hint.offsetWidth;
    hint.classList.add("on");
    clearTimeout(hintT);
    hintT = setTimeout(() => hint.classList.remove("on"), 2000);
  }
  function hideHint() { if (hint) hint.classList.remove("on"); }

  const WINDOW = 2000; // ikinci Geri için süre
  let roomArmed = 0;

  // Geri'yi sayfa karşıladıysa true; karşılamadıysa (ana sayfa) false.
  function handle() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      return true;
    }
    if (openPopups().length) return closeTopPopup();
    // Tam ekranda yandan açılan sohbet tam ekrandan önce kapanır.
    const wrap = $id("videoWrap");
    if (wrap && wrap.classList.contains("dockOpen") && typeof setDock === "function") { setDock(false); return true; }
    if (typeof pseudoFs !== "undefined" && pseudoFs && typeof updateImmersive === "function") {
      pseudoFs = false; updateImmersive(); return true;
    }
    // Yan çevrilince (ya da kendiliğinden çevrilince) açılan tam ekran: Geri ondan çıkar.
    if (document.body.classList.contains("immersive") && $id("fsBtn")) { $id("fsBtn").click(); return true; }
    const app = $id("app");
    if (app && !app.hidden) {
      // Yanlışlıkla kenardan çekince film ortasında odadan atılmasın: ikinci Geri çıkarır.
      if (Date.now() - roomArmed < WINDOW) { roomArmed = 0; hideHint(); $id("leaveBtn").click(); return true; }
      roomArmed = Date.now();
      showHint("Odadan çıkmak için tekrar geri");
      return true;
    }
    const join = $id("join");
    if (join && !join.hidden && join.classList.contains("tabs")) {
      const tab = join.dataset.tab;
      const genreBack = [...document.querySelectorAll(".genreBack")].find(shown);
      if (genreBack) { genreBack.click(); return true; }
      if (tab === "settings" && typeof window.settingsBack === "function") { window.settingsBack(); return true; }
      if (tab && tab !== "home" && typeof showTab === "function") { showTab("home"); return true; }
    }
    return false;
  }

  // ---------- Bekçi geçmiş kaydı ----------
  const GUARD = { swBack: 1 };
  const isGuard = (s) => !!(s && s.swBack);
  // Sayfanın kendi replaceState'i (oda adresi) bekçi işaretini silmesin.
  const rs = history.replaceState.bind(history);
  history.replaceState = function (state, title, url) {
    return rs(state == null && isGuard(history.state) ? GUARD : state, title, url);
  };
  const arm = () => { if (!isGuard(history.state)) history.pushState(GUARD, "", location.href); };
  arm(); // yenilenince zaten bekçideysek yenisi eklenmez
  // Bekçiyi geri koyarken yeni kayıt eklenmez, ileri gidilir. Dokunuş olmadan eklenen kayıt
  // tarayıcıda "atlanacak" sayılıyor, geride geri gidilecek kayıt kalmıyor ve ikinci Geri
  // doğrudan uygulamadan çıkıyordu. İleri gitmek o işareti koymaz.
  function rearm() {
    if (isGuard(history.state)) return;
    history.forward();
    setTimeout(() => { if (!isGuard(history.state)) arm(); }, 250);
  }

  let exitArmed = false, exitT = 0;
  window.addEventListener("popstate", () => {
    if (isGuard(history.state)) return; // ileri gidildi: yine bekçideyiz
    if (isTv()) { rearm(); return; }
    if (exitArmed) return; // bekçisiz ikinci Geri uygulamayı kapatır; buraya gelinirse bir şey yapma
    let handled = false;
    try { handled = handle(); } catch { handled = true; }
    if (handled) { rearm(); return; }
    // Ana sayfa: bekçiyi geri koymadan bekle; bu sürede gelen Geri uygulamadan çıkar.
    exitArmed = true;
    showHint("Çıkmak için tekrar geri");
    clearTimeout(exitT);
    exitT = setTimeout(() => { exitArmed = false; rearm(); }, WINDOW);
  });
  // Dokunuşla başka bir şey yapılırsa çıkış beklemesi biter (bekçi yerine konur).
  // pointerdown değil click: kenardan kaydırma da sayfaya bir an dokunuş olarak düşüyor.
  document.addEventListener("click", () => {
    if (!exitArmed) return;
    exitArmed = false; clearTimeout(exitT); hideHint(); rearm();
  }, true);

  // Yeni uygulama (MainActivity) Geri'yi geçmişe hiç bırakmadan doğrudan buraya sorar:
  // 1 = sayfa karşıladı (ya da "Çıkmak için tekrar geri" yazdı), 0 = uygulama arka plana geçsin.
  let nativeExitAt = 0;
  window.swBack = function () {
    let handled = false;
    try { handled = handle(); } catch { handled = true; }
    if (handled) { nativeExitAt = 0; return true; }
    if (Date.now() - nativeExitAt < WINDOW) { nativeExitAt = 0; hideHint(); return false; }
    nativeExitAt = Date.now();
    showHint("Çıkmak için tekrar geri");
    return true;
  };
  document.addEventListener("click", () => { if (nativeExitAt) { nativeExitAt = 0; hideHint(); } }, true);
})();
