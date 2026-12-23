// Hareket: geçişler ve küçük dokunuşlar (motion.css ile birlikte). Başka dosyaya
// dokunmaz; DOM'u gözleyip yalnızca sınıf ekler ya da süs öğesi koyar. Hata olursa
// hiçbir şey gizli kalmaz: gizli başlangıç (.mxPre, .mxImg) ancak buradan eklenir.
// Hiçbir tıklamayı geciktirmez ya da yutmaz.
"use strict";

(function () {
  const root = document.documentElement;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const isTv = () => root.classList.contains("tv");
  // Hafif kip (zayıf cihaz, index.html swLiteSync): afiş belirme hareketleri TV'deki gibi yok.
  const light = () => isTv() || root.classList.contains("lite");
  // Ayarlar > Az hareket (sw-calm) sistem ayarı gibi davranır.
  try { if (localStorage.getItem("sw-calm") === "1") root.classList.add("calm"); } catch {}
  const calm = () => reduce.matches || root.classList.contains("calm");
  const restart = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

  // ---------- Afişler ve satırlar: ilk görününce hafifçe yükselir ----------
  // Aynı içerik kısa sürede yeniden çizilirse (profil iki kez çizilir, arkadaşlar
  // listesi yoklamayla yenilenir) yeniden oynatılmaz.
  const RISE = ".tile, .cwTile, .frRow, .frInvite";
  const seen = new Map(); // anahtar -> son görülme
  const keyOf = (el) => el.className.replace(/\bmx\w+/g, "") + "|" + (el.textContent || "").slice(0, 80);
  const windowFor = (el) => (el.matches(".frRow, .frInvite") ? Infinity : 1500);
  let batch = 0, batchAt = 0;
  const io = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
    const now = performance.now();
    if (now - batchAt > 120) batch = 0;
    batchAt = now;
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target;
      io.unobserve(el);
      el.style.setProperty("--mxD", Math.min(batch++, 8) * 40 + "ms");
      el.classList.remove("mxPre");
      el.classList.add("mxRise");
    }
  }, { rootMargin: "0px 40px 0px 40px", threshold: 0.01 }) : null;
  document.addEventListener("animationend", (e) => {
    const t = e.target;
    if (e.animationName === "mxRise" || (e.animationName === "mxFade" && t.classList && t.classList.contains("mxRise"))) {
      t.classList.remove("mxRise");
      t.style.removeProperty("--mxD");
    }
  });
  // TV: afiş belirme hareketi yok. Yüzlerce afişi izleyen gözcü ve kayarken oynayan
  // animasyonlar zayıf TV işlemcisinde kumandayı ağırlaştırıyordu.
  function rise(el) {
    if (!io || calm() || light()) return;
    const k = keyOf(el);
    const now = Date.now();
    const last = seen.get(k);
    seen.set(k, now);
    if (seen.size > 600) seen.delete(seen.keys().next().value);
    if (last && now - last < windowFor(el)) return;
    el.classList.add("mxPre");
    io.observe(el);
  }

  // ---------- Afiş resimleri yüklenince belirir ----------
  function fadeImg(img) {
    if (calm() || light() || img.complete || !img.closest(".poster")) return;
    img.classList.add("mxImg");
    const on = () => img.classList.add("mxImgOn");
    img.addEventListener("load", on, { once: true });
    img.addEventListener("error", on, { once: true });
  }

  // ---------- Sohbet: yeni mesaj balonu ----------
  const msgs = document.getElementById("messages");

  // Eklenen öğeleri tek geçişte işle.
  new MutationObserver((muts) => {
    let chatAdds = [];
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (m.target === msgs) { chatAdds.push(n); continue; }
        if (n.matches(RISE)) rise(n);
        if (n.tagName === "IMG") fadeImg(n);
        if (n.firstElementChild) {
          for (const x of n.querySelectorAll(RISE)) rise(x);
          for (const x of n.querySelectorAll(".poster img")) fadeImg(x);
        }
      }
    }
    // Geçmiş topluca gelince oynatma; yalnızca tek tük yeni mesajlar.
    if (chatAdds.length && chatAdds.length <= 3 && !calm()) {
      for (const n of chatAdds) if (n.matches(".msg, .sys, .who")) n.classList.add("mxMsg");
    }
  }).observe(document.body, { childList: true, subtree: true });
  document.addEventListener("animationend", (e) => {
    if (e.animationName === "mxMsgIn") e.target.classList.remove("mxMsg");
  });
  for (const x of document.querySelectorAll(RISE)) rise(x);

  // ---------- Kapanış: pencere ve menüler söner ----------
  // Uygulama pencereyi [hidden] ile anında kapatır ve buna güvenir; o yüzden asıl öğeye
  // dokunmuyoruz. Yerine tıklanamayan, odaklanılamayan bir kopyası kısa süre söner.
  const GHOST = ".linkDlg, .voiceMenu";
  function ghost(el) {
    if (calm() || isTv() || !el.parentNode || el.classList.contains("mxGhost")) return;
    // Kapanırken görünür müydü? (Üst öğe de gizliyse kopya da görünmez; boşuna yapma.)
    if (el.parentElement && !el.parentElement.getClientRects().length) return;
    const g = el.cloneNode(true);
    g.hidden = false;
    g.classList.add("mxGhost");
    g.setAttribute("aria-hidden", "true");
    g.setAttribute("inert", "");
    g.removeAttribute("role");
    for (const x of g.querySelectorAll("[role]")) x.removeAttribute("role");
    for (const x of g.querySelectorAll("video, audio, iframe")) x.remove();
    // Kimlikler kopyada kalır (konum kuralları kimliğe bağlı olabilir); kopya asıl
    // öğeden sonra gelir, getElementById hep asıl öğeyi bulur.
    el.after(g);
    const done = () => { clearTimeout(t); g.remove(); };
    const t = setTimeout(done, 400);
    g.addEventListener("animationend", (e) => { if (e.target === g) done(); });
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      const el = m.target;
      if (m.oldValue !== null || !el.hidden || !el.matches(GHOST)) continue;
      ghost(el);
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });

  // ---------- Alt çubuk: kayan gösterge ve simge sekmesi ----------
  const nav = document.getElementById("homeNav");
  if (nav) {
    const ind = document.createElement("span");
    ind.className = "mxNavInd still";
    ind.setAttribute("aria-hidden", "true");
    nav.prepend(ind);
    let lastOn = null;
    const place = () => {
      const on = nav.querySelector(".navBtn.on");
      const show = !!on && !on.classList.contains("navMain") && on.offsetWidth > 0;
      if (show) {
        ind.style.width = on.offsetWidth + "px";
        ind.style.height = on.offsetHeight + "px";
        ind.style.setProperty("--x", on.offsetLeft + "px");
        ind.style.setProperty("--y", on.offsetTop + "px");
      }
      ind.classList.toggle("on", show);
      // İlk yerleşimde kaymasın; sonra kaysın.
      if (ind.classList.contains("still") && show) requestAnimationFrame(() => requestAnimationFrame(() => ind.classList.remove("still")));
      if (on !== lastOn && lastOn && on && !calm()) {
        const icon = on.querySelector(":scope > svg, .navPlay");
        if (icon) restart(icon, "mxBounce");
      }
      lastOn = on;
    };
    // Ölçüm karede bir kez: sınıf değişir değişmez okumak yerleşimi betiğin ortasında zorluyordu.
    let placeRaf = 0;
    const placeSoon = () => { if (!placeRaf) placeRaf = requestAnimationFrame(() => { placeRaf = 0; place(); }); };
    new MutationObserver(placeSoon).observe(nav, { subtree: true, attributes: true, attributeFilter: ["class"], childList: true });
    if ("ResizeObserver" in window) new ResizeObserver(() => { ind.classList.add("still"); place(); }).observe(nav);
    nav.addEventListener("animationend", (e) => { if (e.animationName === "mxBounce") e.target.classList.remove("mxBounce"); });
    place();
  }

  // ---------- Bildirim (toast) her ekranda görünsün ----------
  // app.js'teki toast() odanın içindeki #toast'u kullanır. Oda kapalıyken (ana sayfa,
  // Ayarlar, Profil, kurtarma kodu penceresi) "Kod kopyalandı" gibi yazılar hiç
  // görünmüyordu. Oda açık değilse aynı görünümde, sayfanın üstünde sabit bir kopya çıkar.
  if (typeof window.toast === "function") {
    const roomToast = window.toast;
    let gEl = null, gTimer = 0;
    window.toast = function (text) {
      const app = document.getElementById("app");
      if (app && !app.hidden) return roomToast(text);
      if (!gEl) {
        gEl = document.createElement("div");
        gEl.className = "toast gToast";
        gEl.setAttribute("role", "status");
        gEl.setAttribute("aria-live", "polite");
        gEl.hidden = true;
        document.body.appendChild(gEl);
      }
      gEl.hidden = true;
      void gEl.offsetWidth; // animasyonu baştan başlat
      gEl.textContent = text;
      gEl.hidden = false;
      clearTimeout(gTimer);
      gTimer = setTimeout(() => { gEl.hidden = true; }, 2400);
    };
  }

  // ---------- Yeşil düğmelerde basılan yerden dalga ----------
  document.addEventListener("pointerdown", (e) => {
    if (calm() || isTv() || e.button > 0) return;
    const b = e.target.closest && e.target.closest(".primary");
    if (!b || b.disabled) return;
    const r = b.getBoundingClientRect();
    if (!r.width) return;
    if (getComputedStyle(b).position === "static") b.style.position = "relative";
    let box = b.querySelector(":scope > .mxRippleBox");
    if (!box) {
      box = document.createElement("span");
      box.className = "mxRippleBox";
      box.setAttribute("aria-hidden", "true");
      b.appendChild(box);
    }
    const size = Math.hypot(r.width, r.height) * 2;
    const w = document.createElement("span");
    w.className = "mxRipple";
    w.style.width = w.style.height = size + "px";
    w.style.left = e.clientX - r.left - size / 2 + "px";
    w.style.top = e.clientY - r.top - size / 2 + "px";
    box.appendChild(w);
    w.addEventListener("animationend", () => w.remove(), { once: true });
    setTimeout(() => w.remove(), 900);
  }, { passive: true });
})();
