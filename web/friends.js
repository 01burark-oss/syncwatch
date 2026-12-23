// Arkadaşlar, oda davetleri ve bildirimler.
// Giriş ekranında arkadaş listesi; odada "Odadakiler" menüsünden tek dokunuşla davet.
"use strict";

let frData = { friends: [], incoming: [], outgoing: [], invites: [] };
let fcmReady = false;   // sunucuda Android uygulaması bildirimleri ayarlı mı
let frTimer = 0;
let frStarted = false;
let frSeq = 0;          // üst üste binen listeler: yalnızca en son istenen çizilsin
let frLast = "";        // son çizilen liste (aynıysa yeniden çizilmez: odak ve "Emin misin?" kalır)

async function frApi(path, body) {
  let r;
  try {
    r = await fetch(path, body === undefined ? { cache: "no-store" } : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  } catch {
    // Tarayıcının İngilizce "Failed to fetch" yazısı kullanıcıya çıkmasın.
    throw new Error("Sunucuya ulaşılamadı. İnternetini kontrol et.");
  }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error("Oturumun kapanmış. Sayfayı yenileyip yeniden giriş yap.");
  if (!r.ok) throw new Error(d.error || "Bir sorun oldu, tekrar dene.");
  return d;
}

function frNote(text, bad) {
  const el = $("frMsg");
  el.textContent = text || "";
  el.classList.toggle("bad", !!bad);
  el.hidden = !text;
}

async function loadFriends() {
  const my = ++frSeq;
  let d;
  try { d = await frApi("/api/friends"); } catch { return; }
  // Bu arada yeni bir istek gittiyse (ör. kabulden hemen sonra) eski yanıt onun üstüne yazmasın.
  if (my !== frSeq) return;
  frData = { friends: d.friends || [], incoming: d.incoming || [], outgoing: d.outgoing || [], invites: d.invites || [] };
  if (fcmReady !== !!d.fcm) { fcmReady = !!d.fcm; notifState(); syncPush(); }
  const sig = JSON.stringify(frData);
  const same = sig === frLast;
  frLast = sig;
  if (!same) renderFriends();
  else if (frStarted && $("friends")) $("friends").hidden = $("createBlock").hidden;
  if (!$("peopleMenu").hidden) renderRoomFriends();
  if ($("inviteMenu") && !$("inviteMenu").hidden) renderRoomFriends("inviteFriends", true);
}

function frRow(name, sub) {
  const row = document.createElement("div");
  row.className = "frRow";
  const av = document.createElement("span");
  av.className = "avatar";
  av.style.setProperty("--c", avatarColor(name));
  av.textContent = initials(name);
  const info = document.createElement("span");
  info.className = "pInfo";
  const strong = document.createElement("strong");
  strong.textContent = name;
  info.appendChild(strong);
  if (sub) { const s = document.createElement("small"); s.textContent = sub; info.appendChild(s); }
  row.append(av, info);
  return row;
}
function frBtn(text, cls, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = text;
  b.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (b.disabled) return;
    b.disabled = true;
    try { await fn(b); } catch (err) {
      // Yazı, düğmenin bulunduğu yerde görünsün: Arkadaşlar sayfasında altta, başka yerde bildirim olarak.
      if (b.closest("#friends")) frNote(err.message, true); else toast(err.message);
      // Liste eskimiş olabilir (istek başka cihazda yanıtlandı, arkadaş seni çıkardı): tazele.
      loadFriends();
    }
    b.disabled = false;
  });
  return b;
}
const goRoom = (code) => { location.href = location.pathname + "?oda=" + encodeURIComponent(code); };

// ---------- Giriş ekranı ----------
function renderFriends() {
  const box = $("friends");
  if (!box || !frStarted) return;
  // Davet linkiyle odaya girilirken liste görünmesin.
  box.hidden = $("createBlock").hidden;

  const inv = $("frInvites");
  inv.textContent = "";
  for (const i of frData.invites) {
    const card = document.createElement("div");
    card.className = "frInvite";
    const text = document.createElement("span");
    const b = document.createElement("strong");
    b.textContent = i.from;
    text.append(b, " seni birlikte izlemeye çağırıyor");
    card.append(text,
      frBtn("Katıl", "primary small", () => {
        // Oda bu arada kapanmışsa davet listede kalmasın (girilince sunucu zaten siler).
        frApi("/api/friends/dismiss", { room: i.room }).catch(() => {});
        goRoom(i.room);
      }),
      frBtn("Kapat", "ghost small", async () => { await frApi("/api/friends/dismiss", { room: i.room }); await loadFriends(); }));
    inv.appendChild(card);
  }

  const reqs = $("frReqs");
  reqs.textContent = "";
  for (const name of frData.incoming) {
    const row = frRow(name, "Arkadaş olmak istiyor");
    const answer = (accept) => async () => {
      await frApi("/api/friends/answer", { name, accept });
      frNote(accept ? `${name} artık arkadaşın` : "");
      await loadFriends();
    };
    row.append(frBtn("Kabul et", "primary small", answer(true)), frBtn("Reddet", "ghost small", answer(false)));
    reqs.appendChild(row);
  }

  const list = $("frList");
  list.textContent = "";
  for (const f of frData.friends) {
    const row = frRow(f.name, f.room ? "Şu an odada" : "");
    // Ada dokununca arkadaşın beğendikleri ve izledikleri açılır (catalog.js).
    const who = row.querySelector(".pInfo");
    who.classList.add("frProf");
    who.title = "Profilini gör";
    // Klavyeyle de açılsın.
    who.tabIndex = 0;
    who.setAttribute("role", "button");
    who.setAttribute("aria-label", `${f.name}: profilini gör`);
    const open = () => { if (typeof openProfile === "function") openProfile(f.name); };
    who.addEventListener("click", open);
    who.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    if (f.room) {
      row.classList.add("live");
      row.appendChild(frBtn("Katıl", "primary small", () => goRoom(f.room)));
    }
    // Yanlışlıkla silinmesin diye ikinci dokunuşta siler.
    const rm = frBtn("Çıkar", "ghost small frRm", async (b) => {
      if (b.dataset.sure) { await frApi("/api/friends/remove", { name: f.name }); await loadFriends(); return; }
      b.dataset.sure = "1";
      b.textContent = "Emin misin?";
      setTimeout(() => { delete b.dataset.sure; b.textContent = "Çıkar"; }, 3000);
    });
    row.appendChild(rm);
    list.appendChild(row);
  }
  for (const name of frData.outgoing) {
    const row = frRow(name, "İstek gönderildi, yanıt bekleniyor");
    row.classList.add("pending");
    row.appendChild(frBtn("Geri al", "ghost small", async () => { await frApi("/api/friends/remove", { name }); await loadFriends(); }));
    list.appendChild(row);
  }
  if (!frData.friends.length && !frData.outgoing.length && !frData.incoming.length) {
    const p = document.createElement("p");
    p.className = "frEmpty";
    p.textContent = "Henüz arkadaşın yok. Kullanıcı adını yazıp ekle; kabul edince onu tek dokunuşla odana çağırabilirsin.";
    list.appendChild(p);
  }
}

// ---------- Oda: "Odadakiler" menüsünde davet ----------
const invited = new Set(); // bu odada çağrılanlar (yeniden çizilince "Çağrıldı" kalsın)
// box: "peopleFriends" (Odadakiler menüsü) ya da "inviteFriends" (Davet et menüsü).
// withEmpty: arkadaş yoksa ya da hepsi odadaysa kısa bir not göster.
function renderRoomFriends(boxId, withEmpty) {
  const box = $(boxId || "peopleFriends");
  if (!box) return;
  box.textContent = "";
  const here = new Set(members.map((m) => m.name.toLocaleLowerCase("tr")));
  const away = frData.friends.filter((f) => !here.has(f.name.toLocaleLowerCase("tr")));
  if (!away.length) {
    if (!withEmpty) return;
    const p = document.createElement("p");
    p.className = "imEmpty";
    p.textContent = frData.friends.length
      ? "Arkadaşlarının hepsi zaten odada."
      : "Arkadaş ekleyince buradan tek dokunuşla çağırabilirsin. Arkadaşlar sekmesinden ekle.";
    box.appendChild(p);
    return;
  }
  const head = document.createElement("p");
  head.className = "menuHead";
  head.textContent = "Arkadaşını çağır";
  box.appendChild(head);
  // Çevrimiçi olanlar (başka bir odada) önce.
  away.sort((a, b) => (b.room ? 1 : 0) - (a.room ? 1 : 0));
  for (const f of away) {
    const row = frRow(f.name, f.room && f.room !== roomId ? "Başka bir odada" : "");
    row.classList.add("pRow");
    if (f.room && f.room !== roomId) row.classList.add("live");
    const btn = frBtn(invited.has(f.name) ? "Çağrıldı" : "Çağır", "primary small", async (b) => {
      const d = await frApi("/api/friends/invite", { name: f.name, room: roomId });
      invited.add(f.name);
      b.classList.add("done");
      toast(d.pushed ? `${f.name} çağrıldı, bildirim gitti` : `${f.name} çağrıldı · bildirimi kapalı, uygulamayı açınca görecek`);
      b.textContent = "Çağrıldı";
    });
    if (invited.has(f.name)) btn.classList.add("done");
    row.appendChild(btn);
    box.appendChild(row);
  }
}
// ---------- Bildirimler (Web Push) ----------
const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function keyBytes(b64) {
  const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pushSubscription(create) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!create) return sub;
  const { key } = await frApi("/api/push/key");
  const want = keyBytes(key);
  // Abonelik başka bir sunucu anahtarıyla alınmışsa (anahtar yenilendi) bildirimler
  // sessizce reddedilir: eskisini bırakıp yenisini al.
  const have = sub && sub.options && sub.options.applicationServerKey;
  if (sub && have) {
    const a = new Uint8Array(have);
    if (a.length !== want.length || a.some((x, i) => x !== want[i])) {
      try { await sub.unsubscribe(); } catch {}
      sub = null;
    }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  return sub;
}

// Android uygulaması: bildirimler Firebase ile gelir; köprü (SyncWatchPush) yeni APK'larda var.
const pushNative = window.SyncWatchPush || null;
const inApp = typeof nativeApp !== "undefined" && nativeApp;

function nativeToken() {
  try { return pushNative.token() || ""; } catch { return ""; }
}
function nativeAllowed() {
  try { return !!pushNative.allowed(); } catch { return false; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function enableNativePush() {
  if (!nativeAllowed()) {
    try { pushNative.ask(); } catch {}
    // İzin penceresi yanıtlanana kadar bekle.
    for (let i = 0; i < 60 && !nativeAllowed(); i++) await sleep(500);
    if (!nativeAllowed()) { notifState("Bildirimler telefonun ayarlarında bu uygulama için kapalı. Ayarlar → Uygulamalar → SyncWatch → Bildirimler'den açabilirsin."); return; }
  }
  let token = "";
  for (let i = 0; i < 20 && !(token = nativeToken()); i++) await sleep(500);
  if (!token) throw new Error("no token");
  await frApi("/api/push/fcm", { token });
  safeSet("sw-push", "on");
  notifState();
  frApi("/api/push/test", {}).catch(() => frNote("Deneme bildirimi gönderilemedi. Biraz sonra tekrar dene.", true));
}

async function disableNativePush() {
  safeSet("sw-push", "off");
  const token = nativeToken();
  if (token) await frApi("/api/push/fcm-off", { token }).catch(() => {});
  notifState();
}

function notifState(note) {
  const btn = $("notifBtn"), hint = $("notifHint");
  if (!btn) return;
  const say = (t) => { hint.textContent = t || ""; hint.hidden = !t; };
  if (inApp) {
    // Eski APK (köprü yok) ya da sunucu henüz ayarlı değil.
    if (!pushNative) { btn.hidden = true; say("Bildirimler için uygulamayı güncelle: siteyi Chrome'da açıp \"Android uygulamasını indir\"e dokun."); return; }
    if (!fcmReady) { btn.hidden = true; say(""); return; }
    btn.hidden = false;
    const on = nativeAllowed() && safeGet("sw-push") === "on";
    btn.setAttribute("aria-pressed", String(on));
    $("notifText").textContent = on ? "Bildirimler açık" : "Bildirimleri aç";
    say(note || "");
    return;
  }
  if (!pushSupported) {
    btn.hidden = true;
    if (isIOS && !standalone) say("iPhone'da bildirim için: Safari'de Paylaş → Ana Ekrana Ekle, sonra oradan aç.");
    return;
  }
  btn.hidden = false;
  const on = Notification.permission === "granted" && safeGet("sw-push") === "on";
  btn.setAttribute("aria-pressed", String(on));
  $("notifText").textContent = on ? "Bildirimler açık" : "Bildirimleri aç";
  say(Notification.permission === "denied" ? "Bildirimler bu sitede engellenmiş. Tarayıcının site ayarlarından izin verebilirsin." : "");
}

async function enablePush() {
  if (pushNative) return enableNativePush();
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { notifState(); return; }
  const sub = await pushSubscription(true);
  await frApi("/api/push/subscribe", sub.toJSON());
  safeSet("sw-push", "on");
  notifState();
  frApi("/api/push/test", {}).catch(() => frNote("Deneme bildirimi gönderilemedi. Biraz sonra tekrar dene.", true));
}

async function disablePush() {
  if (pushNative) return disableNativePush();
  safeSet("sw-push", "off");
  try {
    const sub = await pushSubscription(false);
    if (sub) {
      await frApi("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch {}
  notifState();
}

// Çıkış yapılırken app.js çağırır.
async function pushSignOut() {
  if ((!pushSupported && !pushNative) || safeGet("sw-push") !== "on") return;
  await Promise.race([disablePush(), new Promise((r) => setTimeout(r, 2500))]);
}

// Açık bırakılmışsa aboneliği her açılışta sunucuya yeniden bildir
// (tarayıcı aboneliği yenilemiş ya da başka hesap girmiş olabilir).
async function syncPush() {
  if (pushNative) {
    // Firebase cihaz kaydı değişmiş olabilir; açıksa her açılışta yeniden bildir.
    if (!fcmReady || safeGet("sw-push") !== "on" || !nativeAllowed()) return;
    const token = nativeToken();
    if (token) frApi("/api/push/fcm", { token }).catch(() => {});
    return;
  }
  if (!pushSupported || Notification.permission !== "granted" || safeGet("sw-push") !== "on") return;
  try {
    const sub = await pushSubscription(true);
    await frApi("/api/push/subscribe", sub.toJSON());
  } catch {}
}

// ---------- Başlangıç ----------
function initFriends() {
  if (frStarted) return;
  frStarted = true;

  $("frMsg").setAttribute("role", "status");
  let adding = false;
  $("frAdd").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("frName").value.trim();
    if (!name) { $("frName").focus(); return; }
    // Çift dokunuşta ikinci istek "Zaten arkadaşsınız" deyip başarı yazısını silmesin.
    if (adding) return;
    adding = true;
    const btn = $("frAdd").querySelector("button");
    if (btn) btn.disabled = true;
    try {
      const d = await frApi("/api/friends/add", { name });
      $("frName").value = "";
      frNote(d.state === "friends" ? `${d.name} artık arkadaşın` : `${d.name} kullanıcısına istek gönderildi`);
      await loadFriends();
    } catch (err) {
      frNote(err.message, true);
    } finally {
      adding = false;
      if (btn) btn.disabled = false;
    }
  });
  $("frName").addEventListener("input", () => frNote(""));

  $("notifBtn").addEventListener("click", async () => {
    const btn = $("notifBtn");
    btn.disabled = true;
    try {
      if (btn.getAttribute("aria-pressed") === "true") await disablePush();
      else await enablePush();
    } catch { frNote(pushNative ? "Bildirim kaydı alınamadı. İnternetini kontrol edip tekrar dene." : "Bildirimler açılamadı. Tarayıcın desteklemiyor olabilir.", true); }
    btn.disabled = false;
  });

  notifState();
  syncPush();
  loadFriends();

  // Giriş ekranı açıkken listeyi taze tut: istekler, davetler, kim odada.
  clearInterval(frTimer);
  frTimer = setInterval(() => {
    if (document.visibilityState === "visible" && !$("join").hidden) loadFriends();
  }, 15000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !$("join").hidden) loadFriends();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data && e.data.type === "push") loadFriends();
    });
  }
}

// Odada menü açılınca listeyi tazele (kim çevrimiçi, kim başka odada).
for (const el of [$("people"), document.querySelector(".roomInfo")]) {
  if (el) el.addEventListener("click", () => { if (frStarted) loadFriends(); });
}
