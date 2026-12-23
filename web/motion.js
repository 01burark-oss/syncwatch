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
      // Hata yazısı görünürken yeni bir hata gelince (ör. ikinci kez yanlış şifre) yeniden sallanır.
      const t = m.target;
      if (m.addedNodes.length && t.classList && t.classList.contains("joinErr") && !t.hidden && !calm()) {
        t.style.animation = "none"; void t.offsetWidth; t.style.animation = "";
      }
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

  // ---------- Durum yazıları yerinde değişir ----------
  // transitions.dev "Text states swap" (04): "Senkron" ↔ "Eşitleniyor…" gibi yazılar bir
  // anda zıplamak yerine hafifçe aşağıdan süzülür. Aynı yazı yeniden yazılırsa oynamaz.
  for (const id of ["syncState", "readyText"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    let last = el.textContent;
    new MutationObserver(() => {
      const now = el.textContent;
      if (now === last) return;
      last = now;
      if (calm() || !el.getClientRects().length) return;
      restart(el, "mxSwap");
    }).observe(el, { childList: true, characterData: true, subtree: true });
    el.addEventListener("animationend", (e) => { if (e.animationName === "mxSwap") el.classList.remove("mxSwap"); });
  }

  // ---------- Sekme grupları: seçili zemin kayar ----------
  // transitions.dev "Tabs sliding" (16): seçili düğmenin zemini yerine ayrı bir hap çizilir
  // ve yeni seçilene kayar. Ana sayfanın tür sırası (Tümü / Filmler …) ve iki-üç seçenekli
  // sekmeler (.catTabs). #pgTabs ve giriş sekmeleri polish.css'te zaten kayıyor. TV'de yok.
  const PILLS = ".kindRow, .catTabs:not(#pgTabs)";
  const pillRO = "ResizeObserver" in window ? new ResizeObserver((es) => {
    for (const e of es) { const box = e.target.closest(PILLS); if (box && box._mxPill) box._mxPill(true); }
  }) : null;
  function pill(box) {
    if (box._mxPill || isTv() || !pillRO) return;
    const p = document.createElement("span");
    p.className = "mxPill still";
    p.setAttribute("aria-hidden", "true");
    box.prepend(p);
    box.classList.add("mxPills");
    const place = (still) => {
      const on = box.querySelector(":scope > .on:not([hidden]):not(.mxPill)");
      const show = !!on && on.offsetWidth > 0;
      if (show) {
        if (still) p.classList.add("still");
        p.style.width = on.offsetWidth + "px";
        p.style.height = on.offsetHeight + "px";
        p.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
        if (p.classList.contains("still")) requestAnimationFrame(() => requestAnimationFrame(() => p.classList.remove("still")));
      }
      p.classList.toggle("mxPillShow", show);
      box.classList.toggle("mxPillsOn", show);
    };
    box._mxPill = place;
    // Sekme kodu bazen tüm çocukları dolaşıp "on" sınıfını değiştirir; hap etkilenmesin.
    new MutationObserver((muts) => {
      if (p.classList.contains("on")) p.classList.remove("on");
      if (muts.some((m) => m.target !== p)) place(false);
    }).observe(box, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"], childList: true });
    pillRO.observe(box);
    for (const b of box.children) if (b !== p) pillRO.observe(b);
    place(true);
  }
  const pillScan = (n) => {
    if (n.matches(PILLS)) pill(n);
    if (n.firstElementChild) for (const x of n.querySelectorAll(PILLS)) pill(x);
  };
  if (!isTv()) {
    for (const x of document.querySelectorAll(PILLS)) pill(x);
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1 && n.className !== "mxPill") pillScan(n);
    }).observe(document.body, { childList: true, subtree: true });
  }

  // ---------- Bildirim (toast): sıra, tür, süre ----------
  // app.js'teki toast() tek bir #toast'u kullanıyordu: arka arkaya gelen iki yazıdan ilki
  // hiç okunamadan siliniyor, uzun yazılar da 2,4 sn'de kayboluyordu. Burada yerine geçer:
  // - Yeni yazı üstte çıkar, öncekiler aşağı kayar (en fazla 3); aynı yazı tekrar gelirse
  //   yenisi eklenmez, süresi uzar.
  // - Süre yazının uzunluğuna göre (2,4–8 sn); hata yazıları biraz daha uzun kalır.
  // - Tür yazıdan anlaşılır (diğer dosyalar değişmeden): başarı yeşil onay işareti, hata kırmızı ünlem.
  //   İsteyen toast(yazı, { type: "ok" | "err" | "info", ms }) ile açıkça verebilir.
  // - Oda kapalıyken (ana sayfa, Ayarlar, pencereler) sayfanın üstünde sabit durur (.gToast).
  // Ekran okuyucu için tek bir canlı bölge kullanılır; görünen balonlar aria-hidden.
  // Geçiş: transitions.dev "Toast" ve "Banner stacking" tariflerinden uyarlandı (motion.css).
  if (typeof window.toast === "function") {
    const ERR = /(?:amadı|emedi|amıyor|emiyor|mıyor|miyor|muyor|müyor|madı\b|medi\b|verilmedi|bulunamadı|desteklemiyor|kesildi|koptu|bağlantı yok|çok büyük|gelmiyor|olmadı|hata)/i;
    const OK = /(?:kopyalandı|eklendi|kaydedildi|silindi|bitti|yüklendi|yeniden bağlandı|eşitlendi|giriş yapıldı|gösterildi|çağrıldı|atlandı|açıldı\s*·|altyazı açıldı)/i;
    const typeOf = (t) => (ERR.test(t) ? "err" : OK.test(t) ? "ok" : "info");
    const ICON = {
      ok: '<svg class="mxTIco" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9"/><path d="M6 10.4l2.6 2.6L14 7.6"/></svg>',
      err: '<svg class="mxTIco" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9"/><path d="M10 5.6v5.4"/><path d="M10 14.2v.2"/></svg>',
    };
    const MAX = 3, GAP = 6;
    let stack = []; // en yeni başta: { el, text, timer, box }
    let sr = null, srErr = null;
    const live = (text, err) => {
      if (!sr) {
        const mk = (assertive) => {
          const x = document.createElement("div");
          x.className = "mxSr";
          x.setAttribute("aria-live", assertive ? "assertive" : "polite");
          x.setAttribute("role", assertive ? "alert" : "status");
          document.body.appendChild(x);
          return x;
        };
        sr = mk(false); srErr = mk(true);
      }
      const r = err ? srErr : sr;
      r.textContent = "";
      setTimeout(() => { r.textContent = text; }, 30);
    };
    const layout = () => {
      let y = 0;
      stack.forEach((t, i) => {
        t.el.style.setProperty("--mxTy", y + "px");
        t.el.classList.toggle("mxTOld", i > 0);
        y += t.el.offsetHeight + GAP;
      });
    };
    const drop = (t, now) => {
      clearTimeout(t.timer);
      stack = stack.filter((x) => x !== t);
      if (now || calm()) t.el.remove();
      else {
        t.el.classList.add("mxTOut");
        setTimeout(() => t.el.remove(), 260);
      }
      layout();
    };
    const arm = (t, ms) => {
      clearTimeout(t.timer);
      const go = () => { t.timer = setTimeout(() => drop(t), ms); };
      // Sekme arka plandayken süre işlemesin; dönünce okunabilsin.
      if (document.hidden) {
        const v = () => { if (!document.hidden) { document.removeEventListener("visibilitychange", v); go(); } };
        document.addEventListener("visibilitychange", v);
      } else go();
    };
    window.toast = function (text, opts) {
      text = String(text == null ? "" : text);
      if (!text) return;
      const o = opts && typeof opts === "object" ? opts : {};
      const type = o.type || typeOf(text);
      const ms = o.ms || Math.min(8000, 2400 + Math.max(0, text.length - 28) * 45 + (type === "err" ? 1000 : 0));
      const app = document.getElementById("app");
      const anchor = document.getElementById("toast");
      const inRoom = !!(app && !app.hidden && anchor && anchor.parentNode);
      const box = inRoom ? anchor.parentNode : document.body;
      // Oda açıldı/kapandı: eski yerdeki balonlar hemen gider.
      for (const t of stack.slice()) if (t.box !== box) drop(t, true);
      live(text, type === "err");
      const same = stack.find((t) => t.text === text);
      if (same) {
        arm(same, ms);
        if (!calm()) restart(same.el, "mxTAgain");
        return;
      }
      const el = document.createElement("div");
      el.className = "toast mxT mxT-" + type + (inRoom ? "" : " gToast");
      el.setAttribute("aria-hidden", "true");
      el.innerHTML = ICON[type] || "";
      const span = document.createElement("span");
      span.className = "mxTTxt";
      span.textContent = text;
      el.appendChild(span);
      if (inRoom) anchor.after(el); else box.appendChild(el);
      const t = { el, text, box, timer: 0 };
      stack.unshift(t);
      while (stack.length > MAX) drop(stack[stack.length - 1]);
      layout();
      arm(t, ms);
    };
  }

  // ---------- Bekleyen düğme: dönen halka ----------
  // Birçok düğme işi bitene kadar kendini kapatıyor (disabled) ama bekleme belli olmuyordu.
  // Tıklama sırasında kapanan ve yazısı değişmeyen düğme "bekliyor" sayılır. transitions.dev
  // "Button loading" (40): halka 300 ms gecikir (hızlı işte hiç görünmez), çıkınca en az
  // 500 ms kalır, düğmenin genişliği değişmez. Yazısını değiştiren düğmeler (ör. "Listede"),
  // kendi göstergesi olanlar (.busy, güncelleme kartı) ve oynatıcı düğmeleri dışarıda.
  const LOAD_SKIP = ".updCard, .ctrls, .homeNav, .tile, .cwTile, .vmRow, .stRow";
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button");
    if (!b || b.disabled || b.closest(LOAD_SKIP)) return;
    const text = b.textContent;
    setTimeout(() => {
      if (!b.disabled || !b.isConnected || b.textContent !== text || b.classList.contains("busy") || b.classList.contains("mxLoad")) return;
      const t0 = performance.now();
      const sp = document.createElement("span");
      sp.className = "mxSpin";
      sp.setAttribute("aria-hidden", "true");
      sp.style.color = getComputedStyle(b).color;
      if (getComputedStyle(b).position === "static") b.style.position = "relative";
      b.appendChild(sp);
      b.classList.add("mxLoad");
      b.setAttribute("aria-busy", "true");
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        mo.disconnect();
        clearTimeout(cap);
        const shown = performance.now() - t0 - 300;
        setTimeout(() => {
          b.classList.remove("mxLoad");
          b.removeAttribute("aria-busy");
          sp.remove();
        }, shown > 0 ? Math.max(0, 500 - shown) : 0);
      };
      const mo = new MutationObserver(() => { if (!b.disabled) finish(); });
      mo.observe(b, { attributes: true, attributeFilter: ["disabled"] });
      const cap = setTimeout(finish, 30000);
    }, 0);
  }, true);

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
