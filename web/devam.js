// İzlemeye devam et: kaldığın yer hesabında saklanır (her cihazda aynı).
//
// - Odada izlenen dosya katalogdaki bir film ya da dizi bölümüyle eşleşmişse
//   konum ara ara sunucuya yazılır (/api/continue). Film bitince kayıt silinir;
//   dizi bölümü bitince kayıt sıradaki bölüme geçer.
// - Ana sayfada "İzlemeye devam et" sırası ve film kartında "Kaldığın yer".
// - Aynı bölüm yeniden açılınca "Kaldığın yerden devam et" önerisi.
// - Bölüm bitince sıradaki bölüme geçiş: sıradaki bölüm bu cihazda seçilmiş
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

let cwItems = [];
let cwLoaded = false;
let cwLoading = null;
let cwRetry = 0;
let cwSentAt = 0;
let cwDoneKey = "";          // bittiği bildirilen dosya
let cwNext = null;           // { key, tm, season, episode, name } | { key, none: true }
const cwQueue = [];          // birlikte seçilen diğer video dosyaları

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
    cwNext = d.next ? { key, tm, ...d.next } : { key, none: true };
  });
  cwFinishing = { key, p };
  return p;
}

video.addEventListener("timeupdate", () => { void cwReport(false); });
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
  const tile = filmTile(x, isEp ? cwEpLabel(x) : cwLeft(x));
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
    go.title = x.src.k === "torrent" ? "Aynı torrentten kaldığın yerden" : x.src.k === "link" ? "Aynı linkten kaldığın yerden" : "Aynı dosyadan kaldığın yerden";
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
async function cwResumeFrom(x) {
  const s = x.src;
  if (!s) return;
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
    if (!file) { toast(`“${s.name}” bu cihazda bulunamadı; dosyayı odada kendin seç`); return; }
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
function cwTorrentCan() {
  return typeof roomTorrent !== "undefined" && !!roomTorrent && typeof tNative !== "undefined" && tNative === true
    && !!myFile && !!roomTorrent.file && roomTorrent.file.name === myFile.name
    && (!tJob || tJob.url === roomTorrent.url);
}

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
  return !!n && !n.none && !n.air && n.key === cwFileKey() && !!nowTm && nowTm.type === "tv" && (!!cwLocalNext(n) || cwTorrentCan());
}

function cwCardDraw() {
  const c = cwCard;
  if (!c) return;
  const el = c.el;
  el.textContent = "";
  el.dataset.mode = c.mode;
  const head = catEl("div", "cwCardText");
  const top = c.mode === "load" ? "Sıradaki bölüm hazırlanıyor…" : c.mode === "manual" ? "Bölüm bitti · sıradaki"
    : c.mode === "wait" ? `Bölüm bitti · yeni bölüm ${cwAirText(c.next)}` : `Sıradaki bölüm · ${c.left} sn`;
  head.appendChild(catEl("small", "", top));
  head.appendChild(catEl("strong", "", cwEpLabel(c.next) + (c.next.name ? ` · ${c.next.name}` : "")));
  if (c.mode === "manual" && c.why) head.appendChild(catEl("small", "cwWhy", c.why));
  el.appendChild(head);
  const acts = catEl("div", "cwCardActs");
  const btn = (cls, text, fn) => {
    const b = catEl("button", cls, text);
    b.type = "button";
    b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
    acts.appendChild(b);
  };
  if (c.mode === "count") { btn("primary small", "Şimdi oynat", cwGo); btn("ghost small", "Vazgeç", cwCloseCard); }
  else if (c.mode === "manual") {
    btn("primary small", "Bölümü aç", () => { const tm = c.next.tm; cwCloseCard(); openFilm(tm); });
    btn("ghost small", "Kapat", cwCloseCard);
  } else if (c.mode === "wait") btn("ghost small", "Kapat", cwCloseCard);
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
  if (cwLocalNext(next) || cwTorrentCan()) cwShowCard(next, "count");
  else cwShowCard(next, "manual");
}
// Sıradaki bölüm elde varsa geri sayım hemen başlar (endask.js bu sırada sormaz);
// sıradaki bölüm bilgisi henüz gelmediyse gelince gösterilir.
function cwEndSync() {
  const dur = video.duration;
  if (!(dur > 0) || !isFinite(dur) || (!video.ended && dur - video.currentTime > 1.5)) return;
  void cwOnEnd();
}
video.addEventListener("ended", cwEndSync);
video.addEventListener("pause", cwEndSync);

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
  const fail = (why) => { if (cwCard === c) cwShowCard(next, "manual", why); };
  const f = cwLocalNext(next);
  let job = null;
  if (f) loadFile(f);
  else if (cwTorrentCan()) {
    // Tahmini ad: şimdiki dosya adında bölüm numarası değiştirilir. Tutmazsa
    // indirici dosya listesini verir, oradan bölüm numarasına göre seçilir.
    startTorrent({
      name: cwBumpName(c.from, next),
      pick: (x) => cwIsEp(x.name, next, cur),
      onNone: () => fail("Bu torrentte sıradaki bölüm yok."),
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
      if (!job && Date.now() - c.started > 40000) fail("");
      return;
    }
    if (!c.arrived) {
      c.arrived = Date.now();
      if (wasUnlocked) { unlocked = true; $("readyOverlay").hidden = true; }
      // Odanın konumu hâlâ eski bölümün sonunda: yeni bölümün başına al.
      const watched = members.some((m) => m.id !== myId && sameFile(m.file, myFile));
      if (!watched && (!state || state.playing || state.position > 5) && !(f && state && !state.playing && state.position < video.duration - 5)) {
        send({ type: "pause", position: 0 });
      }
      return;
    }
    const others = members.filter((m) => m.id !== myId);
    const ready = others.every((m) => m.file && sameFile(m.file, myFile));
    if (ready && Date.now() - c.arrived > 1200) {
      cwCloseCard();
      if (unlocked && state && !state.playing && video.paused) {
        const p = video.play(); // "play" olayı odaya bildirir
        if (p && p.catch) p.catch(() => { unlocked = false; $("readyOverlay").hidden = false; });
      }
      return;
    }
    // Karşı taraf gelmediyse sonsuza dek bekleme; kullanıcı kendisi başlatır.
    if (Date.now() - c.arrived > 180000) cwCloseCard();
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
