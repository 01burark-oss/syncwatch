// Film kataloğu (TMDB): arama, film kartı, profil (beğendiklerim / izlediklerim),
// öneriler ve açılan dosyanın filmle eşleşmesi.
// Yalnızca bilgi gösterir; dosyayı ya da linki yine siz eklersiniz.
//
// app.js'teki genel değişken/fonksiyonları kullanır: $, send, toast, connected,
// roomId, members, myId, myName. list.js'ten: listItems.
"use strict";

const TM_IMG = "https://image.tmdb.org/t/p/";
// TMDB afiş boyları: w92 w154 w185 w342 w500 w780. 2x ekran için bir üst boy.
const TM_IMG_2X = { w92: "w185", w154: "w342", w185: "w342", w342: "w780" };
let myProfile = [];        // [{ id, type, title, year, poster, rating, liked?, seen? }]
let profLoaded = false;
let nowTm = null;          // şu an açık dosyanın eşleştiği film
let nowEp = null;          // dizi bölümüyse { season, episode }
let filmOpen = null;       // film kartında gösterilen
let profView = { user: "", items: [], mine: true, tab: "liked" };

const tmKey = (x) => (x ? x.type + ":" + x.id : "");
const tmRef = (x) => ({ id: x.id, type: x.type, year: x.year || null, poster: x.poster || "", rating: x.rating || 0 });

async function catApi(path, body) {
  try {
    const r = await fetch(path, body === undefined ? {} : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    return r.ok ? d : { error: d.error || "Bir sorun oldu, tekrar dene.", nokey: !!d.nokey };
  } catch {
    return { error: "Bağlantı yok" };
  }
}

// Katalog okumaları için kısa bellek önbelleği: aynı adres aynı anda iki kez
// istenmez, yakın zamanda gelen yanıt beklemeden yeniden kullanılır (sekme ve
// sıralama değiştirince, aynı filmi yeniden açınca boş ekran ve titreme olmasın).
// Hatalı yanıt saklanmaz.
const catMemo = new Map(); // adres -> { t, p }
const CAT_MORE_MS = 30 * 1000;
function catGet(path, ttl = 10 * 60 * 1000) {
  const hit = catMemo.get(path);
  if (hit && Date.now() - hit.t < ttl) return hit.p;
  const rec = { t: Date.now(), p: null, done: false };
  rec.p = catApi(path).then((d) => {
    rec.done = true;
    if (d.partial) rec.t = Date.now() - ttl + CAT_MORE_MS; // eksik yanıt: sonraki açılış tamamlasın
    if (d.error && catMemo.get(path) === rec) catMemo.delete(path);
    else if (!d.error && CAT_SNAP_PATHS.test(path)) catSnapPut(path, d);
    return d;
  });
  catMemo.set(path, rec);
  if (catMemo.size > 120) catMemo.delete(catMemo.keys().next().value);
  return rec.p;
}
// Önbellekte hazır (bitmiş) yanıt var mı? Varsa beklemeden çizmek için.
function catReady(path, ttl = 10 * 60 * 1000) {
  const hit = catMemo.get(path);
  return !!(hit && hit.done && Date.now() - hit.t < ttl);
}
function catForget(prefix) {
  for (const k of [...catMemo.keys()]) if (k.startsWith(prefix)) catMemo.delete(k);
  if (catSnap) for (const k of Object.keys(catSnap.d)) if (k.startsWith(prefix)) { delete catSnap.d[k]; catSnapSave(); }
}

// Son görülen ana sayfa (uygulama açılınca beklemeden çizilir, arkada tazelenir).
// Ana sayfa sıraları, tanıtım, öneriler, kategoriler ve "İzlemeye devam et" son
// yanıtları bu cihazda hesap adıyla birlikte saklanır. Başka hesap girince ya da
// çıkış yapılınca silinir; bir haftadan eskisi kullanılmaz.
const CAT_SNAP_KEY = "sw-snap";
const CAT_SNAP_PATHS = /^\/api\/tmdb\/(home|hero|recs|genres)(\?|$)/;
const CAT_SNAP_MAX = 14;                    // en çok bu kadar adres (en eskisi düşer)
const CAT_SNAP_AGE = 7 * 24 * 3600 * 1000;
let catSnap = null;                         // { u: hesap, d: { adres: { t, v } } }
try {
  const s = JSON.parse(localStorage.getItem(CAT_SNAP_KEY) || "null");
  if (s && typeof s.u === "string" && s.u && s.d && typeof s.d === "object") catSnap = s;
} catch {}
let catSnapTimer = 0;
function catSnapSave() {
  if (catSnapTimer) return;
  // Yazma ana iş parçacığında: boşta yapılsın, art arda gelen yanıtlar tek yazımda.
  catSnapTimer = setTimeout(() => {
    const run = () => {
      catSnapTimer = 0;
      try {
        if (catSnap) localStorage.setItem(CAT_SNAP_KEY, JSON.stringify(catSnap));
        else localStorage.removeItem(CAT_SNAP_KEY);
      } catch { try { localStorage.removeItem(CAT_SNAP_KEY); } catch {} }
    };
    if ("requestIdleCallback" in window) requestIdleCallback(run, { timeout: 3000 }); else run();
  }, 1200);
}
// Önizlemede kim adına çizildiği (oturum henüz doğrulanmadı, home.js homePreview), sonra myName.
let catPreviewUser = "";
const catSnapOwner = () => myName || catPreviewUser;
function catSnapPut(path, v) {
  const u = catSnapOwner();
  if (!u) return;
  if (!catSnap || catSnap.u !== u) catSnap = { u, d: {} };
  delete catSnap.d[path];
  catSnap.d[path] = { t: Date.now(), v };
  const keys = Object.keys(catSnap.d);
  for (let i = 0; i < keys.length - CAT_SNAP_MAX; i++) delete catSnap.d[keys[i]];
  catSnapSave();
}
// Saklanan yanıt (yalnızca o hesabınsa). user verilmezse açık hesap.
function catSnapGet(path, user) {
  const u = user || catSnapOwner();
  const e = catSnap && u && catSnap.u === u && catSnap.d[path];
  return e && Date.now() - e.t < CAT_SNAP_AGE ? e.v : null;
}
const catSnapUser = () => (catSnap ? catSnap.u : "");
// Giriş yapılan hesap saklanandan farklıysa (ya da çıkışta) eskiler silinir.
function catSnapUse(name) {
  if (catSnap && catSnap.u !== name) { catSnap = null; catSnapSave(); }
}
function catSnapClear() {
  catSnap = null;
  clearTimeout(catSnapTimer);
  catSnapTimer = 0;
  try { localStorage.removeItem(CAT_SNAP_KEY); } catch {}
}

function catEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function catNote(text) { return catEl("p", "listEmpty", text); }
// Yüklenirken afiş iskeleti: gerçek kutucukla aynı ölçüde (afiş + iki satır),
// içerik gelince sayfa kaymasın.
function catSkelTiles(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = catEl("div", "tile skelTile");
    t.setAttribute("aria-hidden", "true");
    t.append(catEl("span", "poster skel"), catEl("span", "skel skelLine"), catEl("span", "skel skelLine short"));
    out.push(t);
  }
  return out;
}
function catSkelGrid(n) {
  const g = catEl("div", "tiles skelGrid");
  g.append(...catSkelTiles(n));
  return g;
}

function posterEl(item, cls, size) {
  const box = catEl("span", "poster" + (cls ? " " + cls : ""));
  if (item.poster) {
    const img = new Image();
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    const w = size || "w185";
    img.src = TM_IMG + w + item.poster;
    // Telefon ve yüksek çözünürlüklü ekranlarda afiş bulanık görünmesin: iki kat boy.
    // TV'de değil: az bellekli çubuklarda onlarca büyük afiş ana sayfayı ağırlaştırır.
    // Hafif kipte de (az bellekli cihaz) tek boy.
    const rc = document.documentElement.classList;
    if (TM_IMG_2X[w] && !rc.contains("tv") && !rc.contains("lite")) img.srcset = `${img.src} 1x, ${TM_IMG + TM_IMG_2X[w] + item.poster} 2x`;
    // Yalnızca resmin yerine baş harf (afişin üstündeki IMDb rozeti kalsın).
    img.addEventListener("error", () => { img.replaceWith((item.title || "?").slice(0, 1).toLocaleUpperCase("tr")); });
    box.appendChild(img);
  } else {
    box.textContent = (item.title || "?").slice(0, 1).toLocaleUpperCase("tr");
  }
  return box;
}

const fmtScore = (n) => n.toFixed(1).replace(".", ",");
function tmLine(item) {
  const parts = [];
  if (item.year) parts.push(String(item.year));
  parts.push(item.type === "tv" ? "Dizi" : "Film");
  // IMDb puanı varsa (OMDb) o, yoksa TMDB puanı.
  // Yayındaki animede sıradaki bölümün günü (AniList).
  const next = item.ani && item.ani.n && typeof aniNextShort === "function" ? aniNextShort(item.ani.n) : "";
  if (next) return [item.year, next].filter(Boolean).join(" · ");
  if (item.imdb) parts.push("IMDb " + fmtScore(item.imdb));
  else if (item.ani && item.ani.e && item.type === "tv") parts.push(item.ani.e + " bölüm");
  else if (item.rating) parts.push("★ " + fmtScore(item.rating));
  return parts.join(" · ");
}

// Film kartındaki puanlar: IMDb, Rotten Tomatoes, Metacritic (sunucuda OMDb anahtarı varsa).
// Yoksa yalnızca TMDB puanı.
function renderScores(item, scores) {
  const box = $("filmRating");
  box.textContent = "";
  const chips = [];
  if (scores && scores.imdb) chips.push(["imdb", "IMDb", fmtScore(scores.imdb), "IMDb puanı" + (scores.votes ? ` (${scores.votes.toLocaleString("tr")} oy)` : "")]);
  if (scores && scores.rt != null) chips.push(["rt", "RT", "%" + scores.rt, "Rotten Tomatoes eleştirmen puanı"]);
  if (scores && scores.mc != null) chips.push(["mc", "MC", String(scores.mc), "Metacritic puanı"]);
  if (scores && scores.ani) chips.push(["ani", "AniList", "%" + scores.ani, "AniList kullanıcı puanı"]);
  if (!chips.length && item.rating) chips.push(["tmdb", "★", fmtScore(item.rating), "TMDB puanı"]);
  for (const [k, label, val, title] of chips) {
    const c = catEl("span", "score " + k);
    c.title = title;
    c.append(catEl("b", "", label), catEl("span", "", val));
    box.appendChild(c);
  }
  box.hidden = !chips.length;
}

// Afişli kutucuk (öneriler ve profil için).
// onOpen: dokununca film kartı yerine yapılacak iş (devam.js kaldığın yerden açar).
function filmTile(item, sub, onOpen) {
  const b = catEl("button", "tile");
  b.type = "button";
  b.title = item.title;
  const poster = posterEl(item);
  if (item.imdb) {
    const badge = catEl("span", "imdbBadge", fmtScore(item.imdb));
    badge.title = "IMDb puanı";
    poster.appendChild(badge);
  } else if (item.ani && item.ani.s) {
    const badge = catEl("span", "imdbBadge aniBadge", "%" + item.ani.s);
    badge.title = "AniList puanı";
    poster.appendChild(badge);
  }
  b.append(poster, catEl("strong", "", item.title), catEl("small", "", sub || tmLine(item)));
  b.addEventListener("click", () => (onOpen || openFilm)(item));
  return b;
}
function tileGrid(items, subOf) {
  const g = catEl("div", "tiles");
  for (const x of items) g.appendChild(filmTile(x, subOf ? subOf(x) : ""));
  return g;
}

// ---------- Profil verisi ----------
let profErr = "";           // profil hiç yüklenemediyse neden (Profil sayfası boş liste yerine bunu yazar)
async function loadProfile() {
  const d = await catApi("/api/profile");
  if (d.items) { myProfile = d.items; profLoaded = true; }
  profErr = d.items ? "" : d.error || "Bir sorun oldu, tekrar dene.";
  return myProfile;
}
const profOf = (item) => myProfile.find((x) => tmKey(x) === tmKey(item));

async function setProfile(item, change) {
  const d = await catApi("/api/profile", { item: { ...tmRef(item), title: item.title }, ...change });
  if (d.error) { toast(d.error); return false; }
  myProfile = d.items || [];
  profLoaded = true;
  if (typeof roomRecsStale === "function") { roomRecsStale(); roomRecsRefresh(); }
  if (!$("profDlg").hidden && profView.mine) { profView.items = myProfile; renderProfile(); }
  if (typeof onProfileChanged === "function") onProfileChanged();
  return true;
}

// ---------- Arama ----------
// Yazdıkça sonuçlar "box" içinde listelenir; kutu boşalınca gizlenir.
function bindSearch(input, box, onToggle, draw) {
  let timer = 0, seq = 0, waiting = false;
  const show = (on) => { box.hidden = !on; if (onToggle) onToggle(on); };
  const run = async () => {
    waiting = false;
    const q = input.value.trim();
    const my = ++seq;
    if (q.length < 2) { show(false); return; }
    const path = "/api/tmdb/search?q=" + encodeURIComponent(q);
    // İlk aramada boş alan yerine iskelet; sonuçlar varken eskisi soluklaşır.
    if (!catReady(path, 5 * 60 * 1000)) {
      if (box.hidden) {
        box.textContent = "";
        box.appendChild(draw ? catSkelGrid(6) : catNote("Aranıyor…"));
        show(true);
      } else box.classList.add("catBusy");
    }
    const d = await catGet(path, 5 * 60 * 1000);
    if (my !== seq) return;
    box.classList.remove("catBusy");
    box.textContent = "";
    if (d.nokey) box.appendChild(catNote("Film kataloğu henüz ayarlanmadı. Adı yazıp Ekle'ye basarak listeye yine ekleyebilirsin."));
    else if (d.error) box.appendChild(catNote(d.error));
    else if (!d.items.length) box.appendChild(catNote("Bu adla bir film ya da dizi bulamadık. Yazımı değiştirip yeniden dene."));
    else if (draw) box.appendChild(draw(d.items));
    else for (const x of d.items) box.appendChild(searchRow(x));
    show(true);
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    if (input.value.trim().length < 2) { seq++; box.classList.remove("catBusy"); show(false); return; }
    waiting = true;
    timer = setTimeout(run, 280);
  });
  return {
    clear() { clearTimeout(timer); seq++; input.value = ""; box.classList.remove("catBusy"); show(false); },
    // Enter: beklemeden ara (yazma arası beklemesi sürüyorsa).
    now() { if (waiting) { clearTimeout(timer); run(); } },
  };
}

function inRoomList(item) {
  return typeof listItems !== "undefined" && listItems.some((x) => !x.done && x.tm && tmKey(x.tm) === tmKey(item));
}
function addToList(item) {
  if (!roomId || !connected) { toast("Bağlantı yok, eklenemedi"); return false; }
  send({ type: "listAdd", title: item.title, tm: tmRef(item) });
  toast(`Listeye eklendi · ${item.title}`);
  return true;
}

function searchRow(item) {
  const row = catEl("div", "listRow catRow");
  const open = catEl("button", "catOpen");
  open.type = "button";
  const info = catEl("span", "listInfo");
  info.append(catEl("strong", "", item.title), catEl("small", "", tmLine(item)));
  open.append(posterEl(item, "thumb", "w92"), info);
  open.addEventListener("click", () => openFilm(item));
  row.appendChild(open);
  if (roomId && !inRoomList(item)) {
    const add = catEl("button", "iconBtn");
    add.type = "button";
    add.title = "Listeye ekle";
    add.setAttribute("aria-label", "Listeye ekle");
    add.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    add.addEventListener("click", () => { if (addToList(item)) add.remove(); });
    row.appendChild(add);
  }
  return row;
}

// ---------- Film kartı ----------
function filmButtons() {
  const item = filmOpen;
  if (!item) return;
  const p = profOf(item) || {};
  $("filmLike").setAttribute("aria-pressed", String(!!p.liked));
  $("filmSeen").setAttribute("aria-pressed", String(!!p.seen));
  const add = $("filmAdd");
  add.hidden = !roomId;
  $("filmShow").hidden = !roomId || !members.some((m) => m.id !== myId);
  const listed = inRoomList(item);
  add.disabled = listed;
  add.textContent = listed ? "Listede" : "Listeye ekle";
}

function provGroup(label, list) {
  if (!list || !list.length) return null;
  const g = catEl("div", "provGroup");
  g.appendChild(catEl("small", "", label));
  const row = catEl("div", "provRow");
  for (const p of list) {
    const chip = catEl("span", "prov");
    if (p.logo) {
      const img = new Image();
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.src = TM_IMG + "w92" + p.logo;
      chip.appendChild(img);
    }
    chip.appendChild(catEl("span", "", p.name));
    row.appendChild(chip);
  }
  g.appendChild(row);
  return g;
}

function renderWhere(pr) {
  const box = $("filmWhere");
  box.textContent = "";
  box.appendChild(catEl("p", "menuHead", "Nereden izlenir"));
  const groups = pr ? [
    provGroup("Abonelikle", pr.stream), provGroup("Ücretsiz", pr.free),
    provGroup("Kiralık", pr.rent), provGroup("Satın al", pr.buy),
  ].filter(Boolean) : [];
  if (!groups.length) { box.appendChild(catNote("Türkiye'de şu an bir platformda görünmüyor.")); return; }
  box.append(...groups);
  if (pr.link) {
    const a = catEl("a", "linkBtn provLink", "Platformlara git");
    a.href = pr.link;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    box.appendChild(a);
  }
}

// Uzun özet telefonda kartı doldurup düğmeleri aşağı itmesin: birkaç satır görünür,
// "Devamını oku" ile tamamı açılır.
function fitOverview() {
  const ov = $("filmOverview");
  ov.classList.add("clamp");
  const more = $("filmMore");
  more.hidden = true;
  requestAnimationFrame(() => { more.hidden = !(ov.scrollHeight > ov.clientHeight + 2); });
}
$("filmMore").addEventListener("click", () => {
  $("filmOverview").classList.remove("clamp");
  $("filmMore").hidden = true;
});

async function openFilm(item) {
  filmOpen = item;
  const key = tmKey(item);
  $("filmTitle").textContent = item.title;
  $("filmMeta").textContent = [item.year, item.type === "tv" ? "Dizi" : "Film"].filter(Boolean).join(" · ");
  renderScores(item, item.imdb ? { imdb: item.imdb } : item.ani && item.ani.s ? { ani: item.ani.s } : null);
  if (typeof renderAnime === "function") renderAnime(null);
  $("filmOverview").textContent = item.overview || "";
  fitOverview();
  $("filmCast").hidden = true;
  $("filmWhere").textContent = "";
  const infoPath = `/api/tmdb/info?type=${item.type}&id=${item.id}`;
  // Bilgi gelene kadar oyuncular ve platformlar için yer tutucu: kart birden uzamasın.
  if (!catReady(infoPath)) {
    const ph = catEl("div", "filmPh");
    ph.setAttribute("aria-hidden", "true");
    // Özet de henüz yoksa (ana sayfa afişleri özetsiz gelir) onun satırları da.
    if (!item.overview) ph.append(catEl("span", "skel skelLine full"), catEl("span", "skel skelLine full"), catEl("span", "skel skelLine"));
    ph.append(catEl("span", "skel skelLine short"), catEl("span", "skel filmPhChips"));
    $("filmWhere").appendChild(ph);
  }
  const poster = posterEl(item, "big", "w342");
  poster.id = "filmPoster";
  $("filmPoster").replaceWith(poster);
  filmButtons();
  $("filmDlg").hidden = false;
  if (typeof cwFilmOpen === "function") cwFilmOpen();
  if (typeof airFilmOpen === "function") airFilmOpen(item);
  if (typeof filmTorrentsOpen === "function") filmTorrentsOpen(item);
  if (!profLoaded) loadProfile().then(() => { if (tmKey(filmOpen) === key) filmButtons(); });

  const d = await catGet(infoPath);
  if (tmKey(filmOpen) !== key || $("filmDlg").hidden) return;
  if (d.error) {
    $("filmWhere").textContent = "";
    if (!item.overview) $("filmOverview").textContent = d.error;
    if (typeof filmTorrentsInfo === "function") filmTorrentsInfo(item, d);
    return;
  }
  const meta = [d.year, d.type === "tv" ? (d.seasons ? `${d.seasons} sezon` : "Dizi") : "Film"];
  if (d.runtime) meta.push(d.runtime >= 60 ? `${Math.floor(d.runtime / 60)} sa ${d.runtime % 60} dk` : `${d.runtime} dk`);
  if (d.genres.length) meta.push(d.genres.slice(0, 3).join(", "));
  $("filmMeta").textContent = meta.filter(Boolean).join(" · ");
  if (d.scores || (d.anime && d.anime.s)) renderScores(item, { ...(d.scores || {}), ...(d.anime && d.anime.s ? { ani: d.anime.s } : {}) });
  if (typeof renderAnime === "function") renderAnime(d.anime || null);
  $("filmOverview").textContent = d.overview || "Bu film için özet yok.";
  if ($("filmOverview").classList.contains("clamp")) fitOverview();
  const people = [];
  if (d.by.length) people.push((d.type === "tv" ? "Yaratan: " : "Yönetmen: ") + d.by.join(", "));
  if (d.cast.length) people.push("Oyuncular: " + d.cast.join(", "));
  $("filmCast").textContent = people.join(" · ");
  $("filmCast").hidden = !people.length;
  renderWhere(d.providers);
  if (typeof filmTorrentsInfo === "function") filmTorrentsInfo(item, d);
}
function closeFilm() {
  $("filmDlg").hidden = true;
  filmOpen = null;
  if (typeof filmTorrentsCancel === "function") filmTorrentsCancel();
}

$("filmClose").addEventListener("click", closeFilm);
$("filmDlg").addEventListener("click", (e) => { if (e.target === $("filmDlg")) closeFilm(); });
$("filmAdd").addEventListener("click", () => { if (filmOpen && addToList(filmOpen)) { $("filmAdd").disabled = true; $("filmAdd").textContent = "Listede"; } });
for (const [id, field] of [["filmLike", "liked"], ["filmSeen", "seen"]]) {
  $(id).addEventListener("click", async () => {
    const item = filmOpen;
    if (!item) return;
    const on = $(id).getAttribute("aria-pressed") !== "true";
    $(id).setAttribute("aria-pressed", String(on));
    await setProfile(item, { [field]: on });
    if (filmOpen === item) filmButtons();
  });
}

// ---------- Öneriler ----------
async function renderRecs(box, withNames) {
  box.textContent = "";
  box.appendChild(catSkelGrid(6));
  const my = (box._recsSeq = (box._recsSeq || 0) + 1);
  const d = await catApi("/api/tmdb/recs" + (withNames.length ? "?with=" + encodeURIComponent(withNames.join(",")) : ""));
  if (my !== box._recsSeq) return; // bu arada yeniden istendi
  box.textContent = "";
  if (d.nokey) { box.appendChild(catNote("Film kataloğu henüz ayarlanmadı.")); return; }
  if (d.error) { box.appendChild(catNote(d.error)); return; }
  const items = d.items.filter((x) => !inRoomList(x));
  if (d.basis === "trend") {
    box.appendChild(catNote("Henüz beğendiğin bir film yok. Film kartındaki Beğendim düğmesiyle birkaç film işaretle, öneriler zevkinize göre gelsin. Şimdilik bu hafta çok izlenenler:"));
  } else {
    box.appendChild(catNote(withNames.length
      ? `Senin ve ${withNames.join(", ")} için, beğendiklerinize göre seçildi.`
      : "Beğendiklerine göre seçildi."));
  }
  if (!items.length) { box.appendChild(catNote("Şimdilik önerecek yeni bir şey yok.")); return; }
  box.appendChild(tileGrid(items, (x) => (x.both ? "İkinize de uygun" : x.because ? `${x.because} gibi` : "Bu hafta çok izlenen")));
}

// ---------- Profil penceresi ----------
function renderProfile() {
  const body = $("profBody");
  const v = profView;
  for (const b of $("profTabs").children) b.classList.toggle("on", b.dataset.tab === v.tab);
  if (v.tab === "recs") { renderRecs(body, []); return; }
  body._recsSeq = (body._recsSeq || 0) + 1; // yolda olan öneriler bu sekmenin üstüne yazılmasın
  body.textContent = "";
  const items = v.items.filter((x) => x[v.tab]).sort((a, b) => b[v.tab] - a[v.tab]);
  if (!items.length) {
    body.appendChild(catNote(v.mine
      ? (v.tab === "liked"
        ? "Beğendiğin filmleri arayıp Beğendim'e bas. Öneriler bunlara göre gelir."
        : "İzlediğin filmler burada birikir. Odada sonuna kadar izledikleriniz kendiliğinden eklenir.")
      : "Henüz bir şey eklememiş."));
    return;
  }
  body.appendChild(tileGrid(items));
}

async function openProfile(user) {
  const mine = !user || user === myName;
  profView = { user: mine ? "" : user, items: mine ? myProfile : [], mine, tab: "liked" };
  $("profTitle").textContent = mine ? "Profilim" : user;
  $("profSearchRow").hidden = !mine;
  const tabs = $("profTabs").children;
  tabs[0].textContent = mine ? "Beğendiklerim" : "Beğendikleri";
  tabs[1].textContent = mine ? "İzlediklerim" : "İzledikleri";
  tabs[2].hidden = !mine;
  profSearch.clear();
  $("profBody").textContent = "";
  // Arkadaşın listesi gelene kadar boş alan yerine afiş iskeleti.
  if (!mine || !profLoaded) $("profBody").appendChild(catSkelGrid(6));
  else renderProfile();
  $("profDlg").hidden = false;
  const d = await catApi("/api/profile" + (mine ? "" : "?user=" + encodeURIComponent(user)));
  if (profView.user !== (mine ? "" : user) || $("profDlg").hidden) return;
  if (d.error) {
    $("profBody").textContent = "";
    $("profBody").appendChild(catNote(d.error));
    // Arkadaşlıktan çıkarıldıysa eski liste tazelensin.
    if (!mine && typeof loadFriends === "function") loadFriends();
    return;
  }
  if (mine) { myProfile = d.items; profLoaded = true; }
  profView.items = d.items;
  renderProfile();
}
function closeProfile() { $("profDlg").hidden = true; }

const profSearch = bindSearch($("profInput"), $("profSearch"), (on) => {
  $("profTabs").hidden = on;
  $("profBody").hidden = on;
});
$("profClose").addEventListener("click", closeProfile);
$("profDlg").addEventListener("click", (e) => { if (e.target === $("profDlg")) closeProfile(); });
$("profTabs").addEventListener("click", (e) => {
  const b = e.target.closest(".catTab");
  if (!b) return;
  profView.tab = b.dataset.tab;
  renderProfile();
});

// ---------- İzleme listesi penceresi: arama ve öneriler ----------
let listTab = "list";
function showListTab(tab) {
  listTab = tab;
  for (const b of $("listTabs").children) b.classList.toggle("on", b.dataset.tab === tab);
  $("listBody").hidden = tab !== "list";
  $("listRecs").hidden = tab !== "recs";
  if (tab === "recs") {
    const names = [...new Set(members.filter((m) => m.id !== myId && m.name !== myName).map((m) => m.name))];
    renderRecs($("listRecs"), names);
  }
}
const listSearch = bindSearch($("listInput"), $("listSearch"), (on) => {
  $("listTabs").hidden = on;
  $("listBody").hidden = on || listTab !== "list";
  $("listRecs").hidden = on || listTab !== "recs";
});
$("listTabs").addEventListener("click", (e) => {
  const b = e.target.closest(".catTab");
  if (!b) return;
  if (b.dataset.tab === "prof") openProfile();
  else showListTab(b.dataset.tab);
});
$("listForm").addEventListener("submit", () => setTimeout(() => listSearch.clear(), 0));
$("listBtn").addEventListener("click", () => { listSearch.clear(); showListTab("list"); });

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("filmDlg").hidden) { closeFilm(); e.stopImmediatePropagation(); }
  else if (!$("profDlg").hidden) { closeProfile(); e.stopImmediatePropagation(); }
}, true);

// ---------- Açılan dosyanın filmle eşleşmesi ----------
// app.js loadFile() çağırır. Bulunursa dosya adının yanında filmin adı görünür.
let matchSeq = 0;
// quiet: video zaten açıldıktan sonra çağrılıyorsa açılış ekranı gösterilmez.
async function catalogMatch(name, quiet) {
  const my = ++matchSeq;
  nowTm = null;
  nowEp = null;
  filmLabelNow = "";
  $("nowTm").hidden = true;
  const splash = typeof acilisStart === "function" && name && !quiet;
  if (splash) acilisStart(name);
  if (!name) return;
  const d = await catApi("/api/tmdb/match?name=" + encodeURIComponent(name));
  if (my !== matchSeq) return;
  if (splash) acilisMatched(d.item ? d : null);
  if (!d.item) return;
  nowTm = d.item;
  nowEp = Number.isInteger(d.season) && Number.isInteger(d.episode) ? { season: d.season, episode: d.episode } : null;
  const b = $("nowTm");
  b.textContent = "";
  let label = d.item.title + (d.item.year ? ` (${d.item.year})` : "");
  if (d.season != null && d.episode != null) label += ` · ${d.season}. sezon ${d.episode}. bölüm`;
  b.append(posterEl(d.item, "thumb", "w92"), catEl("span", "", label));
  // Oynatıcıda ve dosya çubuğunda dosya adı yerine film adı yazsın (asıl ad ipucunda kalır).
  filmLabelNow = label;
  filmLabelFor = name;
  $("fileName").textContent = label;
  if ($("cTitle").textContent) $("cTitle").textContent = label;
  b.hidden = false;
  if (typeof cwMatched === "function") cwMatched();
  if (typeof introMatched === "function") introMatched();
}
$("nowTm").addEventListener("click", () => { if (nowTm) openFilm(nowTm); });

// player.js film sonuna gelince çağırır: profilde "izlediklerim"e eklenir.
function catalogWatched() {
  if (!nowTm) return null;
  // Dizide tek bölüm bitince dizinin tamamı izlenmiş sayılmasın.
  if (nowTm.type !== "movie") return null;
  setProfile(nowTm, { seen: true });
  return tmRef(nowTm);
}

// ---------- Odada birlikte ----------
// "Birlikte bak": film kartı karşı tarafta da açılır (film izlenirken yalnızca sohbete düşer).
$("filmShow").addEventListener("click", () => {
  if (!filmOpen) return;
  if (!connected) { toast("Bağlantı yok, gösterilemedi"); return; }
  send({ type: "filmShow", title: filmOpen.title, tm: tmRef(filmOpen) });
});
function onFilmShown(m) {
  if (!m.tm || !m.title) return;
  const item = { ...m.tm, title: m.title };
  const mine = m.fromId === myId;
  const line = catEl("button", "sys sysFilm", mine ? `${item.title} karşı tarafa gösterildi` : `${m.from} bir film gösteriyor · ${item.title}`);
  line.type = "button";
  line.addEventListener("click", () => openFilm(item));
  if (typeof appendMsg === "function") appendMsg(line);
  if (mine) { toast("Karşı tarafa gösterildi"); return; }
  toast(`${m.from} bir film gösteriyor · ${item.title}`);
  // Film oynamıyorsa kart doğrudan açılır; izlerken araya girmez.
  if ($("videoWrap").classList.contains("empty") && $("filmDlg").hidden && $("profDlg").hidden) openFilm(item);
}

// Oda boşken oynatıcının altında ortak öneriler. İkiniz de aynı listeyi görürsünüz.
let roomRecsKey = null;
let roomRecsTimer = 0;
function roomRecsRefresh() {
  if (!roomId || !connected) return;
  const names = [...new Set(members.filter((m) => m.id !== myId && m.name !== myName).map((m) => m.name))].sort();
  const key = roomId + "|" + names.join(",");
  if (key === roomRecsKey) return;
  roomRecsKey = key;
  clearTimeout(roomRecsTimer);
  roomRecsTimer = setTimeout(() => loadRoomRecs(key, names), 400);
}
async function loadRoomRecs(key, names) {
  const d = await catApi("/api/tmdb/recs" + (names.length ? "?with=" + encodeURIComponent(names.join(",")) : ""));
  if (key !== roomRecsKey) return;
  const box = $("roomRecs");
  if (d.error || !d.items || !d.items.length) { box.hidden = true; if (d.error && !d.nokey) roomRecsKey = null; return; }
  $("roomRecsSub").textContent = d.basis === "trend"
    ? "Bu hafta çok izlenenler. Profilinizde film beğendikçe zevkinize göre değişir."
    : names.length ? `Senin ve ${names.join(", ")} için, beğendiklerinize göre` : "Beğendiklerine göre. Karşı taraf gelince ortak zevkinize göre yenilenir.";
  const row = $("roomRecsRow");
  row.textContent = "";
  row.scrollLeft = 0;
  for (const x of d.items) row.appendChild(filmTile(x, x.both ? "İkinize de uygun" : x.because ? `${x.because} gibi` : tmLine(x)));
  box.hidden = false;
}
// Profil değişince (beğeni eklendi) bir sonraki açılışta yenilensin.
function roomRecsStale() { roomRecsKey = null; }
