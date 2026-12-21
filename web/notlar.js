// Sürüm notları ("Neler yeni").
//
// /indir/notlar.json CI'da git geçmişinden üretilir (scripts/surum-notlari.mjs): her
// birleştirilmiş değişiklik bir not; `android` / `windows` o notu ilk içeren uygulama
// derlemesi (null: henüz bir derlemeye girmedi, ama web değişikliği zaten yayında),
// `app` uygulamanın kendisine dokunan değişikliklerde hangi uygulamalar.
//
// Kullananlar: guncelle.js (güncelleme kartında "bu sürümde neler var") ve
// settings.js (Ayarlar > Uygulama > "Neler yeni" penceresi).

let rnCache = null;
const RN_SEEN = "sw-notlar-gordum";

function rnFetch() {
  if (!rnCache) {
    rnCache = fetch("/indir/notlar.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j && Array.isArray(j.items) ? j.items : []))
      .catch(() => { rnCache = null; return []; });
  }
  return rnCache;
}

const rnKey = (it) => `${it.d}|${it.t}`;
const rnPlat = () => (typeof nativeApp !== "undefined" && nativeApp ? "android"
  : typeof desktopApp !== "undefined" && desktopApp ? "windows" : null);

// Kullanıcının henüz görmediği not sayısı. İlk açılışta hepsini görmüş sayılır
// (200 notluk "yeni" listesi anlamsız).
async function rnUnseen() {
  const items = await rnFetch();
  if (!items.length) return 0;
  let seen = null;
  try { seen = localStorage.getItem(RN_SEEN); } catch {}
  if (!seen) { rnMarkSeen(items); return 0; }
  const i = items.findIndex((it) => rnKey(it) === seen);
  return i < 0 ? Math.min(items.length, 20) : i;
}

function rnMarkSeen(items) {
  if (items && items[0]) try { localStorage.setItem(RN_SEEN, rnKey(items[0])); } catch {}
}

// Güncelleme kartı için: kendi derlemenden (cur) yeni derlemeye (latest) kadar gelenler.
// Uygulamanın kendisine dokunanlar önce.
async function rnForUpdate(plat, cur, latest) {
  const items = await rnFetch();
  const out = items.filter((it) => {
    const b = it[plat];
    return b != null && b > (cur || 0) && b <= latest;
  });
  const app = (it) => (it.app && it.app.includes(plat) ? 0 : 1);
  return out.map((it, i) => [it, i]).sort((a, b) => app(a[0]) - app(b[0]) || a[1] - b[1]).map((x) => x[0]);
}

const RN_AY = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
function rnDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || "");
  if (!m) return d || "";
  const now = new Date();
  const s = `${Number(m[3])} ${RN_AY[Number(m[2]) - 1]}`;
  return Number(m[1]) === now.getFullYear() ? s : `${s} ${m[1]}`;
}

let rnEl = null;
function closeReleaseNotes() {
  const el = rnEl;
  if (!el) return;
  rnEl = null;
  el.classList.remove("open");
  setTimeout(() => el.remove(), 200);
  const home = document.getElementById("join");
  if (home && home.dataset.tab === "settings" && typeof drawSettings === "function") drawSettings();
}

// Bütün notlar, güne göre gruplu. Görülmemişler "Yeni" etiketiyle.
async function openReleaseNotes() {
  closeReleaseNotes();
  const el = document.createElement("div");
  el.className = "endAsk rnAsk";
  el.innerHTML = `
    <div class="endAskBackdrop" data-close></div>
    <div class="endAskCard" role="dialog" aria-modal="true" aria-labelledby="rnTitle">
      <div class="endAskIcon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.3 5.2 5.2 2.3-5.2 2.3L12 18.5l-2.3-5.2L4.5 11l5.2-2.3z"/></svg></div>
      <h2 id="rnTitle">Neler yeni</h2>
      <p class="endAskText rnSum">Yükleniyor…</p>
      <div class="rnList"></div>
      <button type="button" class="endAskKeep" data-close>Kapat</button>
    </div>`;
  el.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeReleaseNotes(); });
  document.body.appendChild(el);
  rnEl = el;
  requestAnimationFrame(() => el.classList.add("open"));
  el.querySelector(".endAskKeep").focus({ preventScroll: true });

  const items = await rnFetch();
  const fresh = await rnUnseen();
  const sum = el.querySelector(".rnSum");
  const list = el.querySelector(".rnList");
  if (!items.length) {
    sum.textContent = "Notlar şu an yüklenemedi. Birazdan tekrar dene.";
    return;
  }
  const plat = rnPlat();
  sum.textContent = plat
    ? "Çoğu yenilik kendiliğinden gelir. \"Uygulama güncellemesiyle\" yazanlar için uygulamayı güncellemen gerekir."
    : "Yenilikler kendiliğinden gelir, sayfayı yenilemen yeter.";
  let day = null, ul = null;
  items.forEach((it, i) => {
    if (it.d !== day) {
      day = it.d;
      list.appendChild(Object.assign(document.createElement("h3"), { className: "rnDay", textContent: rnDate(it.d) }));
      ul = list.appendChild(Object.assign(document.createElement("ul"), { className: "rnItems" }));
    }
    const li = document.createElement("li");
    li.className = "rnItem" + (i < fresh ? " fresh" : "");
    li.appendChild(Object.assign(document.createElement("span"), { className: "rnText", textContent: it.t }));
    const tags = [];
    if (i < fresh) tags.push(["rnNew", "Yeni"]);
    if (plat && it.app && it.app.includes(plat)) tags.push(["rnApp", "Uygulama güncellemesiyle"]);
    if (tags.length) {
      const row = li.appendChild(Object.assign(document.createElement("span"), { className: "rnTags" }));
      for (const [c, t] of tags) row.appendChild(Object.assign(document.createElement("span"), { className: "rnTag " + c, textContent: t }));
    }
    ul.appendChild(li);
  });
  rnMarkSeen(items);
}

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && rnEl) closeReleaseNotes(); });
