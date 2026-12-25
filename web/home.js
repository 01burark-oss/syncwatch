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
// Uygulama her açılışta "Tümü" ile başlar; seçilen tür yalnızca o oturum boyunca
// (sayfa yenilenince) hatırlanır. Eskiden kalıcıydı: bir kez Anime seçen, uygulamayı
// her açtığında yalnız anime görüyordu ve seçili düğme ekranın sağında kaldığı için fark etmiyordu.
try { localStorage.removeItem("sw-homekind"); } catch {}
let homeKind = KINDS.includes(sessionStorage.getItem("sw-homekind")) ? sessionStorage.getItem("sw-homekind") : "all";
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
  // Son görülen liste varsa beklemeden o; arkada tazelenir.
  const snap = catSnapGet("/api/tmdb/genres");
  if (snap && Array.isArray(snap.movie)) {
    genreList = snap;
    catGet("/api/tmdb/genres", 24 * 3600 * 1000).then((d) => { if (d && Array.isArray(d.movie)) genreList = d; });
    return genreList;
  }
  const d = await catGet("/api/tmdb/genres", 24 * 3600 * 1000);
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
// Sıralama değişince yalnızca ızgara yenilenir; başlık ve düğmeler yerinde kalır.
// Aşağı inildikçe sonraki sayfa kendiliğinden gelir (düğme TV ve klavye için durur).
function drawGenreView(box, view, onBack) {
  box.textContent = "";
  const head = catEl("div", "genreHead");
  const back = catEl("button", "ghost genreBack");
  back.type = "button";
  back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
  back.appendChild(catEl("span", "", "Geri"));
  back.addEventListener("click", onBack);
  const title = catEl("h3", "", view.title);
  head.append(back, title, catEl("small", "", typeWord(view.disc.type) + (view.disc.lang === "ja" ? " · Japon yapımı" : "")));
  const sorts = catEl("div", "catTabs genreSorts");
  sorts.setAttribute("role", "tablist");
  const grid = catEl("div", "tiles genreGrid");
  const more = catEl("button", "ghost genreMore", "Daha fazla göster");
  more.type = "button";
  more.hidden = true;
  const note = catNote("");
  note.hidden = true;
  for (const [k, label] of SORTS) {
    const b = catEl("button", "catTab", label);
    b.type = "button";
    b.dataset.sort = k;
    b.addEventListener("click", () => {
      if ((view.disc.sort || "pop") === k) return;
      view.disc = { ...view.disc, sort: k };
      start();
    });
    sorts.appendChild(b);
  }
  box.append(head, sorts, note, grid, more);
  let seen, page, busy, my;
  const load = async () => {
    if (busy) return;
    busy = true;
    const mine = my;
    more.disabled = true;
    more.textContent = "Yükleniyor…";
    const q = new URLSearchParams({ type: view.disc.type, genre: view.disc.genre, sort: view.disc.sort || "pop", page: page + 1 });
    if (view.disc.lang) q.set("lang", view.disc.lang);
    const d = await catGet("/api/tmdb/discover?" + q, 30 * 60 * 1000);
    if (mine !== view.seq) return;
    busy = false;
    more.disabled = false;
    more.textContent = "Daha fazla göster";
    grid.classList.remove("catBusy");
    if (!page) grid.textContent = ""; // iskelet ya da önceki sıralama
    if (d.error) {
      note.textContent = d.nokey ? "Film kataloğu henüz ayarlanmadı." : d.error;
      note.hidden = false;
      more.hidden = !page;
      if (page) more.textContent = "Tekrar dene";
      return;
    }
    page = d.page;
    const add = document.createDocumentFragment();
    for (const x of d.items || []) {
      const k = tmKey(x);
      if (seen.has(k)) continue;
      seen.add(k);
      add.appendChild(filmTile(x));
    }
    grid.appendChild(add);
    note.hidden = seen.size > 0;
    if (!seen.size) note.textContent = "Bu kategoride bir şey bulunamadı.";
    more.hidden = !d.more;
  };
  const start = () => {
    my = view.seq = (view.seq || 0) + 1;
    seen = new Set();
    page = 0;
    busy = false;
    note.hidden = true;
    more.hidden = true;
    for (const b of sorts.children) {
      const on = b.dataset.sort === (view.disc.sort || "pop");
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
    // İlk açılışta iskelet; sıralama değişince eski afişler soluk kalır, yenisi gelince yer değiştirir.
    if (grid.children.length) grid.classList.add("catBusy");
    else grid.append(...catSkelTiles(12));
    load();
  };
  more.addEventListener("click", load);
  if (box._genreIo) box._genreIo.disconnect();
  if ("IntersectionObserver" in window) {
    const io = box._genreIo = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting) && !more.hidden && !busy) load();
    }, { rootMargin: "0px 0px 600px 0px" });
    io.observe(more);
  }
  start();
}

function openHomeGenre(view) {
  homeGenre = view;
  $("pgHome").classList.add("inGenre");
  // Sıralar yenilenirken açıldıysa soluk ve tıklanamaz kalmasın (loadHome artık dokunmaz).
  $("homeRows").classList.remove("homeSwap");
  $("homeRows").style.minHeight = "";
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
  try { sessionStorage.setItem("sw-homekind", kind); } catch {}
  homeGenre = null;
  $("pgHome").classList.remove("inGenre");
  loadHome(true);
}

async function drawKindBar() {
  const pg = $("pgHome");
  pg.dataset.kind = homeKind;
  if (typeof cwRenderHome === "function") cwRenderHome(); // "İzlemeye devam et" sekmeye göre süzülür
  for (const b of $("homeKinds").children) {
    const on = b.dataset.kind === homeKind;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  }
  // Seçili tür düğmesi dar ekranda sağda kalıp görünmeyebilir: yatayda görünür yere kaydır.
  const bar = $("homeKinds"), sel = bar.querySelector(".kindBtn.on");
  if (sel && bar.scrollWidth > bar.clientWidth) {
    const br = bar.getBoundingClientRect(), sr = sel.getBoundingClientRect();
    if (sr.left < br.left || sr.right > br.right) {
      bar.scrollTo({ left: Math.max(0, bar.scrollLeft + sr.left - br.left - (br.width - sr.width) / 2), behavior: "smooth" });
    }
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

// Yüklenirken afiş sıraları yerine iskelet (başlık + bir sıra afiş).
function homeSkeleton(rows) {
  const box = catEl("div", "homeRows skelBox");
  box.setAttribute("aria-hidden", "true");
  for (let r = 0; r < rows; r++) {
    const sec = catEl("section", "homeRow");
    const head = catEl("div", "roomRecsHead");
    head.appendChild(catEl("span", "skel skelHead"));
    const row = catEl("div", "recsRow skelRow");
    row.append(...catSkelTiles(8));
    sec.append(head, row);
    box.appendChild(sec);
  }
  return box;
}
const homePath = (kind) => "/api/tmdb/home" + (kind === "all" ? "" : "?type=" + kind);
const HOME_TTL = 10 * 60 * 1000;
// Sıraları çizer (hem saklanan son yanıttan hem tazesinden).
function homeFrag(kind, withRecs, recs, home) {
  const frag = document.createDocumentFragment();
  if (home.nokey) frag.appendChild(catNote("Film kataloğu henüz ayarlanmadı."));
  else if (home.error) frag.appendChild(homeRetry(home.error));
  else {
    const recItems = (recs.items || []).filter((x) => kind === "all" || x.type === kind);
    if (withRecs && recItems.length >= 4 && recs.basis === "likes") {
      frag.appendChild(recRow("Sana öneriler", recItems, (x) => (x.because ? `${x.because} gibi` : ""), "Beğendiklerine göre"));
    } else if (kind === "all") {
      const tip = catEl("div", "homeTip");
      tip.append(catEl("strong", "", "Zevkinize göre öneriler"), catEl("span", "", "Bir filme dokunup Beğendim'e bas. Beğendikçe burada sana özel öneriler çıkar; odada ikinizin ortak zevkine göre seçilir."));
      frag.appendChild(tip);
    }
    for (const r of home.rows || []) {
      const onAll = r.disc ? () => openHomeGenre({ disc: { ...r.disc }, title: r.title }) : null;
      frag.appendChild(recRow(r.title, r.items, null, "", onAll));
    }
    if (!frag.children.length) frag.appendChild(catNote("Şu an gösterilecek bir şey yok."));
  }
  return frag;
}
async function loadHome(force) {
  if (homeGenre) return;
  if (!force && Date.now() - homeLoaded < HOME_TTL) return;
  homeLoaded = Date.now();
  const my = ++homeSeq;
  const kind = homeKind;
  drawKindBar();
  if (typeof heroLoad === "function") heroLoad(kind);
  const box = $("homeRows");
  const withRecs = kind === "all" || kind === "movie" || kind === "tv";
  // Sekmeler arası geçişte sayfa boşalıp titremesin: daha önce açılmış tür bellekten
  // aynı karede çizilir (catGet); yoksa bu cihazda son görülen sıralar (catSnapGet)
  // hemen çizilip arkada tazelenir; o da yoksa eski sıralar soluk kalır, yenisi gelince
  // yerine geçer. İlk açılışta afiş iskeleti görünür.
  const ready = catReady(homePath(kind), HOME_TTL) && (!withRecs || catReady("/api/tmdb/recs", HOME_TTL));
  let stale = null;
  if (!ready) {
    const sh = catSnapGet(homePath(kind));
    const sr = withRecs ? catSnapGet("/api/tmdb/recs") : {};
    if (sh && sh.rows) {
      stale = { home: sh, recs: sr || {} };
      box.style.minHeight = "";
      box.classList.remove("homeSwap");
      box.replaceChildren(homeFrag(kind, withRecs, stale.recs, stale.home));
    } else if (!box.children.length || box.firstElementChild.classList.contains("skelBox")) {
      box.textContent = "";
      box.appendChild(homeSkeleton(3));
    } else if (force) { box.style.minHeight = box.offsetHeight + "px"; box.classList.add("homeSwap"); }
  }
  let [recs, home] = await Promise.all([
    withRecs ? catGet("/api/tmdb/recs", HOME_TTL) : Promise.resolve({}),
    catGet(homePath(kind), HOME_TTL),
  ]);
  if (my !== homeSeq || homeGenre) return;
  box.classList.remove("homeSwap");
  if (home.nokey || home.error) homeLoaded = 0;
  else if (recs.partial) homeLoaded = Date.now() - HOME_TTL + CAT_MORE_MS; // puanları eksik öneriler sonraki açılışta tamamlansın
  if (stale) {
    // Tazesi gelmediyse (bağlantı yok, oturum henüz doğrulanmadı) son görülen kalır.
    if (home.error) return;
    if (recs.error) recs = stale.recs;
    // Değişmediyse yeniden çizilmez: afişler yeniden inmesin, kaydırma ve odak kaybolmasın.
    if (JSON.stringify(home) === JSON.stringify(stale.home) && JSON.stringify(recs) === JSON.stringify(stale.recs)) return;
  }
  // Tek seferde değiştir: ara karede boş sayfa görünmesin.
  box.replaceChildren(homeFrag(kind, withRecs, recs, home));
  requestAnimationFrame(() => { if (my === homeSeq) box.style.minHeight = ""; });
  getGenres(); // Filmler / Diziler'e geçince kategori düğmeleri beklemeden çizilsin
}
// Bağlantı ya da katalog hatası: yazı ve "Tekrar dene".
function homeRetry(text, again) {
  const wrap = catEl("div", "homeErr");
  wrap.appendChild(catEl("span", "", text));
  const b = catEl("button", "ghost small", "Tekrar dene");
  b.type = "button";
  b.addEventListener("click", again || (() => loadHome(true)));
  wrap.appendChild(b);
  return wrap;
}
// Tür düğmesine dokunur dokunmaz (bilgisayarda üstüne gelince) o türün sıraları
// istenmeye başlar; tıklama geldiğinde çoğu zaman hazırdır.
function homePrefetch(e) {
  const b = e.target.closest && e.target.closest(".kindBtn");
  if (!b || b.dataset.kind === homeKind) return;
  const kind = b.dataset.kind;
  catGet(homePath(kind), HOME_TTL);
  if (kind === "movie" || kind === "tv") { catGet("/api/tmdb/recs", HOME_TTL); getGenres(); }
}

function drawProfilePage() {
  $("pgName").textContent = myName;
  const av = $("pgAvatar");
  av.style.setProperty("--c", avatarColor(myName));
  av.textContent = initials(myName);
  const liked = myProfile.filter((x) => x.liked).length;
  const seen = myProfile.filter((x) => x.seen).length;
  $("pgCount").textContent = profLoaded ? `${liked} beğeni · ${seen} izlenen` : "";
  for (const b of $("pgTabs").children) b.classList.toggle("on", b.dataset.tab === pgTab);
  const body = $("pgBody");
  const items = myProfile.filter((x) => x[pgTab]).sort((a, b) => b[pgTab] - a[pgTab]);
  // Aynı liste yeniden çizilmez: sekmeye girince önce eldeki, sonra sunucudan gelen liste
  // çiziliyordu; ikisi aynıyken afişler silinip bir an kararıyordu.
  const sig = pgTab + "|" + profLoaded + "|" + (profErr || "") + "|" + items.map((x) => tmKey(x) + ":" + x[pgTab] + ":" + (x.poster || "")).join(",");
  if (body.dataset.sig === sig && body.children.length) return;
  body.dataset.sig = sig;
  body.textContent = "";
  if (!items.length && !profLoaded) {
    // Henüz yüklenmedi: "beğendiğin film yok" demeden önce bekle; yüklenemediyse nedenini yaz.
    body.appendChild(profErr ? catNote(profErr) : catSkelGrid(6));
    return;
  }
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
  catForget("/api/tmdb/recs");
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
  if (tab === "home") {
    loadHome();
    if (typeof cwLoad === "function") cwLoad();
    // Arkadaş daveti ana sayfada görünür: sekmeye dönünce beklemeden tazele.
    if (typeof loadFriends === "function" && typeof frStarted !== "undefined" && frStarted) loadFriends();
  }
  if (tab === "profile") { drawProfilePage(); loadProfile().then(drawProfilePage); }
  if (tab === "search") {
    if (!$("exIdle").children.length || exFailed) fillSearchIdle();
    if (matchMedia("(pointer: fine)").matches && !document.documentElement.classList.contains("tv")) $("exInput").focus();
  }
  if (tab === "friends" && typeof loadFriends === "function") loadFriends();
  if (tab === "settings" && typeof drawSettings === "function") drawSettings();
}

// Arama sayfası boşken: Filmler / Diziler seçimi, düzenli kategori listesi ve
// seçilen türde bu hafta çok izlenenler. Seçim hem listeyi hem afişleri değiştirir.
let exType = "movie";
let exSeq = 0;
let exFailed = false; // son deneme hata verdi: sayfaya dönünce yeniden dene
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
  let tabs = box.querySelector(".exTypeTabs");
  if (!tabs) {
    tabs = catEl("div", "catTabs exTypeTabs");
    tabs.setAttribute("role", "tablist");
    for (const [t, label] of [["movie", "Filmler"], ["tv", "Diziler"]]) {
      const b = catEl("button", "catTab", label);
      b.type = "button";
      b.dataset.type = t;
      b.addEventListener("click", () => { if (exType !== t) { exType = t; fillSearchIdle(); } });
      tabs.appendChild(b);
    }
  }
  for (const b of tabs.children) {
    b.classList.toggle("on", b.dataset.type === type);
    b.setAttribute("aria-selected", b.dataset.type === type ? "true" : "false");
  }
  const cats = catEl("section", "exCats");
  cats.appendChild(catEl("h3", "exHead", "Kategoriler"));
  const trend = catEl("section", "exTrend");
  const ready = genreList && catReady(homePath(type), HOME_TTL);
  if (!ready) {
    // İskelet: kategori kutuları ve afişler gelene kadar yer tutar.
    const ph = catEl("div", "genreList");
    ph.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 8; i++) ph.appendChild(catEl("span", "genreItem skel"));
    cats.appendChild(ph);
    trend.append(catEl("span", "skel skelHead"), catSkelGrid(6));
  }
  box.replaceChildren(tabs, cats, trend);
  const [g, d] = await Promise.all([getGenres(), catGet(homePath(type), HOME_TTL)]);
  if (my !== exSeq) return;
  exFailed = !!d.error || !(g[type] || []).length;
  // Anime ayrı bir kategori: Japon yapımı animasyon.
  const list = [...(g[type] || []), { id: 16, name: "Anime", lang: "ja" }];
  cats.replaceChildren(cats.firstChild, genreList2(list, type, openSearchGenre));
  const row = d.rows && d.rows[0];
  if (exFailed) { trend.replaceChildren(homeRetry(d.nokey ? "Film kataloğu henüz ayarlanmadı." : d.error || "Kategoriler alınamadı.", fillSearchIdle)); return; }
  if (!row) { trend.replaceChildren(); return; }
  const grid = tileGrid(row.items);
  trend.replaceChildren(catEl("h3", "exHead", row.title), grid);
  exEndless(trend, grid, type, row.items, my);
}
// Ara sayfasındaki afişler sonsuz kayar: bu haftanın çok izlenenlerinden sonra
// seçilen türün popüler listesi (/api/tmdb/discover genre=0) sayfa sayfa eklenir.
// Aynı yapım iki kez çıkmaz. TV ve klavye için sonda "Daha fazla göster" durur.
let exIo = null;
function exEndless(sec, grid, type, first, my) {
  if (exIo) { exIo.disconnect(); exIo = null; }
  const seen = new Set(first.map(tmKey));
  let page = 0, busy = false, failed = false;
  const more = catEl("button", "ghost genreMore", "Daha fazla göster");
  more.type = "button";
  const tail = catEl("div", "homeTail");
  tail.appendChild(more);
  sec.appendChild(tail);
  const alive = () => my === exSeq && tail.isConnected;
  async function step() {
    if (busy || !alive()) return;
    busy = true;
    more.disabled = true;
    more.textContent = "Yükleniyor…";
    const skel = catSkelTiles(12);
    grid.append(...skel);
    const d = await catGet("/api/tmdb/discover?" + new URLSearchParams({ type, genre: 0, sort: "pop", page: page + 1 }), 30 * 60 * 1000);
    for (const t of skel) t.remove();
    busy = false;
    if (!alive()) return;
    more.disabled = false;
    if (d.error) { failed = true; more.textContent = "Tekrar dene"; return; }
    failed = false;
    more.textContent = "Daha fazla göster";
    page = d.page;
    const add = document.createDocumentFragment();
    for (const x of d.items || []) {
      const k = tmKey(x);
      if (seen.has(k)) continue;
      seen.add(k);
      add.appendChild(filmTile(x));
    }
    grid.appendChild(add);
    if (!d.more) { tail.remove(); return; }
    // Son hâlâ görünürdeyse gözlemci yeniden tetiklenmez: yeniden bağlanınca yeni ölçüm gelir.
    if (exIo) { exIo.unobserve(tail); exIo.observe(tail); }
  }
  more.addEventListener("click", () => { failed = false; step(); });
  if ("IntersectionObserver" in window) {
    exIo = new IntersectionObserver((es) => { if (!failed && es.some((e) => e.isIntersecting)) step(); }, { rootMargin: "0px 0px 800px 0px" });
    exIo.observe(tail);
  }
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

$("homeKinds").addEventListener("pointerdown", homePrefetch, { passive: true });
$("homeKinds").addEventListener("pointerover", (e) => { if (e.pointerType === "mouse") homePrefetch(e); }, { passive: true });
$("homeKinds").addEventListener("click", (e) => {
  const b = e.target.closest(".kindBtn");
  if (b && (b.dataset.kind !== homeKind || homeGenre)) setHomeKind(b.dataset.kind);
});

const exSearch = bindSearch($("exInput"), $("exResults"), (on) => {
  if (on) closeSearchGenre();
  $("exIdle").hidden = on;
}, (items) => tileGrid(items));
// Telefonda klavyedeki "Ara" tuşu: hemen arar ve klavyeyi kapatır (sonuçlar görünsün).
$("exInput").enterKeyHint = "search";
$("exInput").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || document.documentElement.classList.contains("tv")) return;
  e.preventDefault();
  exSearch.now();
  if (matchMedia("(pointer: coarse)").matches) $("exInput").blur();
});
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
  if (on && joinEl.classList.contains("preAuth")) {
    // Önizlemedeki ana sayfa gerçek oldu: aynı yerde kalır, hesaba ait kısımlar da yüklenir.
    joinEl.classList.remove("preAuth");
    joinEl.inert = false;
    catPreviewUser = "";
    if (joinEl.dataset.tab === "home") { loadHome(); if (typeof cwLoad === "function") cwLoad(); }
    return;
  }
  if (on === joinEl.classList.contains("tabs")) return;
  joinEl.classList.toggle("tabs", on);
  if (!on) return;
  // Davet linkiyle gelindiyse ya da oda bulunamadıysa oda ekranı açık başlasın.
  const p = new URLSearchParams(location.search);
  showTab(p.get("oda") || p.get("yok") || !$("joinErr").hidden ? "watch" : "home");
}
new MutationObserver(syncTabs).observe($("joinForm"), { attributes: true, attributeFilter: ["hidden"] });

// ---------- Açılışta önizleme ----------
// Oturum sorusu (/api/auth/me) yanıtlanmadan, bu cihazda son giren hesabın son gördüğü
// ana sayfa çizilir (catSnapGet). Oturum doğrulanınca sayfa olduğu gibi kalır ve tazelenir;
// başka hesap ya da oturum yoksa önizleme kalkar, giriş ekranı açılır. Önizlemede
// dokunulamaz (inert): henüz hesap doğrulanmadı.
function homePreview() {
  const u = catSnapUser();
  const p = new URLSearchParams(location.search);
  p.delete("tv");
  if (!u || [...p.keys()].length || joinEl.classList.contains("tabs") || !catSnapGet(homePath(homeKind), u)) return false;
  catPreviewUser = u;
  joinEl.inert = true;
  joinEl.classList.add("tabs", "preAuth");
  joinEl.dataset.tab = "home";
  for (const b of $("homeNav").children) b.classList.toggle("on", b.dataset.tab === "home");
  if (typeof cwPreview === "function") cwPreview();
  loadHome(true);
  return true;
}
const homePreviewing = () => (joinEl.classList.contains("preAuth") ? catPreviewUser : "");
function homePreviewCancel() {
  if (!joinEl.classList.contains("preAuth")) return;
  joinEl.classList.remove("tabs", "preAuth");
  joinEl.inert = false;
  catPreviewUser = "";
  homeSeq++;
  homeLoaded = 0;
  $("homeRows").textContent = "";
  if (typeof cwItems !== "undefined" && !cwLoaded) cwItems = [];
  $("homeCont").hidden = true;
  $("homeCont").textContent = "";
  $("homeCont")._cwSig = "";
  if (typeof heroClear === "function") heroClear();
  catForget("/api/"); // önizlemede başlayan istekler başka hesabın olabilir
}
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
