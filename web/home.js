// Giriş yapınca görünen sayfalar ve alt çubuk:
// Ana sayfa (afiş sıraları) · Ara · Beraber izle (ortada) · Arkadaşlar · Profil.
// Odaya girince bu ekran tümüyle gizlenir.
//
// catalog.js'teki yardımcıları kullanır: catApi, catEl, catNote, filmTile, tileGrid,
// bindSearch, loadProfile, myProfile. app.js: $, myName, avatarColor, initials.
"use strict";

const joinEl = $("join");
const TAB_ORDER = ["home", "search", "watch", "friends", "profile", "settings"];
let homeLoaded = 0;
let pgTab = "liked";
const KINDS = ["all", "movie", "tv", "doc", "anim", "anime"];
let homeKind = KINDS.includes(localStorage.getItem("sw-homekind")) ? localStorage.getItem("sw-homekind") : "all";
let homeGenre = null;        // ana sayfada açık kategori: { disc, title }
let genreList = null;        // { movie: [{id,name}], tv: [...] }
let homeSeq = 0;

function recRow(title, items, subOf, hint, onAll) {
  const sec = catEl("section", "homeRow");
  const head = catEl("div", "roomRecsHead");
  head.appendChild(catEl("strong", "", title));
  if (hint) head.appendChild(catEl("small", "", hint));
  if (onAll) {
    const all = catEl("button", "rowAll", "Tümünü gör");
    all.type = "button";
    all.addEventListener("click", onAll);
    head.appendChild(all);
  }
  const row = catEl("div", "recsRow");
  for (const x of items) row.appendChild(filmTile(x, subOf ? subOf(x) : ""));
  sec.append(head, row);
  return sec;
}

// ---------- Kategoriler ----------
async function getGenres() {
  if (genreList) return genreList;
  const d = await catApi("/api/tmdb/genres");
  if (d && Array.isArray(d.movie)) genreList = d;
  return genreList || { movie: [], tv: [] };
}
function genreChips(list, type, onPick) {
  const row = catEl("div", "genreChips");
  for (const g of list) {
    const b = catEl("button", "genreChip", g.name);
    b.type = "button";
    b.addEventListener("click", () => onPick({ disc: { type, genre: g.id, sort: "pop" }, title: g.name }));
    row.appendChild(b);
  }
  return row;
}
const SORTS = [["pop", "Popüler"], ["top", "En sevilen"], ["new", "En yeni"]];
const typeWord = (t) => (t === "tv" ? "Dizi" : "Film");
// Bir kategorinin afiş ızgarası: sıralama seçimi ve "Daha fazla göster".
function drawGenreView(box, view, onBack) {
  box.textContent = "";
  const head = catEl("div", "genreHead");
  const back = catEl("button", "ghost genreBack", "‹ Geri");
  back.type = "button";
  back.addEventListener("click", onBack);
  const title = catEl("h3", "", view.title);
  head.append(back, title, catEl("small", "", typeWord(view.disc.type) + (view.disc.lang === "ja" ? " · Japon yapımı" : "")));
  const sorts = catEl("div", "catTabs genreSorts");
  for (const [k, label] of SORTS) {
    const b = catEl("button", "catTab" + ((view.disc.sort || "pop") === k ? " on" : ""), label);
    b.type = "button";
    b.addEventListener("click", () => {
      if ((view.disc.sort || "pop") === k) return;
      view.disc = { ...view.disc, sort: k };
      drawGenreView(box, view, onBack);
    });
    sorts.appendChild(b);
  }
  const grid = catEl("div", "tiles");
  const more = catEl("button", "ghost genreMore", "Daha fazla göster");
  more.type = "button";
  more.hidden = true;
  const note = catNote("Yükleniyor…");
  box.append(head, sorts, note, grid, more);
  const seen = new Set();
  let page = 0;
  const my = (view.seq = (view.seq || 0) + 1);
  const load = async () => {
    more.disabled = true;
    const q = new URLSearchParams({ type: view.disc.type, genre: view.disc.genre, sort: view.disc.sort || "pop", page: page + 1 });
    if (view.disc.lang) q.set("lang", view.disc.lang);
    const d = await catApi("/api/tmdb/discover?" + q);
    if (my !== view.seq) return;
    more.disabled = false;
    if (d.error) { note.textContent = d.nokey ? "Film kataloğu henüz ayarlanmadı." : d.error; note.hidden = false; return; }
    page = d.page;
    for (const x of d.items || []) {
      const k = tmKey(x);
      if (seen.has(k)) continue;
      seen.add(k);
      grid.appendChild(filmTile(x));
    }
    note.hidden = seen.size > 0;
    if (!seen.size) note.textContent = "Bu kategoride bir şey bulunamadı.";
    more.hidden = !d.more;
  };
  more.addEventListener("click", load);
  load();
}

function openHomeGenre(view) {
  homeGenre = view;
  $("pgHome").classList.add("inGenre");
  drawGenreView($("homeRows"), view, closeHomeGenre);
  window.scrollTo(0, 0);
}
function closeHomeGenre() {
  homeGenre = null;
  $("pgHome").classList.remove("inGenre");
  loadHome(true);
}

function setHomeKind(kind) {
  if (!KINDS.includes(kind)) return;
  homeKind = kind;
  localStorage.setItem("sw-homekind", kind);
  homeGenre = null;
  $("pgHome").classList.remove("inGenre");
  loadHome(true);
}

async function drawKindBar() {
  const pg = $("pgHome");
  pg.dataset.kind = homeKind;
  for (const b of $("homeKinds").children) {
    const on = b.dataset.kind === homeKind;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  }
  const box = $("homeGenres");
  if (homeKind !== "movie" && homeKind !== "tv") { box.hidden = true; box.textContent = ""; return; }
  const type = homeKind;
  const g = await getGenres();
  if (homeKind !== type) return;
  box.textContent = "";
  box.appendChild(genreChips(g[type] || [], type, openHomeGenre));
  box.hidden = !box.firstChild.children.length;
}

const homeCache = {}; // tür → { recs, home, t }
async function loadHome(force) {
  if (homeGenre) return;
  if (!force && Date.now() - homeLoaded < 10 * 60 * 1000) return;
  homeLoaded = Date.now();
  const my = ++homeSeq;
  const kind = homeKind;
  drawKindBar();
  const box = $("homeRows");
  const withRecs = kind === "all" || kind === "movie" || kind === "tv";
  // Sekmeler arası geçişte sayfa boşalıp "Yükleniyor…"a düşmesin (titreme, kayma):
  // daha önce açılmış tür bellekten hemen çizilir; yoksa eski sıralar soluk kalır,
  // yenisi gelince yerine geçer.
  const cached = homeCache[kind];
  let recs, home;
  if (force && cached && Date.now() - cached.t < 10 * 60 * 1000) {
    ({ recs, home } = cached);
  } else {
    if (!box.children.length) box.appendChild(catNote("Yükleniyor…"));
    else if (force) { box.style.minHeight = box.offsetHeight + "px"; box.classList.add("homeSwap"); }
    [recs, home] = await Promise.all([
      withRecs ? catApi("/api/tmdb/recs") : Promise.resolve({}),
      catApi("/api/tmdb/home" + (kind === "all" ? "" : "?type=" + kind)),
    ]);
    if (my !== homeSeq || homeGenre) return;
    if (!home.nokey && !home.error) homeCache[kind] = { recs, home, t: Date.now() };
  }
  box.classList.remove("homeSwap");
  box.textContent = "";
  requestAnimationFrame(() => { if (my === homeSeq) box.style.minHeight = ""; });
  if (home.nokey) { box.appendChild(catNote("Film kataloğu henüz ayarlanmadı.")); homeLoaded = 0; return; }
  if (home.error) { box.appendChild(catNote(home.error)); homeLoaded = 0; return; }
  const recItems = (recs.items || []).filter((x) => kind === "all" || x.type === kind);
  if (withRecs && recItems.length >= 4 && recs.basis === "likes") {
    box.appendChild(recRow("Sana öneriler", recItems, (x) => (x.because ? `${x.because} gibi` : ""), "Beğendiklerine göre"));
  } else if (kind === "all") {
    const tip = catEl("div", "homeTip");
    tip.append(catEl("strong", "", "Zevkinize göre öneriler"), catEl("span", "", "Bir filme dokunup Beğendim'e bas. Beğendikçe burada sana özel öneriler çıkar; odada ikinizin ortak zevkine göre seçilir."));
    box.appendChild(tip);
  }
  for (const r of home.rows || []) {
    const onAll = r.disc ? () => openHomeGenre({ disc: { ...r.disc }, title: r.title }) : null;
    box.appendChild(recRow(r.title, r.items, null, "", onAll));
  }
  if (!box.children.length) box.appendChild(catNote("Şu an gösterilecek bir şey yok."));
  getGenres(); // Filmler / Diziler'e geçince kategori düğmeleri beklemeden çizilsin
}

function drawProfilePage() {
  $("pgName").textContent = myName;
  const av = $("pgAvatar");
  av.style.setProperty("--c", avatarColor(myName));
  av.textContent = initials(myName);
  const liked = myProfile.filter((x) => x.liked).length;
  const seen = myProfile.filter((x) => x.seen).length;
  $("pgCount").textContent = `${liked} beğeni · ${seen} izlenen`;
  for (const b of $("pgTabs").children) b.classList.toggle("on", b.dataset.tab === pgTab);
  const body = $("pgBody");
  body.textContent = "";
  const items = myProfile.filter((x) => x[pgTab]).sort((a, b) => b[pgTab] - a[pgTab]);
  if (!items.length) {
    body.appendChild(catNote(pgTab === "liked"
      ? "Henüz beğendiğin film yok. Ana sayfadan ya da aramadan bir filme dokunup Beğendim'e bas."
      : "İzlediğin filmler burada birikir. Odada sonuna kadar izledikleriniz kendiliğinden eklenir."));
    return;
  }
  body.appendChild(tileGrid(items));
}
// catalog.js profil değişince çağırır.
function onProfileChanged() {
  if (joinEl.dataset.tab === "profile") drawProfilePage();
  homeLoaded = 0; // öneriler bir sonraki açılışta yenilensin
  for (const k in homeCache) delete homeCache[k];
}

function showTab(tab) {
  // Geçiş yönüne göre kısa bir kayma: sağdaki sekmeye giderken sağdan gelir.
  const dir = TAB_ORDER.indexOf(tab) - TAB_ORDER.indexOf(joinEl.dataset.tab);
  if (dir && joinEl.classList.contains("tabs")) {
    joinEl.style.setProperty("--from", dir > 0 ? "36px" : "-36px");
    joinEl.classList.remove("slide");
    void joinEl.offsetWidth;
    joinEl.classList.add("slide");
  }
  joinEl.dataset.tab = tab;
  // Ayarlar, Profil'in alt sayfasıdır: alt çubukta Profil yanık kalır.
  const navTab = tab === "settings" ? "profile" : tab;
  for (const b of $("homeNav").children) b.classList.toggle("on", b.dataset.tab === navTab);
  window.scrollTo(0, 0);
  if (tab === "home") { loadHome(); if (typeof cwLoad === "function") cwLoad(); }
  if (tab === "profile") { drawProfilePage(); loadProfile().then(drawProfilePage); }
  if (tab === "search") {
    if (!$("exIdle").children.length) fillSearchIdle();
    if (matchMedia("(pointer: fine)").matches) $("exInput").focus();
  }
  if (tab === "friends" && typeof loadFriends === "function") loadFriends();
  if (tab === "settings" && typeof drawSettings === "function") drawSettings();
}

// Arama sayfası boşken: Filmler / Diziler seçimi, düzenli kategori listesi ve
// seçilen türde bu hafta çok izlenenler. Seçim hem listeyi hem afişleri değiştirir.
let exType = "movie";
let exSeq = 0;
function genreList2(list, type, onPick) {
  const box = catEl("div", "genreList");
  for (const g of list) {
    const b = catEl("button", "genreItem");
    b.type = "button";
    b.append(catEl("span", "", g.name), catEl("i", "", "›"));
    b.addEventListener("click", () => onPick({ disc: { type, genre: g.id, lang: g.lang, sort: "pop" }, title: g.name }));
    box.appendChild(b);
  }
  return box;
}
async function fillSearchIdle() {
  const my = ++exSeq;
  const type = exType;
  const box = $("exIdle");
  box.textContent = "";
  const tabs = catEl("div", "catTabs exTypeTabs");
  for (const [t, label] of [["movie", "Filmler"], ["tv", "Diziler"]]) {
    const b = catEl("button", "catTab" + (type === t ? " on" : ""), label);
    b.type = "button";
    b.addEventListener("click", () => { if (exType !== t) { exType = t; fillSearchIdle(); } });
    tabs.appendChild(b);
  }
  const cats = catEl("section", "exCats");
  cats.appendChild(catEl("p", "menuHead", "Kategoriler"));
  const trend = catEl("section", "exTrend");
  box.append(tabs, cats, trend);
  const [g, d] = await Promise.all([getGenres(), catApi("/api/tmdb/home?type=" + type)]);
  if (my !== exSeq) return;
  // Anime ayrı bir kategori: Japon yapımı animasyon.
  const list = [...(g[type] || []), { id: 16, name: "Anime", lang: "ja" }];
  cats.appendChild(genreList2(list, type, openSearchGenre));
  const row = d.rows && d.rows[0];
  if (!row) return;
  trend.appendChild(catEl("p", "menuHead", row.title));
  trend.appendChild(tileGrid(row.items));
}
function openSearchGenre(view) {
  $("exIdle").hidden = true;
  const box = $("exGenre");
  box.hidden = false;
  drawGenreView(box, view, closeSearchGenre);
  window.scrollTo(0, 0);
}
function closeSearchGenre() {
  const box = $("exGenre");
  box.hidden = true;
  box.textContent = "";
  $("exIdle").hidden = !$("exResults").hidden;
}

$("homeKinds").addEventListener("click", (e) => {
  const b = e.target.closest(".kindBtn");
  if (b && (b.dataset.kind !== homeKind || homeGenre)) setHomeKind(b.dataset.kind);
});

bindSearch($("exInput"), $("exResults"), (on) => {
  if (on) closeSearchGenre();
  $("exIdle").hidden = on;
}, (items) => tileGrid(items));
$("homeNav").addEventListener("click", (e) => {
  const b = e.target.closest(".navBtn");
  if (b) showTab(b.dataset.tab);
});
$("pgTabs").addEventListener("click", (e) => {
  const b = e.target.closest(".catTab");
  if (!b) return;
  pgTab = b.dataset.tab;
  drawProfilePage();
});
$("pgLogout").addEventListener("click", () => $("logoutBtn").click());
$("pgSetBtn").addEventListener("click", () => (typeof openSettings === "function" ? openSettings() : showTab("settings")));
// Bilgisayarda Esc, Ayarlar'dan Profil'e döner (açık pencere yoksa).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || joinEl.dataset.tab !== "settings" || !joinEl.classList.contains("tabs")) return;
  if (document.documentElement.classList.contains("tv")) return; // TV'de Geri tuşu tv.js'te
  if (document.querySelector(".linkDlg:not([hidden]), [role=dialog]:not([hidden]):not(#pgSettings)")) return;
  showTab("profile");
});

// Alt çubuk yalnızca giriş yapılmışken görünür (joinForm görünürse giriş yapılmıştır).
function syncTabs() {
  const on = !$("joinForm").hidden;
  if (on === joinEl.classList.contains("tabs")) return;
  joinEl.classList.toggle("tabs", on);
  if (!on) return;
  // Davet linkiyle gelindiyse ya da oda bulunamadıysa oda ekranı açık başlasın.
  const p = new URLSearchParams(location.search);
  showTab(p.get("oda") || p.get("yok") || !$("joinErr").hidden ? "watch" : "home");
}
new MutationObserver(syncTabs).observe($("joinForm"), { attributes: true, attributeFilter: ["hidden"] });
// Oda kodu hatası çıkarsa kullanıcı onu görsün.
new MutationObserver(() => { if (!$("joinErr").hidden && joinEl.classList.contains("tabs")) showTab("watch"); })
  .observe($("joinErr"), { attributes: true, attributeFilter: ["hidden"] });
// Bekleyen arkadaşlık isteği varsa Arkadaşlar sekmesinde nokta.
new MutationObserver(() => { $("navFrDot").hidden = !$("frReqs").children.length; })
  .observe($("frReqs"), { childList: true });
syncTabs();

// ---------- Sekmeler arası kaydırma ----------
// Basılı tutup sağa ya da sola sürükleyince (telefonda parmakla) komşu sekmeye geçilir.
// Afiş sıraları kendi içinde kaydığı için oradan başlayan hareket sayılmaz.
let swipe = null;
let swipedAt = 0;
function stepTab(dir) {
  const i = TAB_ORDER.indexOf(joinEl.dataset.tab) + dir;
  if (i < 0 || i >= TAB_ORDER.length) return;
  showTab(TAB_ORDER[i]);
}
joinEl.addEventListener("pointerdown", (e) => {
  swipe = null;
  if (!joinEl.classList.contains("tabs") || (e.pointerType === "mouse" && e.button !== 0)) return;
  if (e.target.closest(".recsRow, .homeNav, input, textarea, .catTabs, .kindRow, .genreRow")) return;
  swipe = { x: e.clientX, y: e.clientY, id: e.pointerId };
});
joinEl.addEventListener("pointerup", (e) => {
  const s = swipe;
  swipe = null;
  if (!s || s.id !== e.pointerId) return;
  const dx = e.clientX - s.x, dy = e.clientY - s.y;
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
  swipedAt = Date.now();
  const sel = window.getSelection && window.getSelection();
  if (sel && sel.removeAllRanges) sel.removeAllRanges();
  stepTab(dx < 0 ? 1 : -1);
});
joinEl.addEventListener("pointercancel", () => { swipe = null; });
// Sürüklemenin bittiği yerdeki afişe yanlışlıkla tıklanmış olmasın.
joinEl.addEventListener("click", (e) => {
  if (Date.now() - swipedAt < 350) { e.stopPropagation(); e.preventDefault(); }
}, true);
joinEl.addEventListener("animationend", (e) => { if (e.animationName === "pgIn") joinEl.classList.remove("slide"); });
