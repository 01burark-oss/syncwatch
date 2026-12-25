// Film bitince: köşede ikiniz sarılırsınız (oturan.js), oynatıcının kenarında kapatılabilir
// küçük bir kart çıkar: ikinize de uygun üç afiş ve tek satır "2,1 GB yer kaplıyor · Sil".
//
// Yalnızca uygulamanın kendi indirdiği dosyalarda çıkar:
//   - tarayıcı deposundaki ("indirilenler", OPFS) kopya: odadan, cihazdan
//     cihaza ya da torrentle inen dosya,
//   - bilgisayarda bu oturumda "Kaydet" penceresiyle indirilen dosya.
// Kullanıcının kendi diskinden seçtiği dosyaya hiç dokunulmaz.
// Silme iki dokunuş ister; hiçbir şey kendiliğinden silinmez. Herkes kendi
// cihazındaki kopya için ayrı karar verir; odaya bir şey gitmez.
//
// Diğer betiklerden kullandıkları: video, myFileObj, fileLoaded, fileKey, members,
// closeMyFile, fmtSize, toast, fsElement, immersive, narrowMq, diag, upload;
// catalog.js: catEl, catGet, filmTile, tmKey, nowTm; devam.js: cwCard, cwNext, cwFileKey;
// oturan.js: sitShown, sitSarilSq, sitSaril, sitClaim, sitHeart.

const endAsked = new Set(); // bu oturumda kartı çıkan dosyalar (kapatınca yeniden çıkmasın)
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
// Film biterken beklenmesin: son iki dakikada öneriler önden istenir.
let endWarmKey = "";
video.addEventListener("timeupdate", () => {
  const f = myFileObj;
  if (!f || !fileLoaded || !(video.duration - video.currentTime < 120) || !deletableCopy(f)) return;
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
  clearTimeout(el._sureT);
  const odak = el.contains(document.activeElement);
  el.classList.remove("open");
  el.inert = true;
  el.removeAttribute("role"); // kumanda ve Geri tuşu kapanan kartı açık pencere saymasın
  if (odak) document.activeElement.blur();
  setTimeout(() => el.remove(), 200);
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
}
new MutationObserver(endPlace).observe(document.body, { attributes: true, attributeFilter: ["class"] });
window.addEventListener("resize", endPlace);
// Sıradaki bölüm kartı (devam.js) açıkken bu kart gizlenir, o kapanınca geri gelir.
new MutationObserver(() => {
  if (endAskEl) endAskEl.classList.toggle("bekle", typeof cwCard !== "undefined" && !!cwCard);
}).observe($("videoWrap"), { childList: true });

function endFocus(b) { if (document.documentElement.classList.contains("tv") && b) b.focus({ preventScroll: true }); }

// "2,1 GB yer kaplıyor · Sil" satırı; Sil önce sorar, ikinci dokunuşta siler.
function endDiskRow(el, f) {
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
      evet.textContent = "Siliniyor…";
      void endDelete(f);
    });
    const vaz = btn("endSonBtn", "Vazgeç", () => sade(true));
    row.append(catEl("span", "", "Silinsin mi?"), evet, vaz);
    endFocus(vaz);
    el._sureT = setTimeout(() => sade(row.contains(document.activeElement)), 8000);
  };
  sade(false);
  return row;
}
async function endDelete(f) {
  // Önce videoyu kapat: açık dosya bazı sistemlerde silinemez.
  if (myFileObj === f) closeMyFile();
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
  const el = catEl("div", "endSon" + (kisa ? " kisa" : ""));
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", kisa ? "Bölüm bitti" : "Film bitti");
  const head = catEl("div", "endSonHead");
  const title = catEl("strong", "", kisa ? "Bölüm bitti" : "Film bitti");
  const x = catEl("button", "iconBtn endSonX");
  x.type = "button";
  x.setAttribute("aria-label", "Kapat");
  x.setAttribute("data-close", "");
  x.setAttribute("data-tv-start", "");
  x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  x.addEventListener("click", closeEndAsk);
  head.append(title, x);
  el.append(head, endDiskRow(el, f));
  // Karttaki tuşlar oynatıcı kısayollarına (boşluk, oklar) karışmasın.
  el.addEventListener("keydown", (e) => { if (e.key !== "Escape") e.stopPropagation(); });
  endAskEl = el;
  endPlace();
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("open")));
  endFocus(x);
  if (kisa) return;
  endHug();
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

let endWait = 0;
function endCheck() {
  const f = myFileObj;
  // Süresi yazmayan dosyalarda gerçek süreyi bulmak için sona atlanıyor: o sayılmaz (endAtEnd).
  if (!f || !fileLoaded || !endAtEnd() || !deletableCopy(f)) return;
  // Bu dosya şu an odaya yükleniyorsa silme sorusu bekler.
  if (typeof upload !== "undefined" && upload && upload.file === f) return;
  const key = fileKey(f);
  if (endAsked.has(key)) return;
  endAsked.add(key);
  clearInterval(endWait);
  if (!nowTm || nowTm.type !== "tv") { showEndAsk(f, false); return; }
  // Dizi: önce sıradaki bölüm kartı (devam.js). O kapanana kadar beklenir; yeni bölüme
  // geçilirse hiç çıkmaz. Sıradaki bölüm yoksa film gibi davranılır.
  const t0 = Date.now();
  endWait = setInterval(() => {
    if (myFileObj !== f || !endAtEnd()) { clearInterval(endWait); endAsked.delete(key); return; }
    if (cwCard) return;
    const n = cwNext && cwNext.key === cwFileKey() ? cwNext : null;
    if (Date.now() - t0 < (n ? 600 : 6000)) return;
    clearInterval(endWait);
    showEndAsk(f, !!n && !n.none);
  }, 300);
}
video.addEventListener("ended", endCheck);
video.addEventListener("pause", endCheck);

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && endAskEl) closeEndAsk(); });
// Videonun boş yerine dokununca yalnız kart kapanır (film baştan başlamasın).
$("videoWrap").addEventListener("click", (e) => {
  if (!endAskEl || endAskEl.classList.contains("alt") || endAskEl.classList.contains("bekle")) return;
  if (e.target !== $("ctrls") && e.target !== video && !e.target.classList.contains("cCenter")) return;
  e.stopPropagation();
  closeEndAsk();
}, true);
// Film yeniden oynatıldı, geri sarıldı ya da başka dosyaya geçildi: kart kalksın.
for (const ev of ["play", "seeked", "emptied"]) {
  video.addEventListener(ev, () => { if (endAskEl && !(ev === "seeked" && endAtEnd())) closeEndAsk(); });
}
