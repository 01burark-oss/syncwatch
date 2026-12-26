// İzlemeye devam et: kaldığın yer hesabında saklanır (her cihazda aynı).
//
// - Odada izlenen dosya katalogdaki bir film ya da dizi bölümüyle eşleşmişse
//   konum ara ara sunucuya yazılır (/api/continue). Film bitince kayıt silinir;
//   dizi bölümü bitince kayıt sıradaki bölüme geçer.
// - Ana sayfada "İzlemeye devam et" sırası (afişe dokununca son kaynak doğrudan
//   açılır) ve film kartında "Kaldığın yer".
// - Aynı bölüm yeniden açılınca "Kaldığın yerden devam et" önerisi.
// - Bölüm bitince (jeneriği bulunduysa jenerik başlayınca) sıradaki bölüme geçiş: sıradaki bölüm bu cihazda seçilmiş
//   dosyalar arasındaysa ya da odadaki torrentin içindeyse (sezon paketi)
//   geri sayımla kendiliğinden açılır. Yoksa sıradaki bölüm yalnızca gösterilir.
//
// app.js: $, video, send, toast, fileLoaded, unlocked, myFile, myFileObj, members,
//   myId, roomId, state, expectedPosition, sameFile, loadFile, recentFiles, fmtTime.
// catalog.js: catApi, catEl, tmKey, tmRef, filmTile, openFilm, nowTm, nowEp, filmOpen.
// torrent.js: roomTorrent, tNative, tJob, startTorrent.
"use strict";

const CW_MIN_DUR = 300;      // bundan kısa videolar (klip, deneme) sayılmaz
const CW_DONE_AT = 0.92;     // bu kadarı izlenince bitmiş sayılır (player.js ile aynı)
const CW_COUNT_S = 10;       // sıradaki bölüme geçmeden önceki geri sayım
const CW_PREP_AT = 0.5;      // sıradaki bölümü önceden sorma eşiği (yarısı: inmesine vakit kalsın)
const CW_SON_SN = 30;        // jenerik bulunamazsa sıradaki eldeyken geri sayım bitişe bu kadar kala

let cwItems = [];
let cwLoaded = false;
let cwLoading = null;
let cwRetry = 0;
let cwSentAt = 0;
let cwDoneKey = "";          // bittiği bildirilen dosya
let cwNext = null;           // { key, tm, season, episode, name } | { key, none: true }
const cwQueue = [];          // birlikte seçilen diğer video dosyaları

// Sıradaki bölümün ön indirmesi. Ana torrent motoru oynatmayı sürdürürken
// uygulamadaki ikinci motor ayrı klasöre indirir; bitince OPFS'e alınır.
let cwPrep = null;           // { key, next, from, cur, phase, why, error, st, pct, file, opt }
let cwPrepOk = null;         // uygulama ön indirmeyi destekliyor mu (null: henüz bilinmiyor)
const cwPrepOffered = new Set();
const cwPrepSkip = new Set();
let cwPrepOps = Promise.resolve(); // ön indirme komutları sırayla gitsin

const cwFileKey = () => (myFile ? myFile.name + "|" + Math.round(video.duration || 0) : "");
const cwEpLabel = (x) => `${x.season}. sezon ${x.episode}. bölüm`;

function cwSet(items) {
  cwItems = Array.isArray(items) ? items : [];
  cwLoaded = true;
  if (typeof airWant === "function") airWant(cwItems);
  cwRenderHome();
  cwRenderFilm();
}
function cwLoad() {
  if (cwLoading) return cwLoading;
  cwLoading = catApi("/api/continue").then((d) => {
    cwLoading = null;
    if (d.items) { cwRetry = 0; cwSet(d.items); catSnapPut("/api/continue", { items: d.items }); }
    // Liste hiç gelmediyse sıra ana sayfada eksik kalmasın: yeniden denenir (giriş yapılmışsa).
    else if (!cwLoaded && !$("joinForm").hidden && cwRetry < 6) setTimeout(cwLoad, 2000 * 2 ** cwRetry++);
  });
  return cwLoading;
}
// Açılış önizlemesi (home.js homePreview): son görülen sıra, liste gelene kadar.
function cwPreview() {
  const s = catSnapGet("/api/continue");
  if (cwLoaded || !s || !Array.isArray(s.items)) return;
  cwItems = s.items;
  cwRenderHome();
}
const cwOf = (item) => cwItems.find((x) => tmKey(x) === tmKey(item));

// ---------- Kaldığın yeri yaz ----------
// Bu dosyada gerçekten oynatılan süre. Dosya değişirken oda konumu bir an eski
// dosyanın sonunda kalabilir; izlenmemiş bölüm "bitti" sayılmasın.
let cwPlayKey = "", cwPlayed = 0, cwPlayT = -1;
video.addEventListener("timeupdate", () => {
  const key = cwFileKey();
  if (key !== cwPlayKey) { cwPlayKey = key; cwPlayed = 0; cwPlayT = -1; }
  const t = video.currentTime;
  if (!video.paused && !video.seeking && cwPlayT >= 0 && t > cwPlayT && t - cwPlayT < 2) cwPlayed += t - cwPlayT;
  cwPlayT = t;
});
const cwWatched = () => cwPlayKey === cwFileKey() && cwPlayed >= 10;
function cwBody() {
  const dur = video.duration;
  if (!fileLoaded || !myFile || !nowTm || !(dur > CW_MIN_DUR) || !isFinite(dur)) return null;
  if (nowTm.type === "tv" && !nowEp) return null;
  const b = { item: { ...tmRef(nowTm), title: nowTm.title }, pos: Math.min(dur, Math.max(0, video.currentTime)), dur };
  if (nowTm.type === "tv") { b.season = nowEp.season; b.episode = nowEp.episode; }
  const src = cwSrcNow();
  // Kaynak bir an bilinemezse (ör. oda torrenti yeniden gelirken) bu dosyanın son bilinen kaynağı.
  const key = cwFileKey();
  if (src) cwLastSrc = { key, src };
  if (src || (cwLastSrc && cwLastSrc.key === key)) b.src = src || cwLastSrc.src;
  else if (cwNoSrcKey !== key && typeof diag === "function") {
    // Teşhis için: kaynak neden bilinmiyor?
    cwNoSrcKey = key;
    const lm = typeof linkMode !== "undefined" ? linkMode : null;
    diag(`devam: kaynak yok lm=${lm} tStream=${typeof tStream !== "undefined" && !!tStream} rt=${typeof roomTorrent !== "undefined" && !!roomTorrent} li=${!!(typeof linkInfo !== "undefined" && linkInfo && linkInfo.url)} fo=${!!myFileObj}`);
  }
  return b;
}
let cwNoSrcKey = "";
let cwLastSrc = null;

// Şu an izlenen kaynak: odadaki torrent, link ya da cihazdaki dosya.
function cwSrcNow() {
  const lm = typeof linkMode !== "undefined" ? linkMode : null;
  if (lm === "stream" && typeof tStream !== "undefined" && tStream && typeof roomTorrent !== "undefined" && roomTorrent) {
    return { k: "torrent", url: roomTorrent.url, file: (roomTorrent.file && roomTorrent.file.name) || myFile.name };
  }
  if (lm && lm !== "stream" && linkInfo && linkInfo.url) return { k: "link", url: linkInfo.url };
  if (myFileObj && myFileObj.size > 0) return { k: "file", name: myFileObj.name, size: myFileObj.size };
  return null;
}

async function cwReport(force) {
  const b = cwBody();
  if (!b) return;
  const key = cwFileKey();
  if (key === cwDoneKey || !cwWatched()) return;
  if (b.pos >= b.dur * CW_DONE_AT) {
    if (!force && Date.now() - cwFailAt < 20000) return;
    return cwFinish(b, key);
  }
  if (b.pos < 60) return; // ilk dakika "izlemeye başladı" sayılmaz
  const now = Date.now();
  if (!force && now - cwSentAt < 20000) return;
  cwSentAt = now;
  const d = await catApi("/api/continue", b);
  if (d.items) cwSet(d.items);
}

// Bitti: film listeden çıkar; dizide sunucu sıradaki bölümü söyler.
let cwFinishing = null;
let cwFailAt = 0;
function cwFinish(b, key) {
  if (cwFinishing && cwFinishing.key === key) return cwFinishing.p;
  cwDoneKey = key;
  const tm = nowTm;
  const p = catApi("/api/continue", { ...b, done: true }).then((d) => {
    if (d.items) cwSet(d.items);
    if (d.error) { 
      // İstek ulaşmadı: 20 sn sonra yeniden denenebilsin.
      if (cwDoneKey === key) cwDoneKey = "";
      if (cwFinishing && cwFinishing.key === key) cwFinishing = null;
      cwFailAt = Date.now();
      return;
    }
    const next = d.next ? { key, tm, ...d.next } : { key, none: true };
    cwNext = next;
    if (!next.none) void cwMaybeOfferPrep(next, key);
  });
  cwFinishing = { key, p };
  return p;
}

video.addEventListener("timeupdate", () => { void cwReport(false); });
// Başka dosyaya geçildiyse sıradaki bölüm hazırlığı anlamsız kaldı; iptal et.
video.addEventListener("timeupdate", () => {
  if (cwPrep && cwFileKey() !== cwPrep.key) cwPrepDrop();
});
video.addEventListener("pause", () => { void cwReport(true); });
// Odadan çıkarken / sekme kapanırken son konum da gitsin.
function cwFlush() {
  const b = cwBody();
  if (!b || cwFileKey() === cwDoneKey || !cwWatched() || b.pos < 60 || b.pos >= b.dur * CW_DONE_AT) return;
  try {
    fetch("/api/continue", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).catch(() => {});
  } catch {}
}
window.addEventListener("pagehide", cwFlush);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") cwFlush(); });

// ---------- Yeni bölüm: yayınlanmadı / yeni çıktı ----------
// Saatli bilgi TVmaze'den gelir (bolum.js airFor); yoksa sunucunun TMDB yayın günü (x.air).
function cwAirAt(x) {
  const a = typeof airFor === "function" ? airFor(x.id) : null;
  for (const e of a ? [a.next, a.prev] : []) if (e && e.s === x.season && e.e === x.episode) return { at: e.at, exact: true };
  if (x.air) return { at: Date.parse(x.air + "T00:00:00"), exact: false };
  return null;
}
// "soon": henüz yayınlanmadı, "new": son bir haftada yayınlandı.
function cwAirState(x) {
  const t = cwAirAt(x);
  if (!t || !isFinite(t.at)) return "";
  const now = Date.now();
  // Saat bilinmiyorsa yayın günü bitene kadar "yakında" sayılır.
  if (t.at + (t.exact ? 0 : 86400e3) > now) return "soon";
  return now - t.at < 7 * 86400e3 ? "new" : "";
}
function cwAirText(x) {
  const t = cwAirAt(x);
  return t && typeof airWhen === "function" ? airWhen(t.at, t.exact) : x.air || "";
}

// ---------- Ana sayfa: "İzlemeye devam et" ----------
function cwLeft(x) {
  const m = Math.max(1, Math.round((x.dur - x.pos) / 60));
  return m >= 60 ? `${Math.floor(m / 60)} sa ${m % 60} dk kaldı` : `${m} dk kaldı`;
}
async function cwRemove(x, el) {
  if (el) el.classList.add("cwGone"); // dokunur dokunmaz solar; sunucu onaylayınca kalkar
  const d = await catApi("/api/continue", { item: tmRef(x), remove: true });
  if (d.error) { if (el) el.classList.remove("cwGone"); toast(d.error); return; }
  cwSet(d.items);
}
function cwTile(x) {
  const wrap = catEl("div", "cwTile");
  const isEp = x.type === "tv" && x.season != null && x.episode != null;
  // Kaynağı bilinen kayıt doğrudan o kaynaktan açılır; bilinmeyende ve henüz
  // başlanmamış sıradaki bölümde film kartı gelir.
  const direct = !!x.src && !x.up;
  const tile = filmTile(x, isEp ? cwEpLabel(x) : cwLeft(x), direct ? () => cwTileGo(x) : null);
  const air = isEp && x.up ? cwAirState(x) : "";
  const sub = catEl("small", "cwSub" + (air ? " cwAir-" + air : ""),
    !isEp ? "" : !x.up ? cwLeft(x) : air === "soon" ? `Yeni bölüm ${cwAirText(x)}` : air === "new" ? "Yeni bölüm çıktı" : "Sıradaki bölüm");
  tile.appendChild(sub);
  if (air === "new") tile.querySelector(".poster").appendChild(catEl("span", "cwNewBadge", "Yeni"));
  const bar = catEl("span", "cwBar");
  const fill = catEl("i");
  fill.style.width = (x.dur > 0 ? Math.min(100, Math.max(3, (x.pos / x.dur) * 100)) : 0).toFixed(1) + "%";
  bar.appendChild(fill);
  tile.querySelector(".poster").appendChild(bar);
  const del = catEl("button", "cwDel");
  del.type = "button";
  del.title = "Listeden çıkar";
  del.setAttribute("aria-label", `${x.title}: listeden çıkar`);
  del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  del.addEventListener("click", () => cwRemove(x, wrap));
  wrap.append(tile, del);
  if (direct) {
    tile.title = `${x.title}: ${cwSrcTitle(x.src)}`;
    const play = catEl("span", "cwPlay");
    play.setAttribute("aria-hidden", "true");
    play.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5z"/></svg>';
    tile.querySelector(".poster").appendChild(play);
    const info = catEl("button", "cwDel cwInfo");
    info.type = "button";
    info.title = "Film bilgisi";
    info.setAttribute("aria-label", `${x.title}: bilgisi`);
    info.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 10.5v9M12 4.5v.01"/></svg>';
    info.addEventListener("click", () => openFilm(x));
    wrap.appendChild(info);
  }
  return wrap;
}
function cwRenderHome() {
  const box = $("homeCont");
  if (!box) return;
  // Ana sayfaya her dönüşte liste yeniden gelir; değişmediyse sıra yerinde kalsın
  // (kaydırma konumu korunur, afişler yeniden yüklenip titremez).
  // Filmler'de yalnızca filmler, Diziler'de yalnızca diziler; diğer sekmelerde hepsi.
  const kind = typeof homeKind !== "undefined" ? homeKind : "all";
  const items = kind === "movie" || kind === "tv" ? cwItems.filter((x) => x.type === kind) : cwItems;
  const sig = JSON.stringify(items) + (typeof airSig === "function" ? airSig() : "");
  if (box._cwSig === sig) return;
  box._cwSig = sig;
  box.textContent = "";
  box.hidden = !items.length;
  if (!items.length) return;
  const sec = catEl("section", "homeRow");
  const head = catEl("div", "roomRecsHead");
  head.appendChild(catEl("strong", "", "İzlemeye devam et"));
  const row = catEl("div", "recsRow");
  for (const x of items) row.appendChild(cwTile(x));
  sec.append(head, row);
  box.appendChild(sec);
}

// ---------- Film kartı: "Kaldığın yer" ----------
function cwRenderFilm() {
  const box = $("filmCont");
  if (!box) return;
  const x = filmOpen ? cwOf(filmOpen) : null;
  box.hidden = !x;
  box.textContent = "";
  if (!x) return;
  const isEp = x.type === "tv" && x.season != null && x.episode != null;
  const text = catEl("span", "filmContText");
  const air = isEp && x.up ? cwAirState(x) : "";
  text.appendChild(catEl("small", "", air === "soon" ? `Yeni bölüm ${cwAirText(x)}` : air === "new" ? "Yeni bölüm çıktı" : x.up ? "Sıradaki bölüm" : isEp ? "Kaldığın bölüm" : "Kaldığın yer"));
  let line = isEp ? cwEpLabel(x) : "";
  if (x.up && x.epName) line += ` · ${x.epName}`;
  if (!x.up) line += `${line ? " · " : ""}${fmtTime(x.pos)} / ${fmtTime(x.dur)}`;
  text.appendChild(catEl("strong", "", line));
  if (!x.up) {
    const bar = catEl("span", "cwBar");
    const fill = catEl("i");
    fill.style.width = Math.min(100, (x.pos / x.dur) * 100).toFixed(1) + "%";
    bar.appendChild(fill);
    text.appendChild(bar);
  }
  const acts = catEl("span", "filmContActs");
  if (x.src && !x.up) {
    const go = catEl("button", "primary small filmContGo");
    go.type = "button";
    go.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10-6.5z"/></svg>';
    go.appendChild(catEl("span", "", "Devam et"));
    go.title = cwSrcTitle(x.src);
    go.addEventListener("click", () => cwResumeFrom(x));
    acts.appendChild(go);
  }
  const del = catEl("button", "filmContDel", "Sıfırla");
  del.type = "button";
  del.addEventListener("click", () => cwRemove(x));
  acts.appendChild(del);
  box.append(text, acts);
}

// ---------- "Devam et": son kaynaktan kaldığın yere ----------
let cwPending = null; // { key, season, episode, pos, until }
function cwInRoom(fn) {
  if (!roomId) enterRoom(newRoomCode(), true);
  let n = 0;
  const tick = () => {
    if (roomId && connected) { fn(); return; }
    if (n++ < 150) setTimeout(tick, 200);
    else toast("Bağlantı yok, açılamadı");
  };
  tick();
}
const cwSrcTitle = (s) => s.k === "torrent" ? "Aynı torrentten kaldığın yerden" : s.k === "link" ? "Aynı linkten kaldığın yerden" : "Aynı dosyadan kaldığın yerden";
// Ana sayfadaki afiş: son kaynağı aç. Açılamıyorsa (dosya bu cihazda yok) film kartı gelir.
let cwGoing = false;
async function cwTileGo(x) {
  if (cwGoing) return; // çift dokunuş iki kez açmasın
  cwGoing = true;
  try { if (!(await cwResumeFrom(x))) openFilm(x); }
  finally { cwGoing = false; }
}
// Kaynak açılmaya başladıysa true.
async function cwResumeFrom(x) {
  const s = x.src;
  if (!s) return false;
  let file = null;
  if (s.k === "file") {
    // Bu cihazda kayıtlı kopya (indirilenler) ya da daha önce seçilmiş dosya.
    file = await opfsCopy({ name: s.name, size: s.size });
    if (!file) {
      const rec = typeof findHandle === "function" ? await findHandle(s.size) : null;
      if (rec) {
        try {
          let perm = await rec.handle.queryPermission({ mode: "read" });
          if (perm !== "granted") perm = await rec.handle.requestPermission({ mode: "read" });
          if (perm === "granted") {
            const f = await rec.handle.getFile();
            if (f.size === s.size) { f._handle = rec.handle; f._src = "picker"; file = f; }
          }
        } catch {}
      }
    }
    if (!file) { toast(`“${s.name}” bu cihazda bulunamadı; dosyayı odada kendin seç`); return false; }
  }
  cwPending = { key: tmKey(x), season: x.season, episode: x.episode, pos: x.pos, until: Date.now() + 10 * 60 * 1000 };
  closeFilm();
  toast(roomId ? "Kaldığın yerden açılıyor…" : "Oda açılıyor, kaldığın yerden devam edilecek…");
  cwInRoom(() => {
    if (s.k === "file") loadFile(file);
    else if (s.k === "link") openLink(s.url);
    else if (typeof ftQueueInRoom === "function") ftQueueInRoom({ magnet: s.url, file: s.file || "" });
    else send({ type: "torrent", url: s.url });
  });
  return true;
}
// catalog.js film kartını açınca çağırır.
function cwFilmOpen() {
  cwRenderFilm();
  cwLoad();
}

// ---------- Kaldığın yerden devam et ----------
let cwChip = null;
let cwResumeKey = "";
function cwHideChip() {
  if (!cwChip) return;
  clearTimeout(cwChip._t);
  cwChip.remove();
  cwChip = null;
}
async function cwTryResume() {
  if (!cwLoaded) await cwLoad();
  if (!fileLoaded || !myFile || !nowTm || !roomId) return;
  const dur = video.duration;
  if (!(dur > CW_MIN_DUR) || !isFinite(dur)) return;
  const key = cwFileKey();
  if (key === cwResumeKey) return;
  const p = cwPending;
  if (p && p.until > Date.now() && p.key === tmKey(nowTm) && (nowTm.type !== "tv" || (nowEp && p.season === nowEp.season && p.episode === nowEp.episode))) {
    // "Devam et" ile açıldı: sormadan kaldığın yere sar.
    cwPending = null;
    cwResumeKey = key;
    const at = Math.max(0, Math.min(p.pos - 5, dur - 10));
    if (at > 0 && Math.abs(expectedPosition() - at) > 3) {
      send({ type: "pause", position: at });
      toast(`Kaldığın yerden: ${fmtTime(at)}`);
    }
    return;
  }
  const x = cwOf(nowTm);
  if (!x || x.up || !(x.pos > 60) || x.pos >= dur * CW_DONE_AT) return;
  if (x.type === "tv" && (!nowEp || x.season !== nowEp.season || x.episode !== nowEp.episode)) return;
  cwResumeKey = key;
  const at = Math.max(0, x.pos - 5);
  // Oda zaten oralardaysa (ya da daha ilerideyse) sormaya gerek yok.
  if (expectedPosition() > at - 30) return;
  cwHideChip();
  const el = cwChip = catEl("div", "cwChip");
  const go = catEl("button", "cwChipGo", `Kaldığın yerden devam et · ${fmtTime(at)}`);
  go.type = "button";
  go.addEventListener("click", (e) => {
    e.stopPropagation();
    cwHideChip();
    send({ type: "seek", position: at });
  });
  const no = catEl("button", "cwChipNo");
  no.type = "button";
  no.setAttribute("aria-label", "Kapat");
  no.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  no.addEventListener("click", (e) => { e.stopPropagation(); cwHideChip(); });
  el.append(go, no);
  $("videoWrap").appendChild(el);
  el._t = setTimeout(cwHideChip, 30000);
}
// catalog.js dosya bir filmle eşleşince çağırır.
function cwMatched() { void cwTryResume(); }
video.addEventListener("loadedmetadata", () => setTimeout(cwTryResume, 900));
video.addEventListener("emptied", cwHideChip);
// Oda kendiliğinden o noktayı geçtiyse öneri kalksın.
video.addEventListener("timeupdate", () => { if (cwChip && !video.paused && video.currentTime > 90) cwHideChip(); });

// ---------- Sıradaki bölüm ----------
// Dosya adındaki bölüm: "Dizi.S01E05", "Dizi 1x05", "1. Sezon 5. Bölüm".
// pre: bölüm bilgisinden önceki ad (aynı dizi mi diye bakılır).
function cwEpOf(name) {
  const s = String(name || "").replace(/\.[a-z0-9]{2,4}$/i, "");
  const m = /(^|[^a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?!\d)/i.exec(s)
    || /(^|[^a-z0-9])(\d{1,2})x(\d{2,3})(?!\d)/i.exec(s)
    || /(^|[^a-z0-9])(\d{1,2})\s*\.?\s*sezon\s*(\d{1,3})\s*\.?\s*b[oö]l[uü]m/i.exec(s);
  if (!m) return null;
  const pre = s.slice(0, m.index).toLocaleLowerCase("tr").replace(/[^a-z0-9çğıöşü]+/g, "");
  return { s: Number(m[2]), e: Number(m[3]), pre };
}
function cwIsEp(name, next, cur) {
  const x = cwEpOf(name);
  return !!x && x.s === next.season && x.e === next.episode && (!cur || !cur.pre || !x.pre || x.pre === cur.pre);
}
// app.js birden fazla video birlikte seçilince çağırır.
function cwQueueFiles(files) {
  for (const f of files) {
    if (!cwQueue.some((x) => x.name === f.name && x.size === f.size)) cwQueue.push(f);
  }
  while (cwQueue.length > 60) cwQueue.shift();
}
function cwLocalNext(next) {
  if (!myFile) return null;
  const cur = cwEpOf(myFile.name);
  return [...cwQueue, ...recentFiles].find((f) => f !== myFileObj && cwIsEp(f.name, next, cur)) || null;
}
// Odadaki torrentten izleniyorsa sıradaki bölüm aynı torrentte olabilir (sezon paketi).
// Tek bölümlük torrentte sıradaki yoktur; boşuna denenirse oynayan bölüm de kapanır.
// Torrentin kendi adına bakılır (S01E05); linkteki ada bakılmaz: film kartından eklenen
// linkte sezon paketinde bile seçilen bölümün dosya adı yazar. "S01E01-E10" pakettir.
const cwTorrentYok = new Set(); // denenip sıradaki bölüm bulunamayanlar: url|dosya
function cwTekBolum() {
  const ad = tBaslik && roomTorrent && tBaslik.url === roomTorrent.url ? tBaslik.ad : "";
  return !!cwEpOf(ad) && !/e\d{1,3}\s*[-–~]\s*e?\d{1,3}(?![\dp])/i.test(ad);
}
function cwTorrentCan() {
  return typeof roomTorrent !== "undefined" && !!roomTorrent && typeof tNative !== "undefined" && tNative === true
    && !!myFile && !!roomTorrent.file
    // Karşı taraf sıradakine geçtiyse odanın torrentinde artık o bölüm yazar.
    && (roomTorrent.file.name === myFile.name || cwSonraki(roomTorrent.file.name))
    && !cwTekBolum() && !cwTorrentYok.has(roomTorrent.url + "|" + myFile.name)
    && (!tJob || tJob.url === roomTorrent.url);
}

// ---------- Sıradaki bölümü önden indir ----------
// Ana torrent oynatılırken ikinci motor (torrent_prefetch_*) ayrı klasöre indirir.
// Bölüm bitmeden sorulur; kabul edilirse inen dosya OPFS'e alınır ve bitişte
// cwGo bu hazır kopyayı doğrudan açar. Eski uygulamada komutlar yoktur.
function cwPrepCmd(cmd, args) {
  const run = cwPrepOps.then(() => tInvoke(cmd, args || {}));
  cwPrepOps = run.catch(() => {});
  return run;
}

async function cwPrepSupported() {
  if (cwPrepOk !== null) return cwPrepOk;
  if (typeof tNative === "undefined" || tNative !== true || typeof tInvoke !== "function") {
    cwPrepOk = false;
    return false;
  }
  try {
    const st = await cwPrepCmd("torrent_prefetch_status");
    cwPrepOk = !!(st && typeof st === "object" && typeof st.phase === "string");
  } catch {
    cwPrepOk = false;
  }
  return cwPrepOk;
}

function cwPrepFileOk(f, p) {
  if (!f || !f.name) return false;
  if (p.opt && p.opt.file && (f.name === p.opt.file || f.path === p.opt.file)) return true;
  return cwIsEp(f.name, p.next, p.cur);
}

function cwPrepPick(items, from) {
  const all = (Array.isArray(items) ? items : []).filter((x) => x && typeof x.magnet === "string" && x.magnet);
  if (!all.length) return null;
  const name = String(from || "");
  const res = /\b2160p\b|\b4k\b/i.test(name) ? "2160p" : /\b1080p\b/i.test(name) ? "1080p" : /\b720p\b/i.test(name) ? "720p" : "";
  let pool = res ? all.filter((x) => x.res === res) : [];
  if (!pool.length) {
    const hd = all.filter((x) => x.res === "1080p");
    pool = hd.length ? hd : all;
  }
  return [...pool].sort((a, b) =>
    ((Number(b.match) || 0) - (Number(a.match) || 0)) || ((Number(b.seeds) || 0) - (Number(a.seeds) || 0)))[0] || null;
}

function cwPrepErrText(code) {
  if (typeof T_ERRORS !== "undefined" && T_ERRORS[code]) return T_ERRORS[code];
  return "Sıradaki bölüm hazırlanamadı.";
}

function cwPrepPaint(p) {
  if (!p || cwPrep !== p) return;
  // Bölüm oynarken inme sessiz sürer, görüntünün üstünde kart durmaz. İlerleme
  // yalnızca bölüm bitip sıradaki beklenirken görünür (cwOnEnd); hata yine çıkar.
  // Jenerikte ve "Sonraki bölüm"e basılınca da görünür: geçiş onu bekliyor.
  const sonda = video.ended || video.duration - video.currentTime <= 1.5;
  const bekleyen = cwFileKey() === p.key && (p.elle || cwJenerikte());
  if (p.elle && p.phase === "ready" && cwFileKey() === p.key) {
    cwShowCard(p.next, "count");
    cwCard.elle = true;
    cwGo();
    return;
  }
  if (p.phase !== "error" && !bekleyen && !(sonda && cwEndKey === p.key && cwFileKey() === p.key)) {
    if (cwEndKey === p.key) cwEndKey = ""; // bitişten geri sarıldı: yeniden bitince cwOnEnd yine çalışsın
    if (cwCard && cwCard.next === p.next && ["offer", "prep", "prepErr", "ready"].includes(cwCard.mode)) cwCloseCard();
    return;
  }
  const mode = p.phase === "ready" ? "ready" : p.phase === "error" ? "prepErr" : "prep";
  const why = p.phase === "error" ? (p.error || "Sıradaki bölüm hazırlanamadı.")
    : p.phase === "ready" ? "Bölüm bitince açılmaya hazır." : (p.why || "") + (bekleyen ? " · hazır olunca geçilecek" : "");
  if (cwCard && cwCard.next === p.next && ["offer", "prep", "prepErr", "ready"].includes(cwCard.mode)) {
    cwCard.mode = mode;
    cwCard.why = why;
    cwCardDraw();
  } else if (!cwCard) {
    cwShowCard(p.next, mode, why);
  }
}

function cwPrepFail(p, err) {
  if (cwPrep !== p) return;
  const msg = typeof err === "string" ? err : (err && err.message) || "Sıradaki bölüm hazırlanamadı.";
  p.phase = "error";
  p.error = msg;
  p.why = msg;
  cwPrepCmd("torrent_prefetch_cancel", { delete: true }).catch(() => {});
  if (cwEndKey === p.key && cwFileKey() === p.key) {
    // Bölüm bitti: hata kartında kilitlenme, eski bitiş yoluna dön.
    cwPrep = null;
    cwPrepSkip.add(p.key);
    cwEndKey = "";
    toast("Sıradaki bölüm hazırlanamadı");
    void cwOnEnd();
    return;
  }
  cwPrepPaint(p);
}

function cwPrepDrop() {
  const p = cwPrep;
  if (!p) return;
  cwPrep = null;
  if (p.phase !== "ready" && p.phase !== "error") {
    cwPrepCmd("torrent_prefetch_cancel", { delete: true }).catch(() => {});
  }
  if (cwCard && cwCard.next === p.next && ["prep", "prepErr", "ready"].includes(cwCard.mode)) cwCloseCard();
}

function cwPrepCancel() {
  const c = cwCard;
  if (!c) return;
  if (c.mode === "offer") {
    const key = c.next && (c.next.key || cwFileKey());
    if (key) cwPrepSkip.add(key);
    cwCloseCard();
    return;
  }
  if (c.mode !== "prep") return;
  const p = cwPrep;
  if (p && p.next === c.next) {
    cwPrepSkip.add(p.key);
    cwPrep = null;
    cwPrepCmd("torrent_prefetch_cancel", { delete: true }).catch(() => {});
    const ended = cwEndKey === p.key && cwFileKey() === p.key;
    cwCloseCard();
    if (ended) { cwEndKey = ""; void cwOnEnd(); }
    return;
  }
  cwCloseCard();
}

function cwPrepAccept() {
  const c = cwCard;
  if (!c || c.mode !== "offer") return;
  cwPrepBegin(c.next, c.from);
}

function cwPrepRetry() {
  const c = cwCard;
  if (!c || c.mode !== "prepErr") return;
  cwPrepBegin(c.next, c.from);
}

function cwPrepBegin(next, from) {
  if (!next || !myFile || !next.key || next.key !== cwFileKey()) return;
  cwPrepSkip.delete(next.key);
  const p = cwPrep = {
    key: next.key, next, from: from || myFile.name, cur: cwEpOf(from || myFile.name),
    phase: "find", why: "Sıradaki bölümün torrent kaynağı aranıyor…", pct: 0,
    opt: null, st: null, error: "", file: null,
  };
  cwPrepPaint(p);
  if (!cwCard) toast("Sıradaki bölüm arkada iniyor");
  void cwPrepRun(p);
}

async function cwPrepRun(p) {
  try {
    if (typeof ftNextOptions !== "function") throw new Error("Torrent kaynakları bulunamadı.");
    const d = await ftNextOptions(p.next.tm, p.next.season, p.next.episode);
    if (cwPrep !== p) return;
    if (!d || d.error) throw new Error((d && d.error) || "Torrent kaynağı bulunamadı.");
    const opt = cwPrepPick(d.items, p.from);
    if (!opt) throw new Error("Bu bölüm için torrent kaynağı bulunamadı.");
    p.opt = opt;
    p.phase = "download";
    p.why = "Torrent kaynağına bağlanılıyor…";
    cwPrepPaint(p);
    await cwPrepCmd("torrent_prefetch_start", {
      link: opt.magnet, wantName: opt.file || "", wantSize: 0, data: null,
    });
    if (cwPrep !== p) return;
    await cwPrepPoll(p);
  } catch (err) {
    if (cwPrep === p) cwPrepFail(p, err);
  }
}

async function cwPrepPoll(p) {
  let idle = 0;
  await new Promise((r) => setTimeout(r, 250));
  while (cwPrep === p) {
    let st;
    try { st = await cwPrepCmd("torrent_prefetch_status"); }
    catch { cwPrepFail(p, new Error("Sıradaki bölüm hazırlanamadı.")); return; }
    if (cwPrep !== p) return;
    p.st = st || {};
    const phase = p.st.phase;
    if (phase === "meta" || phase === "idle") {
      if (phase === "idle") {
        idle++;
        if (idle > 8) { cwPrepFail(p, new Error("Sıradaki bölüm hazırlanamadı.")); return; }
      } else idle = 0;
      p.why = phase === "meta" ? "Torrent bilgisi alınıyor…" : "Torrent kaynağına bağlanılıyor…";
      cwPrepPaint(p);
    } else if (phase === "choose") {
      idle = 0;
      const files = Array.isArray(p.st.files) ? p.st.files : [];
      const f = files.find((x) => cwPrepFileOk(x, p));
      if (!f) { cwPrepFail(p, new Error("Bu kaynakta sıradaki bölüm yok.")); return; }
      if (p.choosing !== f.index) {
        p.choosing = f.index;
        p.why = "Sıradaki bölüm seçiliyor…";
        cwPrepPaint(p);
        try { await cwPrepCmd("torrent_prefetch_choose", { index: f.index }); }
        catch { cwPrepFail(p, new Error("Sıradaki bölüm seçilemedi.")); return; }
      }
    } else if (phase === "downloading") {
      idle = 0;
      if (p.st.file && !cwPrepFileOk(p.st.file, p)) {
        cwPrepFail(p, new Error("Kaynak sıradaki bölümü içermiyor.")); return;
      }
      const total = Number(p.st.total_bytes) || (p.st.file && Number(p.st.file.size)) || 0;
      const pct = total > 0 ? Math.min(100, Math.floor(((Number(p.st.done_bytes) || 0) / total) * 100)) : 0;
      p.pct = pct;
      p.why = `Sıradaki bölüm iniyor · %${pct}` + (p.st.speed > 0 ? ` · ${fmtSize(p.st.speed)}/sn` : "");
      if (p.st.peers > 0) p.why += ` · ${p.st.peers} kaynak`;
      cwPrepPaint(p);
    } else if (phase === "done") {
      if (!p.st.file || !cwPrepFileOk(p.st.file, p)) {
        cwPrepFail(p, new Error("Kaynak sıradaki bölümü içermiyor.")); return;
      }
      p.phase = "copy";
      p.why = "Sıradaki bölüm kaydediliyor…";
      cwPrepPaint(p);
      await cwPrepSave(p);
      return;
    } else if (phase === "error") {
      cwPrepFail(p, new Error(cwPrepErrText(p.st.error)));
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function cwPrepSave(p) {
  const info = p.st.file;
  let sink = null;
  try {
    sink = typeof opfsSink === "function" ? await opfsSink({ name: info.name, size: info.size }) : null;
    if (!sink) throw new Error("Bu cihazda dosya saklanamıyor.");
    const had = await sink.reopen();
    if (had > info.size) throw new Error("Depodaki kopya bozuk.");
    let copied = had;
    const CHUNK = 2 * 1024 * 1024;
    while (copied < info.size) {
      if (cwPrep !== p) { await sink.abort().catch(() => {}); return; }
      const part = unb64(await cwPrepCmd("torrent_prefetch_read", { offset: copied, len: CHUNK }));
      if (cwPrep !== p) { await sink.abort().catch(() => {}); return; }
      if (!part.length) throw new Error("Sıradaki bölüm okunamadı.");
      sink.write(part);
      await sink.flush();
      if (sink.failed) throw sink.failed;
      copied += part.length;
      p.pct = Math.min(100, Math.floor((copied / info.size) * 100));
      p.why = `Sıradaki bölüm kaydediliyor · %${p.pct}`;
      cwPrepPaint(p);
    }
    const file = await sink.finish(info);
    if (file.size !== info.size) throw new Error("Sıradaki bölüm eksik kaydedildi.");
    if (cwPrep !== p) return;
    p.file = file;
    p.phase = "ready";
    p.why = "";
    cwPrepCmd("torrent_prefetch_cancel", { delete: true }).catch(() => {});
    cwPrepPaint(p);
    if (cwEndKey === p.key && cwFileKey() === p.key && cwCard && cwCard.next === p.next) {
      cwShowCard(p.next, "count");
    }
  } catch (err) {
    if (cwPrep !== p) return;
    if (sink) sink.abort().catch(() => {});
    cwPrepFail(p, err);
  }
}

async function cwMaybeOfferPrep(next, key) {
  if (!next || next.none || next.air || !next.season || !next.episode) return;
  if (key !== cwFileKey() || !fileLoaded || !myFile || !nowTm || nowTm.type !== "tv" || !nowEp) return;
  if (cwPrepOffered.has(key) || cwPrepSkip.has(key)) return;
  if (cwPrep && cwPrep.key === key) return;
  if (cwLocalNext(next) || cwCard) return;
  const dur = video.duration;
  if (!(dur > CW_MIN_DUR) || !isFinite(dur)) return;
  if (video.ended || dur - video.currentTime <= 1.5 || video.currentTime < dur * CW_PREP_AT - 1) return;
  cwPrepOffered.add(key);
  if (!(await cwPrepSupported())) return;
  if (key !== cwFileKey() || cwCard || (cwPrep && cwPrep.key === key)) return;
  if (video.ended || (isFinite(dur) && dur - video.currentTime <= 1.5)) return;
  cwShowCard(next, "offer", "Sıradaki bölüm hazırlansın mı? İzlerken indirmeye başlayayım mı?");
}

// Bölümün yarısında sıradaki bölüm öğrenilip hazırlık sorulur (bölüm "bitti" sayılmaz).
let cwPrepBakKey = "";
setInterval(() => {
  const key = cwFileKey(), dur = video.duration;
  if (!key || key === cwPrepBakKey || cwCard || video.paused || !unlocked) return;
  if (!fileLoaded || !nowTm || nowTm.type !== "tv" || !nowEp || !(dur > CW_MIN_DUR) || !isFinite(dur)) return;
  if (video.currentTime < dur * CW_PREP_AT || !cwWatched()) return;
  cwPrepBakKey = key;
  void cwNextBul(key).then((n) => cwMaybeOfferPrep(n, key));
}, 2000);

let cwCard = null;           // { el, next, mode, timer, from }
function cwCloseCard() {
  const c = cwCard;
  if (!c) return;
  cwCard = null;
  clearInterval(c.timer);
  c.el.remove();
}
// endask.js sorar: sıradaki bölüme geçiliyorsa "silinsin mi" sorusu araya girmesin.
function cwAdvancing() {
  if (cwCard) return cwCard.mode !== "manual";
  const n = cwNext;
  return !!n && !n.none && !n.air && n.key === cwFileKey() && !!nowTm && nowTm.type === "tv"
    && (!!cwLocalNext(n) || cwTorrentCan() || !!(cwPrep && cwPrep.key === cwFileKey() && cwPrep.phase !== "error"));
}

function cwCardDraw() {
  const c = cwCard;
  if (!c) return;
  const el = c.el;
  el.textContent = "";
  el.dataset.mode = c.mode;
  const head = catEl("div", "cwCardText");
  const top = c.mode === "load" && c.bekle ? "Karşı taraf bekleniyor…" : c.mode === "load" ? "Sıradaki bölüm hazırlanıyor…" : c.mode === "manual" ? (c.elle ? "Sıradaki bölüm bu cihazda yok" : "Bölüm bitti · sıradaki")
    : c.mode === "wait" ? `Bölüm bitti · yeni bölüm ${cwAirText(c.next)}`
      : c.mode === "offer" ? "Sıradaki bölüm"
        : c.mode === "prep" ? "Sıradaki bölüm hazırlanıyor…"
          : c.mode === "ready" ? "Sıradaki bölüm hazır"
            : c.mode === "prepErr" ? "Sıradaki bölüm hazırlanamadı"
              : `Sıradaki bölüm · ${c.left} sn`;
  head.appendChild(catEl("small", "", top));
  head.appendChild(catEl("strong", "", cwEpLabel(c.next) + (c.next.name ? ` · ${c.next.name}` : "")));
  if (c.why && ["manual", "offer", "prep", "prepErr", "ready"].includes(c.mode)) {
    head.appendChild(catEl("small", "cwWhy", c.why));
  }
  el.appendChild(head);
  const acts = catEl("div", "cwCardActs");
  const btn = (cls, text, fn) => {
    const b = catEl("button", cls, text);
    b.type = "button";
    b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
    acts.appendChild(b);
  };
  if (c.mode === "count") { btn("primary small", "Şimdi oynat", cwGo); btn("ghost small", "Vazgeç", cwSayimVazgec); }
  else if (c.mode === "offer") {
    btn("primary small", "Hazırla", cwPrepAccept);
    btn("ghost small", "Gerek yok", cwPrepCancel);
  } else if (c.mode === "prep") btn("ghost small", "Vazgeç", cwPrepCancel);
  else if (c.mode === "ready") btn("ghost small", "Gizle", () => { c.el.hidden = true; });
  else if (c.mode === "prepErr") {
    btn("primary small", "Tekrar dene", cwPrepRetry);
    btn("ghost small", "Kapat", cwCloseCard);
  }
  else if (c.mode === "manual") {
    if (c.elle) btn("primary small", "Dosya seç", () => { cwCloseCard(); $("fileInput2").click(); });
    if (c.next.tm) btn(c.elle ? "ghost small" : "primary small", "Bölümü aç", () => { const tm = c.next.tm; cwCloseCard(); openFilm(tm); });
    btn("ghost small", "Kapat", cwCloseCard);
  } else if (c.mode === "load" && c.bekle) btn("ghost small", "Beklemeden başlat", () => { cwCloseCard(); if (unlocked) void video.play().catch(() => {}); });
  else if (c.mode === "wait") btn("ghost small", "Kapat", cwCloseCard);
  else btn("ghost small", "Gizle", () => { c.el.hidden = true; });
  el.appendChild(acts);
}

function cwShowCard(next, mode, why) {
  cwCloseCard();
  const el = catEl("div", "cwCard");
  el.setAttribute("role", "status");
  cwCard = { el, next, mode, why: why || "", left: CW_COUNT_S, timer: 0, from: myFile ? myFile.name : "" };
  $("videoWrap").appendChild(el);
  cwCardDraw();
  if (mode !== "count") return;
  const c = cwCard;
  c.timer = setInterval(() => {
    if (cwCard !== c) return;
    // Karşı taraf sıradaki bölüme geçtiyse beklemeden ona katıl.
    const cur = cwEpOf(c.from);
    const other = members.some((m) => m.id !== myId && m.file && cwIsEp(m.file.name, next, cur));
    if (--c.left <= 0 || other) { cwGo(); return; }
    cwCardDraw();
  }, 1000);
}

// Bölüm bitti mi? Karşı taraf bir an önce bitirirse oda durur ve bizde "ended"
// gelmez; bu yüzden sona çok yakın durmak da bitmiş sayılır.
let cwEndKey = "", cwEndTry = 0, cwEndTryKey = "";
async function cwOnEnd() {
  const dur = video.duration;
  if (!fileLoaded || !myFile || !nowTm || nowTm.type !== "tv" || !nowEp) return;
  if (!(dur > CW_MIN_DUR) || !isFinite(dur)) return;
  if (!video.ended && dur - video.currentTime > 1.5) return;
  const key = cwFileKey();
  // Geçiş jenerikte başladıysa sürsün, geri sayım baştan başlamasın.
  if (cwCard && cwCard.erken) { cwCard.erken = false; cwEndKey = key; return; }
  if (key === cwEndKey || !cwWatched()) return;
  cwEndKey = key;
  if (cwEndTryKey !== key) { cwEndTryKey = key; cwEndTry = 0; }
  if (!cwNext || cwNext.key !== key) {
    const b = cwBody();
    if (!b) return;
    cwDoneKey = "";
    await cwFinish({ ...b, pos: dur }, key);
  }
  const next = cwNext;
  if ((!next || next.key !== key) && cwFileKey() === key && cwEndTry++ < 3) {
    // Sunucuya ulaşılamadı: video bittiği için yeni timeupdate gelmez, kısa süre sonra yeniden dene.
    cwEndKey = "";
    setTimeout(cwEndSync, 4000 * cwEndTry);
    return;
  }
  if (!next || next.key !== key || next.none || cwFileKey() !== key) return;
  if (next.air) { cwShowCard(next, "wait"); return; }
  const prep = cwPrep && cwPrep.key === key
    && cwPrep.next.season === next.season && cwPrep.next.episode === next.episode ? cwPrep : null;
  if (prep && prep.phase !== "error") {
    if (prep.phase === "ready") { cwShowCard(next, "count"); return; }
    // Hazırlık sürüyor: herkesi bekletmeden ilerlemeyi başlatma; kart ilerlemeyi göstersin.
    cwShowCard(next, "prep", prep.why);
    return;
  }
  if (cwLocalNext(next) || cwTorrentCan()) cwShowCard(next, "count");
  else cwShowCard(next, "manual");
}
// Sıradaki bölüm elde varsa geri sayım hemen başlar (endask.js kartı bekler);
// sıradaki bölüm bilgisi henüz gelmediyse gelince gösterilir.
function cwEndSync() {
  const dur = video.duration;
  if (!(dur > 0) || !isFinite(dur) || (!video.ended && dur - video.currentTime > 1.5)) return;
  void cwOnEnd();
}
video.addEventListener("ended", cwEndSync);
video.addEventListener("pause", cwEndSync);

// ---------- Jenerik başlayınca sıradaki bölüme geç ----------
// Sıradaki bölüm eldeyse dosyanın bitmesi beklenmez: jenerik başlayınca (jenerik.js)
// aynı geri sayım çıkar. Hazırlık jenerik sırasında biterse o an başlar. Karşı taraf
// sıradaki bölüme geçtiyse jenerik burada bulunmasa da ona katılınır. "Vazgeç"
// denince jenerik izlenir; dosya bitince geri sayım yine çıkar.
const cwErkenNo = new Set(); // jenerikte vazgeçilen dosyalar
function cwErkenVar(n) {
  return !!cwLocalNext(n) || cwTorrentCan()
    || !!(cwPrep && cwPrep.key === n.key && cwPrep.phase === "ready");
}
const cwKarsiGecti = (n) => {
  const cur = cwEpOf(myFile.name);
  return members.some((m) => m.id !== myId && m.file && !sameFile(m.file, myFile) && cwIsEp(m.file.name, n, cur));
};
// Şu an jenerik mi akıyor? Bulunamadıysa (resim üstüne yazılan jenerikler) konuşma da
// bitmişken son yarım dakika öyle sayılır.
function cwJenerikte() {
  const dur = video.duration, t = video.currentTime;
  if (!(dur > CW_MIN_DUR) || !isFinite(dur) || dur - t <= 1.5 || video.paused || video.seeking) return false;
  const bas = jenBasi();
  if (bas !== null) return t >= bas - 0.5;
  return dur - t <= CW_SON_SN
    && !jenAltyazi(typeof subCues !== "undefined" ? subCues : null, typeof subOffset === "number" ? subOffset : 0, dur, t).yakin;
}
function cwJenerik() {
  let c = cwCard;
  const dur = video.duration;
  // İlerleme kartı jenerikte açıksa ve bölüm hazır olduysa geri sayıma yer açar.
  if (c && ["prep", "ready"].includes(c.mode) && cwPrep && cwPrep.phase === "ready" && !video.ended) { cwCloseCard(); c = null; }
  // Yanıtlanmamış "hazırlansın mı" sorusu geçişi engellemesin (bölüm zaten eldeyse).
  if (c && c.mode === "offer" && cwErkenVar(c.next) && cwJenerikte()) { cwCloseCard(); c = null; }
  if (c && !(c.erken && c.mode === "count")) return;
  const key = cwFileKey();
  if (!fileLoaded || !myFile || !unlocked || !nowTm || nowTm.type !== "tv" || !nowEp || !(dur > CW_MIN_DUR) || !isFinite(dur)) return;
  const t = video.currentTime;
  const jenerikte = cwJenerikte();
  const n = cwNext && cwNext.key === key ? cwNext : null;
  const gecti = !!n && !n.none && !n.air && !(ayri && ayri.kal) && cwKarsiGecti(n);
  if (c) {
    // Geri sarıldı ya da durduruldu: sayım kalkar, jenerik yine akınca baştan başlar.
    if (!jenerikte && !gecti && !video.ended && dur - t > 1.5) cwCloseCard();
    return;
  }
  if (!jenerikte && !gecti) return;
  if (key === cwEndKey || !cwWatched() || (cwErkenNo.has(key) && !gecti)) return;
  if (!n) {
    // Jenerik %92'den önce başladı: bölüm bitmiş sayılır, sıradaki sorulur.
    const b = key !== cwDoneKey && Date.now() - cwFailAt >= 20000 ? cwBody() : null;
    if (b) void cwFinish(b, key);
    return;
  }
  if (n.none || n.air || !cwErkenVar(n)) return;
  cwShowCard(n, "count");
  cwCard.erken = true;
}
setInterval(cwJenerik, 1000);

// ---------- Karşı taraf sıradaki bölüme geçti, burada henüz yok ----------
// Oda artık yeni bölümün başında; o konum buradaki eski bölüme uygulanırsa bölüm başa
// sarar. Bunun yerine eski bölüm durur ve bekleme ekranı çıkar. Bölüm burada açılınca
// (hazırlık bitti, dosya indi ya da seçildi) ekran kalkar, birlikte başlanır.
// "Bu bölümde kal" denirse eski bölüm odadan bağımsız oynar.
let ayri = null;       // { ad (yeni dosya), key (eski dosya), unlocked, kal, el, sig }
let ayriSoz = null;    // { ad, t }: durdurma geldi, karşı tarafın yeni dosyası birazdan bildirilecek
let ayriSon = null;    // { unlocked, eski, t }: bekleme bitti, yeni bölüm "Hazırım" istemeden katılsın
const cwAyri = () => !!ayri;
function cwSonraki(ad) {
  const cur = myFile && cwEpOf(myFile.name);
  if (!cur) return false;
  if (cwIsEp(ad, { season: cur.s, episode: cur.e + 1 }, cur)) return true;
  const n = cwNext && cwNext.key === cwFileKey() && !cwNext.none ? cwNext : null; // sezon sonu
  return !!n && cwIsEp(ad, n, cur);
}
function cwGecis(ad) {
  if (!fileLoaded || !unlocked || !cwSonraki(ad)) return;
  ayriSoz = { ad, t: Date.now() };
  cwAyriBak();
}
function cwAyriBak() {
  // Yeni bölüm açıldı mı?
  if (ayriSon && fileLoaded && myFile && myFile.name !== ayriSon.eski) {
    if (ayriSon.unlocked && Date.now() - ayriSon.t < 60000 && members.some((m) => m.id !== myId && sameFile(m.file, myFile))) {
      unlocked = true;
      $("readyOverlay").hidden = true;
    }
    ayriSon = null;
  }
  // Dosya açılırken (fileLoaded değil) karar verilmez: ekran o ana kadar kalır.
  if (ayri && !fileLoaded && myFile) return;
  const others = members.filter((m) => m.id !== myId && m.file);
  let ad = "";
  if (roomId && fileLoaded && myFile && (ayri || unlocked) && !others.some((m) => sameFile(m.file, myFile) && !cwSonraki(m.file.name))) {
    const o = others.find((m) => cwSonraki(m.file.name));
    ad = o ? o.file.name : ayriSoz && Date.now() - ayriSoz.t < 5000 ? ayriSoz.ad : "";
  }
  // Durdurma, karşı tarafın yeni dosyasından hemen önce gelir: listede hâlâ eskisi görünür.
  if (!ad && fileLoaded && myFile && ayriSoz && Date.now() - ayriSoz.t < 5000 && cwSonraki(ayriSoz.ad)) ad = ayriSoz.ad;
  if (!ad) { if (ayri) cwAyriBitir(); return; }
  const yeni = !ayri;
  if (yeni) {
    if (cwCard && cwCard.mode === "manual") cwCloseCard();
    ayri = { ad, key: cwFileKey(), eski: myFile.name, unlocked, kal: false, el: null, sig: "" };
    if (typeof diag === "function") diag("karşı taraf sıradaki bölüme geçti, bekleniyor");
  }
  ayri.ad = ad;
  if (!ayri.kal && !video.paused) doPause();
  cwAyriCiz();
  if (yeni) checkFiles();
  // Bölüm burada da eldeyse (seçilmiş dosya, aynı torrent) sormadan ona katıl.
  const x = others.some((m) => m.file.name === ad) ? cwEpOf(ad) : null;
  if (!x || ayri.kal || ayri.denendi === ad || cwCard) return;
  const n = { key: cwFileKey(), tm: nowTm, season: x.s, episode: x.e, name: "" };
  if (!cwErkenVar(n)) return;
  ayri.denendi = ad;
  cwShowCard(n, "count");
  cwGo();
}
function cwAyriBitir() {
  const a = ayri;
  ayri = ayriSoz = null;
  if (a.el) a.el.remove();
  if (cwCard && cwCard.mode === "manual") cwCloseCard();
  if (!fileLoaded || !myFile || myFile.name !== a.eski) {
    ayriSon = { unlocked: a.unlocked, eski: a.eski, t: Date.now() };
    if (fileLoaded && myFile) cwAyriBak();
  } else {
    // Karşı taraf eski bölüme döndü (ya da ayrıldı): oda konumu öteki bölümden kalma,
    // burada kalınan yere alınır; yoksa eski bölüm yine başa sarardı.
    localAction(video.paused ? "pause" : "play");
    checkFiles();
  }
}
function cwAyriCiz() {
  const a = ayri;
  if (!a) return;
  if (a.kal) { if (a.el) { a.el.remove(); a.el = null; } return; }
  const o = members.find((m) => m.id !== myId && m.file && cwSonraki(m.file.name));
  const kim = o ? o.name : "Karşı taraf";
  const dl = typeof download !== "undefined" ? download : null;
  const prep = cwPrep && cwPrep.key === a.key && cwPrep.phase !== "error" ? cwPrep : null;
  const elde = o && recentFiles.find((f) => f.name === o.file.name && f.size === o.file.size);
  let alt = "Bölüm bu cihazda açılınca birlikte başlayacaksınız.", git = null;
  if (cwCard && (cwCard.mode === "count" || cwCard.mode === "load")) alt = "Bölüm açılıyor…";
  else if (dl) alt = `Bölüm iniyor${dl.file && dl.file.size ? ` · %${Math.floor((dl.received || 0) / dl.file.size * 100)}` : "…"}`;
  else if (prep) alt = prep.why || "Bölüm hazırlanıyor…";
  else if (elde) git = { ad: "Bölüme geç", fn: () => loadFile(elde) };
  else if (o && o.file.size > 0) {
    alt = "Bölüm bu cihazda yok. İnince kendiliğinden açılır.";
    git = { ad: "Bölümü indir", fn: () => {
      const bulut = typeof storageAvailable !== "undefined" && storageAvailable && shared && shared.name === o.file.name && shared.size === o.file.size;
      if (bulut) startCloudDownload(shared); else startDownload(o);
      cwAyriCiz();
    } };
  }
  const sig = [kim, git && git.ad].join("|");
  if (!a.el || a.sig !== sig) {
    a.sig = sig;
    if (a.el) a.el.remove();
    const el = a.el = catEl("div", "cwBekle");
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Sıradaki bölüm bekleniyor");
    el.appendChild(catEl("div", "cwBekleHalka"));
    el.appendChild(catEl("strong", "", `${kim} sıradaki bölüme geçti`));
    a.alt = catEl("span", "", "");
    el.appendChild(a.alt);
    const acts = catEl("div", "cwCardActs");
    const btn = (cls, t, fn) => {
      const b = catEl("button", cls, t);
      b.type = "button";
      b.addEventListener("click", fn);
      acts.appendChild(b);
    };
    if (git) btn("primary small", git.ad, git.fn);
    btn("ghost small", "Bu bölümde kal", () => { a.kal = true; cwAyriCiz(); checkFiles(); doPlay(); });
    el.appendChild(acts);
    el.addEventListener("click", (e) => e.stopPropagation()); // alttaki oynat/durdur tetiklenmesin
    $("videoWrap").appendChild(el);
  }
  if (a.alt.textContent !== alt) a.alt.textContent = alt;
}
setInterval(cwAyriBak, 1000);

function cwSayimVazgec() {
  if (cwCard && cwCard.erken) cwErkenNo.add(cwFileKey());
  cwCloseCard();
}

// ---------- Oynatıcıdaki "Sonraki bölüm" düğmesi ----------
// Dizi izlenirken görünür. Bölüm eldeyse (seçilmiş dosya, hazır kopya, aynı torrent)
// hemen geçer, oda da birlikte geçer; değilse ne yapılabileceğini kartta söyler.
// Kaynak aramaz. Şimdiki bölüm "bitti" sayılmaz: yeni bölüm açılınca kayıt ona geçer.
const cwNextBtn = $("cNext");
let cwNextBusy = false;
function cwNextBak() {
  const son = cwNext && cwNext.key === cwFileKey() && cwNext.none;
  const var_ = fileLoaded && !!myFile && !son && (!!cwEpOf(myFile.name) || (!!nowTm && nowTm.type === "tv" && !!nowEp));
  if (cwNextBtn.hidden !== var_) return;
  cwNextBtn.hidden = !var_;
  $("videoWrap").classList.toggle("hasNext", var_);
}
setInterval(cwNextBak, 1000);
video.addEventListener("loadedmetadata", () => setTimeout(cwNextBak, 0));
video.addEventListener("emptied", () => setTimeout(cwNextBak, 0));

// Sıradaki bölüm: biliniyorsa o; yoksa sezon listesinden, o da yoksa bir sonraki numara.
async function cwNextBul(key) {
  if (cwNext && cwNext.key === key) return cwNext;
  const dizi = nowTm && nowTm.type === "tv" && nowEp ? nowTm : null;
  const ad = cwEpOf(myFile.name);
  const s = dizi ? nowEp.season : ad.s, e = dizi ? nowEp.episode : ad.e;
  const tahmin = { key, tm: dizi, season: s, episode: e + 1, name: "" };
  if (!dizi || cwLocalNext(tahmin)) return tahmin;
  const al = async (n) => {
    const d = await Promise.race([
      catApi(`/api/tmdb/season?id=${encodeURIComponent(dizi.id)}&s=${n}`),
      new Promise((r) => setTimeout(() => r({ error: "geç" }), 5000)),
    ]);
    return d && !d.error && Array.isArray(d.episodes) ? [...d.episodes].sort((a, b) => a.n - b.n) : null;
  };
  const bu = await al(s);
  if (!bu || !bu.some((x) => x.n === e)) return tahmin;
  let sezon = s, x = bu.find((y) => y.n > e);
  if (!x) {
    const yeni = await al(s + 1);
    x = yeni && yeni[0];
    sezon = s + 1;
    if (!x) return { key, none: true };
  }
  const bugun = new Date().toISOString().slice(0, 10);
  return { key, tm: dizi, season: sezon, episode: x.n, name: x.name || "", ...(x.date && x.date > bugun ? { air: x.date } : {}) };
}
async function cwSonrakiBas() {
  if (cwNextBusy || !fileLoaded || !myFile) return;
  if (cwCard && cwCard.mode === "count") { cwGo(); return; }
  if (cwCard && cwCard.mode === "load") { cwCard.el.hidden = false; return; }
  // Karşı taraf zaten geçti, burada "Bu bölümde kal" denmişti: ona katıl.
  if (ayri) { ayri.kal = false; ayri.denendi = ""; cwAyriBak(); checkFiles(); return; }
  const key = cwFileKey();
  cwNextBusy = true;
  let n;
  try { n = await cwNextBul(key); } finally { cwNextBusy = false; }
  if (key !== cwFileKey() || !fileLoaded || ayri || (cwCard && cwCard.mode === "load")) return;
  if (n.none) { toast("Bu dizinin sıradaki bölümü yok"); return; }
  if (n.air) { toast(`Yeni bölüm ${cwAirText({ ...n, id: n.tm && n.tm.id })}`); return; }
  if (cwErkenVar(n)) { cwShowCard(n, "count"); cwCard.elle = true; cwGo(); return; }
  const prep = cwPrep && cwPrep.key === key && cwPrep.phase !== "error" ? cwPrep : null;
  if (prep) { prep.elle = true; cwPrepPaint(prep); return; }
  const cur = cwEpOf(myFile.name);
  const o = members.find((m) => m.id !== myId && m.file && m.file.next && cwIsEp(m.file.next.name, n, cur));
  cwShowCard(n, "manual", o ? `Bölüm ${o.name} tarafında var. O geçince sen de indirip geçebilirsin.` : "");
  cwCard.elle = true;
  cwCardDraw();
}
cwNextBtn.addEventListener("click", () => { void cwSonrakiBas(); });

// Geri sayım bitti ya da "Şimdi oynat": sıradaki bölümü aç.
function cwGo() {
  const c = cwCard;
  if (!c || c.mode !== "count") return;
  clearInterval(c.timer);
  const next = c.next;
  const cur = cwEpOf(c.from);
  const wasUnlocked = unlocked;
  c.mode = "load";
  c.started = Date.now();
  cwCardDraw();
  const at = video.currentTime;
  const fail = (why) => {
    if (cwCard !== c) return;
    cwShowCard(next, "manual", why);
    if (c.elle) { cwCard.elle = true; cwCardDraw(); }
  };
  const prep = cwPrep && cwPrep.key === next.key && cwPrep.phase === "ready" ? cwPrep : null;
  const f = cwLocalNext(next) || (prep ? prep.file : null);
  let job = null, akisti = false;
  if (f) {
    if (prep) cwPrep = null; // hazır kopya artık açılıyor; eski hazırlık kaydı kalmasın
    // Önceki bölüm hâlâ ana torrent motorunda iniyor/oynatılıyorsa bırak;
    // yoksa bitince eski bölümü açıp yeni bölümün önüne geçebilir.
    if ((typeof tJob !== "undefined" && tJob) || (typeof tStream !== "undefined" && tStream)) { stopJob(true); akisti = true; }
    loadFile(f);
  }
  else if (cwTorrentCan()) {
    // Tahmini ad: şimdiki dosya adında bölüm numarası değiştirilir. Tutmazsa
    // indirici dosya listesini verir, oradan bölüm numarasına göre seçilir.
    startTorrent({
      name: cwBumpName(c.from, next),
      pick: (x) => cwIsEp(x.name, next, cur),
      onNone: () => {
        fail("Bu torrentte sıradaki bölüm yok.");
        // Bölümün ortasında basıldıysa izlenen bölüm geri açılsın, kaldığı yerden sürsün.
        cwTorrentYok.add(roomTorrent.url + "|" + c.from);
        cwErkenNo.add(next.key);
        if (!c.elle && !c.erken) return;
        if (nowTm && nowEp) {
          cwResumeKey = "";
          cwPending = { key: tmKey(nowTm), season: nowEp.season, episode: nowEp.episode, pos: at + 5, until: Date.now() + 10 * 60 * 1000 };
        }
        startTorrent({ name: c.from, pick: (x) => x.name === c.from });
      },
    });
    job = tJob;
  } else { fail(""); return; }

  // Yeni bölüm açılınca: herkes aynı bölüme geçtiyse baştan oynat.
  c.timer = setInterval(() => {
    if (cwCard !== c) return;
    if (job && (tJob !== job || job.phase === "error")) {
      if (tJob === job) fail("Sıradaki bölüm indirilemedi.");
      else if (cwCard === c && c.mode === "load") cwCloseCard();
      return;
    }
    const here = fileLoaded && myFile && myFile.name !== c.from && cwIsEp(myFile.name, next, cur);
    if (!here) {
      if (c.arrived && fileLoaded) { cwCloseCard(); return; } // beklerken başka dosya açıldı
      if (!job && Date.now() - c.started > 40000) fail("");
      return;
    }
    if (!c.arrived) {
      c.arrived = Date.now();
      if (wasUnlocked) { unlocked = true; $("readyOverlay").hidden = true; }
      // Odanın konumu hâlâ eski bölümün sonunda: yeni bölümün başına al.
      const watched = members.some((m) => m.id !== myId && sameFile(m.file, myFile));
      if (!watched && (!state || state.playing || state.position > 5) && !(f && !akisti && state && !state.playing && state.position < video.duration - 5)) {
        send({ type: "pause", position: 0, gecis: myFile.name });
      }
      return;
    }
    const others = members.filter((m) => m.id !== myId);
    const ready = others.every((m) => m.file && sameFile(m.file, myFile));
    // Karşı tarafta bölüm henüz yok: beklendiği görünsün, istenirse beklenmesin.
    if (!ready && !c.bekle && Date.now() - c.arrived > 1500) { c.bekle = true; cwCardDraw(); }
    if (c.bekle && state && state.playing) { cwCloseCard(); return; }
    if (ready && Date.now() - c.arrived > 1200) {
      cwCloseCard();
      if (unlocked && state && !state.playing && video.paused) {
        expectPaused = true; // dosya oynarken değiştiyse eski beklenti kalmış olabilir
        const p = video.play(); // "play" olayı odaya bildirir
        if (p && p.catch) p.catch(() => { unlocked = false; $("readyOverlay").hidden = false; });
      }
      return;
    }
    // Karşı taraf gelmediyse sonsuza dek bekleme; kullanıcı kendisi başlatır.
    if (Date.now() - c.arrived > 1800000) cwCloseCard();
  }, 500);
}

// "Dizi.S01E05.1080p.mkv" -> "Dizi.S01E06.1080p.mkv"
function cwBumpName(name, next) {
  const p2 = (n) => String(n).padStart(2, "0");
  const out = String(name)
    .replace(/(^|[^a-z0-9])(s)(\d{1,2})([ ._-]?)(e)(\d{1,3})(?!\d)/i, (_, a, s, sn, sep, e) => `${a}${s}${p2(next.season)}${sep}${e}${p2(next.episode)}`);
  return out !== name ? out : `sw-next-S${p2(next.season)}E${p2(next.episode)}`;
}

// Başka bir dosyaya geçildiyse eski bölümün kartı kalmasın.
video.addEventListener("loadedmetadata", () => {
  const c = cwCard;
  if (c && c.mode !== "load" && myFile && myFile.name !== c.from) cwCloseCard();
});

cwLoad();
