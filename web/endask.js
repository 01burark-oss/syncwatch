// Film sonu: kapanış jeneriği başlayınca (jenerik.js; bulunamazsa film bitince) köşede ikiniz
// sarılırsınız (oturan.js), oynatıcının kenarında kapatılabilir küçük bir kart çıkar: ikinize
// de uygun üç afiş ve tek satır "2,1 GB yer kaplıyor · Sil". Film oynamaya devam eder.
// Geri sarılırsa kart kalkar, jeneriğe dönünce (kapatılmadıysa) yine çıkar.
//
// Yalnızca uygulamanın kendi indirdiği dosyalarda çıkar:
//   - tarayıcı deposundaki ("indirilenler", OPFS) kopya: odadan, cihazdan
//     cihaza ya da torrentle inen dosya,
//   - bilgisayarda bu oturumda "Kaydet" penceresiyle indirilen dosya.
// Kullanıcının kendi diskinden seçtiği dosyaya hiç dokunulmaz.
// Silme iki dokunuş ister; hiçbir şey kendiliğinden silinmez. Film oynarken onaylanırsa
// açık dosyaya dokunulmaz: film bitince ya da kapanınca silinir, o zamana kadar geri alınabilir.
// Herkes kendi cihazındaki kopya için ayrı karar verir; odaya bir şey gitmez.
//
// Diğer betiklerden kullandıkları: video, myFileObj, fileLoaded, fileKey, members,
// closeMyFile, fmtSize, toast, fsElement, immersive, narrowMq, diag, upload;
// recentFiles, roomId; catalog.js: catEl, catGet, filmTile, tmKey, nowTm; jenerik.js: jenBasi;
// devam.js: cwCard, cwNext, cwFileKey, cwAdvancing; transfer.js: uploads, dlBusyWith (indirilenler.js);
// oturan.js: sitShown, sitSarilSq, sitSaril, sitClaim, sitHeart.

// Açık film: { key, kapali: kullanıcı kartı kapattı, sarildi, sonAt: bittiği an, sira: sıradaki bölümün belli olduğu an }
let endFilm = { key: "" };
const endFilmler = new Map(); // bu oturumda açılanlar: kapatılan kart film yeniden açılınca da çıkmasın
let endAskEl = null;

// Bu dosya uygulamanın indirdiği, silinebilir bir kopya mı?
function deletableCopy(f) {
  if (!f) return null;
  if (f._opfsName) return "opfs";
  if (f._src === "indirme" && f._handle && typeof f._handle.remove === "function") return "disk";
  return null;
}

async function deleteCopy(f) {
  if (f._opfsName) {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("indirilenler");
    await dir.removeEntry(f._opfsName);
    return;
  }
  const h = f._handle;
  if (h.queryPermission && (await h.queryPermission({ mode: "readwrite" })) !== "granted") {
    if ((await h.requestPermission({ mode: "readwrite" })) !== "granted") throw new Error("izin yok");
  }
  await h.remove();
}

// Filmin sonunda mı? Karşı taraf bir an önce bitirirse oda durur ve bizde "ended"
// gelmez; sona çok yakın durmak da bitmiş sayılır (devam.js gibi).
function endAtEnd() {
  const dur = video.duration;
  return dur > 0 && isFinite(dur) && (video.ended || (video.paused && dur - video.currentTime <= 1.5));
}

// ---------- Öneriler ----------
const endNames = () => [...new Set(members.filter((m) => m.id !== myId && m.name !== myName).map((m) => m.name))].sort();
function endRecsGet() {
  const names = endNames();
  return catGet("/api/tmdb/recs" + (names.length ? "?with=" + encodeURIComponent(names.join(",")) : ""));
}
// Üç afiş: önce ikinize de uyanlar. Anahtar yoksa, hata varsa ya da liste boşsa null.
function endPicks(d) {
  if (!d || d.error || !Array.isArray(d.items)) return null;
  const all = d.items.filter((x) => x && x.poster && !(nowTm && tmKey(x) === tmKey(nowTm)));
  const both = all.filter((x) => x.both);
  const items = [...both, ...all.filter((x) => !x.both)].slice(0, 3);
  if (!items.length) return null;
  const title = both.length >= 3 ? "İkinize de uygun" : d.basis === "trend" ? "Bu hafta çok izlenenler"
    : endNames().length ? "Sırada ne izlesek?" : "Sana göre";
  return { title, items, sub: (x) => (both.length >= 3 ? "" : x.both ? "İkinize de uygun" : x.because ? `${x.because} gibi` : "") };
}
// Kart çıkınca beklenmesin: film sonuna yaklaşınca öneriler önden istenir.
let endWarmKey = "";
video.addEventListener("timeupdate", () => {
  const f = myFileObj;
  if (!f || !fileLoaded || !(video.duration - video.currentTime < Math.max(120, video.duration * 0.12)) || !deletableCopy(f)) return;
  const key = fileKey(f);
  if (key === endWarmKey) return;
  endWarmKey = key;
  void endRecsGet();
});

// ---------- Sarılma ----------
// Çift çizimi hazırsa köşede bir kez sarılırlar. Avatar kapalıysa, çizim yoksa, odada
// tek başınaysan bir şey olmaz; "Az hareket"te yalnız kalp görünür.
function endHug() {
  if (typeof sitShown !== "function" || !sitShown()) return;
  const box = $("sitBox");
  if (!sitSarilSq(box) || !sitClaim("cak", 3800, "❤️")) return;
  const calm = document.documentElement.classList.contains("calm") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!calm) sitSaril(box);
  sitHeart(box);
}

// ---------- Kart ----------
function closeEndAsk() {
  const el = endAskEl;
  if (!el) return;
  endAskEl = null;
  endYer();
  clearTimeout(el._sureT);
  const odak = el.contains(document.activeElement);
  el.classList.remove("open");
  el.inert = true;
  el.removeAttribute("role"); // kumanda ve Geri tuşu kapanan kartı açık pencere saymasın
  if (odak) document.activeElement.blur();
  setTimeout(() => el.remove(), 200);
}
// "Jeneriği atla" düğmesi (intro.js) kartın altında kalmasın: kart videonun köşesindeyken yana kayar.
function endYer() {
  $("videoWrap").classList.toggle("endSonVar", !!endAskEl && !endAskEl.classList.contains("alt") && !endAskEl.classList.contains("bekle"));
}
// Telefonda dik tutarken videonun altında, diğer durumlarda videonun sağ köşesinde durur.
function endPlace() {
  const el = endAskEl;
  if (!el) return;
  const wrap = $("videoWrap");
  const alt = narrowMq.matches && !immersive;
  el.classList.toggle("alt", alt);
  if (alt ? el.previousElementSibling !== wrap : el.parentNode !== wrap) {
    if (alt) wrap.after(el); else wrap.appendChild(el);
  }
  endYer();
}
new MutationObserver(endPlace).observe(document.body, { attributes: true, attributeFilter: ["class"] });
window.addEventListener("resize", endPlace);
// Sıradaki bölüm kartı (devam.js) açıkken ya da film oynarken sıradaki bölüme geçilecekse bu
// kart gizlenir, o kapanınca geri gelir.
const endCwVar = () => typeof cwCard !== "undefined" && !!cwCard;
const endGeciliyor = () => typeof cwAdvancing === "function" && cwAdvancing();
function endBekle() {
  const el = endAskEl;
  if (!el) return;
  const b = endCwVar() || (!endAtEnd() && endGeciliyor());
  if (b === el.classList.contains("bekle")) return;
  el.classList.toggle("bekle", b);
  endYer();
  if (!b) endFocus(el.querySelector(".endSonX"));
}
new MutationObserver(endBekle).observe($("videoWrap"), { childList: true });

function endFocus(b) { if (document.documentElement.classList.contains("tv") && b) b.focus({ preventScroll: true }); }

// "2,1 GB yer kaplıyor · Sil" satırı; Sil önce sorar, ikinci dokunuşta siler (film
// oynuyorsa "Film bitince silinecek · Geri al" yazar).
function endDiskRow(el, f, kisa) {
  const row = catEl("div", "endSonDisk");
  const btn = (cls, text, fn) => {
    const b = catEl("button", cls, text);
    b.type = "button";
    b.addEventListener("click", fn);
    return b;
  };
  const sade = (odakla) => {
    clearTimeout(el._sureT);
    row.textContent = "";
    const t = catEl("span", "");
    t.append(catEl("b", "", fmtSize(f.size)), " yer kaplıyor");
    const sil = btn("endSonBtn", "Sil", sor);
    sil.setAttribute("aria-label", "İndirilen videoyu sil");
    row.append(t, sil);
    if (odakla) endFocus(sil);
  };
  const sor = () => {
    const at = Date.now();
    row.textContent = "";
    // Vazgeç, Sil'in durduğu yere gelir: hızlı çift dokunuş silmez.
    const evet = btn("endSonBtn endSonDel", "Evet, sil", () => {
      if (Date.now() - at < 500 || evet.disabled) return;
      clearTimeout(el._sureT);
      evet.disabled = vaz.disabled = true;
      if (!endAtEnd() && myFileObj && fileKey(myFileObj) === fileKey(f)) {
        void endSonraSil(f).then((oldu) => { if (oldu) sonra(true); else { toast("Silme izni verilmedi"); sade(true); } });
        return;
      }
      evet.textContent = "Siliniyor…";
      void endDelete(f);
    });
    const vaz = btn("endSonBtn", "Vazgeç", () => sade(true));
    row.append(catEl("span", "", "Silinsin mi?"), evet, vaz);
    endFocus(vaz);
    el._sureT = setTimeout(() => sade(row.contains(document.activeElement)), 8000);
  };
  const sonra = (odakla) => {
    clearTimeout(el._sureT);
    row.textContent = "";
    const geri = btn("endSonBtn", "Geri al", () => { endSilIptal(); sade(true); });
    geri.setAttribute("aria-label", "Silmekten vazgeç");
    row.append(catEl("span", "", kisa ? "Bölüm bitince silinecek" : "Film bitince silinecek"), geri);
    if (odakla) endFocus(geri);
  };
  if (endSil && endSil.key === fileKey(f)) sonra(false); else sade(false);
  return row;
}

// ---------- Film bitince silme ----------
// Oynayan dosya silinmez: bitince ya da başka videoya geçilince silinir. Jenerik akarken
// odadan çıkılır ya da uygulama kapatılırsa bir sonraki açılışta silinir (yalnız uygulamanın
// kendi deposundaki kopya; diskteki dosyanın izni sayfa kapanınca gider, o dosya durur).
const SIL_KEY = "sw-bitince-sil"; // { ad: depodaki ad, boy }
let endSil = null;                 // { key, f, sonAt, birak }
async function endSonraSil(f) {
  // İzin ancak dokunuş anında istenebilir.
  const h = f._opfsName ? null : f._handle;
  try {
    if (h && h.queryPermission && (await h.queryPermission({ mode: "readwrite" })) !== "granted"
      && (await h.requestPermission({ mode: "readwrite" })) !== "granted") return false;
  } catch { return false; }
  endSilIptal();
  const s = endSil = { key: fileKey(f), f, sonAt: 0, birak: null };
  if (f._opfsName) {
    safeSet(SIL_KEY, JSON.stringify({ ad: f._opfsName, boy: f.size }));
    // Aynı anda açılan başka bir sekme, burada oynayan dosyayı silmesin.
    if (navigator.locks) navigator.locks.request("sw-sil:" + f._opfsName, () => new Promise((r) => { if (endSil === s) s.birak = r; else r(); })).catch(() => {});
  }
  return true;
}
function endSilIptal() {
  const s = endSil;
  endSil = null;
  if (s && s.birak) s.birak();
  if (s && s.f._opfsName) try { localStorage.removeItem(SIL_KEY); } catch {}
}
setInterval(() => {
  const s = endSil;
  if (!s) return;
  if (myFileObj && fileKey(myFileObj) === s.key) {
    // Bitti mi? Sıradaki bölüme geçiliyorsa ya da dosya karşı tarafa gidiyorsa beklenir.
    const gidiyor = typeof uploads !== "undefined" && [...uploads.values()].some((u) => u.sent < u.size && Date.now() - u.at < 60000);
    if (!fileLoaded || !endAtEnd() || endYukleniyor(s.f) || gidiyor || endSira(true) === null) { s.sonAt = 0; return; }
    if (!s.sonAt) s.sonAt = Date.now();
    if (Date.now() - s.sonAt < 2500) return; // hemen geri sarana fırsat
  }
  endSilIptal();
  void endDelete(s.f);
}, 1000);
// Önceki oturumda jenerik akarken onaylanmış silme. Film yeniden açılırsa vazgeçilir.
(() => {
  let w = null;
  try { w = JSON.parse(localStorage.getItem(SIL_KEY) || "null"); } catch {}
  if (!w || typeof w.ad !== "string" || !navigator.locks) return;
  const t0 = Date.now();
  const iv = setInterval(() => {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(SIL_KEY) || "null"); } catch {}
    if (endSil || !v || v.ad !== w.ad) { clearInterval(iv); return; }
    if (myFileObj && myFileObj._opfsName === w.ad) { clearInterval(iv); try { localStorage.removeItem(SIL_KEY); } catch {} return; }
    if (roomId || Date.now() - t0 < 8000 || (typeof dlBusyWith === "function" && dlBusyWith(w.ad))) return;
    clearInterval(iv);
    void navigator.locks.request("sw-sil:" + w.ad, { ifAvailable: true }, async (kilit) => {
      if (!kilit) return; // başka sekmede hâlâ oynuyor
      localStorage.removeItem(SIL_KEY);
      await endDelete({ _opfsName: w.ad, size: w.boy });
    }).catch(() => {});
  }, 2000);
})();

async function endDelete(f) {
  // Önce videoyu kapat: açık dosya bazı sistemlerde silinemez.
  if (myFileObj && (myFileObj === f || fileKey(myFileObj) === fileKey(f))) closeMyFile();
  const i = recentFiles.findIndex((x) => fileKey(x) === fileKey(f));
  if (i >= 0) recentFiles.splice(i, 1);
  try {
    await deleteCopy(f);
    toast(`Video silindi, ${fmtSize(f.size)} yer açıldı`);
  } catch (err) {
    if (typeof diag === "function") diag(`silme hatası ${err && err.name}: ${err && err.message}`);
    // Zaten yoksa silinmiş sayılır.
    toast(err && err.name === "NotFoundError" ? "Video zaten silinmiş" : "Video silinemedi");
  }
  closeEndAsk();
}

// kisa: sıradaki bölümü olan dizi; yalnız yer satırı.
function showEndAsk(f, kisa) {
  closeEndAsk();
  const son = endAtEnd();
  const el = catEl("div", "endSon" + (kisa ? " kisa" : ""));
  el.setAttribute("role", "dialog");
  const head = catEl("div", "endSonHead");
  const title = catEl("strong", "");
  const x = catEl("button", "iconBtn endSonX");
  x.type = "button";
  x.setAttribute("aria-label", "Kapat");
  x.setAttribute("data-close", "");
  x.setAttribute("data-tv-start", "");
  x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  x.addEventListener("click", endKapat);
  head.append(title, x);
  el._baslik = (bitti) => {
    const t = (kisa ? "Bölüm " : "Film ") + (bitti ? "bitti" : "bitiyor");
    el.setAttribute("aria-label", t);
    if (!el.querySelector(".endSonRow")) title.textContent = t;
  };
  el._baslik(son);
  el.append(head, endDiskRow(el, f, kisa));
  // Karttaki tuşlar oynatıcı kısayollarına (boşluk, oklar) karışmasın.
  el.addEventListener("keydown", (e) => { if (e.key !== "Escape") e.stopPropagation(); });
  endAskEl = el;
  endPlace();
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("open")));
  endFocus(x);
  if (kisa) return;
  if (!endFilm.sarildi) { endFilm.sarildi = true; endHug(); }
  void endRecsGet().then((d) => {
    const p = endPicks(d);
    if (!p || endAskEl !== el) return;
    title.textContent = p.title;
    const row = catEl("div", "endSonRow");
    for (const it of p.items) row.appendChild(filmTile(it, p.sub(it)));
    // Tam ekranda yalnız video görünür: film kartı açılacaksa önce ondan çıkılır.
    row.addEventListener("click", () => {
      if (fsElement()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    }, true);
    head.after(row);
  }).catch(() => {});
}
// Kullanıcı kapattı: bu filmde bir daha çıkmaz.
function endKapat() {
  endFilm.kapali = true;
  closeEndAsk();
}

// Bu dosya şu an odaya yükleniyorsa silme sorusu bekler.
const endYukleniyor = (f) => typeof upload !== "undefined" && !!upload && upload.file === f;
// Dizide önce sıradaki bölüm kartı (devam.js). null: bekle, true: yalnız yer satırı, false: tam kart.
// Film oynarken sıradaki bölüme geçilecekse (cwAdvancing) de beklenir. Sıradaki bölüm yoksa
// film gibi davranılır.
function endSira(son) {
  if (endCwVar()) return null;
  if (!nowTm || nowTm.type !== "tv") return false;
  if (!son && endGeciliyor()) return null;
  const n = cwNext && cwNext.key === cwFileKey() ? cwNext : null;
  if (son) {
    if (!endFilm.sonAt) endFilm.sonAt = Date.now();
    if (Date.now() - endFilm.sonAt < (n ? 600 : 6000)) return null;
  } else {
    // Sıradaki bölüm %92'de belli olur, hazırlık sorusu hemen ardından çıkar: ona yer bırak.
    if (video.currentTime < video.duration * CW_DONE_AT) return null;
    if (!endFilm.sira || endFilm.siraN !== !!n) { endFilm.sira = Date.now(); endFilm.siraN = !!n; }
    if (Date.now() - endFilm.sira < (n ? 2000 : 8000)) return null;
  }
  return !!n && !n.none;
}

let endTekrarT = 0;
function endBak() {
  const f = myFileObj;
  if (!f || !fileLoaded || !deletableCopy(f)) { if (endAskEl) closeEndAsk(); return; }
  const key = fileKey(f);
  if (endFilm.key !== key) {
    if (!endFilmler.has(key)) endFilmler.set(key, { key });
    endFilm = endFilmler.get(key);
    endFilm.sira = 0;
    closeEndAsk();
  }
  if (endFilm.kapali) return;
  // Süresi yazmayan dosyalarda gerçek süreyi bulmak için sona atlanıyor: o sayılmaz (endAtEnd).
  const son = endAtEnd();
  if (!son) endFilm.sonAt = 0;
  const bas = jenBasi();
  if (!son && !(bas !== null && video.currentTime >= bas - 0.5)) { if (endAskEl) closeEndAsk(); return; }
  if (endAskEl) { endAskEl._baslik(son); endBekle(); return; }
  if (!son && video.paused) return;
  const kisa = endYukleniyor(f) ? null : endSira(son);
  if (kisa !== null) { showEndAsk(f, kisa); return; }
  clearTimeout(endTekrarT);
  endTekrarT = setTimeout(endBak, 300);
}
for (const ev of ["timeupdate", "ended", "pause", "play", "seeked", "emptied"]) video.addEventListener(ev, endBak);

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && endAskEl) endKapat(); });
// Film bittikten sonra videonun boş yerine dokununca yalnız kart kapanır (film baştan
// başlamasın). Jenerik akarken dokunuş her zamanki işini yapar.
$("videoWrap").addEventListener("click", (e) => {
  if (!endAskEl || !endAtEnd() || endAskEl.classList.contains("alt") || endAskEl.classList.contains("bekle")) return;
  if (e.target !== $("ctrls") && e.target !== video && !e.target.classList.contains("cCenter")) return;
  e.stopPropagation();
  endKapat();
}, true);
