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

function recRow(title, items, subOf, hint) {
  const sec = catEl("section", "homeRow");
  const head = catEl("div", "roomRecsHead");
  head.appendChild(catEl("strong", "", title));
  if (hint) head.appendChild(catEl("small", "", hint));
  const row = catEl("div", "recsRow");
  for (const x of items) row.appendChild(filmTile(x, subOf ? subOf(x) : ""));
  sec.append(head, row);
  return sec;
}

async function loadHome(force) {
  if (!force && Date.now() - homeLoaded < 10 * 60 * 1000) return;
  homeLoaded = Date.now();
  const box = $("homeRows");
  if (!box.children.length) box.appendChild(catNote("Yükleniyor…"));
  const [recs, home] = await Promise.all([catApi("/api/tmdb/recs"), catApi("/api/tmdb/home")]);
  box.textContent = "";
  if (home.nokey) { box.appendChild(catNote("Film kataloğu henüz ayarlanmadı.")); homeLoaded = 0; return; }
  if (home.error) { box.appendChild(catNote(home.error)); homeLoaded = 0; return; }
  if (recs.items && recs.items.length && recs.basis === "likes") {
    box.appendChild(recRow("Sana öneriler", recs.items, (x) => (x.because ? `${x.because} gibi` : ""), "Beğendiklerine göre"));
  } else {
    const tip = catEl("div", "homeTip");
    tip.append(catEl("strong", "", "Zevkinize göre öneriler"), catEl("span", "", "Bir filme dokunup Beğendim'e bas. Beğendikçe burada sana özel öneriler çıkar; odada ikinizin ortak zevkine göre seçilir."));
    box.appendChild(tip);
  }
  for (const r of home.rows || []) box.appendChild(recRow(r.title, r.items));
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

// Arama sayfası boşken: çok izlenenlerden bir ızgara.
async function fillSearchIdle() {
  const d = await catApi("/api/tmdb/home");
  const box = $("exIdle");
  box.textContent = "";
  const row = d.rows && d.rows[0];
  if (!row) return;
  box.appendChild(catEl("p", "menuHead", row.title));
  box.appendChild(tileGrid(row.items));
}

bindSearch($("exInput"), $("exResults"), (on) => { $("exIdle").hidden = on; }, (items) => tileGrid(items));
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
  if (e.target.closest(".recsRow, .homeNav, input, textarea, .catTabs")) return;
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
