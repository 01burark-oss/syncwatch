// Televizyon: kumandanın yön tuşlarıyla gezinme (Android TV / Google TV uygulaması).
// Uygulama TV'de açılınca tarayıcı kimliğine " SyncWatchTV" ekler. Tarayıcıda denemek
// ya da TV'nin kendi tarayıcısında açmak için adrese ?tv=1 eklenir (?tv=0 kapatır).
// Diğer dosyalara dokunmadan çalışır; TV değilse hiçbir şey yapmaz.
//
// Ana sayfa TV'de alt çubuk yerine soldaki dar bir şeritle gezilir (tv.css): sola basınca
// şerit açılır, sağa basınca kaldığın yere dönersin. Afiş sıraları odaklanan afişi ekranın
// rahat bir yerinde tutacak biçimde kayar.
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

  // Sayfa geniş bir CSS ekranında açılırsa (ör. 1920 piksel, ölçeksiz) her şey 960 genişliğe
  // göre büyütülür; arayüz 10 adımdan okunacak boyutta kalsın.
  function fitZoom() {
    const z = Math.max(1, Math.min(4, Math.round((innerWidth / 960) * 4) / 4));
    root.style.setProperty("--tvZoom", String(z));
    root.style.zoom = z > 1 ? String(z) : "";
  }
  fitZoom();
  window.addEventListener("resize", () => { root.style.zoom = ""; fitZoom(); });

  const FOCUSABLE = "button, a[href], input:not([type=hidden]), select, textarea, [tabindex], .frProf, [role=button]";
  // Açık bir pencere ya da menü varsa gezinme onun içinde kalır.
  const POPUPS = "[role=dialog], .voiceMenu, #reactPick, #readyOverlay";
  // Kumandayla ulaşılmayan küçük, fareye göre düşünülmüş düğmeler.
  // Odada yalnızken boş kalan "Odadakiler" düğmesi birkaç piksellik bir nokta: odak oraya
  // gidince ekranda görünmüyordu (davet "Davet et"te).
  const SKIP = ".cwDel, .rowArrow, #people:empty";
  const CLOSERS = "[data-close], [id$=Close], [id$=Cancel], [aria-label=Kapat], .filmClose";
  const DIRS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
  const $id = (id) => document.getElementById(id);
  const nav = $id("homeNav");
  const joinEl = $id("join");
  const appEl = $id("app");

  const fastVis = typeof Element !== "undefined" && "checkVisibility" in Element.prototype;
  function shown(el) {
    if (!el) return false;
    // Yeni WebView'de tek çağrı (gizli üst öğe, visibility); eskisinde stil okunur.
    if (fastVis) return el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
    if (!el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  }
  function scope() {
    const open = [...document.querySelectorAll(POPUPS)].filter(shown);
    return open.length ? open[open.length - 1] : document.body;
  }
  // Ana sayfada yüzlerce afiş var: ekranın çok uzağındakiler (iki ekran yukarı, üç ekran
  // aşağı) baştan elenir, pahalı görünürlük denetimi yalnızca yakındakilere yapılır.
  // Zayıf TV işlemcisinde her tuşta bu liste kuruluyor.
  function candidates(sc, all) {
    const far = !all && sc === document.body;
    const top = -innerHeight * 2, bottom = innerHeight * 3;
    // Video ekranı kaplarken (tam ekran) altta kalan oda düğmeleri görünmez ama odaklanabiliyordu:
    // tam ekran düğmesinden sağa basınca odak gizli "Odadan çık"a gidiyor, Tamam odadan atıyordu.
    // Videonun dışındaki öğe yalnızca gerçekten üstte görünüyorsa sayılır.
    const wrap = $id("videoWrap");
    const cover = sc === document.body && document.body.classList.contains("immersive") && wrap && shown(wrap) ? wrap : null;
    const onTop = (el, r) => {
      const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
      const hit = document.elementFromPoint(x, y);
      return !!hit && (hit === el || el.contains(hit) || !cover.contains(hit));
    };
    return [...sc.querySelectorAll(FOCUSABLE)].filter((el) => {
      if (el.disabled || el.tabIndex === -2) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 && r.height <= 1) return false;
      if (far && (r.bottom < top || r.top > bottom)) return false;
      // Yatayda ekranın tamamen dışında: yalnızca kayan bir sıranın (afişler) içindeyse sayılır;
      // değilse kapalı bir çekmece ya da kaydırılmış bir panel, odak oraya kaçmasın.
      if ((r.right <= 0 || r.left >= innerWidth) && !scrollerOf(el, "x")) return false;
      if (!(!el.matches(SKIP) && !el.closest("[inert], [aria-hidden=true]") && shown(el))) return false;
      return !cover || cover.contains(el) || onTop(el, r);
    });
  }

  // ---------- Sol şerit (ana sayfa gezinmesi) ----------
  const railOn = () => !!(nav && joinEl && !joinEl.hidden && joinEl.classList.contains("tabs") && shown(nav));
  const inNav = (el) => !!(nav && el && nav.contains(el));
  const navBtns = () => (nav ? [...nav.querySelectorAll(".navBtn")].filter(shown) : []);
  // Şeritte açık sekmenin düğmesi (Ayarlar, Profil'in altında sayılır).
  const navActive = () => (nav && (nav.querySelector(".navBtn.on") ||
    (curTab() === "settings" && nav.querySelector(".navBtn[data-tab=profile]")) || navBtns()[0])) || null;
  const curTab = () => (joinEl && joinEl.dataset.tab) || "home";
  // Her sekmede en son odaklanan öğe: şeritten sağa dönünce oraya gelinir.
  const memory = Object.create(null);
  const rowMem = new WeakMap(); // afiş sırası -> en son odaklanan afiş
  document.addEventListener("focusin", (e) => {
    const t = e.target;
    if (railOn() && joinEl.contains(t) && !inNav(t) && scope() === document.body) memory[curTab()] = t;
    const row = t.closest && t.closest(".recsRow");
    if (row) rowMem.set(row, t);
    if (t !== document.body && t !== root) lastAddr = addrOf(t);
    const pop = t.closest && t.closest(POPUPS);
    if (!pop && t !== document.body && t !== root) lastOutside = t;
    if (nav) nav.classList.toggle("tvOpen", inNav(t));
  });
  // Odaklı öğenin "adresi": liste yeniden çizilip öğe silinince (ör. ana sayfa önbellekten
  // sonra sunucudan tazelenince) odak başa atlamasın, aynı afişe ya da aynı yere dönsün.
  let lastAddr = null, lastOutside = null;
  const labelOf = (el) => (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
  // Satırın başlığı (ör. Ayarlar satırında alt yazı değişse de "Bu cihazdakiler" aynı kalır).
  const headOf = (el) => { const h = el.querySelector("strong, b, h3"); return h ? h.textContent.trim() : ""; };
  function groupOf(el) {
    const g = el.closest(".homeRow, .roomRecs, .tiles, .genreList, [role=dialog], .page, #homeNav");
    if (!g) return null;
    const h = g.querySelector(".roomRecsHead strong, h2, h3, strong");
    return { g, key: (g.id || g.className) + "|" + (h ? h.textContent.trim() : "") };
  }
  function addrOf(el) {
    const grp = groupOf(el);
    const sib = grp ? [...grp.g.querySelectorAll(FOCUSABLE)] : [];
    return { el, label: labelOf(el), head: headOf(el), group: grp && grp.key, idx: sib.indexOf(el), tab: curTab(), cls: el.tagName + "." + (el.classList[0] || "") };
  }
  function recover(list, a = lastAddr) {
    if (!a || (a.el && a.el.isConnected && shown(a.el)) || a.tab !== curTab()) return null;
    const same = list.filter((el) => el.tagName + "." + (el.classList[0] || "") === a.cls);
    const byLabel = a.label && same.filter((el) => labelOf(el) === a.label);
    if (byLabel && byLabel.length === 1) return byLabel[0];
    const byHead = a.head && same.filter((el) => headOf(el) === a.head);
    if (byHead && byHead.length === 1) return byHead[0];
    if (!a.group) return null;
    const inGroup = same.filter((el) => { const g = groupOf(el); return g && g.key === a.group; });
    if (!inGroup.length) return null;
    const g = groupOf(inGroup[0]).g;
    const sib = [...g.querySelectorAll(FOCUSABLE)];
    return inGroup.find((el) => sib.indexOf(el) === a.idx) || inGroup[Math.min(inGroup.length - 1, Math.max(0, a.idx))] || null;
  }
  function contentList(list) { return list.filter((el) => !inNav(el)); }
  // Sekmenin içindeki ilk mantıklı öğe: önce ana düğme, yazı kutusu en son (klavye açılmasın).
  function pageStart(list) {
    const pool = contentList(list);
    const mark = pool.find((el) => el.hasAttribute("data-tv-start") && inView(el));
    if (mark) return mark;
    const prim = pool.find((el) => el.matches(".primary") && inView(el));
    if (prim) return prim;
    const noText = pool.filter((el) => !el.matches("input, textarea, select"));
    return first(noText.length ? noText : pool);
  }
  function enterContent(list) {
    const m = memory[curTab()];
    if (m && m.isConnected && shown(m) && !inNav(m)) { focusEl(m); return true; }
    const again = m && !m.isConnected && recover(contentList(list));
    if (again) { focusEl(again); return true; }
    const to = pageStart(list);
    if (to) { focusEl(to); return true; }
    return false;
  }

  // ---------- Odak ve kaydırma ----------
  function inView(el) {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  }
  // Geri dönüş: bir yöne gidip hemen ters yöne basınca geldiğin öğeye dönülür
  // (ör. ilerleme çubuğundan aşağı inince yine oynat düğmesine).
  const OPP = { up: "down", down: "up", left: "right", right: "left" };
  let lastMove = null;
  function moveTo(from, to, dir) {
    if (!to) return;
    lastMove = { from, to, dir };
    focusEl(to);
  }
  function cameFrom(act, dir, list) {
    const m = lastMove;
    if (!m || m.to !== act || OPP[m.dir] !== dir || !m.from.isConnected || !list.includes(m.from)) return null;
    return m.from;
  }
  function focusEl(el) {
    if (!el) return;
    if (el.tabIndex < 0 && !el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
    comfortScroll(el);
  }

  // Kaydırma: hızlı tuşlamada yumuşak kaydırma henüz bitmemiş olur; hedefi hatırlayıp
  // bir sonraki hesabı ondan yaparız, yoksa liste geride kalır.
  const planned = new WeakMap();
  let fastScroll = false;
  const scrollHow = () => (fastScroll || root.classList.contains("calm") ? "auto" : "smooth");
  const PLAN_MS = 550;
  // Plan yalnızca kaydırma hâlâ yoldaysa geçerli: şu anki konum başlangıçla hedef arasında
  // olmalı. Başka bir şey (sayfanın kendi scrollTo'su, yeniden çizim) kaydırdıysa eski hedef
  // yok sayılır; yoksa odak ekranın dışında kalıyordu.
  const posOf = (sc, axis) => (sc === window ? (axis === "x" ? scrollX : scrollY) : (axis === "x" ? sc.scrollLeft : sc.scrollTop));
  function planOf(sc, axis) {
    const p = planned.get(sc);
    const q = p && p[axis];
    if (!q || performance.now() - p.t >= PLAN_MS) return null;
    const now = posOf(sc, axis);
    return now >= Math.min(q.from, q.to) - 2 && now <= Math.max(q.from, q.to) + 2 ? q.to : null;
  }
  function setPlan(sc, axis, v) {
    const p = planned.get(sc) || {};
    p[axis] = { to: v, from: posOf(sc, axis) }; p.t = performance.now();
    planned.set(sc, p);
  }
  function scrollerOf(el, axis) {
    for (let p = el.parentElement; p && p !== document.body && p !== root; p = p.parentElement) {
      const s = getComputedStyle(p);
      const ov = axis === "x" ? s.overflowX : s.overflowY;
      if ((ov === "auto" || ov === "scroll") &&
        (axis === "x" ? p.scrollWidth > p.clientWidth + 1 : p.scrollHeight > p.clientHeight + 1)) return p;
    }
    return null;
  }
  function fixedAncestor(el) {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).position === "fixed") return true;
    }
    return false;
  }
  // Sayfa büyütülünce (zoom, 1920 genişliğinde TV) kutunun ekrandaki ölçüsü ile kendi
  // kaydırma birimi ayrışır: Chrome'un yeni zoom davranışında scrollLeft/scrollTop büyütülmemiş
  // pikseldir, getBoundingClientRect büyütülmüş. Oran ölçülerek çevrilir (eski WebView'de 1 çıkar);
  // yoksa sıralar iki kat kayıyor, odaktaki afiş ekranın solundan taşıyordu.
  function unitOf(sc, rect) {
    const w = rect.width;
    return w > 0 && sc.offsetWidth ? sc.offsetWidth / w : 1;
  }
  function comfortScroll(el) {
    const r = el.getBoundingClientRect();
    // Yatay sıra (afişler): odaktaki afişin iki yanında komşusundan bir parça görünsün.
    const hs = scrollerOf(el, "x");
    if (hs) {
      const cr = hs.getBoundingClientRect();
      const k = unitOf(hs, cr);
      const cw = hs.clientWidth;
      const cur = planOf(hs, "x") ?? hs.scrollLeft;
      const left = hs.scrollLeft + (r.left - cr.left) * k;
      const rw = r.width * k;
      const st = getComputedStyle(hs);
      const m = Math.min(rw * 0.55 + 18, cw * 0.22);
      // Sol pay en az sıranın iç boşluğu kadar (şeridin altında kalmasın), sağda komşu görünsün.
      const mL = Math.max(parseFloat(st.paddingLeft) || 0, m), mR = Math.max(parseFloat(st.paddingRight) || 0, m);
      let to = cur;
      if (left - mL < cur) to = left - mL;
      else if (left + rw + mR > cur + cw) to = left + rw + mR - cw;
      to = Math.max(0, Math.min(hs.scrollWidth - cw, Math.round(to)));
      if (to !== cur) { setPlan(hs, "x", to); hs.scrollTo({ left: to, behavior: scrollHow() }); }
    }
    // Dikey: sıradaki afişlerde sıranın tamamı (başlığıyla) ekranın ortasına gelir;
    // diğer öğelerde yalnızca kenara yaklaşınca kayar.
    const vs = scrollerOf(el, "y");
    if (!vs && fixedAncestor(el)) return;
    const row = el.closest(".homeRow, .roomRecs, .recsRow, .tiles");
    const box = row && !el.closest(POPUPS) ? (el.closest(".homeRow, .roomRecs") || el) : el;
    const br = box.getBoundingClientRect();
    const vr = vs ? vs.getBoundingClientRect() : null;
    const k = vs ? unitOf(vs, vr) : 1;
    const vTop = vs ? vr.top : 0;
    const vh = vs ? vs.clientHeight : innerHeight;
    const now = vs ? vs.scrollTop : scrollY;
    const cur = planOf(vs || window, "y") ?? now;
    const top = now + (br.top - vTop) * k;
    const h = br.height * k;
    let to = cur;
    if (row && h < vh * 0.85 && !vs) to = top - (vh - h) / 2;
    else {
      const m = Math.min(vh * 0.16, 90);
      if (top - m < cur) to = top - m;
      else if (top + h + m > cur + vh) to = Math.min(top - m, top + h + m - vh);
      // Sayfanın başına yakınken en üste kadar kayılır: başlık / tanıtımın adı yarım kalmasın
      // (ör. sıralardan "İzle"ye çıkınca filmin adı ekranın üstünde kesik kalıyordu).
      if (!vs && to < cur && to < vh * 0.5 && top + h + m <= vh) to = 0;
    }
    const max = vs ? vs.scrollHeight - vs.clientHeight : document.documentElement.scrollHeight - innerHeight;
    to = Math.max(0, Math.min(max, Math.round(to)));
    if (Math.abs(to - cur) < 2) return;
    setPlan(vs || window, "y", to);
    (vs || window).scrollTo({ top: to, behavior: scrollHow() });
  }

  // Bulunduğun öğeden o yöndeki en yakın öğe: yön eksenindeki uzaklık + yan kayma (ağır basar).
  function next(from, dir, list) {
    const a = from.getBoundingClientRect();
    // Geniş bir öğeden (ör. arama kutusu) aşağı/yukarı inerken okuma yönüne göre soldan başla.
    const wide = (dir === "up" || dir === "down") && a.width > 320;
    const ax = wide ? a.left + 24 : a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;
    for (const el of list) {
      if (el === from || el.contains(from) || from.contains(el)) continue;
      const b = el.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let main, side, overlap;
      if (dir === "right") { main = b.left - a.right; if (bx <= ax + 1) continue; side = Math.abs(by - ay); overlap = b.top < a.bottom && b.bottom > a.top; }
      else if (dir === "left") { main = a.left - b.right; if (bx >= ax - 1) continue; side = Math.abs(by - ay); overlap = b.top < a.bottom && b.bottom > a.top; }
      // Yukarı/aşağı: hedef gerçekten bir alt/üst satırda olmalı. Aynı satırda birkaç piksel
      // kaymış komşu (ör. odakta büyüyen "İzle"nin yanındaki "Beğendim") sayılmaz; yoksa
      // en üstte yukarıya basınca odak yandaki düğmeye kayıyordu.
      else if (dir === "down") { main = b.top - a.bottom; if (by <= ay + 1 || b.bottom - a.bottom < Math.min(a.height, b.height) / 2) continue; side = Math.abs(bx - ax); overlap = b.left < a.right && b.right > a.left; }
      else { main = a.top - b.bottom; if (by >= ay - 1 || a.top - b.top < Math.min(a.height, b.height) / 2) continue; side = Math.abs(bx - ax); overlap = b.left < a.right && b.right > a.left; }
      const score = Math.max(0, main) + side * (overlap ? 0.5 : 2.5) + (overlap ? 0 : 40);
      if (score < bestScore) { bestScore = score; best = el; }
    }
    return best;
  }
  // Aynı satırda mı: dikeyde en az kısa olanın yarısı kadar örtüşmeli. Odakta büyüyen
  // düğme (ör. 1920'de "Sesi kapat") üstteki ilerleme çubuğuna birkaç piksel değince
  // sağa basmak çubuğa gidiyordu.
  function sameRow(a, b) {
    return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= Math.min(a.height, b.height) / 2;
  }
  // Odak yokken: ekranda görünen ilk öğe (soldan yukarıdan).
  function first(list) {
    const inV = list.filter(inView);
    const pool = inV.length ? inV : list;
    return pool.slice().sort((x, y) => { const a = x.getBoundingClientRect(), b = y.getBoundingClientRect(); return (a.top - b.top) || (a.left - b.left); })[0];
  }

  // Odada "İzlenecek dosyayı seç" bir etikettir; kumandayla seçilebilsin ve odaya girince
  // odak ilk ona gelsin (Tamam dosya seçiciyi açar).
  for (const el of document.querySelectorAll("#placeholder .pick")) {
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.setAttribute("data-tv-start", "");
  }

  // Profil açılınca odak sağ üstteki "Ayarlar" yerine sayfanın kendisine (ilk sekme) gelsin.
  { const t = document.querySelector("#pgTabs button"); if (t) t.setAttribute("data-tv-start", ""); }

  // ---------- Oynatıcı ----------
  const pWrap = $id("videoWrap");
  const playing = () => typeof fileLoaded !== "undefined" && fileLoaded && !appEl.hidden && $id("readyOverlay").hidden;
  // Oynatıcı kontrolleri (video yokken aynı kutudaki dosya seçme ekranı sayılmaz).
  const inCtrls = (el) => !!(pWrap && el && el !== pWrap && pWrap.contains(el) && !pWrap.classList.contains("empty"));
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
    if (typeof immersive !== "undefined" && !immersive && !appEl.hidden) tvFull(true);
  });

  // Sarma (ilerleme çubuğunda ya da video modunda sağ/sol): tuşlar birikir, bırakınca tek
  // seferde sarılır (karşı tarafa tek "sar" gider, TV her basışta videoyu yeniden aramaz);
  // önizleme karesi ve hedef süre yolda gösterilir. Basılı tutunca hız zamanla artar,
  // tuş tekrarı ne kadar hızlı gelirse gelsin adımlar saniyede en fazla ~8 kez atılır.
  let scrubT = null, scrubTimer = 0, scrubLast = 0, holdFrom = 0, scrubFrom = 0;
  const canScrub = () => typeof previewT !== "undefined" && typeof renderTime === "function" && typeof video !== "undefined" && video.duration > 0;
  function scrub(dir, repeat) {
    if (!canScrub()) { if (typeof skip === "function" && !repeat) skip(dir === "left" ? -10 : 10); return; }
    const now = performance.now();
    if (!repeat || !holdFrom) holdFrom = now;
    if (repeat && now - scrubLast < 120) return;
    scrubLast = now;
    const held = now - holdFrom;
    const dur = video.duration;
    // Uzun filmde daha büyük adım: 10 sn, sonra 30 sn, sonra süreye göre (en az 60 sn).
    const step = held < 900 ? 10 : held < 2600 ? 30 : Math.max(60, Math.round(dur / 90 / 10) * 10);
    if (scrubT == null) { scrubT = video.currentTime; scrubFrom = scrubT; }
    scrubT = Math.max(0, Math.min(dur - 0.5, scrubT + (dir === "left" ? -step : step)));
    previewT = scrubT;
    try { dragging = true; } catch {}
    renderTime();
    if (typeof showPreview === "function") {
      const r = $id("seek").getBoundingClientRect();
      try { showPreview(r.left + r.width * (scrubT / dur), scrubT); } catch {}
    }
    if (typeof showCtrls === "function") showCtrls();
    if (typeof tapFx === "function") {
      const d = Math.round(scrubT - scrubFrom);
      tapFx(d < 0 ? "left" : "right", (d < 0 ? "−" : "+") + fmtDelta(Math.abs(d)));
    }
    clearTimeout(scrubTimer);
    scrubTimer = setTimeout(scrubCommit, 1100);
  }
  function fmtDelta(s) {
    if (s < 60) return String(s);
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = String(s % 60).padStart(2, "0");
    return h ? h + ":" + String(m).padStart(2, "0") + ":" + r : m + ":" + r;
  }
  function scrubCancel() {
    clearTimeout(scrubTimer);
    scrubT = null; holdFrom = 0; previewT = null;
    try { dragging = false; } catch {}
    const p = $id("seekPrev");
    if (p) p.hidden = true;
    if (typeof renderTime === "function") renderTime();
  }
  function scrubCommit() {
    clearTimeout(scrubTimer);
    if (scrubT == null) return;
    const t = scrubT;
    scrubT = null; holdFrom = 0;
    previewT = null;
    try { dragging = false; } catch {}
    const prev = $id("seekPrev");
    if (prev) prev.hidden = true;
    if (Math.abs(t - video.currentTime) > 0.3) video.currentTime = t;
    renderTime();
    if (typeof scheduleHide === "function") scheduleHide();
  }

  function textCaret(el, dir) {
    // Yazı kutusunda sağ/sol imleci gezdirir; yalnızca ucundayken dışarı çıkar.
    if (!el.matches("input, textarea") || /^(button|checkbox|radio|submit|range)$/.test(el.type)) return false;
    if (dir === "up" || dir === "down") return el.tagName === "TEXTAREA" && el.value.includes("\n");
    let s, e;
    try { s = el.selectionStart; e = el.selectionEnd; } catch { return false; }
    if (s == null) return false;
    return dir === "left" ? !(s === 0 && e === 0) : !(s === el.value.length && e === el.value.length);
  }

  let navEnterAt = 0, navAt = 0;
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
      scrub(k === "MediaRewind" ? "left" : "right", e.repeat);
      e.preventDefault(); return;
    }
    if (k === "MediaStop" && playing()) {
      if (!video.paused) togglePlay();
      if (typeof showCtrls === "function") showCtrls();
      e.preventDefault(); return;
    }
    // Altyazı (CC) tuşu: altyazı menüsü; Bilgi / Menü tuşu: kontroller.
    if ((k === "ClosedCaptionToggle" || k === "Subtitle") && playing()) {
      if (typeof showCtrls === "function") showCtrls();
      const b = $id("cSubs");
      if (b && shown(b)) { b.click(); }
      e.preventDefault(); return;
    }
    if ((k === "Info" || k === "ContextMenu") && playing() && scope() === document.body) {
      playerFocus(); e.preventDefault(); return;
    }
    // TV'nin kendi tarayıcısında (?tv=1) kumandanın Geri tuşu.
    if ((k === "GoBack" || k === "BrowserBack") && typeof window.swTvBack === "function") {
      window.swTvBack(); e.preventDefault(); return;
    }
    // Esc gönderen kumandalar ve klavye: uygulamanın Geri tuşuyla aynı sıra (kategori sayfası,
    // tam ekran, oda...). Yalnızca pencere kapatan eski Esc'in kaldığı yerler de böyle tutarlı.
    // swTvBack pencereleri kapatmak için kendisi sahte bir Esc gönderir; o buraya takılmaz.
    if (k === "Escape" && e.isTrusted && typeof window.swTvBack === "function") {
      if (window.swTvBack()) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }

    const dir = DIRS[k];
    // Video açıkken ve odak hiçbir düğmede değilken: sağ/sol sarar (player.js),
    // yukarı/aşağı kontrolleri açar, Tamam oynatır / durdurur.
    if (k === "Enter" && scrubT != null) { scrubCommit(); e.preventDefault(); e.stopPropagation(); return; }
    if (playing() && idle(act) && scope() === document.body) {
      if (dir === "up" || dir === "down") { if (!e.repeat) playerFocus(); e.preventDefault(); e.stopPropagation(); }
      else if (k === "Enter") { if (!e.repeat) { togglePlay(); if (typeof showCtrls === "function") showCtrls(); } e.preventDefault(); e.stopPropagation(); }
      // Sağ/sol: biriktirerek sar (player.js'teki her basışta sarma yerine).
      else if (dir === "left" || dir === "right") { scrub(dir, e.repeat); e.preventDefault(); e.stopPropagation(); }
      return;
    }

    if (k === "Enter" && inNav(act)) {
      navEnterAt = performance.now();
      // Açık sekmeyi yeniden seçmek: sayfanın başına dönülür (kaldığın yere değil).
      if (act.dataset.tab && act.dataset.tab === curTab()) { delete memory[curTab()]; lastAddr = null; }
    }
    if (k === "Enter" && act && act !== document.body && (e.key !== "Enter" ? !act.matches("input, textarea") : !act.matches("button, a, input, select, textarea, summary"))) {
      act.click(); e.preventDefault(); return;
    }
    if (!dir) return;
    if (act && act.matches("input[type=range]") && (dir === "left" || dir === "right")) { e.stopPropagation(); return; }
    if (act && act.id === "seek" && (dir === "left" || dir === "right")) { scrub(dir, e.repeat); e.preventDefault(); e.stopPropagation(); return; }
    if (act && act.id === "seek" && scrubT != null) scrubCommit();
    if (act && textCaret(act, dir)) { e.stopPropagation(); return; }

    // Gizlenmiş kontrol çubuğu: ilk tuş yalnızca çubuğu gösterir.
    if (inCtrls(act) && pWrap.classList.contains("cHidden")) { showCtrls(); e.preventDefault(); e.stopPropagation(); return; }
    if (inCtrls(act) && typeof showCtrls === "function") showCtrls();

    const sc = scope();
    e.preventDefault();
    e.stopPropagation(); // player.js okları sarma için kullanmasın
    // Basılı tutulan yön tuşu: odak saniyede ~9 adımdan hızlı gitmez (zayıf TV'de liste
    // geride kalmasın), kaydırma da yumuşak değil anında olur.
    const tNow = performance.now();
    if (e.repeat && tNow - navAt < 110) return;
    navAt = tNow;
    fastScroll = e.repeat;
    let list = candidates(sc);
    if (!list.length) return;
    const rail = sc === document.body && railOn();
    if (!act || act === document.body || !sc.contains(act) || !shown(act)) {
      if (rail && !enterContent(list)) focusEl(navActive());
      else if (!rail) focusEl(first(list));
      return;
    }
    // Odak, nudge ile ekranın dışına kaymış öğede: ona doğru basınca önce geri kaydırılır.
    if ((dir === "up" || dir === "down") && !inNav(act)) {
      const r = act.getBoundingClientRect();
      const vs = scrollerOf(act, "y");
      const v = vs ? vs.getBoundingClientRect() : { top: 0, bottom: innerHeight };
      if ((dir === "up" && r.bottom <= v.top) || (dir === "down" && r.top >= v.bottom)) { nudge(act, dir); return; }
    }
    if (rail) {
      if (inNav(act)) {
        // Şeritte: yukarı/aşağı şeritte kalır, sağa basınca sayfaya (kaldığın yere) döner.
        if (dir === "right") { enterContent(list); return; }
        if (dir === "left") return;
        const to = next(act, dir, navBtns());
        if (to) focusEl(to);
        return;
      }
      let content = contentList(list);
      // Sağ/sol yalnızca aynı sıradaki öğelere gider; başka sıranın kaymış afişine atlamaz.
      if (dir === "left" || dir === "right") {
        const a = act.getBoundingClientRect();
        content = content.filter((el) => sameRow(a, el.getBoundingClientRect()));
      }
      let to = cameFrom(act, dir, content) || next(act, dir, content);
      // Başka bir afiş sırasına geçerken o sırada en son kalınan afişe dönülür (görünüyorsa).
      const row = to && to.closest(".recsRow");
      if (row && row !== act.closest(".recsRow")) {
        const m = rowMem.get(row);
        if (m && m.isConnected && shown(m) && inView(m)) to = m;
      }
      if (to) { moveTo(act, to, dir); return; }
      // Sayfanın sol kenarından sola: şerit açılır (o an açık olan sekmede).
      if (dir === "left") focusEl(navActive());
      else nudge(act, dir);
      return;
    }
    // Sağ/sol önce aynı satırdakilere bakar (ör. oynatıcıda düğmeler arasında kalır,
    // üstteki ilerleme çubuğuna kaçmaz); satırda bir şey yoksa en yakın öğeye gider.
    const back = cameFrom(act, dir, list);
    if (back) { moveTo(act, back, dir); return; }
    if (dir === "left" || dir === "right") {
      const a = act.getBoundingClientRect();
      const same = list.filter((el) => sameRow(a, el.getBoundingClientRect()));
      const to = next(act, dir, same);
      if (to) { moveTo(act, to, dir); return; }
    }
    const to = next(act, dir, list);
    if (to) moveTo(act, to, dir);
    else nudge(act, dir);
  }, true);

  // O yönde gidilecek öğe kalmadı ama içerik devam ediyor (ör. film kartının altındaki
  // oyuncular ve "Nereden izlenir", sayfa sonundaki atıf yazısı): yalnızca kaydırılır,
  // kumandayla okunamayan yer kalmasın. Odak yerinde durur.
  function nudge(act, dir) {
    if (dir !== "up" && dir !== "down") return;
    const vs = scrollerOf(act, "y");
    if (!vs && fixedAncestor(act)) return;
    const el = vs || document.scrollingElement || root;
    const vh = vs ? vs.clientHeight : innerHeight;
    const now = vs ? vs.scrollTop : scrollY;
    const max = el.scrollHeight - vh;
    const to = Math.max(0, Math.min(max, Math.round(now + (dir === "down" ? 1 : -1) * vh * 0.4)));
    if (Math.abs(to - now) < 2) return;
    setPlan(vs || window, "y", to);
    (vs || window).scrollTo({ top: to, behavior: scrollHow() });
  }

  // Basılı tutulan sarma tuşu bırakılınca hemen uygula.
  window.addEventListener("keyup", (e) => {
    fastScroll = false;
    if (scrubT != null && /^(ArrowLeft|ArrowRight|MediaFastForward|MediaRewind)$/.test(e.key)) {
      holdFrom = 0;
      clearTimeout(scrubTimer);
      // Kısa bir bekleme: art arda basışlar tek sarmada birleşsin.
      scrubTimer = setTimeout(scrubCommit, 650);
    }
  }, true);

  // Kontrol çubuğu kendiliğinden gizlenince odak bırakılır; oklar yine sarar.
  if (pWrap) {
    new MutationObserver(() => {
      if (pWrap.classList.contains("cHidden") && inCtrls(document.activeElement)) document.activeElement.blur();
    }).observe(pWrap, { attributes: true, attributeFilter: ["class"] });
  }

  // Şeritten bir sekme seçilince odak o sekmenin içine geçer.
  if (joinEl) {
    new MutationObserver(() => {
      if (performance.now() - navEnterAt > 800) return;
      navEnterAt = 0;
      setTimeout(() => {
        if (!inNav(document.activeElement)) return;
        const list = candidates(document.body, true);
        enterContent(list);
      }, 90);
    }).observe(joinEl, { attributes: true, attributeFilter: ["data-tab"] });
  }

  // Kumandadaki Geri tuşu (uygulama çağırır): açık pencereyi / menüyü / tam ekranı kapatır,
  // odadaysa odadan çıkar, ana sayfanın başka sekmesindeyse ana sekmeye döner.
  // Yapacak bir şey kalmadıysa false döner; uygulama o zaman arka plana geçer.
  const popState = () => [...document.querySelectorAll(POPUPS + ", #sheet")].filter(shown).length;
  const fsOn = () => typeof pseudoFs !== "undefined" && pseudoFs;
  window.swTvBack = function () {
    if (scrubT != null) { scrubCancel(); return true; }
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return true; }
    const before = popState();
    if (before) {
      // Esc, sayfa içi tam ekranı da kapatır (app.js); yalnızca pencere kapansın diye
      // tam ekran bayrağı Esc süresince indirilir.
      const fsWas = fsOn();
      if (fsWas) pseudoFs = false;
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      if (fsWas) pseudoFs = true;
      if (popState() !== before) { refocus(); return true; }
      const sc = scope();
      const close = sc !== document.body && sc.querySelector(CLOSERS + ", .ghost");
      if (close) { close.click(); refocus(); return true; }
      const sheet = $id("sheet");
      if (sheet && !sheet.hidden && typeof closeSheet === "function") { closeSheet(); refocus(); return true; }
      if (scope() !== document.body) return true; // kapatılamayan pencere (ör. kurtarma kodu): yerinde kal
    }
    // Oynatıcıda: önce kontroller gizlenir, sonra tam ekrandan odaya dönülür, sonra odadan çıkılır.
    if (pWrap && pWrap.classList.contains("dockOpen") && typeof setDock === "function") { setDock(false); refocus(); return true; }
    if (inCtrls(document.activeElement)) { document.activeElement.blur(); if (typeof hideCtrls === "function") hideCtrls(); return true; }
    if (fsOn()) {
      tvFull(false);
      // Odak tam ekran düğmesine döner (Tamam yeniden tam ekran yapar); sayfanın sol
      // üstündeki "Ses" düğmesine atlamasın.
      setTimeout(() => {
        if (fsBtn && shown(fsBtn) && !pWrap.classList.contains("empty")) { if (typeof showCtrls === "function") showCtrls(); focusEl(fsBtn); }
        else refocus();
      }, 60);
      return true;
    }
    if (appEl && !appEl.hidden) {
      // Önce odağı bırak (video modu: oklar sarar); ikinci Geri odadan çıkar.
      if (playing() && !idle(document.activeElement)) { document.activeElement.blur(); return true; }
      $id("leaveBtn").click(); return true;
    }
    if (joinEl && !joinEl.hidden && joinEl.dataset.tab) {
      const tab = joinEl.dataset.tab;
      // Kategori sayfası (ana sayfada ya da Ara'da açılan tür): Geri önce onu kapatır ve
      // odağı açan düğmeye (tür hapı) döndürür; yoksa şeride gidip bir sonraki Geri
      // uygulamayı arka plana atıyordu.
      const gBack = [...joinEl.querySelectorAll(".genreBack")].find(shown);
      if (gBack) {
        const from = genreFrom;
        genreFrom = null;
        delete memory[tab]; lastAddr = null;
        gBack.click();
        setTimeout(() => {
          if (from && from.isConnected && shown(from)) { focusEl(from); return; }
          const l = candidates(document.body, true);
          // Hap yeniden çizildiyse (sıralar tazelendi) aynı yazılı düğme aranır.
          const twin = from && l.find((el) => el.className === from.className && labelOf(el) === labelOf(from));
          if (twin) { focusEl(twin); return; }
          if (!enterContent(l)) focusEl(navActive());
        }, 120);
        return true;
      }
      // Ayarlar, Profil'in alt sayfasıdır: Geri, Profil'e döner.
      if (tab === "settings" && typeof window.settingsBack === "function") {
        window.settingsBack();
        setTimeout(() => { const l = candidates(document.body, true); if (!enterContent(l)) focusEl(navActive()); }, 90);
        return true;
      }
      // Sol şeritli düzende Geri önce şeride (açık sekmenin düğmesine) ve sayfanın başına
      // döner; şeritteyken ana sekmeye; ana sekmenin şeridinde uygulamadan çıkar.
      if (railOn() && !inNav(document.activeElement)) {
        window.scrollTo({ top: 0, behavior: scrollHow() });
        focusEl(navActive());
        return true;
      }
      if (tab !== "home" && typeof showTab === "function") {
        showTab("home");
        setTimeout(() => focusEl(navActive()), 60);
        return true;
      }
    }
    return false;
  };
  let returnTo = null, returnAddr = null;
  // Kategori sayfasını açan düğme (tür hapı, "Tümü" bağlantısı): Geri'de odak oraya döner.
  let genreFrom = null;
  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest("button");
    if (t && joinEl && joinEl.contains(t) && !inNav(t) && !t.matches(".genreBack") &&
      ![...joinEl.querySelectorAll(".genreBack")].some(shown)) genreFrom = t;
  }, true);
  // Pencere açılınca: varsa ana düğmeye, yoksa kapat düğmesi dışındaki ilk öğeye.
  function dialogStart(sc, list) {
    const auto = sc.querySelector("[autofocus]");
    if (auto && list.includes(auto)) return auto;
    const mark = list.find((el) => el.hasAttribute("data-tv-start"));
    if (mark) return mark;
    // Geri alınamaz bir soru (ör. "Yeni kod al" eski kurtarma kodunu bozar): odak
    // güvenli düğmede ("Vazgeç") başlar, yanlışlıkla Tamam'a basılınca bir şey olmasın.
    const keep = list.find((el) => el.matches(".endAskKeep"));
    if (keep && list.some((el) => el.matches(".endAskDel"))) return keep;
    const prim = list.find((el) => el.matches(".primary") && !el.matches(CLOSERS));
    if (prim) return prim;
    const rest = list.filter((el) => !el.matches(CLOSERS) && !el.matches("input, textarea"));
    return first(rest.length ? rest : list);
  }
  function refocus() {
    setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body && shown(a) && scope().contains(a)) return;
      const sc = scope();
      if (sc === document.body && returnTo && returnTo.isConnected && shown(returnTo)) { focusEl(returnTo); returnTo = null; returnAddr = null; return; }
      const list = candidates(sc, true);
      if (!list.length) return;
      // Pencereyi açan öğe kapanınca yeniden çizildiyse (ör. "Neler yeni" Ayarlar'ı yeniden
      // çizer) aynı satıra dönülür; yoksa odak listenin başına atlıyordu.
      if (sc === document.body && returnAddr) {
        const twin = recover(list, returnAddr);
        returnTo = null; returnAddr = null;
        if (twin) { focusEl(twin); return; }
      }
      if (sc !== document.body) focusEl(dialogStart(sc, list));
      else if (railOn()) { if (!enterContent(list)) focusEl(navActive()); }
      else focusEl(first(list));
    }, 60);
  }

  // Odak hiçbir yerde değilse (sayfa açıldı, odaya girildi, öğe kayboldu) görünür ilk
  // mantıklı öğeye konur: televizyonda odak hep bir yerde görünsün. Yazı kutusuna kendiliğinden
  // gidilmez (ekran klavyesi açılmasın); video modunda boş odak bilerek bırakılır.
  let settleTimer = 0;
  function settle() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a !== root && a.isConnected && shown(a)) return;
      if (playing()) return;
      const sc = scope();
      const list = candidates(sc, true).filter((el) => !el.matches("input, textarea, select"));
      if (!list.length) return;
      const back = recover(list);
      if (back && sc.contains(back)) { focusEl(back); return; }
      if (sc !== document.body) focusEl(dialogStart(sc, list));
      else if (railOn()) { if (!enterContent(list)) focusEl(navActive()); }
      else focusEl(pageStart(list) || first(list));
    }, 260);
  }

  // Yeni bir pencere açılınca odak onun içine geçer (kumandayla dışarıda kalmasın).
  // Kapanınca odak, pencereyi açan öğeye (ör. afiş) geri döner.
  let lastScope = null;
  new MutationObserver(() => {
    const sc = scope();
    if (sc === lastScope) { settle(); return; }
    const prev = lastScope;
    lastScope = sc;
    if (sc !== document.body) {
      // Video başlarken (Hazırım) ya da yazı kutusundan açılan pencereden sonra odak geri gelmez:
      // video modunda oklar sarar, yazı kutusu da klavyeyi yeniden açmaz.
      if (prev === document.body || !prev) {
        // Pencere kendi düğmesine hemen odaklandıysa (ör. "Kapat"), açan öğe ondan önceki odaktır.
        let a = document.activeElement;
        if (a && sc.contains(a)) a = lastOutside && lastOutside.isConnected ? lastOutside : null;
        returnTo = sc.id === "readyOverlay" || !a || a === document.body || a.matches("input, textarea") ? null : a;
        returnAddr = returnTo && addrOf(returnTo);
      }
      if (!sc.contains(document.activeElement)) refocus();
    } else if (returnTo) {
      refocus();
    } else settle();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden", "class"], childList: true });
  // Odaklı öğe silinince (ör. liste yeniden çizildi) odak boşa düşmesin.
  document.addEventListener("focusout", (e) => { if (!e.relatedTarget) settle(); });
  // Oynatıcı menüsünde − / + sınıra gelip pasifleşince odak yanındaki düğmeye geçer.
  document.addEventListener("focusout", (e) => {
    const b = e.target;
    if (!b.disabled || !b.closest("#setMenu, #subMenu")) return;
    const to = [...b.parentElement.querySelectorAll("button")].find((x) => !x.disabled && shown(x));
    if (to) setTimeout(() => focusEl(to), 0);
  });
  settle();
  }
})();
