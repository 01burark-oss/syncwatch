// Dizilerin yeni bölüm tarihleri (TVmaze) ve dizi takibi.
//
// - Film kartında (dizi ise) sıradaki bölümün yayın zamanı, son bölüm ne zaman
//   çıktı, "Takip et" düğmesi ve TVmaze atfı (#filmAir).
// - "İzlemeye devam et"teki diziler için bölüm tarihleri; devam.js `airFor` ile
//   okuyup "Yeni bölüm Cuma 04:00" / "Yeni bölüm çıktı" yazar.
// - Bildirimden gelen /?dizi=<TMDB kimliği> adresi o dizinin kartını açar.
// Sunucu: /api/tv/air, /api/follow (worker/tvmaze.ts). Bölüm izlenince dizi
// kendiliğinden takibe girer; yeni bölüm çıkınca sunucu bildirim gönderir.
//
// catalog.js: catApi, catGet, catEl, filmOpen, openFilm, tmKey. devam.js: cwItems, cwRenderHome, cwRenderFilm.
"use strict";

const AIR_TTL = 30 * 60 * 1000;
const AIR_FAIL_TTL = 2 * 60 * 1000;   // sunucu TVmaze'e ulaşamadıysa bu kadar sonra yeniden sorulur
const airMap = new Map();      // TMDB kimliği -> { info, t, ttl }
const airFly = new Map();      // sorulmakta olan kimlik -> Promise
let airAsking = null;
let airAgain = null;           // sorulurken gelen yeni liste (bitince sorulur)
let folSet = null;             // takip edilen dizilerin kimlikleri (Set) ya da henüz bilinmiyor
let folLoading = null;

function airFor(id) {
  const r = airMap.get(Number(id));
  return r ? r.info : null;
}
// devam.js sırayı bölüm bilgisi gelince yeniden çizsin diye.
function airSig() {
  let s = "";
  for (const x of cwItems) if (x.type === "tv") { const a = airFor(x.id); s += a ? `${x.id}:${a.next ? a.next.at : 0}:${a.prev ? a.prev.at : 0};` : ""; }
  return s;
}

// Sunucu bir istekte dış istek sınırı yüzünden bazı dizileri sormayabilir (`more`):
// onlar kısa bir aradan sonra ayrıca sorulur. Ulaşılamayanlar (`fail`) kısa süre saklanır.
async function airAsk(ids) {
  let rest = ids, got = false;
  for (let round = 0; rest.length && round < 4; round++) {
    if (round) await new Promise((r) => setTimeout(r, 1500 * round));
    const d = await catApi("/api/tv/air?ids=" + rest.join(","));
    if (!d.items) break;
    const more = new Set(Array.isArray(d.more) ? d.more.map(Number) : []);
    const fail = new Set(Array.isArray(d.fail) ? d.fail.map(Number) : []);
    for (const id of rest) {
      if (more.has(id)) continue;
      airMap.set(id, { info: d.items[id] || null, t: Date.now(), ttl: fail.has(id) ? AIR_FAIL_TTL : AIR_TTL });
      got = true;
    }
    rest = rest.filter((id) => more.has(id));
  }
  return got;
}
async function airLoad(ids) {
  const now = Date.now();
  const fresh = (id) => { const r = airMap.get(id); return r && now - r.t < r.ttl; };
  const uniq = [...new Set(ids.map(Number))].filter((id) => id > 0 && !fresh(id));
  // Aynı dizi aynı anda iki kez sorulmasın (film kartı ve devam sırası).
  const wait = uniq.filter((id) => airFly.has(id)).map((id) => airFly.get(id));
  const want = uniq.filter((id) => !airFly.has(id));
  const jobs = [];
  for (let i = 0; i < want.length; i += 24) {
    const part = want.slice(i, i + 24);
    const p = airAsk(part).catch(() => false).finally(() => { for (const id of part) if (airFly.get(id) === p) airFly.delete(id); });
    for (const id of part) airFly.set(id, p);
    jobs.push(p);
  }
  if (!jobs.length && !wait.length) return false;
  const r = await Promise.all([...jobs, ...wait]);
  return r.some(Boolean);
}

// devam.js liste değişince çağırır.
async function airWant(items) {
  const ids = items.filter((x) => x.type === "tv").map((x) => x.id);
  if (!ids.length) return;
  if (airAsking) { airAgain = ids; return; }
  airAsking = airLoad(ids);
  const got = await airAsking.catch(() => false);
  airAsking = null;
  if (got) { cwRenderHome(); cwRenderFilm(); }
  if (airAgain) { const n = airAgain; airAgain = null; void airWant(n.map((id) => ({ type: "tv", id }))); }
}

// ---------- Tarih yazımı ----------
const AIR_MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const AIR_DAYS = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
const airDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
// Gelecek: "bugün 04:00", "yarın", "Cuma 04:00", "24 Aralık". Geçmiş: "bugün", "dün", "3 gün önce".
function airWhen(at, exact) {
  const d = new Date(at);
  const days = Math.round((airDay(at) - airDay(Date.now())) / 86400e3);
  const hm = exact ? " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") : "";
  if (days === 0) return "bugün" + (at > Date.now() ? hm : "");
  if (days === 1) return "yarın" + hm;
  if (days === -1) return "dün";
  if (days < 0 && days > -7) return `${-days} gün önce`;
  if (days > 1 && days < 7) return AIR_DAYS[d.getDay()] + hm;
  const y = d.getFullYear() !== new Date().getFullYear() ? " " + d.getFullYear() : "";
  return `${d.getDate()} ${AIR_MONTHS[d.getMonth()]}${y}`;
}

// ---------- Takip ----------
function folLoad() {
  if (folSet) return Promise.resolve(folSet);
  if (folLoading) return folLoading;
  folLoading = catApi("/api/follow").then((d) => {
    folLoading = null;
    if (d.items) folSet = new Set(d.items.map((x) => x.id));
    return folSet;
  });
  return folLoading;
}
async function folToggle(item, btn) {
  const on = !(folSet && folSet.has(item.id));
  btn.disabled = true;
  const d = await catApi("/api/follow", { item: { ...tmRef(item), title: item.title }, on });
  btn.disabled = false;
  if (d.error) { toast(d.error); return; }
  folSet = new Set(d.items.map((x) => x.id));
  folDraw(btn, on);
  if (filmOpen && filmOpen.id === item.id && filmOpen.type === "tv") { $("filmAir").textContent = ""; airFilmDraw(item); }
  toast(on ? "Yeni bölüm çıkınca haber vereceğim" : "Takip bırakıldı");
}
function folDraw(btn, on) {
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  btn.classList.toggle("on", on);
  btn.lastChild.textContent = on ? "Takiptesin" : "Takip et";
  btn.title = on ? "Yeni bölüm çıkınca bildirim gelir. Bırakmak için dokun." : "Yeni bölüm çıkınca bildirim al";
}

// ---------- Film kartı ----------
async function airFilmOpen(item) {
  const box = $("filmAir");
  if (!box) return;
  box.textContent = "";
  box.hidden = true;
  if (!item || item.type !== "tv") return;
  const key = tmKey(item);
  await Promise.all([airLoad([item.id]).catch(() => false), folLoad().catch(() => null)]);
  if (!filmOpen || tmKey(filmOpen) !== key || $("filmDlg").hidden) return;
  airFilmDraw(item);
  // Devam sırasındaki dizi de güncel bilgiyle çizilsin.
  cwRenderFilm();
}

function airFilmDraw(item) {
  const box = $("filmAir");
  const a = airFor(item.id);
  const now = Date.now();
  const text = catEl("span", "airText");
  const epName = (e) => `${e.s}. sezon ${e.e}. bölüm` + (e.name && !/^(episode|bölüm)\s*\d+$/i.test(e.name) ? ` · ${e.name}` : "");
  const cw = typeof cwOf === "function" ? cwOf(item) : null;
  if (a && a.next && cw && cw.up && cw.season === a.next.s && cw.episode === a.next.e) {
    // Aynı bölüm zaten üstteki "Yeni bölüm" kutusunda yazıyor.
    text.append(catEl("small", "airMuted", "Bölüm çıkınca"), catEl("strong", "", folSet && folSet.has(item.id) ? "Bildirim gelecek" : "Takip edersen bildirim gelir"));
  } else if (a && a.next) {
    text.append(catEl("small", "", "Yeni bölüm " + airWhen(a.next.at, true)), catEl("strong", "", epName(a.next)));
  } else if (a && a.prev && now - a.prev.at < 7 * 86400e3) {
    text.append(catEl("small", "", "Yeni bölüm çıktı · " + airWhen(a.prev.at, true)), catEl("strong", "", epName(a.prev)));
  } else if (a && /ended/i.test(a.status)) {
    text.append(catEl("small", "airMuted", "Dizi bitti"), catEl("strong", "", a.prev ? "Son bölüm: " + epName(a.prev) : ""));
  } else if (a) {
    text.append(catEl("small", "airMuted", "Yeni bölüm tarihi henüz belli değil"));
    if (a.prev) text.append(catEl("strong", "", `Son bölüm ${airWhen(a.prev.at, false)} · ${a.prev.s}. sezon ${a.prev.e}. bölüm`));
  } else {
    text.append(catEl("small", "airMuted", "Bölüm tarihleri bulunamadı"));
  }
  const acts = catEl("span", "airActs");
  // Biten dizi takip edilmez (yeniden başlarsa bölüm izleyince takibe girer).
  if (!(a && /ended/i.test(a.status)) || (folSet && folSet.has(item.id))) {
    const btn = catEl("button", "airFol");
    btn.type = "button";
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg><span></span>';
    folDraw(btn, !!(folSet && folSet.has(item.id)));
    btn.addEventListener("click", () => folToggle(item, btn));
    acts.appendChild(btn);
  }
  if (a && a.maze) {
    const src = catEl("a", "airSrc", "TVmaze");
    src.href = `https://www.tvmaze.com/shows/${a.maze}`;
    src.target = "_blank";
    src.rel = "noopener";
    src.title = "Bölüm tarihleri: TVmaze (CC BY-SA)";
    acts.appendChild(src);
  }
  box.append(text, acts);
  box.hidden = false;
}

// ---------- Bildirimden: /?dizi=<kimlik> ----------
(function airFromUrl() {
  const p = new URLSearchParams(location.search);
  const id = Number(p.get("dizi"));
  if (!Number.isInteger(id) || id <= 0) return;
  p.delete("dizi");
  const q = p.toString();
  history.replaceState(history.state, "", location.pathname + (q ? "?" + q : "") + location.hash);
  swDizi(id);
})();
// Uygulama açıkken bildirime dokunulunca kabuk da bunu çağırır (mobile lib.rs):
// sayfa yeniden yüklenmez, odadaki film sürer.
function swDizi(id) {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); // kart tam ekranın altında kalmasın
  // Giriş yapılınca (alt çubuk görününce) kartı aç.
  let tries = 0;
  const go = async () => {
    if (!$("join").classList.contains("tabs")) { if (++tries < 120) setTimeout(go, 500); return; }
    const d = await catGet(`/api/tmdb/info?type=tv&id=${id}`);
    // Kartın beklediği kısa biçim (bilgideki `imdb` kimliktir, puan değil).
    if (!d.error) openFilm({ id: d.id, type: "tv", title: d.title, year: d.year, poster: d.poster, rating: d.rating, overview: d.overview });
  };
  go();
}
