// SyncWatch istemcisi. Video yerel dosyadan oynar; sunucuya yalnızca
// oynat/durdur/konum ve sohbet mesajları gider.
"use strict";

const $ = (id) => document.getElementById(id);
const video = $("video");

// Senkron ayarları
const HARD_SYNC = 1.0;        // bu kadar saniyeden fazla fark varsa direkt atla
const SOFT_SYNC = 0.15;       // bunun üstündeki küçük farkları hızla kapat
const RATE_NUDGE = 0.05;      // küçük farklar için hız değişimi (%5)
const RATE_NUDGE_BIG = 0.1;   // 0.5 sn üstü farklar için (%10)
const LOCAL_GRACE_MS = 1500;  // kendi eylemimizden sonra düzeltme yapma süresi

let ws = null;
let myName = "";
let roomId = "";
let reconnectDelay = 200;  // ilk deneme hemen; olmadıkça ikiye katlanır (en çok 5 sn)
let reconnectTimer = 0;

let clockOffset = 0;      // sunucu saati - yerel saat (ms)
let bestRtt = Infinity;

let state = null;         // { playing, position, serverTime }
let fileLoaded = false;
let unlocked = false;     // kullanıcı "Hazırım"a bastı mı / oynatma izinli mi
let expectPaused = true;  // programın beklediği durum; farklıysa kullanıcı yaptı
let ourSeek = false;
let localActionUntil = 0;
let ownPending = 0;       // sunucuya gönderilip yankısı henüz gelmemiş kendi eylemlerimiz
let ownAt = 0;            // onların sonuncusunun anı (sunucu saati)
let myFile = null;
let myFileObj = null;     // seçilen File; karşı taraf indirmek isterse buradan gönderilir
let myId = "";
let storageAvailable = false; // sunucuda dosya depolama (R2) açık mı
let shared = null;            // odaya yüklenmiş dosya { key, name, size, by }
let members = [];

const serverNow = () => Date.now() + clockOffset;

// ---------- Giriş ----------
// Odalara kısa bir kodla girilir (ör. K7P4QX). Karışmasın diye 0/O, 1/I/L yok.
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newRoomCode() {
  const a = new Uint32Array(6);
  crypto.getRandomValues(a);
  return [...a].map((n) => CODE_CHARS[n % CODE_CHARS.length]).join("");
}
// Yazılan kodu düzelt: boşluk/tire at, büyük harfe çevir. Eski davet
// linklerindeki oda adları (ör. film-gecesi-23) olduğu gibi kalır.
function normalizeCode(v) {
  const raw = String(v || "").trim();
  const c = raw.replace(/[\s-]+/g, "").toLocaleUpperCase("en");
  return /^[A-Z0-9]{4,10}$/.test(c) ? c : raw;
}

// ---------- Hesap ----------
// Önce oturum var mı bakılır; yoksa giriş/kayıt formu, varsa oda ekranı açılır.
(async function initAuth() {
  let me = null, trouble = false;
  const lead = $("joinLead"), leadText = lead.textContent;
  // Bütün betikler yüklenmeden giriş/oda ekranı kurulmasın (arkadaşlar, ana sayfa vb.
  // sonraki dosyalarda). Oturum sorusu index.html başında erkenden yola çıkar (swMeP).
  const domReady = document.readyState !== "loading" ? Promise.resolve()
    : new Promise((res) => document.addEventListener("DOMContentLoaded", res, { once: true }));
  let early = window.swMeP;
  window.swMeP = null;
  const ask = (async () => {
    // Sunucuya ulaşılamaması çıkış yapılmış demek değildir: giriş formu yerine yeniden denenir.
    for (let wait = 1000; ; wait = Math.min(wait * 2, 5000)) {
      try {
        const r = await (early || fetch("/api/auth/me", { cache: "no-store" }));
        early = null;
        const d = await r.json();
        if (r.ok || r.status === 401) return d;
      } catch {}
      early = null;
      trouble = true;
      // Sunucu yoksa son görülen ana sayfa da kalkar: "yeniden deneniyor" yazısı görünsün.
      if (typeof homePreviewCancel === "function") homePreviewCancel();
      lead.textContent = "Sunucuya ulaşılamadı, yeniden deneniyor…";
      await new Promise((res) => setTimeout(res, wait));
    }
  })();
  let done = false;
  ask.then(() => { done = true; });
  await domReady;
  // Yanıt gelmediyse bu arada son görülen ana sayfa çizilir (home.js homePreview).
  await Promise.resolve();
  if (!done && !trouble && typeof homePreview === "function") homePreview();
  me = await ask;
  lead.textContent = leadText;
  const pre = typeof homePreviewing === "function" ? homePreviewing() : "";
  if (me && me.ok) {
    if (pre && pre !== me.name) homePreviewCancel();
    startJoin(me.name);
    return;
  }
  if (pre) homePreviewCancel();
  if (typeof catSnapClear === "function") catSnapClear(); // oturum yok: son görülenler de silinsin
  showAuth(me && me.signupCode);
})();

function showAuth(needCode) {
  const form = $("authForm");
  let mode = "login"; // "login" | "register" | "forgot" (şifremi unuttum)
  form.hidden = false;
  $("joinLead").textContent = new URLSearchParams(location.search).get("oda")
    ? "Odaya girmek için önce giriş yap." : "Uzaktayken de aynı anda izleyin.";
  const last = safeGet("sw-user") || safeGet("sw-name") || "";
  $("authName").value = last;
  // TV'de yazı kutusuna kendiliğinden odaklanılmaz: ekran klavyesi açılıp telefonla giriş
  // kodunu (QR) örtüyordu. Odağı tv.js ana düğmeye koyar.
  if (!document.documentElement.classList.contains("tv")) (last ? $("authPass") : $("authName")).focus();
  const err = (t) => { $("authErr").textContent = t; $("authErr").hidden = !t; };
  const setMode = (m) => {
    mode = m;
    const reg = m === "register", forgot = m === "forgot";
    $("tabLogin").classList.toggle("on", !reg);
    $("tabRegister").classList.toggle("on", reg);
    $("tabLogin").setAttribute("aria-selected", String(!reg));
    $("tabRegister").setAttribute("aria-selected", String(reg));
    $("authTabs").hidden = forgot;
    $("authForgotHead").hidden = !forgot;
    $("authRecField").hidden = !forgot;
    $("authRec").required = forgot;
    $("authForgotHelp").hidden = !forgot;
    $("authForgot").hidden = reg;
    $("authForgot").textContent = forgot ? "Girişe dön" : "Şifreni mi unuttun?";
    $("authPassLabel").textContent = forgot ? "Yeni şifre" : "Şifre";
    $("authBtn").textContent = forgot ? "Şifreyi yenile" : reg ? "Hesap oluştur" : "Giriş yap";
    $("authPass").autocomplete = reg || forgot ? "new-password" : "current-password";
    $("authPass").placeholder = reg || forgot ? "En az 6 karakter" : "Şifren";
    $("authCodeField").hidden = !(reg && needCode);
    $("authCode").required = !!(reg && needCode);
    showPass(false);
    err("");
  };
  // Şifreyi göster / gizle (telefonda yanlış yazmayı azaltır). Mod değişince yeniden gizlenir.
  const eye = $("authEye");
  const showPass = (on) => {
    $("authPass").type = on ? "text" : "password";
    eye.setAttribute("aria-pressed", String(on));
    eye.setAttribute("aria-label", on ? "Şifreyi gizle" : "Şifreyi göster");
  };
  eye.addEventListener("pointerdown", (e) => e.preventDefault()); // odak yazı kutusunda kalsın
  eye.addEventListener("click", () => showPass($("authPass").type === "password"));
  $("tabLogin").addEventListener("click", () => setMode("login"));
  $("tabRegister").addEventListener("click", () => setMode("register"));
  $("authForgot").addEventListener("click", () => {
    setMode(mode === "forgot" ? "login" : "forgot");
    $("authPass").value = "";
    (mode === "forgot" ? ($("authName").value ? $("authRec") : $("authName")) : $("authPass")).focus();
  });
  form.addEventListener("input", () => err(""));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("authBtn");
    btn.disabled = true;
    btn.classList.add("busy");
    try {
      const forgot = mode === "forgot";
      const r = await fetch("/api/auth/" + (forgot ? "reset" : mode), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: $("authName").value.trim(), password: $("authPass").value,
          code: (forgot ? $("authRec") : $("authCode")).value.trim(),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) { err(d.error || "Bir sorun oldu, tekrar dene."); return; }
      safeSet("sw-user", d.name);
      form.hidden = true;
      $("authPass").value = "";
      $("authRec").value = "";
      startJoin(d.name);
      // Yeni hesap ya da yenilenen şifre: kurtarma kodunu bir kez göster (recover.js).
      if (d.recovery && typeof showRecoveryCode === "function") showRecoveryCode(d.recovery, forgot ? "reset" : "new");
    } catch {
      err("Sunucuya ulaşılamadı. İnternetini kontrol et.");
    } finally {
      btn.disabled = false;
      btn.classList.remove("busy");
    }
  });
}

$("logoutBtn").addEventListener("click", async () => {
  // Çıkış yapan cihaza artık bildirim gelmesin.
  if (typeof pushSignOut === "function") await pushSignOut();
  // Çerezi yalnızca sunucu silebilir: ulaşılamadıysa oturum hâlâ açıktır, çıkılmış gibi davranma.
  const ok = await fetch("/api/auth/logout", { method: "POST" }).then((r) => r.ok, () => false);
  if (!ok) { toast("Çıkış yapılamadı. İnternetini kontrol edip tekrar dene."); return; }
  try { sessionStorage.removeItem("sw-in"); } catch {}
  if (typeof catSnapClear === "function") catSnapClear(); // son görülen ana sayfa bu hesabındı
  location.replace(location.pathname + location.search);
});

function startJoin(name) {
  myName = name;
  if (typeof catSnapUse === "function") catSnapUse(name); // başka hesabın son görülenleri silinir
  $("whoName").textContent = name;
  $("joinForm").hidden = false;
  initJoin();
  if (typeof initFriends === "function") initFriends();
}

function initJoin() {
  const params = new URLSearchParams(location.search);
  const invited = normalizeCode(params.get("oda"));
  const missing = params.get("yok");
  const last = safeGet("sw-room");
  if (last && /^[A-Z0-9]{4,10}$/.test(last)) $("codeInput").placeholder = `Oda kodu (son: ${last})`;

  const err = (t) => { $("joinErr").textContent = t; $("joinErr").hidden = !t; };
  const noRoomText = (c) => `“${c}” kodlu bir oda bulunamadı. Kodu kontrol et ya da yeni oda oluştur.`;
  $("codeInput").addEventListener("input", () => err(""));

  // Odaya girmeden önce oda gerçekten var mı bak; yanlış yazılan kodla yeni oda açılmasın.
  let busy = false;
  async function joinExisting(code) {
    if (busy) return;
    busy = true;
    err("");
    const btns = document.querySelectorAll("#joinForm button");
    btns.forEach((b) => (b.disabled = true));
    let exists = true;
    try {
      const r = await fetch("/api/room?code=" + encodeURIComponent(code), { cache: "no-store" });
      if (r.ok) exists = !!(await r.json()).exists;
    } catch {}  // sunucuya sorulamadıysa bağlanmayı dene; sunucu yine de engeller
    btns.forEach((b) => (b.disabled = false));
    busy = false;
    if (!exists) {
      history.replaceState(null, "", location.pathname);
      $("createBlock").hidden = false;
      $("join").hidden = false;
      $("joinLead").textContent = "Uzaktayken de aynı anda izleyin.";
      $("codeInput").value = code;
      err(noRoomText(code));
      $("codeInput").focus();
      $("codeInput").select();
      return;
    }
    enterRoom(code);
  }

  $("createBtn").addEventListener("click", () => {
    if (!$("joinForm").reportValidity()) return;
    enterRoom(newRoomCode(), true);
  });
  $("joinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    let code = normalizeCode($("codeInput").value);
    if (!code && $("codeInput").placeholder.includes("son:")) code = safeGet("sw-room");
    if (!code) { err("Katılmak için oda kodunu yaz ya da yeni oda oluştur."); $("codeInput").focus(); return; }
    joinExisting(code);
  });

  if (missing) {
    // Bağlanırken sunucu "böyle bir oda yok" dedi.
    history.replaceState(null, "", location.pathname);
    $("codeInput").value = normalizeCode(missing);
    err(noRoomText(normalizeCode(missing)));
    return;
  }

  // Davet linkiyle gelindiyse (ya da sayfa yenilendiyse) sormadan odaya gir.
  if (invited) {
    $("createBlock").hidden = true;
    $("joinLead").textContent = `${invited} kodlu odaya giriliyor…`;
    let inRoom = null;
    try { inRoom = sessionStorage.getItem("sw-in"); } catch {}
    if (inRoom === invited) enterRoom(invited);
    else joinExisting(invited);
  }
}

let createRoom = false; // ilk bağlantıda odayı oluştur (yalnızca "Yeni oda oluştur" ile)
function enterRoom(code, create) {
  roomId = code;
  if (!myName || !roomId) return;
  createRoom = !!create;
  safeSet("sw-room", roomId);
  try { sessionStorage.setItem("sw-in", roomId); } catch {}
  history.replaceState(null, "", "?oda=" + encodeURIComponent(roomId));
  $("join").hidden = true;
  $("app").hidden = false;
  $("roomLabel").textContent = roomId;
  $("roomLabel").classList.toggle("code", /^[A-Z0-9]{4,10}$/.test(roomId));
  $("rcCode").textContent = roomId;
  document.title = roomId + " · SyncWatch";
  renderPeople();
  yoldaYukle();
  connect();
  if (crashedOpening) showCrashNotice(crashedOpening);
  // Sesli sohbet kendiliğinden açılmaz: isteyen mikrofon butonuna dokunup katılır.
}

// Bağlanılan oda sunucuda yok (yanlış kod ya da silinmiş oda): giriş ekranına dön.
function roomMissing() {
  try { sessionStorage.removeItem("sw-in"); } catch {}
  if (typeof voiceOn !== "undefined" && voiceOn) leaveVoice();
  if (ws) { ws.onclose = null; try { ws.close(1000, "noroom"); } catch {} }
  location.replace(location.pathname + "?yok=" + encodeURIComponent(roomId));
}

// Odadan çık: sesli sohbeti kapat, bağlantıyı kes, giriş ekranına dön.
// Sayfa baştan yüklenir ki video, aktarım ve bağlantılar temizce kapansın.
$("leaveBtn").addEventListener("click", () => {
  try { sessionStorage.removeItem("sw-in"); } catch {}
  if (typeof voiceOn !== "undefined" && voiceOn) leaveVoice();
  if (ws) { ws.onclose = null; try { ws.close(1000, "leave"); } catch {} }
  location.replace(location.pathname);
});

// Android uygulamasının içinde mi çalışıyoruz? (uygulama tarayıcı kimliğine bu eki koyar)
const nativeApp = / SyncWatchApp/.test(navigator.userAgent);
if (nativeApp) document.documentElement.classList.add("nativeApp");

// Windows uygulamasının içinde mi? (Aynı kabuk masaüstünde tarayıcı kimliğine ek koymaz;
// uygulamanın sayfaya verdiği köprüden anlaşılır.)
const desktopApp = !nativeApp && !!window.__TAURI_INTERNALS__;
if (desktopApp) document.documentElement.classList.add("desktopApp");

// Android ve Windows tarayıcısında uygulamayı indirme bağlantısını göster.
const WIN_APP_URL = "/indir/syncwatch-kurulum.exe";
const onWindows = /Windows NT/i.test(navigator.userAgent);
if (!nativeApp && /Android/i.test(navigator.userAgent)) $("getApp").hidden = false;
else if (!desktopApp && onWindows) {
  $("getApp").href = WIN_APP_URL;
  $("getApp").textContent = "Windows uygulamasını indir";
  $("getApp").hidden = false;
}

// ---------- Gösterilen ad ----------
// Dosya adı yerine film adı: katalog eşleşince (catalog.js filmLabelNow) TMDB adı,
// eşleşmeden önce ya da eşleşmezse dosya adının temizlenmiş hali.
// "Spider-Man.Brand.New.Day.2026.1080p.WEBRip.x264-[YTS].mp4" -> "Spider-Man Brand New Day (2026)"
let filmLabelNow = "";
let filmLabelFor = ""; // eşleşen dosyanın asıl adı (başka dosyaya eski ad yazılmasın)
const VIDEO_EXT = /\.(mp4|mkv|webm|avi|mov|m4v|ts|m2ts|mts|wmv|flv|mpg|mpeg|vob|3gp|ogv|asf|rm|rmvb|divx|m2t|tp|trp|mpe|m1v|m2v|3g2|3gpp|f4v|ogm|dv|mxf|wtv|nut|nsv|qt|mk3d|amv|y4m|vro)$/i;
function niceName(raw) {
  let n = String(raw || "").trim();
  if (!n) return "";
  const looksFile = VIDEO_EXT.test(n) || /[._](1080p|720p|2160p|480p|web|bluray|brrip|hdtv|x264|x265|h264|hevc)/i.test(n);
  if (!looksFile) return n;
  n = n.replace(VIDEO_EXT, "").replace(/\[[^\]]*\]|\([^)]*(rip|web|1080|720|2160|x26|yts|rarbg)[^)]*\)/gi, " ");
  n = n.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
  const ep = n.match(/^(.*?)\s*\bS(\d{1,2})\s*E(\d{1,3})\b/i) || n.match(/^(.*?)\s*\b(\d{1,2})x(\d{1,3})\b/i);
  if (ep && ep[1]) return `${ep[1].replace(/[\s-]+$/, "")} · ${+ep[2]}. sezon ${+ep[3]}. bölüm`;
  const yr = n.match(/^(.+?)\s*[(-]?\b((?:19|20)\d{2})\b[)]?(\s|$)/);
  if (yr && yr[1].length > 1) return `${yr[1].replace(/[\s-]+$/, "")} (${yr[2]})`;
  const cut = n.search(/\b(2160p|1080p|720p|480p|4k|uhd|web[- ]?dl|webrip|web|bluray|blu-ray|brrip|bdrip|dvdrip|hdtv|hdrip|x264|x265|h ?264|h ?265|hevc|aac|ac3|dts|proper|repack|extended|unrated)\b/i);
  return (cut > 1 ? n.slice(0, cut) : n).replace(/[\s-]+$/, "").trim() || String(raw);
}
const shownName = (raw) => (filmLabelNow && raw === filmLabelFor ? filmLabelNow : niceName(raw));

function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

$("rcCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(roomId); toast(`Oda kodu kopyalandı · ${roomId}`); }
  catch { window.prompt("Oda kodu:", roomId); }
});

// Davet et: menü açılır; link, oda kodu ve arkadaşı çağırma tek yerde.
const canShare = () => !!navigator.share && matchMedia("(pointer: coarse)").matches;
async function shareInvite() {
  const link = location.origin + location.pathname + "?oda=" + encodeURIComponent(roomId);
  try {
    if (canShare()) {
      await navigator.share({ title: "SyncWatch", text: `Birlikte izleyelim mi? Oda kodu: ${roomId}`, url: link });
      return;
    }
    await navigator.clipboard.writeText(link);
    toast(`Davet linki kopyalandı · oda kodu ${roomId}`);
  } catch (err) {
    if (err && err.name === "AbortError") return;
    window.prompt("Bu linki gönder:", link);
  }
}
function renderInviteMenu() {
  $("imShareTitle").textContent = canShare() ? "Davet linkini paylaş" : "Davet linkini kopyala";
  $("imCodeVal").textContent = roomId;
  if (typeof renderRoomFriends === "function") renderRoomFriends("inviteFriends", true);
}
function setInviteOpen(on) {
  $("inviteMenu").hidden = !on;
  $("copyLink").setAttribute("aria-expanded", String(on));
}
$("copyLink").addEventListener("click", (e) => {
  e.stopPropagation();
  const open = $("inviteMenu").hidden;
  closeMenus();
  if (open) { renderInviteMenu(); setInviteOpen(true); }
});
$("imShare").addEventListener("click", () => { setInviteOpen(false); shareInvite(); });
$("imCode").addEventListener("click", () => { setInviteOpen(false); $("rcCopy").click(); });

// ---------- Bağlantı ----------
// Sekmenin kimliği: bağlantı kısa süre kopup gelince sunucu aynı kişi olduğunu
// buradan anlar; film durmaz, sesli sohbet ve kamera kopmaz.
let clientId = newClientId(true);
function newClientId(keep) {
  let v = null;
  try { if (keep) v = sessionStorage.getItem("sw-cid"); } catch {}
  if (!v || !/^[a-z0-9]{8,32}$/.test(v)) {
    const a = new Uint8Array(8);
    crypto.getRandomValues(a);
    v = [...a].map((x) => x.toString(16).padStart(2, "0")).join("");
    try { sessionStorage.setItem("sw-cid", v); } catch {}
  }
  return v;
}
// Sayfa kapanırken sunucuya "bilerek çıktım" de: karşı taraf boşuna beklemesin.
window.addEventListener("pagehide", () => { if (ws) { try { ws.close(1000, "leave"); } catch {} } });

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}/ws?room=${encodeURIComponent(roomId)}&cid=${clientId}` + (createRoom ? "&create=1" : "");
  clearTimeout(reconnectTimer);
  reconnectTimer = 0;
  const sock = ws = new WebSocket(url);
  let opened = false;
  // Ağ yokken başlayan deneme dakikalarca asılı kalabiliyor; bırakıp yenisini dene.
  setTimeout(() => { if (ws === sock && sock.readyState === WebSocket.CONNECTING) dropSilent(); }, 10000);

  ws.onopen = () => {
    opened = true;
    lastHeard = Date.now();
    createRoom = false; // oda artık var; yeniden bağlanırken tekrar oluşturma
    setConn(true);
    reconnectDelay = 200;
    bestRtt = Infinity;
    rttSon = 0;
    ownPending = 0;
    for (let i = 0; i < 5; i++) setTimeout(sendPing, i * 200);
    if (myFile) send({ type: "file", file: myFile });
    subFlushed = !!offlineSub;
    const sub = offlineSub, off = offlineSubOff;
    offlineSub = offlineSubOff = null;
    if (sub) send(sub);
    if (off) send(off);
  };
  ws.onmessage = (e) => {
    if (ws !== sock) return; // bırakılmış eski bağlantıdan geç gelen mesaj
    lastHeard = Date.now();
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    onMessage(m);
  };
  ws.onclose = async (e) => {
    if (ws !== sock) return; // yerine yenisi açıldı
    // Ölü bağlantıya basılan oynat/durdur/sar karşıya ulaşmadı: kopukken yapılmış sayılır.
    if (ownPending > 0) offlineAt = Math.max(offlineAt, ownAt);
    ownPending = 0;
    setConn(false);
    // Sekme çoğaltılınca kimlik de kopyalanır; ikisi birbirini odadan atıp dururdu.
    // Yerini başkası aldıysa bu sekme yeni bir kimlikle girer.
    if (e.code === 4000) clientId = newClientId(false);
    // Hiç açılamadıysa oturum düşmüş olabilir: öyleyse giriş ekranına dön.
    if (!opened) {
      try {
        const ctl = new AbortController(); // ağ yoksa yanıt hiç gelmeyebilir
        const tm = setTimeout(() => ctl.abort(), 4000);
        const r = await fetch("/api/auth/me", { cache: "no-store", signal: ctl.signal });
        clearTimeout(tm);
        if (r.status === 401) { location.reload(); return; }
      } catch {}
      if (ws !== sock) return; // beklerken başka yoldan yeniden bağlanıldı
    }
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, reconnectDelay);
    // Ücretsiz sunucu uykudan uyanırken ilk denemeler başarısız olabilir;
    // bekleme süresini kısa tutuyoruz ki uyanır uyanmaz bağlanalım.
    reconnectDelay = Math.min(reconnectDelay * 2, 5000);
  };
}

// Bağlantı yokken yazılan teşhis satırları bağlanınca gönderilir.
const pendingDiag = [];
// Video açılırken sayfa kapanırsa (telefonda bellek yetmeyince sekme çöker)
// bir sonraki açılışta bunu kaydet ve kullanıcıya söyle.
const OPENING_KEY = "sw-opening";
let crashedOpening = null;
(() => {
  const v = safeGet(OPENING_KEY);
  if (!v) return;
  try { localStorage.removeItem(OPENING_KEY); } catch {}
  try {
    const o = JSON.parse(v);
    if (Date.now() - o.t < 15 * 60 * 1000) {
      crashedOpening = o;
      pendingDiag.push(`dosya ${String(o.name).slice(-40)} ${Math.round(o.size / 1048576)}MB: açılırken sayfa kapandı (${o.src}) | ${navigator.userAgent.slice(0, 160)}`);
    }
  } catch {}
})();

// Bağlantı yokken eklenen / kaldırılan altyazı kaybolmasın: sonuncusu bağlanınca gönderilir
// (kopukken yapılan oynat/durdur gibi, kopuk tarafın son eylemi geçerli olur).
let offlineSub = null, offlineSubOff = null;
let subFlushed = false;
// Kullanıcının bastığı şeyler: giderken bağlantının sağ olduğu da yoklanır (yokla).
const BASIS = /^(chat|play|pause|seek|countdown|readyAsk|readyOk)$/;
function send(m) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(m));
    if (m && BASIS.test(m.type)) yokla(1);
  }
  else if (m && (m.type === "subtitle" || m.type === "subClear")) { offlineSub = m; offlineSubOff = null; }
  else if (m && m.type === "subOffset") offlineSubOff = m;
}

let soloDrop = false;     // bağlantı koptuğunda odada başka kimse yoktu
let roomAlone = false;    // bağlanınca sunucu söyler: odada başka kimse yok
let firstState = false;   // bağlandıktan sonraki ilk oda durumu bekleniyor
let offlineAt = 0;        // bağlantı yokken yapılan son eylemin anı (sunucu saati)
let wasConnected = false;
let connected = false;
function setConn(ok) {
  connected = ok;
  if (ok && pendingDiag.length) setTimeout(() => { for (const t of pendingDiag.splice(0)) send({ type: "diag", text: t }); }, 500);
  const dot = $("connDot");
  dot.classList.toggle("ok", ok);
  dot.title = ok ? "Bağlı" : "Bağlantı bekleniyor";
  if (!ok && wasConnected) toast("Bağlantı koptu, yeniden bağlanıyor…");
  if (ok && wasConnected === "lost") toast("Yeniden bağlandı");
  wasConnected = ok ? true : (wasConnected ? "lost" : false);
  if (!ok && members.length) soloDrop = members.every((m) => m.id === myId);
  if (!ok) members = [];
  renderPeople();
}

function sendPing() { send({ type: "ping", t: Date.now() }); }
// Yarı açık bağlantı (Wi-Fi uyudu, telefon mobil veriye geçti, TV bekleme kipinden döndü):
// soket açık görünür ama hiçbir şey gelmez. Sorulup yanıt (ya da başka mesaj) gelmezse
// bırakılıp yeniden bağlanılır: bir tuşa basıldıysa ilk kaçan yanıtta, kendi hâlindeyken
// üst üste ikincide.
let lastHeard = Date.now();
function dropSilent() {
  const old = ws;
  if (!old || !old.onclose) return;
  // close() kapanış el sıkışmasını bekler; ölü bağlantıda hiç bitmeyebilir. Beklemeden devam et.
  const f = old.onclose;
  old.onclose = old.onmessage = old.onopen = null;
  try { old.close(4001, "sessiz"); } catch {}
  f({ code: 4001 });
}
let yokT = 0, yokAt = 0, yokHak = 0, yokGec = false;
let rttSon = 0; // son gecikmelerin yükseği (yavaşça söner)
// Film gidip gelirken hat dolar, yanıt saniyelerce gecikebilir: o zaman daha uzun beklenir.
function yokSure() {
  const dolu = (typeof uploads !== "undefined" && uploads.size) ||
    (typeof download !== "undefined" && download && download.state === "receiving") ||
    (typeof upload !== "undefined" && upload && upload.state === "uploading") ||
    (typeof siraAkiyor === "function" && siraAkiyor()) ||
    ws.bufferedAmount > 65536;
  return dolu ? 12000 : Math.min(12000, Math.max(4000, rttSon * 4));
}
function yokla(hak) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  // Yanıtı beklenen bir soru varsa süresi baştan başlamaz.
  if (yokT && lastHeard < yokAt) { yokHak = Math.min(yokHak, hak); return; }
  yokGec = false;
  yokSor(hak);
}
function yokSor(hak) {
  const sock = ws, sure = yokSure();
  yokHak = hak;
  yokAt = Date.now();
  sendPing();
  clearTimeout(yokT);
  yokT = setTimeout(() => {
    yokT = 0;
    if (ws !== sock || sock.readyState !== WebSocket.OPEN || lastHeard >= yokAt) return;
    // Sayfa donmuştu (ekran kilidi, arka plan): gelen yanıt henüz işlenmemiş olabilir, bir kez daha sor.
    if (!yokGec && Date.now() - yokAt > sure + 1500) { yokGec = true; yokSor(yokHak); return; }
    if (yokHak > 1) yokSor(yokHak - 1); else dropSilent();
  }, sure);
}
setInterval(() => yokla(2), 10000);
// Sekme öne gelince ya da ağ geri gelince beklemeden yokla: telefon kilitten
// açılınca bağlantı çoktan ölmüş olabilir. Kopuksa beklemeden yeniden bağlan.
let probeAt = 0;
function probeConn() {
  if (!roomId || !ws || Date.now() - probeAt < 3000) return;
  probeAt = Date.now();
  if (ws.readyState === WebSocket.CLOSED && reconnectTimer) { reconnectDelay = 200; connect(); return; }
  yokla(1);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") probeConn(); });
window.addEventListener("online", probeConn);

function onMessage(m) {
  switch (m.type) {
    case "pong": {
      const now = Date.now();
      const rtt = now - m.t;
      rttSon = Math.max(Math.min(rtt, 3000), rttSon * 0.7);
      // En düşük gecikmeli ölçüm en güvenilir olanıdır; ama zamanla saat
      // kayabileceği için eski en iyiyi yavaşça "eskitiyoruz".
      bestRtt = bestRtt * 1.05;
      if (rtt <= bestRtt) {
        bestRtt = rtt;
        clockOffset = m.serverTime - (m.t + rtt / 2);
      }
      break;
    }
    case "state":
      if (m.gecis && m.byId !== myId && typeof cwGecis === "function") cwGecis(m.gecis);
      // Bağlantı koptuğunda odada yalnızdık: sunucu filmi durdurdu ama burada
      // izlemeye devam edildi. Ya da kopukken durdurduk / sardık, sunucu bilmiyor.
      // İkisinde de odayı buraya al; yoksa film geri sarıp duruyor ya da
      // durdurduğumuz film kendiliğinden başlıyordu.
      if (firstState) {
        const mine = (soloDrop && roomAlone) || offlineAt > m.serverTime;
        firstState = soloDrop = false;
        offlineAt = 0;
        if (mine && fileLoaded && state) {
          hold = null;
          send({ type: state.playing ? "play" : "pause", position: expectedPosition() });
          break;
        }
      }
      // Sunucu yeniden başladıysa oda boş açılır (konum 0, durmuş). Bizde
      // izlenen bir şey varsa sıfıra atlamak yerine kendi konumumuzu
      // sunucuya geri yükleriz.
      if (m.fresh && fileLoaded && state && (state.playing || state.position > 0)) {
        const pos = expectedPosition();
        send({ type: state.playing ? "play" : "pause", position: pos });
        break;
      }
      // Bizim yüzümüzden beklenirken karşı taraf "devam et" dediyse eşik
      // bir sonraki gerçek takılmaya kadar aranmaz.
      if (hold && hold.id === myId && hold.buf && m.text === "play" && m.byId !== myId && typeof bufSkipNow === "function") bufSkipNow();
      // Yankısı gelmemiş kendi eylemimiz varken gelen durum sunucuda ondan önce
      // işlenmiştir ve bizimki üstüne yazacaktır: uygulanmaz. Arka arkaya ±10 /
      // sürükleme ya da aynı anda iki kişi sarınca video ileri geri zıplıyordu.
      if (Date.now() - localActionUntil > 3000) ownPending = 0; // kaybolan yankı sayacı kilitlemesin
      let echo = false;
      if (ownPending > 0) {
        const own = m.byId && m.byId === myId && /^(play|pause|seek)$/.test(m.text);
        if (own) ownPending--;
        if (ownPending > 0 || !own) break;
        echo = true;
      }
      state = { playing: !!m.playing, position: m.position || 0, serverTime: m.serverTime };
      if (echo) soloState = state; // video zaten orada
      hold = m.hold || null;
      if (m.by && (m.byId ? m.byId !== myId : m.by !== myName)) {
        const verb = { play: "oynattı", pause: "durdurdu", seek: "sardı" }[m.text];
        if (verb) toast(`${m.by} ${verb} · ${fmtTime(m.position || 0)}`);
        else if (m.text === "gone") toast(`${m.by} dönmedi · film onun kaldığı yerde durdu`);
        else if (m.text === "left") toast(`${m.by} ayrıldı · film durdu`);
      }
      stallReset();
      applyState(true);
      if (typeof renderRoomBar === "function") renderRoomBar();
      renderReadyText();
      if (typeof ilkMesaj === "function") ilkMesaj(m);
      break;
    case "holdEta":
      if (hold && hold.id === m.id) {
        hold.buf = true;
        hold.eta = m.eta;
        if (typeof renderRoomBar === "function") renderRoomBar();
      }
      break;
    case "chat": {
      const benim = m.fromId ? m.fromId === myId : m.from === myName;
      const p = benim || m.k ? chatArrived(m) : null;
      if (!p && m.k && gelenler.has(m.k)) break; // yeniden yollanan mesajın ikinci yankısı
      if (Number(m.time) > lastChatT) lastChatT = Number(m.time);
      addChat(m.from, m.text, benim || !!p, m.time, false, p);
      break;
    }
    case "history":
      subFlushed = false; // bağlanınca gelen oda bilgileri bitti
      // Odaya girince (ya da bağlantı geri gelince) eski / kaçırılan mesajlar.
      for (const c of m.items || []) {
        const t = Number(c.time) || 0;
        const p = c.from === myName ? chatArrived(c, t) : null;
        if (t <= lastChatT && !p) continue;
        lastChatT = Math.max(lastChatT, t);
        addChat(c.from, c.text, c.from === myName, t, true, p);
      }
      resendChats();
      break;
    case "gelecek":
      if (typeof onGelecek === "function") onGelecek(m);
      break;
    case "film":
      if (typeof onFilmShown === "function") onFilmShown(m);
      break;
    case "list":
      if (typeof onListMessage === "function") onListMessage(m);
      break;
    case "ready":
      ask = m.ask || null;
      if (typeof renderRoomBar === "function") renderRoomBar();
      if (typeof ilkMesaj === "function") ilkMesaj(m);
      break;
    case "system":
      // Kendi "odaya katıldı" satırın sohbeti kalabalıklaştırmasın.
      if (m.text === `${myName} odaya katıldı`) break;
      addSystem(m.text);
      break;
    case "noroom":
      roomMissing();
      return;
    case "welcome":
      // Yeniden bağlanınca sunucu yeni kimlik verir; eski kimlikle kurulan
      // ses bağlantıları karşı tarafta kapanır, burada da baştan kurulsun.
      if (myId && myId !== m.id && typeof resetVoicePeers === "function") resetVoicePeers();
      if (myId && myId !== m.id && typeof resetCamPeers === "function") resetCamPeers();
      myId = m.id;
      roomAlone = !!m.alone;
      firstState = true;
      ask = null; // kopukken bitmiş olabilir; sürüyorsa sunucu hemen ardından yeniden yollar
      // resumed: sunucu kopmadan önceki kaydı sürdürüyor; kopukken kapatılanları da bildir.
      if (typeof camOn !== "undefined" && (camOn || m.resumed)) send({ type: "cam", on: camOn });
      if (m.resumed && !myFile) send({ type: "file", file: null });
      storageAvailable = !!m.storage;
      if (typeof aiAvailable !== "undefined") aiAvailable = !!m.ai;
      // Sesli sohbet bağlantıdan önce açıldıysa (ya da yeniden bağlandıysak) bildir.
      if (typeof voiceOn !== "undefined" && (voiceOn || m.resumed)) send({ type: "voice", on: voiceOn });
      shared = m.shared || null;
      if (typeof renderOffer === "function") { renderOffer(); renderUploadUi(); }
      break;
    case "shared":
      shared = m.shared || null;
      if (typeof renderOffer === "function") { renderOffer(); renderUploadUi(); }
      break;
    case "signal":
      if (m.data && typeof m.data.kind === "string" && m.data.kind.startsWith("v-")) {
        if (typeof handleVoiceSignal === "function") handleVoiceSignal(m);
      } else if (m.data && typeof m.data.kind === "string" && m.data.kind.startsWith("c-")) {
        if (typeof handleCamSignal === "function") handleCamSignal(m);
      } else if (m.data && typeof m.data.kind === "string" && m.data.kind.startsWith("s-")) {
        if (typeof handleSiraSignal === "function") handleSiraSignal(m);
      } else if (typeof handleSignal === "function") handleSignal(m);
      break;
    case "subClear":
      // Bağlanınca sunucu odada altyazı olmadığını söyler (quiet): kopukken
      // kaldırılmış olabilir. Ekranda bir şey yoksa dokunma, "kaldırdı" da deme.
      if (m.quiet) {
        if (subFlushed) break; // kopukken eklediğimiz altyazı az önce gönderildi, yankısı gelecek
        if (typeof setSubs === "function" && typeof subName !== "undefined" && (subName || subCues.length)) setSubs("", [], 0);
        break;
      }
    // falls through
    case "subtitle":
    case "subOffset":
    case "subAuto":
      if (typeof onSubMessage === "function") onSubMessage(m);
      break;
    case "react":
      if (typeof onReact === "function") onReact(m);
      break;
    case "cak":
      if (typeof sitCak === "function") sitCak(m);
      break;
    case "lean":
      if (typeof sitLean === "function") sitLean(m);
      break;
    case "intro":
      if (typeof onIntroMessage === "function") onIntroMessage(m);
      break;
    case "pos":
      if (typeof onPos === "function") onPos(m);
      break;
    case "link":
      if (typeof onLinkMessage === "function") onLinkMessage(m);
      break;
    case "torrent":
    case "tprog":
      if (typeof onTorrentMessage === "function") onTorrentMessage(m);
      break;
    case "ask":
      // Karşı taraf kendi videosunu izlemek istiyor.
      if (m.fromId !== myId) {
        toast(`${m.from} “${m.file && m.file.name}” izlemek istiyor`);
        checkFiles();
      }
      break;
    case "presence": {
      const wasAway = new Set(members.filter((x) => x.away).map((x) => x.id));
      members = m.members || [];
      if (typeof cwAyriBak === "function") cwAyriBak();
      if (typeof roomRecsRefresh === "function") roomRecsRefresh();
      // Kopan / geri gelen kişiyi haber ver (kısa kopmada film durmaz).
      // Köşedeki karakterler görünürken bunu onlar gösterir (el ele, oturan.js).
      const sitSees = typeof sitShown === "function" && sitShown();
      for (const x of members) {
        if (x.id === myId || sitSees) continue;
        if (x.away && !wasAway.has(x.id)) toast(`${x.name}: bağlantı koptu, bekleniyor…`);
        if (!x.away && wasAway.has(x.id)) toast(`${x.name} geri geldi`);
      }
      renderPeople();
      checkFiles();
      renderReadyText();
      if (typeof onVoicePresence === "function") onVoicePresence();
      if (typeof onCamPresence === "function") onCamPresence();
      if (typeof renderOffer === "function") renderOffer();
      if (typeof renderTorrent === "function") renderTorrent();
      if (typeof renderRoomBar === "function") renderRoomBar();
      if (typeof ilkMesaj === "function") ilkMesaj(m);
      break;
    }
  }
}

// ---------- Oynatma senkronu ----------
function expectedPosition() {
  if (!state) return 0;
  if (!state.playing) return state.position;
  return state.position + (serverNow() - state.serverTime) / 1000;
}

function doPlay() {
  expectPaused = false;
  const p = video.play();
  if (p && p.catch) {
    p.catch((err) => {
      // İzin sorunu değil: video daha başlamadan durduruldu ya da kaynak yeniden
      // açılıyor (inerken izleme). "Hazırım" ekranı çıkmasın, senkron döngüsü sürdürür.
      if (err && (err.name === "AbortError" || err.name === "NotSupportedError")) return;
      // Tarayıcı izin vermedi (özellikle iPhone): kullanıcıdan dokunuş iste.
      expectPaused = true;
      unlocked = false;
      $("readyOverlay").hidden = false;
    });
  }
}

function doPause() {
  expectPaused = true;
  video.pause();
}

function doSeek(t) {
  ourSeek = true;
  soloState = state;
  video.currentTime = Math.max(0, t);
  // Senkron için yaptığımız atlama "video ilerliyor" sayılmasın (bkz. takılma).
  stallT = video.currentTime;
}

// Yalnız izlerken film takılırsa oda saati videoyu bekler: yetişilecek kimse yok.
// Yoksa saat ilerliyor, "geridesin" uyarısı çıkıyor ve veri gelince film ileri
// atlıyordu. Video toparlanınca (ya da biri dosyasını açınca) yeni konum odaya gider.
// soloState: videonun yakalamış olduğu durum; yeni gelen duruma her zaman atlanır.
let soloState = null;
let soloLate = false;
const soloWatch = () => (connected ? members.length > 0 : soloDrop) && !members.some((m) => m.id !== myId && m.file);
// Karşı taraf sıradaki bölüme geçti, burada eski bölüm açık (devam.js): odanın konumu
// başka dosyaya ait, bu videoya uygulanmaz; buradaki eylemler de odaya gitmez.
const ayriDosya = () => typeof cwAyri === "function" && cwAyri();
function soloWait() {
  if (ayriDosya()) return;
  if (!fileLoaded || !state || !unlocked) return;
  const late = expectedPosition() - video.currentTime;
  if (Math.abs(late) <= HARD_SYNC) { if (!soloLate) soloState = state; }
  else if (late > 0 && state === soloState && state.playing && !video.paused && video.readyState > 0 && soloWatch()) {
    state = soloState = { playing: true, position: video.currentTime, serverTime: serverNow() };
    soloLate = true;
  }
  if (!soloLate) return;
  if (state !== soloState) soloLate = false;
  else if (connected && members.length && ((!video.seeking && video.readyState >= 3) || !soloWatch())) localAction("seek");
}

function applyState(force) {
  if (!fileLoaded || !state || !unlocked) return;
  if (ayriDosya()) return;
  if (!force && Date.now() < localActionUntil) return;
  if (video.seeking) return;

  // Geri sayım sürüyor: başlangıç anına kadar durmuş bekle.
  if (state.playing && serverNow() < state.serverTime) {
    if (!video.paused) doPause();
    if (Math.abs(video.currentTime - state.position) > 0.05) doSeek(state.position);
    setTimeout(() => applyState(true), Math.max(0, state.serverTime - serverNow()) + 5);
    return;
  }

  const target = expectedPosition();
  const dur = video.duration || Infinity;

  if (state.playing && target >= dur) {
    // Video saatten biraz geride olabilir: son anını oynatıp kendisi bitsin. Burada
    // durdurulursa "ended" gelmez, oda da hâlâ oynuyor görünür.
    if (!video.paused && dur - video.currentTime > HARD_SYNC) doPause();
    return;
  }

  // Durmuşken başlıyorsak önce odanın konumuna otur: karşı taraf ağ gecikmesi
  // kadar önde başlamış olur, hızla yetişmek birkaç saniye sürüyordu.
  if (state.playing && video.paused) {
    if (Math.abs(video.currentTime - target) > SOFT_SYNC) doSeek(target);
    doPlay();
  }
  if (!state.playing && !video.paused) doPause();

  const diff = video.currentTime - target;
  // YouTube konumu kare kare değil yaklaşık bildirir; durmuşken boşuna sarmasın.
  const pauseTol = typeof linkMode !== "undefined" && linkMode === "youtube" ? 0.4 : 0.05;
  if (Math.abs(diff) > HARD_SYNC || (!state.playing && Math.abs(diff) > pauseTol)) {
    doSeek(target);
    video.playbackRate = 1;
  } else if (state.playing && Math.abs(diff) > SOFT_SYNC) {
    const nudge = Math.abs(diff) > 0.5 ? RATE_NUDGE_BIG : RATE_NUDGE;
    video.playbackRate = diff > 0 ? 1 - nudge : 1 + nudge;
  } else {
    video.playbackRate = 1;
  }
  setSync(Math.abs(diff) <= 0.5);
}
setInterval(() => { soloWait(); applyState(false); }, 500);

// ---------- Takılma: karşı tarafı beklet ----------
// Film oynaması gerekirken bu cihazda ilerlemiyorsa (yükleniyor, cihaz
// yetişemiyor) odaya haber verilir: herkes burada bekler, video toparlanınca
// birlikte devam edilir. Böylece takılan taraf ileri atlayıp arayı kaçırmaz.
const STALL_MS = 2500;
let hold = null;            // { id, name }: kimin yüzünden bekleniyor
let ask = null;             // { id, name, ok }: "hazır mısın" sorusu
let stallT = 0, stallAt = Date.now(), stallSent = 0, stallOk = 0, holdEtaAt = 0;
function stallReset() { stallAt = Date.now(); stallT = video.currentTime; }
setInterval(() => {
  const now = Date.now();
  const t = video.currentTime;
  const running = fileLoaded && unlocked && !ayriDosya() && connected && state && state.playing &&
    serverNow() > state.serverTime + 500 && expectedPosition() < (video.duration || Infinity) - 1;
  const moved = Math.abs(t - stallT) > 0.05;
  if (!running || (moved && !video.paused && !video.seeking)) { stallAt = now; stallT = t; }
  else if (moved) stallT = t;
  // Film inerken izleniyorsa (buffer.js): eşik sorulur. gate null ise yok.
  const gate = typeof bufGate === "function" ? bufGate() : null;
  const short = gate && !gate.ok;
  const others = members.some((m) => m.id !== myId && m.file && !m.away);
  const stuck = now - stallAt > STALL_MS;
  // Oynatma yeni başladıysa (ya da sarıldıysa) ve inen kısım sonuna kadar
  // yetmeyecekse takılmayı beklemeden odayı beklet.
  const early = short && state && serverNow() - state.serverTime < 4000 && now - bufPassAt > 15000;
  if (running && !hold && (stuck || early) && now - stallSent > 4000 && others) {
    stallSent = now;
    if (stuck && typeof bufOnStall === "function") bufOnStall();
    const g = stuck && typeof bufGate === "function" ? bufGate() : gate;
    const m = { type: "stall", on: true, position: stuck ? t : expectedPosition() };
    if (g && !g.ok) { m.buf = true; if (g.eta != null) m.eta = g.eta; }
    send(m);
  }
  // Bekleme bizim yüzümüzdense: video oynamaya hazır olunca (ve inen kısım
  // yetince) bırak.
  if (hold && hold.id === myId) {
    const ready = video.readyState >= 3 && !video.seeking && !short;
    stallOk = ready ? stallOk + 1 : 0;
    if (stallOk >= 2 && now - stallSent > 1500) {
      stallOk = 0;
      if (gate) bufPassAt = now;
      send({ type: "stall", on: false });
    } else if (short && now - holdEtaAt > 5000) {
      // Tahmini süreyi odaya güncelle.
      holdEtaAt = now;
      const m = { type: "stall", on: true, buf: true, position: state ? state.position : t };
      if (gate.eta != null) m.eta = gate.eta;
      send(m);
    }
  } else stallOk = 0;
}, 500);

function setSync(ok) {
  const el = $("syncState");
  const others = members.filter((m) => m.id !== myId).length;
  if (!others) {
    el.className = "syncState";
    el.textContent = "Yalnız izliyorsun";
    return;
  }
  el.className = "syncState " + (ok ? "ok" : "wait");
  el.textContent = ok ? "Senkron" : "Eşitleniyor…";
}

// Kullanıcının kendi eylemi: sunucuya bildir ve yerel durumu hemen güncelle.
// Eylemin anı (sunucu saatiyle) da gider: sunucu konumu o ana göre yazar, karşı
// taraf ağ gecikmesi kadar geride kalmaz. Saat farkı henüz ölçülmediyse gönderilmez.
function localAction(type) {
  if (ayriDosya()) return;
  const position = video.currentTime;
  const playing = type === "play" ? true : type === "pause" ? false : (state ? state.playing : false);
  const at = serverNow();
  state = soloState = { playing, position, serverTime: at };
  soloLate = false;
  localActionUntil = Date.now() + LOCAL_GRACE_MS;
  if (!ws || ws.readyState !== WebSocket.OPEN) { offlineAt = at; return; }
  ownPending++;
  ownAt = at;
  send(bestRtt < 5000 ? { type, position, at: Math.round(at) } : { type, position });
}

video.addEventListener("play", () => {
  if (!fileLoaded) return;
  if (expectPaused) { expectPaused = false; localAction("play"); }
});
video.addEventListener("pause", () => {
  if (!fileLoaded) return;
  if (!expectPaused) { expectPaused = true; localAction("pause"); }
});
// Kullanıcının sarması "seeking" anında gönderilir (seeked'i beklemek büyük
// dosyada / akışta karşı tarafa yarım saniyeye varan gecikme ekliyordu).
// YouTube'da konum seekTo'dan sonra okunabildiği için orada seeked beklenir.
const ytShim = () => typeof linkMode !== "undefined" && linkMode === "youtube";
video.addEventListener("seeking", () => {
  if (!fileLoaded || ytShim()) return;
  if (ourSeek) { ourSeek = false; return; }
  localAction("seek");
});
video.addEventListener("seeked", () => {
  if (!fileLoaded || !ytShim()) return;
  if (ourSeek) { ourSeek = false; return; }
  localAction("seek");
});

// "Hazırım" altındaki yazı odanın durumuna göre: film oynuyorsa dokununca katılırsın.
function renderReadyText() {
  const el = $("readyText");
  if (!el || $("readyOverlay").hidden) return;
  const others = members.some((m) => m.id !== myId);
  const ilk = typeof ilkYazi === "function" ? ilkYazi() : ""; // birlikte.js
  if (ilk) { if (el.textContent !== ilk) el.textContent = ilk; return; }
  el.textContent = state && state.playing && others ? "Film oynuyor · dokununca sen de katılırsın"
    : others ? "Herkes hazır olunca biri oynatsın." : "Karşı taraf gelince birlikte devam edersiniz.";
}
new MutationObserver(renderReadyText).observe($("readyOverlay"), { attributes: true, attributeFilter: ["hidden"] });

$("readyBtn").addEventListener("click", () => {
  unlocked = true;
  $("readyOverlay").hidden = true;
  const ilk = typeof ilkBas === "function" && ilkBas(); // film ilk kez başlayacak (birlikte.js)
  if (!ilk && ask && ask.id !== myId && !ask.ok.includes(myId)) send({ type: "readyOk" });
  // Dokunuş anında bir kez oynatıp hemen durdurmak iOS'ta kilidi açar.
  expectPaused = false;
  const p = video.play();
  const finish = () => {
    if (!state || !state.playing) doPause();
    applyState(true);
  };
  if (p && p.then) p.then(finish, finish); else finish();
});

// ---------- Dosyalar ----------
// Dosya açılamadı / ses çalınamıyor uyarısı: başka bildirimler silmesin diye
// dosyaya bağlı tutulur, yeni dosya seçilince kalkar.
let codecWarn = null;
function setCodecWarn(text, file, action) { codecWarn = { text, file, action }; showNotice(text, action); }
function loadFile(f) {
  if (!f) return;
  if (!f.size) {
    openDiag(f, "boş dosya");
    showNotice(`“${f.name}” boş (0 B). Dosya düzgün inmemiş ya da kopyalanmamış, tekrar indirmeyi dene.`);
    return;
  }
  if (typeof onLocalFileOpened === "function") onLocalFileOpened();
  codecWarn = null;
  safeSet(OPENING_KEY, JSON.stringify({ name: f.name, size: f.size, src: f._src || "", t: Date.now() }));
  openDiag(f, `açılıyor (${f._src || "-"})`);
  const prev = myFileObj;
  if (prev) savePos(prev, video.currentTime);
  const prevLink = prev ? null : myFile; // linkten / akıştan geçiliyor
  if (typeof readyNote !== "undefined") readyNote = null;
  fileLoaded = false;
  unlocked = false;
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = URL.createObjectURL(f);
  $("videoWrap").classList.remove("empty");
  $("placeholder").hidden = true;
  $("fileBar").hidden = false;
  $("fileName").textContent = shownName(f.name);
  $("fileName").title = f.name;
  if (typeof catalogMatch === "function") catalogMatch(f.name);

  let done = false;
  const ext = (f.name.match(/\.([^.]+)$/) || [, ""])[1].toLowerCase();
  const finish = () => {
    if (done) return;
    done = true;
    try { localStorage.removeItem(OPENING_KEY); } catch {}
    clearTimeout(stallTimer);
    video.removeEventListener("error", onError);
    // Görüntü çözülemediyse (ör. HEVC) ekran siyah kalır, yalnızca ses gelir.
    if (!video.videoWidth && !video.videoHeight) {
      openDiag(f, "görüntü yok");
      fail(videoCodecMsg(ext));
      return;
    }
    openDiag(f, `açıldı ${video.videoWidth}x${video.videoHeight} ${Math.round(video.duration)}sn`);
    onMeta();
  };
  const onLoaded = () => {
    if (done) return;
    // Tarayıcıda kaydedilmiş webm'lerde süre yazmaz (Infinity): sona atlayıp
    // gerçek süreyi öğrenip başa dönüyoruz, yoksa ilerleme çubuğu çalışmaz.
    if (!isFinite(video.duration)) {
      const restore = () => {
        video.removeEventListener("durationchange", onDur);
        clearTimeout(durTimer);
        // Başa dönüş bitmeden odaya "seek" gitmesin: seeked'i bekle.
        video.addEventListener("seeked", finish, { once: true });
        video.currentTime = 0;
      };
      const onDur = () => { if (isFinite(video.duration)) restore(); };
      const durTimer = setTimeout(restore, 8000);
      video.addEventListener("durationchange", onDur);
      video.currentTime = 1e101;
      return;
    }
    finish();
  };
  const onMeta = () => {
    fileLoaded = true;
    // Oynarken dosya değişince video "pause" olayı olmadan durur; eski beklenti kalırsa
    // ilk "play" bizim yaptığımız sayılıp odaya bildirilmez, film hemen geri dururdu.
    if (video.paused) expectPaused = true;
    myFile = { name: f.name, size: f.size, duration: video.duration || 0 };
    myFileObj = f;
    $("cTitle").textContent = shownName(f.name); // oynatıcının üstündeki ad (player.js bundan önce çalışır)
    if ($("saveLink")._file !== f) $("saveLink").hidden = true; // kaydet linki eski dosyada kalmasın
    rememberFile(f);
    // Başka bir dosyadan geçildiyse ve bu dosyayı odada izleyen yoksa odayı
    // bu dosyanın kaldığı yere al (durmuş). Biri zaten izliyorsa ona katıl.
    const watched = members.some((m) => m.id !== myId && sameFile(m.file, myFile));
    const changed = prev ? fileKey(prev) !== fileKey(f) : !!prevLink && !sameFile(prevLink, myFile);
    if (changed && !watched) {
      const pos = loadPos(f);
      send({ type: "pause", position: pos, gecis: f.name });
      if (pos > 5) toast(`Kaldığın yerden: ${fmtTime(pos)}`);
    }
    if (typeof renderOffer === "function") { renderOffer(); renderUploadUi(); }
    send({ type: "file", file: myFile });
    if (typeof onMyFileChanged === "function") onMyFileChanged();
    if (typeof onSubVideoReady === "function") onSubVideoReady();
    $("readyOverlay").hidden = false;
    checkFiles();
    watchAudio(f, ext);
  };
  const fail = (msg) => {
    done = true;
    try { localStorage.removeItem(OPENING_KEY); } catch {}
    clearTimeout(stallTimer);
    video.removeEventListener("loadedmetadata", onLoaded);
    video.removeEventListener("error", onError);
    video.removeAttribute("src");
    video.load();
    // Başka bir dosyadan geçerken açılamadıysa önceki videoya geri dön.
    if (prev && prev !== f) {
      loadFile(prev);
      setCodecWarn(msg, prev);
      return;
    }
    myFile = null;
    myFileObj = null;
    send({ type: "file", file: null });
    $("videoWrap").classList.add("empty");
    $("placeholder").hidden = false;
    $("fileBar").hidden = true;
    setCodecWarn(msg, null);
  };
  const onError = () => {
    if (done) return;
    const e = video.error;
    openDiag(f, `hata ${e && e.code} ${e && e.message}`);
    fail(openErrorMsg(ext, e));
  };
  // Hiçbir olay gelmezse (bozuk/çok garip dosya) sonsuza kadar bekleme.
  const stallTimer = setTimeout(() => {
    if (done) return;
    openDiag(f, "zaman aşımı");
    fail("Bu dosya açılamadı (tarayıcı okuyamadı). Dosyayı MP4'e çevirip tekrar dene.");
  }, 25000);
  video.addEventListener("loadedmetadata", onLoaded, { once: true });
  video.addEventListener("error", onError, { once: true });
}

// Açık videoyu kapat (ör. film bitince indirilen kopya silindiğinde): oda boş
// video ekranına döner, dosya "son açtıkların" listesinden de çıkar.
function closeMyFile() {
  const f = myFileObj;
  if (!f) return;
  const i = recentFiles.indexOf(f);
  if (i >= 0) recentFiles.splice(i, 1);
  try { localStorage.removeItem("sw-pos:" + fileKey(f)); } catch {}
  myFile = null;
  myFileObj = null;
  fileLoaded = false;
  codecWarn = null;
  if (video.src) URL.revokeObjectURL(video.src);
  video.removeAttribute("src");
  video.load();
  const a = $("saveLink");
  if (a._file === f) {
    if (a.href && a.href.startsWith("blob:")) URL.revokeObjectURL(a.href);
    a.removeAttribute("href");
    a._file = null;
    a.hidden = true;
  }
  send({ type: "file", file: null });
  $("videoWrap").classList.add("empty");
  $("placeholder").hidden = false;
  $("fileBar").hidden = true;
  $("readyOverlay").hidden = true;
  checkFiles();
}

// Video açılırken sekme kapandıysa: indirilen kopya telefonda (OPFS) duruyor.
// İndirilenler'e kaydedilebilsin ki telefonun kendi oynatıcısıyla da açılsın.
async function opfsCopy(o) {
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("indirilenler");
    const h = await dir.getFileHandle(`${o.size}-${String(o.name).replace(/[\\/:*?"<>|]/g, "_")}`);
    const f = await h.getFile();
    if (f.size !== o.size) return null;
    // Depodaki ad "boyut-ad" biçiminde; kullanıcıya ve odaya asıl ad gitsin.
    const g = new File([f], o.name, { type: f.type });
    g._opfsName = h.name;
    return g;
  } catch { return null; }
}
async function showCrashNotice(o) {
  const copy = o.src === "indirme" ? await opfsCopy(o) : null;
  const text = `“${o.name}” açılırken sayfa kapandı. Telefonun belleği bu videoyu tarayıcıda açmaya yetmemiş olabilir; diğer uygulamaları kapatıp tekrar dene.`
    + (copy ? " Dosya telefonda hazır, tekrar indirmen gerekmez." : "");
  const actions = copy ? [
    { label: "Tekrar aç", onClick: () => { copy._src = "indirme"; loadFile(copy); } },
    { label: "İndirilenler'e kaydet", alt: true, onClick: () => {
      // Android uygulaması: blob linki inmez, uygulamanın köprüsüyle kaydet.
      if (window.SyncWatchNative && typeof saveToPhone === "function") { saveToPhone(copy); return; }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(copy);
      a.download = o.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast("İndirilenler klasörüne kaydediliyor…");
    } },
  ] : undefined;
  setCodecWarn(text, null, actions);
}

// Bilgisayarda seçilen dosyaların tutamaçları (Chrome/Edge) saklanır: sayfa
// yenilense de aynı film odada açıldığında yeniden seçmeye gerek kalmaz.
function handleDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("sw-files", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("h");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function saveHandle(f) {
  if (!f || !f._handle || !window.indexedDB || /\.(srt|vtt|ass|ssa)$/i.test(f.name)) return;
  try {
    const db = await handleDb();
    const tx = db.transaction("h", "readwrite");
    const st = tx.objectStore("h");
    st.put({ name: f.name, size: f.size, handle: f._handle, t: Date.now() }, String(f.size));
    // En fazla 30 dosya tutulsun.
    const all = await new Promise((r) => { const q = st.getAll(); q.onsuccess = () => r(q.result || []); q.onerror = () => r([]); });
    if (all.length > 30) {
      all.sort((a, b) => a.t - b.t);
      for (const x of all.slice(0, all.length - 30)) st.delete(String(x.size));
    }
  } catch {}
}
async function findHandle(size) {
  if (!window.indexedDB || !window.showOpenFilePicker) return null;
  try {
    const db = await handleDb();
    return await new Promise((r) => {
      const q = db.transaction("h").objectStore("h").get(String(size));
      q.onsuccess = () => r(q.result || null);
      q.onerror = () => r(null);
    });
  } catch { return null; }
}

// ---------- Kodek sorunları ----------
const IS_SAFARI = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);
function openDiag(f, text) {
  try { send({ type: "diag", text: `dosya ${f.name.slice(-40)} ${f.type || "-"} ${Math.round(f.size / 1048576)}MB: ${text} | ${navigator.userAgent.slice(0, 160)}` }); } catch {}
}
function openErrorMsg(ext, e) {
  if (ext === "mkv" && IS_SAFARI) return "Safari MKV dosyalarını açamıyor. Chrome ya da Edge ile açarsan oynar.";
  if (ext === "webm" && IS_SAFARI) return "Safari bu webm dosyasını açamıyor. Chrome, Edge ya da Firefox ile açarsan oynar.";
  if (e && e.code === 4) return "Bu dosyanın görüntü biçimi tarayıcıda desteklenmiyor. Chrome ya da Edge'in güncel sürümünü dene, olmazsa MP4'e (H.264) çevir.";
  return "Bu dosya tarayıcıda açılamadı. Dosyayı MP4'e çevirip tekrar dene.";
}
function videoCodecMsg(ext) {
  return "Bu videonun görüntüsü bu cihazda çözülemedi (yedek oynatıcı da açamadı). "
    + "Dosya bozuk olabilir; olmazsa dosyayı H.264 MP4'e çevir.";
}

// MKV/MP4'teki ses kodeğini dosyanın başından/sonundan bulur. Tarayıcılar
// AC3, E-AC3, DTS ve TrueHD sesi çalamaz: video oynar ama ses gelmez.
async function badAudioCodec(f) {
  const mkv = /\.(mkv|webm)$/i.test(f.name);
  const names = mkv
    ? { "A_AC3": "AC3", "A_EAC3": "E-AC3", "A_DTS": "DTS", "A_TRUEHD": "TrueHD",
      "A_MPEG/L2": "MP2", "A_ALAC": "ALAC", "A_MS/ACM": "WMA", "A_TTA1": "TTA", "A_WAVPACK4": "WavPack", "A_REAL": "RealAudio" }
    : { "ac-3": "AC3", "ec-3": "E-AC3", "dtsc": "DTS", "dtsh": "DTS", "dtsl": "DTS", "mlpa": "TrueHD" };
  const scan = async (a, b) => {
    const buf = new Uint8Array(await f.slice(a, b).arrayBuffer());
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const found = [];
    for (const k of Object.keys(names)) if (s.includes(k)) found.push(names[k]);
    // Dosyada iyi bir ses de varsa (ör. AAC ikinci iz) uyarma.
    const good = mkv ? /A_AAC|A_OPUS|A_VORBIS|A_FLAC|A_MPEG\/L3/.test(s) : /mp4a|Opus|fLaC/.test(s);
    return { found, good };
  };
  try {
    const head = await scan(0, 4 * 1048576);
    const tail = f.size > 8 * 1048576 ? await scan(f.size - 4 * 1048576, f.size) : { found: [], good: false };
    const found = [...new Set([...head.found, ...tail.found])];
    if (!found.length || head.good || tail.good) return null;
    return found[0];
  } catch { return null; }
}
function watchAudio(f, ext) {
  if (!/^(mkv|webm|mp4|m4v|mov|3gp|3g2|f4v)$/.test(ext)) return;
  // Chrome/Edge gerçekten ses çözülüp çözülmediğini söylüyor: orada kodek adı bilinmese
  // de (Speex, ADPCM, MP4'te ALAC ...) denenir. Diğerlerinde yalnızca adı bilinenler.
  const counts = "webkitAudioDecodedByteCount" in video;
  badAudioCodec(f).then((codec) => {
    if ((!codec && !counts) || myFileObj !== f) return;
    if (IS_SAFARI && /AC3|ALAC/.test(codec)) return; // Safari bunları kendisi çalabiliyor
    const say = () => {
      if (myFileObj !== f) return;
      openDiag(f, `ses çalınamıyor ${codec}`);
      setCodecWarn(`Bu videonun sesi ${codec} biçiminde ve bu tarayıcı o sesi çalamıyor: görüntü oynar ama ses gelmez. Sesli izlemek için sesi AAC olan bir sürüm kullan.`, f);
    };
    // Çalınamayan sesi uygulama kendisi çözüp çalar (sescoz.js); olmazsa uyar.
    const own = typeof sesCoz === "function";
    if (own && codec) sesCozHazirla(codec).catch(() => {});
    const warn = () => {
      if (myFileObj !== f) return;
      if (!own) { if (codec) say(); return; }
      sesCoz({ file: f }).then((ok) => {
        if (ok || myFileObj !== f) return;
        if (!codec) codec = scOther.toUpperCase(); // ses izi hiç yoksa boş: uyarma
        if (codec) say();
      });
    };
    if (!counts) { warn(); return; }
    // Chrome/Edge: birkaç saniye oynadıktan sonra gerçekten ses çözülüyor mu bak.
    let from = null;
    const check = () => {
      if (myFileObj !== f) { video.removeEventListener("timeupdate", check); return; }
      if (video.paused) return;
      if (from == null) { from = video.currentTime; return; }
      if (video.currentTime - from < (own ? 1 : 2)) return;
      video.removeEventListener("timeupdate", check);
      if (video.webkitAudioDecodedByteCount === 0 && video.webkitVideoDecodedByteCount > 0) warn();
    };
    video.addEventListener("timeupdate", check);
  });
}

// Seçilen/bırakılan dosyalar: video + altyazı birlikte gelebilir.
function openFiles(list, src) {
  const files = [...(list || [])];
  const isSub = (x) => /\.(srt|vtt|ass|ssa)$/i.test(x.name);
  const vid = files.find((x) => !isSub(x));
  // Birkaç bölüm birlikte seçildiyse diğerleri sıradaki bölüm için akılda tutulur.
  if (typeof cwQueueFiles === "function") cwQueueFiles(files.filter((x) => !isSub(x)));
  const sub = files.find(isSub);
  if (vid) { vid._src = vid._src || src; loadFile(vid); }
  if (sub) loadSubtitle(sub);
}

for (const id of ["fileInput", "fileInput2"]) {
  $(id).addEventListener("change", (e) => { openFiles(e.target.files, "input"); e.target.value = ""; });
  // Masaüstü Chrome/Edge: dosyayı tutamaçla seç. Dosya diskte değişip eski
  // kopyası okunamazsa (ör. karşı taraf indirirken) yeniden seçmeye gerek kalmaz.
  if (window.showOpenFilePicker && !matchMedia("(pointer: coarse)").matches) {
    $(id).addEventListener("click", (e) => {
      e.preventDefault();
      window.showOpenFilePicker({
        multiple: true,
        types: [{ description: "Video ve altyazı", accept: { "video/*": [".mp4", ".mkv", ".webm", ".avi", ".mov", ".m4v", ".ts", ".m2ts", ".mts", ".wmv", ".flv", ".mpg", ".mpeg", ".vob", ".3gp", ".ogv", ".asf", ".rm", ".rmvb", ".divx", ".m2t", ".tp", ".trp", ".mpe", ".m1v", ".m2v", ".3g2", ".3gpp", ".f4v", ".ogm", ".dv", ".mxf", ".wtv", ".nut", ".nsv", ".qt", ".mk3d", ".amv", ".y4m", ".vro"], "text/plain": [".srt", ".vtt", ".ass", ".ssa"] } }],
      }).then(async (hs) => {
        const files = [];
        for (const h of hs) {
          const f = await h.getFile();
          f._handle = h;
          saveHandle(f);
          files.push(f);
        }
        openFiles(files, "picker");
      }).catch((err) => { if (!err || err.name !== "AbortError") console.warn(err); });
    });
  }
}

// Sürükle-bırak
const wrap = $("videoWrap");
wrap.addEventListener("dragover", (e) => { e.preventDefault(); wrap.classList.add("dragging"); });
wrap.addEventListener("dragleave", () => wrap.classList.remove("dragging"));
wrap.addEventListener("drop", (e) => {
  e.preventDefault();
  wrap.classList.remove("dragging");
  const files = [...e.dataTransfer.files];
  if (!files.length) return;
  // Chrome: dosya tutamacını da al; dosya sonradan okunamazsa tazelenir.
  const items = e.dataTransfer.items ? [...e.dataTransfer.items] : [];
  items.forEach((item, i) => {
    const f = files[i];
    if (f && item.getAsFileSystemHandle) item.getAsFileSystemHandle().then((h) => { if (h && h.kind === "file") { f._handle = h; saveHandle(f); } }).catch(() => {});
  });
  openFiles(files, "drop");
});

// ---------- Odadakiler ----------
// Odadakiler: üst çubukta baş harfli yuvarlak avatarlar.
const AVATAR_COLORS = ["#4fcf7f", "#6aa9ff", "#f2b84b", "#ff7d8a", "#b48cff", "#4fd1c5"];
function avatarColor(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
function initials(name) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const a = parts[0] ? [...parts[0]][0] : "?";
  const b = parts.length > 1 ? [...parts[parts.length - 1]][0] : "";
  return (a + b).toLocaleUpperCase("tr");
}

function renderPeople() {
  const box = $("people");
  box.textContent = "";
  const others = members.filter((m) => m.id !== myId);
  const sub = $("roomSub");
  if (!connected) sub.textContent = "Bağlanıyor…";
  else if (!others.length) sub.textContent = (typeof gelecekYazi === "function" && gelecekYazi()) || "Karşı taraf bekleniyor";
  else if (others.length === 1) sub.textContent = others[0].away ? `${others[0].name}: bağlantı koptu…` : `${others[0].name} burada`;
  else sub.textContent = `${others.length + 1} kişi burada`;

  for (const m of others.slice(0, 4)) {
    const s = document.createElement("span");
    s.className = "avatar" + (m.file ? " ready" : "") + (m.voice ? " inVoice" : "") + (m.away ? " away" : "");
    s.dataset.id = m.id;
    s.style.setProperty("--c", avatarColor(m.name));
    s.textContent = initials(m.name);
    s.title = m.name + (m.file ? ` · ${m.file.name}` : " · henüz dosya seçmedi") + (m.voice ? " · sesli sohbette" : "");
    box.appendChild(s);
  }
  if (others.length > 4) {
    const s = document.createElement("span");
    s.className = "avatar more";
    s.textContent = "+" + (others.length - 4);
    box.appendChild(s);
  }
  if (typeof sitRender === "function") sitRender();
}

// ---------- Telefon: seçenekler paneli ----------
function openSheet() {
  const up = $("uploadBtn");
  $("sheetFile").textContent = myFileObj ? myFileObj.name : "";
  $("sUpload").hidden = up.hidden;
  $("sUploadTitle").textContent = up.textContent;
  $("sUploadSub").hidden = up.textContent !== "Odaya yükle";
  const save = $("saveLink");
  $("sSave").hidden = save.hidden;
  if (!save.hidden) {
    if (save.getAttribute("href")) { $("sSave").href = save.href; $("sSave").download = save.download; }
    else { $("sSave").removeAttribute("href"); $("sSave").removeAttribute("download"); }
  }
  const rec = $("sRecent");
  rec.textContent = "";
  if (recentFiles.length > 1) {
    const h = document.createElement("p");
    h.className = "menuHead";
    h.textContent = "Son açtıkların";
    rec.appendChild(h);
    rec.appendChild(recentRows("sheetRow recentRow", (f) => { closeSheet(); if (f !== myFileObj) loadFile(f); }));
  }
  $("sheet").hidden = false;
  requestAnimationFrame(() => $("sheet").classList.add("open"));
}
function closeSheet() {
  const sh = $("sheet");
  sh.classList.remove("open");
  setTimeout(() => { sh.hidden = true; }, 200);
}
$("moreBtn").addEventListener("click", openSheet);
$("sheet").addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeSheet(); });
$("sUpload").addEventListener("click", () => { closeSheet(); $("uploadBtn").click(); });
$("sSub").addEventListener("click", () => { closeSheet(); $("subInput").click(); });
$("sChange").addEventListener("click", () => { closeSheet(); $("fileInput2").click(); });
$("sSave").addEventListener("click", (e) => {
  closeSheet();
  // Android uygulamasında kaydetme link değil, uygulamanın köprüsüyle yapılır.
  if (!$("sSave").getAttribute("href")) { e.preventDefault(); $("saveLink").click(); }
});
$("sInvite").addEventListener("click", () => { closeSheet(); $("copyLink").click(); });

// Aynı dosya mı? Ad ya da süre tutuyorsa aynı bölüm sayılır.
function sameFile(a, b) {
  if (!a || !b) return false;
  // Eski sürüm indirilen dosyaya "boyut-" öneki ekliyordu; aynı dosya sayılsın.
  const strip = (x) => (x.name.startsWith(`${x.size}-`) ? x.name.slice(String(x.size).length + 1) : x.name);
  if (a.size === b.size && strip(a) === strip(b)) return true;
  return a.duration > 0 && b.duration > 0 && Math.abs(a.duration - b.duration) <= 1;
}

// Dosya karşılaştırma: karşı taraf başka bir dosya açtıysa uyar; o dosya
// bizde de açılmışsa tek dokunuşla ona geçilebilsin.
function checkFiles() {
  renderPeopleMenu();
  if (typeof refileWarn !== "undefined" && refileWarn) { showNotice(refileWarn.text, refileWarn.action); return; }
  const cw = codecWarn && codecWarn.file === myFileObj ? codecWarn
    : typeof readyNote !== "undefined" ? readyNote : null;
  const idle = cw ? cw.text : "";
  if (!myFile) { showNotice(idle, cw && cw.action); return; }
  const others = members.filter((m) => m.id !== myId && m.file);
  const odd = others.find((m) => !sameFile(m.file, myFile));
  // Bekleme ekranı (devam.js) aynı seçenekleri videonun üstünde veriyor.
  if (!odd || (ayriDosya() && !ayri.kal)) { showNotice(idle, cw && cw.action); return; }
  // İki taraf farklı video açtı: hangisi izlenecekse ona geçilebilsin.
  const actions = [];
  const mine = recentFiles.find((f) => f.name === odd.file.name && f.size === odd.file.size);
  const busyDl = typeof download !== "undefined" && download;
  const otherLink = !odd.file.size && typeof roomLink !== "undefined" && roomLink && roomLink.by === odd.name ? roomLink.url : "";
  if (otherLink) {
    // Karşı taraf bir video linki izliyor: aynı linki aç.
    actions.push({ label: "Ona geç", onClick: () => openLink(otherLink, true) });
  } else if (mine) {
    actions.push({ label: "Ona geç", onClick: () => loadFile(mine) });
  } else if (!busyDl && odd.file.size > 0) {
    const inCloud = typeof storageAvailable !== "undefined" && storageAvailable && shared &&
      shared.name === odd.file.name && shared.size === odd.file.size;
    actions.push({
      label: "İndirip ona geç",
      onClick: () => {
        if (inCloud) startCloudDownload(shared); else startDownload(odd);
        setTimeout(checkFiles, 400);
      },
    });
  }
  actions.push({
    label: "Benimkini izleyelim", alt: true,
    onClick: () => { send({ type: "ask" }); toast(`${odd.name} kişisine senin videona geçmesi için haber verildi`); },
  });
  showNotice(`${odd.name} “${odd.file.name}” izliyor, sen “${myFile.name}” açtın. Hangisini izleyeceksiniz?`, actions);
}

function showNotice(text, action) {
  const el = $("fileWarn");
  el.textContent = text;
  const list = !action ? [] : Array.isArray(action) ? action : [action];
  if (text) {
    for (const a of list) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "noticeBtn" + (a.alt ? " alt" : "");
      b.textContent = a.label;
      b.addEventListener("click", a.onClick);
      el.appendChild(b);
    }
  }
  el.hidden = !text;
}

// ---------- Son açılan dosyalar ve kaldığın yer ----------
// Dosyanın kendisi yalnızca bu sekmede tutulur (tarayıcı dosyayı yeniden
// açmadan okuyamaz); kaldığın yer ise cihazda saklanır.
const recentFiles = [];
const fileKey = (f) => f.name + "|" + f.size;

function rememberFile(f) {
  const i = recentFiles.findIndex((x) => fileKey(x) === fileKey(f));
  if (i >= 0) recentFiles.splice(i, 1);
  recentFiles.unshift(f);
  if (recentFiles.length > 6) recentFiles.pop();
}
function savePos(f, t) {
  if (!f || !(t >= 0)) return;
  safeSet("sw-pos:" + fileKey(f), String(Math.floor(t)));
}
function loadPos(f) {
  const v = Number(safeGet("sw-pos:" + fileKey(f)));
  return v > 0 ? v : 0;
}
let lastPosSave = 0;
video.addEventListener("timeupdate", () => {
  const now = Date.now();
  if (!myFileObj || now - lastPosSave < 5000) return;
  lastPosSave = now;
  savePos(myFileObj, video.currentTime);
});

function recentRows(rowClass, onPick) {
  const frag = document.createDocumentFragment();
  for (const f of recentFiles) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = rowClass + (myFileObj && fileKey(f) === fileKey(myFileObj) ? " current" : "");
    const span = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = f.name;
    span.appendChild(strong);
    const pos = loadPos(f);
    if (pos > 5) {
      const small = document.createElement("small");
      small.className = "pos";
      small.textContent = "Kaldığın yer " + fmtTime(pos);
      span.appendChild(small);
    }
    b.appendChild(span);
    b.addEventListener("click", () => onPick(f));
    frag.appendChild(b);
  }
  return frag;
}

function openFileMenu() {
  const others = recentFiles.filter((f) => !myFileObj || fileKey(f) !== fileKey(myFileObj));
  if (!others.length) { $("fileInput2").click(); return; }
  const list = $("recentList");
  list.textContent = "";
  list.appendChild(recentRows("vmRow", (f) => { closeMenus(); if (f !== myFileObj) loadFile(f); }));
  $("fileMenu").hidden = false;
}
$("changeBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  if (!$("fileMenu").hidden) closeMenus(); else { closeMenus(); openFileMenu(); }
});
$("fmPick").addEventListener("click", () => { closeMenus(); $("fileInput2").click(); });

// ---------- Odadakiler ----------
function renderPeopleMenu() {
  const list = $("peopleList");
  if (!list) return;
  list.textContent = "";
  const sorted = [...members].sort((a, b) => (a.id === myId ? -1 : b.id === myId ? 1 : 0));
  for (const m of sorted) {
    const me = m.id === myId;
    const row = document.createElement("div");
    row.className = "pRow";
    const av = document.createElement("span");
    av.className = "avatar" + (m.file ? " ready" : "") + (m.voice ? " inVoice" : "");
    av.dataset.id = m.id;
    av.style.setProperty("--c", avatarColor(m.name));
    av.textContent = initials(m.name);
    const info = document.createElement("span");
    info.className = "pInfo";
    const name = document.createElement("strong");
    name.textContent = m.name;
    if (me) { const em = document.createElement("em"); em.textContent = " (sen)"; name.appendChild(em); }
    const sub = document.createElement("small");
    if (!m.file) sub.textContent = "Henüz dosya seçmedi";
    else {
      sub.textContent = m.file.name;
      if (!me && myFile) sub.className = sameFile(m.file, myFile) ? "same" : "diff";
    }
    sub.title = sub.textContent;
    info.append(name, sub);
    row.append(av, info);
    if (m.voice) {
      const mic = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      mic.setAttribute("viewBox", "0 0 24 24");
      mic.setAttribute("class", "pMic");
      mic.innerHTML = '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>';
      const t = document.createElementNS("http://www.w3.org/2000/svg", "title");
      t.textContent = "Sesli sohbette";
      mic.appendChild(t);
      row.appendChild(mic);
    }
    list.appendChild(row);
  }
  if (typeof renderRoomFriends === "function") renderRoomFriends();
}
function togglePeopleMenu(e) {
  e.stopPropagation();
  const open = $("peopleMenu").hidden;
  closeMenus();
  if (open) { renderPeopleMenu(); $("peopleMenu").hidden = false; }
}
$("people").addEventListener("click", togglePeopleMenu);
document.querySelector(".roomInfo").addEventListener("click", togglePeopleMenu);

function closeMenus() {
  $("peopleMenu").hidden = true;
  setInviteOpen(false);
  $("fileMenu").hidden = true;
  if (typeof closeVoiceMenu === "function") closeVoiceMenu();
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("#peopleMenu, #fileMenu")) { $("peopleMenu").hidden = true; $("fileMenu").hidden = true; }
  if (!e.target.closest("#inviteMenu, #copyLink") && !$("inviteMenu").hidden) setInviteOpen(false);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

// ---------- Bildirim ----------
let toastTimer = 0;
function toast(text) {
  const el = $("toast");
  el.hidden = true;
  void el.offsetWidth; // animasyonu baştan başlat
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
}

// ---------- Sohbet ----------
$("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("chatInput").value.trim();
  if (!text) return;
  const p = { k: newKey(), text, at: serverNow(), ws: null, gitti: false, el: null };
  // Önceki mesajlar hâlâ yeniden bağlanmayı bekliyorsa sıra bozulmasın: hepsi birlikte gider.
  const sirada = pendingChats.some((x) => x.ws !== ws);
  pendingChats.push(p);
  yoldaCiz(p);
  if (!sirada) yoldaYolla(p);
  yoldaSakla();
  $("chatInput").value = "";
});
// Gönderilip yankısı gelmemiş mesajlar. Balonları sohbetin sonunda soluk durur, yankı gelince
// normale döner. Bağlantı koptuysa yeniden bağlanınca geçmişte olmayanlar yeniden gönderilir;
// sunucu aynı kimliği (k) ikinci kez yazmaz, bu yüzden yankısı kaybolan mesaj çift olmaz.
const pendingChats = []; // { k, text, at, ws: hangi bağlantıdan gitti, gitti, el }
const gelenler = new Set(); // yerine oturmuş mesajlarımızın kimlikleri
function newKey() {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function yoldaYolla(p) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  p.ws = ws;
  p.gitti = true;
  send({ type: "chat", text: p.text, k: p.k });
}
// Gelen mesaj bekleyenlerden biriyse listeden çıkarıp döndürür. Eski sunucu kimliği geri
// yollamaz: o zaman metne bakılır; geçmişten geliyorsa yalnızca gönderdikten sonra yazılmış
// olan sayılır (dünkü aynı "tamam" değil).
function chatArrived(m, time) {
  const i = pendingChats.findIndex((p) => m.k ? p.k === m.k
    : p.gitti && p.text === m.text && (time == null || time >= p.at - 5000));
  if (i < 0) return null;
  const p = pendingChats.splice(i, 1)[0];
  gelenler.add(p.k);
  yoldaSakla();
  return p;
}
function resendChats() {
  for (const p of pendingChats) if (p.ws !== ws) yoldaYolla(p); // öbürleri bu bağlantıdan gitti, yankısı yolda
  yoldaSakla();
}
// Kopukken sayfa yenilenirse yazılanlar kaybolmasın (yalnızca bu sekmede, bu oda için, 1 saat).
function yoldaSakla() {
  try {
    if (!pendingChats.length) { sessionStorage.removeItem("sw-yolda"); return; }
    sessionStorage.setItem("sw-yolda", JSON.stringify({ oda: roomId, ad: myName, t: Date.now(),
      m: pendingChats.map(({ k, text, at, gitti }) => ({ k, text, at, gitti })) }));
  } catch {}
}
function yoldaYukle() {
  try {
    const o = JSON.parse(sessionStorage.getItem("sw-yolda") || "null");
    if (!o || o.oda !== roomId || o.ad !== myName || Date.now() - o.t > 3600e3) return;
    for (const x of o.m) {
      const p = { ...x, ws: null, el: null };
      pendingChats.push(p);
      yoldaCiz(p);
    }
  } catch {}
}
let yoldaBas = null; // bekleyen balonların üstündeki "Sen" (yukarıdaki son mesaj başkasınınsa)
function yoldaCiz(p) {
  p.el = msgEl(p.text, true);
  p.el.classList.add("yolda");
  $("chatEmpty").hidden = true;
  $("messages").appendChild(p.el);
  yoldaBasla();
  chatStick = true;
  restoreChatScroll();
  setTimeout(() => {
    if (!pendingChats.includes(p)) return;
    p.el.classList.add("gec");
    p.el.title = "Gönderiliyor, bağlantı bekleniyor";
  }, connected ? 3000 : 0);
}
function yoldaBasla() {
  const gerek = pendingChats.length && lastSender !== "\u0000" + myName;
  if (!gerek) { if (yoldaBas) { yoldaBas.remove(); yoldaBas = null; } return; }
  if (yoldaBas) return;
  yoldaBas = whoEl("Sen", true);
  $("messages").insertBefore(yoldaBas, pendingChats[0].el);
}
function whoEl(ad, mine) {
  const who = document.createElement("div");
  who.className = "who" + (mine ? " mine" : "");
  who.textContent = ad;
  return who;
}
function msgEl(text, mine) {
  const div = document.createElement("div");
  div.className = "msg" + (mine ? " mine" : "");
  div.textContent = text;
  // Saat: telefonda balonun içinde hep görünür, bilgisayarda imleç balonun üstüne gelince.
  const t = document.createElement("span");
  t.className = "msgTime";
  div.appendChild(t);
  setMsgTime(div);
  return div;
}
function setMsgTime(div, time) {
  const d = new Date(Number(time) || Date.now());
  div.querySelector(".msgTime").textContent = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

let lastSender = null;
let lastChatT = 0;   // görülen son mesajın sunucu saati (geçmiş iki kez eklenmesin)
let lastChatDay = "";
// yolda: yankısı gelen kendi mesajımız; balonu zaten çizili, yerine oturur.
function addChat(from, text, mine, time, old, yolda) {
  if (!mine && !old && typeof noteIncomingChat === "function") noteIncomingChat(from, text);
  // Gün değiştiyse araya tarih yaz (dünkü mesajlar bugünküyle karışmasın).
  const day = new Date(Number(time) || Date.now());
  const dayKey = day.toDateString();
  if (dayKey !== lastChatDay) {
    const first = !lastChatDay;
    lastChatDay = dayKey;
    if (!(first && dayKey === new Date().toDateString())) {
      const today = dayKey === new Date().toDateString();
      addSystem(today ? "Bugün" : day.toLocaleDateString("tr-TR", { day: "numeric", month: "long" }));
    }
  }
  const senderKey = (mine ? "\u0000" : "") + from;
  if (senderKey !== lastSender) {
    const who = (mine && yoldaBas) || whoEl(mine ? "Sen" : from, mine);
    if (who === yoldaBas) yoldaBas = null;
    appendMsg(who);
    lastSender = senderKey;
  }
  const div = yolda ? yolda.el : msgEl(text, mine);
  div.firstChild.data = text; // sunucu yazıyı kısaltmış olabilir
  setMsgTime(div, time);
  if (yolda) { div.classList.remove("yolda", "gec"); div.removeAttribute("title"); }
  appendMsg(div);
  yoldaBasla();
}

function addSystem(text) {
  lastSender = null;
  const div = document.createElement("div");
  div.className = "sys";
  div.textContent = text;
  appendMsg(div);
  yoldaBasla();
}

// Sohbetin kaydırma konumu. Panel açılıp kapanınca, tam ekrana girip çıkınca ya da
// klavye açılınca kutu yeniden çizilir ve tarayıcı konumu en başa atar; burada tutup geri koyuyoruz.
let chatStick = true; // kullanıcı en alttaysa yeni mesajlarla birlikte altta kalsın
let chatPos = 0;
function chatVisible(box) { return box.isConnected && box.clientHeight > 0; }
function restoreChatScroll() {
  const box = $("messages");
  if (!chatVisible(box)) return;
  box.scrollTop = chatStick ? box.scrollHeight : chatPos;
}
$("messages").addEventListener("scroll", () => {
  const box = $("messages");
  if (!chatVisible(box)) return;
  chatStick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  chatPos = box.scrollTop;
}, { passive: true });
if ("ResizeObserver" in window) new ResizeObserver(restoreChatScroll).observe($("messages"));
// Telefonda klavye açılınca son mesajlar klavyenin arkasında kalmasın.
if (window.visualViewport) visualViewport.addEventListener("resize", () => {
  if (document.activeElement === $("chatInput")) requestAnimationFrame(restoreChatScroll);
});

// Telefonda klavye açıkken yazı kutusu klavyenin arkasında kalmasın: üst çubuk, film adı,
// indirme kartı gibi şeyler gizlenir, oda klavyenin üstündeki alana sığdırılır (video + sohbet + yazı kutusu).
// Klavye, kullanıcı kendisi kapatana kadar açık kalır (Gönder'e basınca kapanmaz).
// Tam ekranda / telefon yan tutulurken klavyenin üstünde ~100 piksellik bir şerit kalır (kbTight):
// sohbet kartının başlığı gizlenir, yazı kutusu tam görünür, kalan yere son mesajlar sığar.
const checkChatKeyboard = (function chatKeyboard() {
  const input = $("chatInput");
  const vv = window.visualViewport;
  const phone = matchMedia("(max-width: 820px)");
  const h = () => (vv ? vv.height : innerHeight);
  let base = h(); // klavye kapalıyken görünen yükseklik
  const TIGHT = 260; // yan tutulan telefon klavyesizken bundan hep daha yüksektir
  let open = false, tight = false;
  function check() {
    const tv = document.documentElement.classList.contains("tv"); // tv.js sonradan yüklenir
    const typing = document.activeElement === input;
    if (!typing || base === 0) base = Math.max(base, h());
    const nowTight = immersive && !tv && typing && h() < TIGHT;
    const now = nowTight || ((immersive ? !tv : phone.matches) && typing && h() < base * 0.8);
    if (now) document.documentElement.style.setProperty("--kbH", Math.round(h()) + "px");
    if (now === open && nowTight === tight) { if (now) window.scrollTo(0, 0); return; }
    open = now;
    tight = nowTight;
    document.body.classList.toggle("kbOpen", now);
    document.body.classList.toggle("kbTight", nowTight);
    if (now) window.scrollTo(0, 0);
    requestAnimationFrame(restoreChatScroll);
  }
  addEventListener("resize", check);
  if (vv) vv.addEventListener("resize", check);
  addEventListener("orientationchange", () => { base = 0; setTimeout(check, 300); });
  input.addEventListener("focus", () => setTimeout(check, 50));
  input.addEventListener("blur", () => setTimeout(check, 0));
  // Gönder düğmesine dokunmak odağı yazı kutusundan almasın; yoksa klavye her mesajda kapanır.
  const send = $("chatForm").querySelector(".send");
  const keep = (e) => { if (document.activeElement === input) e.preventDefault(); };
  send.addEventListener("pointerdown", keep);
  send.addEventListener("mousedown", keep);
  return check;
})();

function appendMsg(el) {
  $("chatEmpty").hidden = true;
  const box = $("messages");
  const atBottom = chatVisible(box) ? box.scrollHeight - box.scrollTop - box.clientHeight < 60 : chatStick;
  // Yankısı gelmemiş kendi mesajlarımız hep en altta durur.
  const alt = pendingChats.length ? (yoldaBas || pendingChats[0].el) : null;
  if (el.parentNode !== box || el.nextSibling !== alt) box.insertBefore(el, alt);
  if (atBottom) { chatStick = true; box.scrollTop = box.scrollHeight; }
}

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = String(m).padStart(2, "0"), ss = String(sec).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// ---------- Tam ekran ve yan ekran ----------
// Telefon yan çevrilince (ya da tam ekran butonuyla) video ekranı kaplar;
// sohbet sağdan açılıp kapanan bir panele taşınır.
const chatEl = document.querySelector(".chat");
const chatHome = { parent: chatEl.parentNode, next: chatEl.nextSibling };
const landscapeMq = matchMedia("(orientation: landscape) and (max-height: 520px)");
let immersive = false;
let pseudoFs = false; // Fullscreen API olmayan cihazlar (iPhone) için
let landDismissed = false; // yan tutarken tam ekrandan çıkıldı (düğme ya da Geri); telefon dönene kadar
let unread = 0;
// Kısa telefonda klavye açılınca kalan alan enine uzun olur ve "yan çevrildi" sanılıyordu:
// genişlik dik haldekiyle aynıysa telefon dönmemiştir, sohbet yazılırken yerinden oynamasın.
let uprightW = innerHeight > innerWidth ? innerWidth : 0;
addEventListener("resize", () => { if (innerHeight > innerWidth) uprightW = innerWidth; });
function keyboardOnly() {
  const el = document.activeElement;
  return innerWidth === uprightW && !!el && /^(INPUT|TEXTAREA)$/.test(el.tagName);
}

function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }

function updateImmersive() {
  const wrapEl = $("videoWrap");
  const hasVideo = !wrapEl.classList.contains("empty");
  const on = hasVideo && (fsElement() === wrapEl || pseudoFs || (landscapeMq.matches && !landDismissed && !keyboardOnly()));
  $("chatToggle").hidden = !on;
  if (on === immersive) return;
  immersive = on;
  document.body.classList.toggle("immersive", on);
  if (on) {
    // Sayfa yana kaymışsa tam ekran görüntüsü de kayık açılıyordu.
    if (scrollX) scrollTo(0, scrollY);
    $("chatDock").appendChild(chatEl);
    restoreChatScroll();
  } else {
    chatHome.parent.insertBefore(chatEl, chatHome.next);
    setDock(false);
    restoreChatScroll();
    if (screen.orientation && screen.orientation.unlock) { try { screen.orientation.unlock(); } catch {} }
  }
  placePtt();
  checkChatKeyboard();
}

// Telefonda dik tutarken bas-konuş düğmesi yazı satırına geçer, diğer durumlarda videonun üstünde durur.
const pttHome = { parent: $("pttBtn").parentNode, next: $("pttBtn").nextSibling };
const narrowMq = matchMedia("(max-width: 820px)");
function placePtt() {
  const b = $("pttBtn");
  const inComposer = narrowMq.matches && !immersive;
  if (inComposer && b.parentNode !== $("chatForm")) $("chatForm").prepend(b);
  else if (!inComposer && b.parentNode !== pttHome.parent) pttHome.parent.insertBefore(b, pttHome.next);
}
narrowMq.addEventListener ? narrowMq.addEventListener("change", placePtt) : narrowMq.addListener(placePtt);
placePtt();

function setDock(open) {
  $("videoWrap").classList.toggle("dockOpen", open);
  if (open) $("bubbleLayer").replaceChildren();
  if (open) { unread = 0; renderBadge(); restoreChatScroll(); }
}
function renderBadge() {
  $("chatBadge").hidden = !unread;
  $("chatBadge").textContent = unread > 9 ? "9+" : String(unread);
}
// Panel kapalıyken gelen mesajı say ve kısaca göster.
function noteIncomingChat(from, text) {
  if (!immersive || $("videoWrap").classList.contains("dockOpen")) return;
  unread++;
  renderBadge();
  popBubble(from, text);
}

// Tam ekranda sohbet kapalıyken gelen mesaj, videonun üstünde baloncukla belirir.
function popBubble(from, text) {
  if (safeGet("sw-bubbles") === "0") return; // Ayarlar > Videoda sohbet balonları
  const layer = $("bubbleLayer");
  const el = document.createElement("button");
  el.type = "button";
  el.className = "chatBubble";
  const who = document.createElement("strong");
  who.textContent = from;
  const body = document.createElement("span");
  body.textContent = text.length > 140 ? text.slice(0, 140) + "…" : text;
  el.append(who, body);
  el.dataset.from = from;
  const prev = layer.lastElementChild;
  if (prev && prev.dataset.from === from && !prev.classList.contains("out")) el.classList.add("cont");
  el.addEventListener("click", (e) => { e.stopPropagation(); layer.replaceChildren(); setDock(true); });
  layer.appendChild(el);
  while (layer.children.length > 3) layer.firstElementChild.remove();
  if (layer.firstElementChild) layer.firstElementChild.classList.remove("cont");
  setTimeout(() => {
    // Giden balonun adı, arkasındakinde yeniden görünsün.
    if (el.nextElementSibling) el.nextElementSibling.classList.remove("cont");
    el.classList.add("out");
    setTimeout(() => el.remove(), 700);
  }, Math.min(3500, 2200 + text.length * 15)); // 2-3 saniye görünüp uçarak kaybolur
}

$("chatToggle").addEventListener("click", () => setDock(!$("videoWrap").classList.contains("dockOpen")));
$("chatClose").addEventListener("click", () => setDock(false));

$("fsBtn").addEventListener("click", async () => {
  const wrapEl = $("videoWrap");
  if (immersive) {
    if (fsElement()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    pseudoFs = false;
    if (autoRot === "on") autoRotateOff("off"); // kendiliğinden çevrilen ekranı bırak
    // Telefon yine yan duruyorsa da normal görünüme geç; telefon dönünce eski davranış.
    if (landscapeMq.matches) landDismissed = true;
    updateImmersive();
    return;
  }
  landDismissed = false;
  const req = wrapEl.requestFullscreen || wrapEl.webkitRequestFullscreen;
  if (req) {
    try {
      await req.call(wrapEl);
      if (screen.orientation && screen.orientation.lock) screen.orientation.lock("landscape").catch(() => {});
    } catch { pseudoFs = true; }
  } else {
    pseudoFs = true;
  }
  updateImmersive();
});

document.addEventListener("fullscreenchange", updateImmersive);
document.addEventListener("webkitfullscreenchange", updateImmersive);
const onLandChange = () => { landDismissed = false; updateImmersive(); };
landscapeMq.addEventListener ? landscapeMq.addEventListener("change", onLandChange) : landscapeMq.addListener(onLandChange);
video.addEventListener("loadedmetadata", updateImmersive);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && pseudoFs) { pseudoFs = false; updateImmersive(); }
});

// ---------- Yatay videoda ekranı kendiliğinden çevir ----------
// Telefonda video oynamaya başlayınca, video dikey değilse ekran yan döner.
// Video bitince ya da kapanınca telefon eski haline (kendi döndürme ayarına) döner.
// Uygulamada köprü (SyncWatchScreen) ekranı çevirir; tarayıcıda tam ekran + yön kilidi denenir.
const screenBridge = window.SyncWatchScreen || null;
const phoneMq = matchMedia("(pointer: coarse) and (hover: none)");
let autoRot = "idle"; // idle | on | off (kullanıcı kendi kapattı; yeni videoya kadar tekrar çevirme)
let autoRotFs = false; // tam ekranı biz açtık
let autoRotRetry = null;

function wantsAutoRotate() {
  if (autoRot !== "idle" || !phoneMq.matches) return false;
  if (safeGet("sw-autorot") === "0") return false; // Ayarlar > Ekranı kendiliğinden çevir
  if ($("videoWrap").classList.contains("empty")) return false;
  return video.videoWidth > 0 && video.videoWidth > video.videoHeight;
}

async function autoRotateOn() {
  if (!wantsAutoRotate()) return;
  if (screenBridge) {
    autoRot = "on";
    try { screenBridge.landscape(); } catch {}
    return;
  }
  // Tarayıcı: yön yalnızca tam ekranda kilitlenebiliyor; iPhone'da hiç yok.
  if (!(screen.orientation && screen.orientation.lock)) return;
  if (innerWidth > innerHeight) return; // zaten yan tutuluyor
  const wrapEl = $("videoWrap");
  const req = wrapEl.requestFullscreen || wrapEl.webkitRequestFullscreen;
  if (!req) return;
  try {
    if (fsElement() !== wrapEl) { await req.call(wrapEl); autoRotFs = true; }
    await screen.orientation.lock("landscape");
    autoRot = "on";
    updateImmersive();
  } catch {
    // Tam ekran dokunuş ister; video karşıdan başlatıldıysa ilk dokunuşta bir kez daha dene.
    if (autoRotFs && autoRot !== "on") {
      // Tam ekran açıldı ama yön kilitlenemedi: tam ekranda kalsın, kullanıcı kendi çevirir.
      autoRot = "on";
      updateImmersive();
      return;
    }
    if (!autoRotRetry) {
      autoRotRetry = () => { autoRotRetry = null; if (!video.paused) autoRotateOn(); };
      wrapEl.addEventListener("click", autoRotRetry, { once: true });
    }
  }
}

function autoRotateOff(next) {
  if (autoRotRetry) { $("videoWrap").removeEventListener("click", autoRotRetry); autoRotRetry = null; }
  const was = autoRot;
  autoRot = next;
  if (was !== "on") return;
  if (screenBridge) { try { screenBridge.auto(); } catch {} return; }
  if (screen.orientation && screen.orientation.unlock) { try { screen.orientation.unlock(); } catch {} }
  if (autoRotFs && fsElement()) { try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch {} }
  autoRotFs = false;
}

video.addEventListener("play", autoRotateOn);
video.addEventListener("playing", autoRotateOn);
video.addEventListener("ended", () => autoRotateOff("idle"));
video.addEventListener("loadedmetadata", () => {
  // Yeni video: dikeyse ekranı geri bırak, yataysa oynamaya başlayınca yeniden çevrilir.
  if (autoRot === "on" && !(video.videoWidth > video.videoHeight)) autoRotateOff("idle");
  else if (autoRot === "off") autoRot = "idle";
});
// Video kapatılınca (odadan çıkış, dosyayı kaldırma, bağlantı modu bitişi) ekran normale döner.
new MutationObserver(() => {
  if ($("videoWrap").classList.contains("empty")) autoRotateOff("idle");
}).observe($("videoWrap"), { attributes: true, attributeFilter: ["class"] });
// Tarayıcıda kullanıcı tam ekrandan kendi çıktıysa bu video için bir daha zorlama.
function autoRotFsCheck() {
  if (autoRot === "on" && !screenBridge && !fsElement()) { autoRotFs = false; autoRotateOff("off"); }
}
document.addEventListener("fullscreenchange", autoRotFsCheck);
document.addEventListener("webkitfullscreenchange", autoRotFsCheck);
