// Ana sayfanın üstündeki büyük tanıtım alanı: geniş arka plan görseli, yapımın
// yazı logosu (yoksa adı), türler, kısa özet ve "İzle" / "Beğendim" düğmeleri.
// Seçili türün (Tümü / Filmler / Diziler...) en çok izlenenlerinden birkaçı sırayla döner.
//
// home.js loadHome içinden heroLoad(kind) çağırır. catalog.js: catGet, catEl, openFilm,
// profOf, setProfile, TM_IMG. app.js: $, safeGet.
"use strict";

const HERO_TTL = 15 * 60 * 1000;
const HERO_EVERY = 9000;
let heroItemsNow = [];
let heroIdx = 0;
let heroKind = null;
let heroSeq = 0;
let heroTimer = 0;
let heroHold = false;

const heroPg = $("pgHome");
const heroArt = catEl("div", "heroArt");
heroArt.setAttribute("aria-hidden", "true");
const heroBox = catEl("section", "hero");
heroBox.id = "homeHero";
heroBox.setAttribute("aria-roledescription", "tanıtım");
heroBox.hidden = true;
heroArt.hidden = true;
heroPg.prepend(heroArt);
heroPg.querySelector(".pageHead").after(heroBox);

const heroPath = (kind) => "/api/tmdb/hero" + (kind === "all" ? "" : "?type=" + kind);
const heroSmall = () => window.matchMedia("(max-width: 700px)").matches;
// fanart.tv'den gelen görsel tam adrestir; TMDB'den gelen yalnızca yol.
const heroSrc = (p, size) => /^https:\/\//.test(p) ? p : TM_IMG + size + p;
// Dik ekranda geniş görsel yüksekliği doldurmak için 3-4 kat büyütülür ve bulanıklaşır;
// orada yazısız afiş, yatay ekranda ise ekranın gerçek piksel genişliğine yetecek boy.
const heroTall = () => window.matchMedia("(orientation: portrait) and (max-width: 900px)").matches;
function heroImg(item) {
  if (heroTall() && item.tall) return heroSrc(item.tall, "w1280");
  // TV: en fazla 1280 genişlik. "original" 4K görseller az bellekli TV çubuğunda her
  // geçişte onlarca MB açılıyor, ana sayfa kumandada ağırlaşıyordu.
  // Hafif kipte (zayıf cihaz) de aynı sınır.
  const root = document.documentElement.classList;
  if (root.contains("tv") || root.contains("lite")) return heroSrc(item.backdrop, "w1280");
  const px = Math.min(window.innerWidth, 1500) * (window.devicePixelRatio || 1);
  return heroSrc(item.backdrop, px > 1280 || heroTall() ? "original" : "w1280");
}
const heroCalm = () => document.documentElement.classList.contains("calm") ||
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function heroIcon(path) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = path;
  return s;
}
const HEART = '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/>';

// Arka plan iki katmanla yumuşakça değişir.
// Hızlı geçişte görseller sırasız inebilir: yalnızca en son istenen gösterilir.
let heroWant = "";
function heroSetArt(item) {
  const url = heroImg(item);
  heroWant = url;
  const cur = heroArt.querySelector(".heroImg.on");
  if (cur && cur.dataset.src === url) return;
  const img = new Image();
  img.className = "heroImg" + (heroTall() && item.tall ? " tall" : "");
  img.alt = "";
  img.decoding = "async";
  // İlk tanıtım görseli sayfanın en büyük öğesi: afişlerden önce insin.
  if (!cur && "fetchPriority" in img) img.fetchPriority = "high";
  img.dataset.src = url;
  img.src = url;
  const show = () => {
    if (heroWant !== url) return; // bu arada başka bir yapıma geçildi
    heroArt.appendChild(img);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      img.classList.add("on");
      for (const old of heroArt.querySelectorAll(".heroImg")) {
        if (old === img) continue;
        old.classList.remove("on");
        setTimeout(() => old.remove(), 900);
      }
    }));
  };
  // Afişte w1280 boyu yoksa özgün boya geç.
  const retry = () => {
    if (!/\/w1280\//.test(img.src)) return show();
    img.onerror = show;
    img.src = img.src.replace("/w1280/", "/original/");
  };
  if (img.complete) show();
  else { img.onload = show; img.onerror = retry; }
}

function heroMeta(item) {
  const row = catEl("div", "heroMeta");
  if (item.rating) {
    const r = catEl("span", "heroRate");
    r.append(heroIcon('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>'),
      document.createTextNode(item.rating.toFixed(1).replace(".", ",")));
    row.appendChild(r);
  }
  const bits = [item.year, item.type === "tv" ? "Dizi" : "Film"];
  if (item.type === "tv" && item.seasons) bits.push(item.seasons + " sezon");
  else if (item.runtime) bits.push(item.runtime >= 60 ? `${Math.floor(item.runtime / 60)} sa ${item.runtime % 60} dk` : item.runtime + " dk");
  row.appendChild(catEl("span", "", bits.filter(Boolean).join(" · ")));
  return row;
}

function heroDraw(dir) {
  const item = heroItemsNow[heroIdx];
  if (!item) return;
  heroSetArt(item);
  const info = catEl("div", "heroInfo");
  if (dir) info.classList.add(dir > 0 ? "fromR" : "fromL");
  if (item.logo) {
    const h = catEl("h3", "heroTitle hasLogo");
    const logo = new Image();
    logo.className = "heroLogo";
    logo.alt = item.title;
    logo.decoding = "async";
    logo.src = heroSrc(item.logo, "w500");
    // Logo gelmezse adı yazı olarak göster.
    logo.onerror = () => { h.classList.remove("hasLogo"); h.textContent = item.title; };
    h.appendChild(logo);
    info.appendChild(h);
  } else info.appendChild(catEl("h3", "heroTitle", item.title));
  if (item.tagline) info.appendChild(catEl("p", "heroTag", item.tagline));
  info.appendChild(heroMeta(item));
  if (item.genres && item.genres.length) {
    const g = catEl("div", "heroGenres");
    for (const name of item.genres) g.appendChild(catEl("span", "", name));
    info.appendChild(g);
  }
  info.appendChild(catEl("p", "heroOver", item.overview || ""));

  const acts = catEl("div", "heroActs");
  const play = catEl("button", "primary heroPlay");
  play.type = "button";
  play.append(heroIcon('<path d="M8 5.5v13l11-6.5z"/>'), catEl("span", "", "İzle"));
  play.addEventListener("click", () => openFilm(item));
  const like = catEl("button", "ghost heroLike");
  like.type = "button";
  const liked = () => !!(typeof profOf === "function" && profOf(item) && profOf(item).liked);
  const paint = () => {
    like.classList.toggle("on", liked());
    like.setAttribute("aria-pressed", liked() ? "true" : "false");
    like.lastChild.textContent = liked() ? "Beğendin" : "Beğendim";
  };
  like.append(heroIcon(HEART), catEl("span", "", ""));
  paint();
  like.addEventListener("click", async () => {
    like.disabled = true;
    await setProfile(item, { liked: !liked() });
    like.disabled = false;
    paint();
  });
  acts.append(play, like);
  info.appendChild(acts);

  const old = heroBox.querySelector(".heroInfo");
  const hadFocus = old && old.contains(document.activeElement);
  if (old) old.replaceWith(info); else heroBox.prepend(info);
  if (hadFocus) play.focus({ preventScroll: true });
  heroBox.setAttribute("aria-label", item.title);
  heroDots();
  // Yükseklik ResizeObserver'dan gelir (yerleşim bittikten sonra, ölçüm zorlanmadan).
  if (!("ResizeObserver" in window)) heroFit();
}

function heroDots() {
  const nav = heroBox.querySelector(".heroNav");
  nav.hidden = heroItemsNow.length < 2;
  const dots = nav.querySelector(".heroDots");
  dots.textContent = "";
  heroItemsNow.forEach((x, i) => {
    const d = catEl("button", "heroDot" + (i === heroIdx ? " on" : ""));
    d.type = "button";
    d.tabIndex = -1;
    d.setAttribute("aria-label", x.title);
    d.addEventListener("click", () => heroGo(i - heroIdx));
    dots.appendChild(d);
  });
}

function heroGo(step) {
  const n = heroItemsNow.length;
  if (n < 2 || !step) return;
  heroIdx = (heroIdx + step + n) % n;
  heroDraw(heroCalm() ? 0 : step);
  heroArm();
}

// Kumandayla ya da klavyeyle içindeyken (fareyle tıklanınca değil) dönmesin.
function heroFocused() {
  const a = document.activeElement;
  if (!a || !heroBox.contains(a)) return false;
  try { return a.matches(":focus-visible") || document.documentElement.classList.contains("tv"); } catch { return true; }
}
// Kendiliğinden dönme: üstüne gelince, içine odaklanınca, sekme açık değilken ya da
// "Az hareket" açıkken durur.
function heroArm() {
  clearTimeout(heroTimer);
  heroTimer = setTimeout(() => {
    // Aşağı kaydırılıp tanıtım ekrandan çıktıysa da dönmez (görünmeyen büyük görselin
    // geçişi, sıralarda gezerken boşuna çizim yükü).
    const visible = !document.hidden && !heroBox.hidden && joinEl && !joinEl.hidden && joinEl.dataset.tab === "home" &&
      heroBox.getBoundingClientRect().bottom > 0;
    if (visible && !heroHold && !heroCalm() && !heroFocused()) heroGo(1);
    else heroArm();
  }, HERO_EVERY);
}

// Arka plan, başlıktan tanıtımın altına kadar uzanır.
function heroFit() {
  if (heroBox.hidden) return;
  const h = heroBox.offsetTop + heroBox.offsetHeight + (heroSmall() ? 24 : 64);
  heroArt.style.height = h + "px";
}

function heroShell() {
  const nav = catEl("div", "heroNav");
  const prev = catEl("button", "heroArrow");
  prev.type = "button";
  prev.setAttribute("aria-label", "Önceki");
  prev.appendChild(heroIcon('<path d="M15 5l-7 7 7 7"/>'));
  prev.addEventListener("click", () => heroGo(-1));
  const next = catEl("button", "heroArrow");
  next.type = "button";
  next.setAttribute("aria-label", "Sonraki");
  next.appendChild(heroIcon('<path d="M9 5l7 7-7 7"/>'));
  next.addEventListener("click", () => heroGo(1));
  nav.append(prev, catEl("div", "heroDots"), next);
  heroBox.appendChild(nav);
}
heroShell();

heroBox.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") heroHold = true; });
heroBox.addEventListener("pointerleave", () => { heroHold = false; });
// Telefonda sağa/sola kaydırınca sıradaki.
let heroTouch = null;
heroBox.addEventListener("touchstart", (e) => {
  const t = e.touches[0];
  heroTouch = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
}, { passive: true });
heroBox.addEventListener("touchend", (e) => {
  if (!heroTouch) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - heroTouch.x, dy = t.clientY - heroTouch.y;
  heroTouch = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) heroGo(dx < 0 ? 1 : -1);
}, { passive: true });
window.addEventListener("resize", heroFit);
if ("ResizeObserver" in window) new ResizeObserver(heroFit).observe(heroBox);

// Son görülen tanıtım (catSnapGet) beklemeden çizilir, tazesi gelince aynıysa dokunulmaz.
async function heroLoad(kind) {
  const my = ++heroSeq;
  const path = heroPath(kind);
  const snap = !catReady(path, HERO_TTL) && catSnapGet(path);
  if (snap) heroApply(kind, snap);
  const d = await catGet(path, HERO_TTL);
  if (my !== heroSeq) return;
  if (snap && d && d.error) return; // tazesi gelmedi: son görülen kalsın
  heroApply(kind, d);
}
function heroApply(kind, d) {
  const items = (d && Array.isArray(d.items) ? d.items : []).filter((x) => x && x.backdrop);
  if (!items.length) {
    heroBox.hidden = heroArt.hidden = true;
    heroPg.classList.remove("withHero");
    return;
  }
  const same = kind === heroKind && items.length === heroItemsNow.length &&
    items.every((x, i) => x.id === heroItemsNow[i].id);
  heroKind = kind;
  if (same && !heroBox.hidden) { heroItemsNow = items; return; }
  heroItemsNow = items;
  heroIdx = 0;
  heroBox.hidden = heroArt.hidden = false;
  heroPg.classList.add("withHero");
  heroDraw(0);
  heroArm();
  // Sıradaki görseller önceden insin: geçişte boşluk olmasın (hafif kipte yalnızca biri).
  setTimeout(() => {
    for (const x of items.slice(1, document.documentElement.classList.contains("lite") ? 2 : 3)) { const i = new Image(); i.src = heroImg(x); }
  }, 1500);
}
// Önizleme kalkınca (başka hesap ya da oturum yok) tanıtım da boşalır.
function heroClear() {
  heroSeq++;
  heroKind = null;
  heroItemsNow = [];
  clearTimeout(heroTimer);
  heroBox.hidden = heroArt.hidden = true;
  heroPg.classList.remove("withHero");
  heroArt.querySelectorAll(".heroImg").forEach((i) => i.remove());
}
// home.js sayfayı bu dosyadan önce açtıysa tanıtım da gelsin.
if (homeLoaded) heroLoad(homeKind);
