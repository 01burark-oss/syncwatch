// Oynatıcı: kendiliğinden gizlenen kontroller, ortada büyük oynat, ±10 sn,
// önizlemeli ilerleme çubuğu, ses, altyazı menüsü, emoji tepkileri,
// 3-2-1 geri sayım ve senkron kayması uyarısı.
//
// app.js'teki genel değişken/fonksiyonları kullanır:
//   $, video, send, state, members, myId, myName, fileLoaded, unlocked,
//   expectedPosition, serverNow, applyState, fmtTime, myFile, toast
"use strict";

const pWrap = $("videoWrap");
const coarse = matchMedia("(pointer: coarse)").matches;

// ---------- Oynat / durdur ----------
let pausedAt = Date.now();
video.addEventListener("pause", () => { pausedAt = Date.now(); });

function othersWithFile() { return members.filter((m) => m.id !== myId && m.file); }

// Uzun süredir durmuşsa ve odada başkası varsa 3-2-1 ile birlikte başlat.
const BREAK_MS = 60000; // bu kadar durduysa mola sayılır: önce "hazır mısın" sorulur
function requestPlay() {
  if (!fileLoaded) return;
  if (ilkPlay()) return; // film ilk kez başlıyor: herkes "Hazırım" deyince (birlikte.js)
  const others = othersWithFile().filter((m) => !m.away);
  // Uzun mola: karşı taraf ekran başında mı bilinmez; hazır deyince birlikte başla.
  if (others.length && connected && state && !state.playing && serverNow() - state.serverTime > BREAK_MS) {
    if (ask && ask.id !== myId) { if (!ask.ok.includes(myId)) send({ type: "readyOk" }); return; }
    if (!ask) send({ type: "readyAsk" });
    return;
  }
  if (othersWithFile().length && Date.now() - pausedAt > 10000) {
    send({ type: "countdown", position: video.currentTime });
    return;
  }
  video.play().catch(() => {});
}
function togglePlay() {
  if (video.paused) requestPlay(); else video.pause();
  showCtrls();
}
function skip(d) {
  if (!fileLoaded) return;
  const dur = video.duration || 0;
  video.currentTime = Math.max(0, Math.min(dur ? dur - 0.5 : Infinity, video.currentTime + d));
  showCtrls();
}

$("cBig").addEventListener("click", (e) => { e.stopPropagation(); togglePlay(); });
$("cPlay").addEventListener("click", (e) => { e.stopPropagation(); togglePlay(); });
for (const [id, d] of [["cBack", -10], ["cBack2", -10], ["cFwd", 10], ["cFwd2", 10]]) {
  $(id).addEventListener("click", (e) => { e.stopPropagation(); skip(d); tapFx(d < 0 ? "left" : "right", d < 0 ? "−10" : "+10"); });
}

function renderPlayState() {
  pWrap.classList.toggle("paused", video.paused);
  const label = video.paused ? "Oynat" : "Durdur";
  $("cBig").setAttribute("aria-label", label);
  $("cPlay").setAttribute("aria-label", label);
}
video.addEventListener("play", () => { renderPlayState(); scheduleHide(); });
video.addEventListener("pause", () => { renderPlayState(); showCtrls(); });
renderPlayState();

// ---------- Kontrolleri göster / gizle ----------
let hideTimer = 0;
let dragging = false;
function menusOpen() { return !$("subMenu").hidden || !$("reactPick").hidden || !$("setMenu").hidden; }
function showCtrls() {
  pWrap.classList.remove("cHidden");
  scheduleHide();
}
function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (!video.paused && !dragging && !menusOpen()) pWrap.classList.add("cHidden");
  }, coarse ? 3200 : 2600);
}
function hideCtrls() {
  if (video.paused || menusOpen()) return;
  clearTimeout(hideTimer);
  pWrap.classList.add("cHidden");
}

pWrap.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") showCtrls(); });
pWrap.addEventListener("mouseleave", () => { if (!video.paused && !menusOpen()) { clearTimeout(hideTimer); hideTimer = setTimeout(hideCtrls, 600); } });

// Videonun boş alanına dokunma/tıklama.
// Fare: tek tık oynat/durdur, çift tık tam ekran.
// Dokunmatik: tek dokunuş kontrolleri aç/kapa, sağ/sol kenara çift dokunuş ±10 sn.
let lastTap = 0, tapTimer = 0;
$("ctrls").addEventListener("click", (e) => {
  if (e.target !== $("ctrls") && !e.target.classList.contains("cCenter")) return;
  if (!fileLoaded) return;
  const rect = pWrap.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width;
  const now = Date.now();
  if (coarse) {
    if (now - lastTap < 300 && (x < 0.35 || x > 0.65)) {
      clearTimeout(tapTimer);
      lastTap = 0;
      skip(x < 0.5 ? -10 : 10);
      tapFx(x < 0.5 ? "left" : "right", x < 0.5 ? "−10" : "+10");
      return;
    }
    lastTap = now;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      if (pWrap.classList.contains("cHidden")) showCtrls(); else hideCtrls();
    }, 220);
  } else {
    if (now - lastTap < 280) {
      clearTimeout(tapTimer);
      lastTap = 0;
      $("fsBtn").click();
      return;
    }
    lastTap = now;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(togglePlay, 200);
  }
});

function tapFx(side, text) {
  const el = $("tapFx");
  el.className = "tapFx " + side;
  el.textContent = text;
  void el.offsetWidth;
  el.classList.add("show");
}

// ---------- İlerleme çubuğu ----------
const seekEl = $("seek");
let previewT = null;

function renderTime() {
  const dur = video.duration || 0;
  const t = previewT != null ? previewT : video.currentTime;
  const pct = dur ? (t / dur) * 100 : 0;
  $("seekFill").style.width = pct + "%";
  $("seekThumb").style.left = pct + "%";
  let buf = 0;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= video.currentTime + 1) buf = Math.max(buf, video.buffered.end(i));
  }
  $("seekBuf").style.width = (dur ? (buf / dur) * 100 : 0) + "%";
  // Ayarlar'da ya da süreye dokununca: kalan süre (sw-remain).
  const remain = (() => { try { return localStorage.getItem("sw-remain") === "1"; } catch { return false; } })();
  $("cTime").textContent = remain && dur
    ? `−${fmtTime(Math.max(0, dur - video.currentTime))} / ${fmtTime(dur)}`
    : `${fmtTime(video.currentTime)} / ${fmtTime(dur)}`;
  seekEl.setAttribute("aria-valuenow", String(Math.floor(video.currentTime)));
}
video.addEventListener("timeupdate", renderTime);
video.addEventListener("durationchange", renderTime);
video.addEventListener("progress", renderTime);
video.addEventListener("loadedmetadata", () => {
  renderTime();
  $("cTitle").textContent = myFile ? shownName(myFile.name) : "";
  // Önizleme yalnızca cihazdaki dosyada: linkte ikinci kez indirmesin.
  // Telefonda ikinci bir video oynatıcı açmak bellek yetmezliğinde sekmeyi
  // çökertebiliyor: önizleme küçük resmi yalnızca bilgisayarda.
  $("seekPrev").classList.remove("hasThumb"); // önceki videonun karesi kalmasın
  thumbBusy = false; thumbHave = null;
  // Yedek oynatıcıyla açılan dosyayı tarayıcı zaten çözemiyor: önizleme için ikinci kez açılmasın.
  const yedekte = typeof yedekAcik === "function" && yedekAcik();
  if (video.src && video.src.startsWith("blob:") && !yedekte && !/Android/i.test(navigator.userAgent)) { if (prevVideo.src !== video.src) prevVideo.src = video.src; }
  else if (prevVideo.hasAttribute("src")) { prevVideo.removeAttribute("src"); prevVideo.load(); } // eski dosyanın çözücüsü bellekte kalmasın
  seekEl.setAttribute("aria-valuemax", String(Math.floor(video.duration || 0)));
});

// Sürükleme ve önizleme kare başına bir kez çizilir: önce ölçüm, sonra yazma
// (her pointermove'da ölç-yaz-ölç sırası sayfayı yeniden düzenletiyordu).
let seekRect = null, seekX = 0, seekRaf = 0;
function timeAt(clientX, r) {
  r = r || seekEl.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  return x * (video.duration || 0);
}
function showPreview(clientX, t, r) {
  r = r || seekEl.getBoundingClientRect();
  const box = $("seekPrev");
  const wasHidden = box.hidden;
  box.hidden = false;
  const half = (wasHidden ? 0 : box.offsetWidth / 2) || ($("seekPrev").classList.contains("hasThumb") ? 98 : 32);
  const x = Math.max(half, Math.min(r.width - half, clientX - r.left));
  box.style.left = x + "px";
  $("seekTime").textContent = fmtTime(t);
  wantThumb(t);
}
function seekFrame() {
  seekRaf = 0;
  if (!fileLoaded) return;
  const r = dragging && seekRect ? seekRect : seekEl.getBoundingClientRect();
  const t = timeAt(seekX, r);
  if (dragging) { previewT = t; renderTime(); }
  showPreview(seekX, t, r);
}
function queueSeekFrame(e) {
  seekX = e.clientX;
  if (!seekRaf) seekRaf = requestAnimationFrame(seekFrame);
}

seekEl.addEventListener("pointermove", (e) => {
  if (!fileLoaded) return;
  // Dokunmatikte parmak çubuğun üstünden geçerken önizleme açılmasın; yalnızca sürüklerken.
  if (!dragging && e.pointerType !== "mouse") return;
  queueSeekFrame(e);
});
seekEl.addEventListener("pointerleave", () => {
  if (dragging) return;
  if (seekRaf) { cancelAnimationFrame(seekRaf); seekRaf = 0; }
  $("seekPrev").hidden = true;
});
seekEl.addEventListener("pointerdown", (e) => {
  if (!fileLoaded) return;
  e.stopPropagation();
  dragging = true;
  seekEl.setPointerCapture(e.pointerId);
  seekEl.classList.add("drag");
  seekRect = seekEl.getBoundingClientRect();
  seekX = e.clientX;
  previewT = timeAt(e.clientX, seekRect);
  renderTime();
  showPreview(e.clientX, previewT, seekRect);
  showCtrls();
});
const endDrag = (e) => {
  if (!dragging) return;
  dragging = false;
  if (seekRaf) { cancelAnimationFrame(seekRaf); seekRaf = 0; }
  seekEl.classList.remove("drag");
  // Bırakılan yer son çizilen kare değil, parmağın son konumu olsun.
  const t = e && e.type === "pointerup" && seekRect ? timeAt(e.clientX, seekRect) : previewT;
  previewT = null;
  seekRect = null;
  $("seekPrev").hidden = true;
  if (t != null && Math.abs(t - video.currentTime) > 0.3) video.currentTime = t;
  renderTime();
  scheduleHide();
};
seekEl.addEventListener("pointerup", endDrag);
seekEl.addEventListener("pointercancel", endDrag);
seekEl.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") { skip(-5); e.preventDefault(); e.stopPropagation(); }
  if (e.key === "ArrowRight") { skip(5); e.preventDefault(); e.stopPropagation(); }
});

// Önizleme karesi: aynı dosyayı sessiz ikinci bir oynatıcıda istenen ana
// sararak çizer. Çok sık sarmasın diye son istenen zamanı bekletir.
const prevVideo = document.createElement("video");
prevVideo.muted = true;
prevVideo.preload = "metadata";
prevVideo.playsInline = true;
let thumbBusy = false, thumbWant = null, thumbHave = null;
function wantThumb(t) {
  thumbWant = Math.floor(t / 2) * 2; // 2 sn'lik adımlar
  if (!thumbBusy && thumbWant !== thumbHave && prevVideo.src) {
    thumbBusy = true;
    prevVideo.currentTime = thumbWant;
  }
}
prevVideo.addEventListener("seeked", () => {
  const c = $("seekCanvas");
  if (prevVideo.videoWidth) try { // görüntüsü çözülemeyen (yedekle açılan) videoda kare yok
    c.getContext("2d").drawImage(prevVideo, 0, 0, c.width, c.height);
    $("seekPrev").classList.add("hasThumb");
  } catch {}
  thumbHave = prevVideo.currentTime;
  thumbBusy = false;
  if (thumbWant !== null && Math.abs(thumbWant - thumbHave) > 1) wantThumb(thumbWant);
});
prevVideo.addEventListener("error", () => { thumbBusy = false; });
// Video kapatılınca (odadan çıkış, dosyayı kaldırma) önizleme oynatıcısı da dosyayı bıraksın.
video.addEventListener("emptied", () => {
  if (video.currentSrc || !prevVideo.hasAttribute("src")) return;
  prevVideo.removeAttribute("src"); prevVideo.load();
  thumbBusy = false; thumbHave = null;
});

// ---------- Ses ----------
(function initVolume() {
  const v = Number(safeGet("sw-vol"));
  if (v >= 0 && v <= 1 && safeGet("sw-vol") !== null) video.volume = v;
  renderVolume();
})();
// voice.js konuşma sırasında filmi kısar; burada hep kullanıcının seçtiği düzey gösterilir ve saklanır.
function volNow() { return typeof wantedVolume === "function" ? wantedVolume() : video.volume; }
function setVol(v) {
  if (typeof pickVolume === "function") pickVolume(v); else video.volume = v;
  safeSet("sw-vol", String(v));
}
function renderVolume() {
  const muted = video.muted || video.volume === 0;
  pWrap.classList.toggle("muted", muted);
  $("cVol").value = String(video.muted ? 0 : volNow());
  $("cVol").style.setProperty("--v", (video.muted ? 0 : volNow()) * 100 + "%");
  $("cMute").setAttribute("aria-label", muted ? "Sesi aç" : "Sesi kapat");
}
video.addEventListener("volumechange", renderVolume);
$("cVol").addEventListener("input", (e) => {
  video.muted = false;
  setVol(Number(e.target.value));
});
$("cMute").addEventListener("click", (e) => {
  e.stopPropagation();
  if (video.muted || video.volume === 0) { video.muted = false; if (video.volume === 0) setVol(0.6); }
  else video.muted = true;
});

// ---------- Menüler ----------
function closePlayerMenus() {
  const was = menusOpen();
  $("subMenu").hidden = true; $("reactPick").hidden = true; $("setMenu").hidden = true; pWrap.classList.remove("menuOpen");
  // Menü açıkken gizlenme zamanı geçtiyse kontroller açık kalıyordu (telefonda dokununca kapanmıyordu).
  if (was) scheduleHide();
}
$("cSubs").addEventListener("click", (e) => {
  e.stopPropagation();
  const open = $("subMenu").hidden;
  closePlayerMenus();
  if (open) { renderSubMenu(); $("subMenu").hidden = false; pWrap.classList.add("menuOpen"); showCtrls(); }
});
$("cReact").addEventListener("click", (e) => {
  e.stopPropagation();
  const open = $("reactPick").hidden;
  closePlayerMenus();
  if (open) { $("reactPick").hidden = false; showCtrls(); }
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#subMenu, #reactPick, #setMenu, #cSubs, #cReact, #cSet")) closePlayerMenus();
});

// ---------- Emoji tepkileri ----------
const REACTIONS = ["❤️", "😂", "😮", "😢", "😡", "👍", "🔥", "🍿"];
for (const em of REACTIONS) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = em;
  b.setAttribute("aria-label", "Tepki " + em);
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    // t: filmin neresinde (sunucu "çak" için aynı ana denk gelen tepkileri eşler).
    send(fileLoaded ? { type: "react", emoji: em, t: Math.round(video.currentTime * 10) / 10 } : { type: "react", emoji: em });
    scheduleHide();
  });
  $("reactPick").appendChild(b);
}
function onReact(m) {
  const el = document.createElement("div");
  el.className = "flyEmoji";
  el.style.left = 62 + Math.random() * 30 + "%";
  el.style.setProperty("--drift", (Math.random() * 60 - 30) + "px");
  const e = document.createElement("span");
  e.className = "e";
  e.textContent = m.emoji;
  const n = document.createElement("span");
  n.className = "n";
  n.textContent = m.fromId === myId ? "Sen" : m.from;
  el.append(e, n);
  $("reactLayer").appendChild(el);
  setTimeout(() => el.remove(), 3200);
  if (typeof sitReact === "function") sitReact(m);
}

// ---------- Geri sayım ----------
(function cdLoop() {
  const el = $("countdown");
  if (state && state.playing && fileLoaded && serverNow() < state.serverTime) {
    const n = Math.ceil((state.serverTime - serverNow()) / 1000);
    el.hidden = false;
    if ($("cdNum").textContent !== String(n)) {
      $("cdNum").textContent = String(n);
      el.classList.remove("tick");
      void el.offsetWidth;
      el.classList.add("tick");
    }
    requestAnimationFrame(cdLoop);
    return;
  } else if (!el.hidden) {
    el.hidden = true;
  }
  // Geri sayım yokken her karede değil, seyrek bak (telefonda pil).
  setTimeout(cdLoop, 120);
})();

// ---------- Senkron kayması uyarısı ----------
// Herkes birkaç saniyede bir gerçek konumunu bildirir. Biri (ya da sen)
// odanın konumundan 3 sn'den fazla uzaklaşırsa uyarı çıkar; "Eşitle" herkesi
// geride kalanın olduğu yere alıp 3-2-1 ile birlikte yeniden başlatır.
const peerPos = new Map(); // id -> { name, t, at, buffering, ready }
setInterval(() => {
  // "Hazırım"a basmamış kişinin videosu başta durur: konum yollarsa karşıda
  // "geride" görünür, "Eşitle" de filmi başa sarardı.
  if (!fileLoaded || !unlocked) return;
  send({ type: "pos", t: video.currentTime, buffering: !video.paused && video.readyState < 3, ready: unlocked });
}, 4000);

function onPos(m) { peerPos.set(m.id, { name: m.name, t: m.t, at: m.at, buffering: m.buffering }); }

function expectedAt(at) {
  if (!state) return 0;
  if (!state.playing || at < state.serverTime) return state.position;
  return state.position + (at - state.serverTime) / 1000;
}

let driftStrikes = 0;
let driftTarget = null;
let driftHiddenUntil = 0;
setInterval(() => {
  const bar = $("driftBar");
  if (!fileLoaded || !state || !state.playing || serverNow() < state.serverTime) { driftStrikes = 0; bar.hidden = true; return; }
  let worst = null;
  const mine = video.currentTime - expectedPosition();
  if (unlocked && Math.abs(mine) > 3) worst = { me: true, name: "Sen", d: mine, t: video.currentTime };
  const now = serverNow();
  for (const [id, p] of peerPos) {
    if (!members.some((m) => m.id === id) || now - p.at > 10000) continue;
    const d = p.t - expectedAt(p.at);
    if (Math.abs(d) > 3 && (!worst || Math.abs(d) > Math.abs(worst.d))) worst = { me: false, name: p.name, d, t: p.t + (state.playing ? (now - p.at) / 1000 : 0) };
  }
  driftStrikes = worst ? driftStrikes + 1 : 0;
  if (driftStrikes >= 2 && Date.now() > driftHiddenUntil) {
    const sec = Math.round(Math.abs(worst.d));
    $("driftText").textContent = worst.me
      ? `Sen ${sec} sn ${worst.d < 0 ? "geridesin" : "öndesin"}`
      : `${worst.name} ${sec} sn ${worst.d < 0 ? "geride" : "önde"}`;
    driftTarget = worst;
    bar.hidden = false;
  } else if (!worst) {
    bar.hidden = true;
  }
}, 2000);

$("driftFix").addEventListener("click", () => {
  const w = driftTarget;
  $("driftBar").hidden = true;
  driftHiddenUntil = Date.now() + 8000;
  driftStrikes = 0;
  if (!w) return;
  // Geride kalan varsa herkes onun olduğu yere döner; öndeyse oda konumunda kalınır.
  const pos = w.d < 0 ? Math.max(0, w.t) : expectedPosition();
  send({ type: "countdown", position: pos });
});

// ---------- Oda durumu çubuğu ----------
// Videonun üstünde tek satır: "hazır mısın" sorusu, takılan için bekleme,
// bağlantısı kopan için bekleme.
let roomBarFn = null;
function renderRoomBar() {
  let text = "", btn = "";
  roomBarFn = null;
  const others = members.filter((m) => m.id !== myId);
  const away = others.find((m) => m.away);
  const ilk = typeof ilkBar === "function" ? ilkBar() : null; // birlikte.js: ilk başlangıç
  if (ilk) {
    text = ilk.text;
    btn = ilk.btn || "";
    roomBarFn = ilk.fn || null;
  } else if (ask && fileLoaded) {
    if (ask.id === myId) {
      const wait = others.filter((m) => m.file && !ask.ok.includes(m.id)).map((m) => m.name);
      text = `${wait.join(", ") || "Karşı taraf"} bekleniyor…`;
      btn = "Hemen başlat";
      roomBarFn = () => send({ type: "countdown", position: state ? state.position : video.currentTime });
    } else if (ask.ok.includes(myId)) {
      text = "Hazırsın · diğerleri bekleniyor…";
    } else {
      text = `${ask.name} devam etmek istiyor`;
      btn = "Hazırım";
      roomBarFn = () => send({ type: "readyOk" });
    }
  } else if (hold) {
    const eta = hold.buf && typeof bufEtaText === "function" ? bufEtaText(hold.eta) : "";
    // Tahmin oturduysa süre yerine saat (hazirlik.js).
    const at = typeof saatBekle === "function" ? saatBekle(hold) : "";
    const go = `${at} birlikte ${state && state.position > 60 ? "devam ediyoruz" : "başlıyoruz"}`;
    if (hold.id === myId && hold.buf) {
      // Film inerken izleniyor ve inen kısım sonuna kadar yetmiyor.
      text = at ? `Film iniyor · ${go}` : eta ? `Film iniyor · takılmadan izlemek için ${eta} bekleniyor` : "Film iniyor · takılmadan izlemek için bekleniyor";
      btn = "Beklemeden devam et";
      roomBarFn = () => { bufSkipNow(); send({ type: "stall", on: false }); };
    } else if (hold.id === myId) text = "Video takıldı · toparlanınca birlikte devam edecek";
    else {
      text = hold.buf
        ? (at ? `${hold.name}: filmi iniyor · ${go}` : eta ? `${hold.name}: filmi iniyor, ${eta} sonra birlikte devam edecek` : `${hold.name}: filmi iniyor, bekleniyor…`)
        : `${hold.name}: video takıldı, bekleniyor…`;
      btn = "Devam et";
      roomBarFn = () => send({ type: "play", position: state ? state.position : video.currentTime });
    }
  } else if (away && state && state.playing && !(typeof sitShown === "function" && sitShown())) {
    // Karakterler görünürken kopukluğu el ele duran karakterler gösterir (oturan.js).
    text = `${away.name}: bağlantı koptu, bekleniyor…`;
  }
  $("roomBarText").textContent = text;
  $("roomBarBtn").textContent = btn;
  $("roomBarBtn").hidden = !btn;
  $("roomBar").classList.toggle("plain", !btn);
  $("roomBar").hidden = !text;
}
$("roomBarBtn").addEventListener("click", (e) => { e.stopPropagation(); if (roomBarFn) roomBarFn(); });

// ---------- İzlendi ----------
// Film sonuna yaklaşınca odanın "izlediklerimiz" listesine eklenir.
let watchedKey = "";
video.addEventListener("timeupdate", () => {
  const dur = video.duration;
  if (!fileLoaded || !myFile || !(dur > 300) || video.currentTime < dur * 0.92) return;
  const key = myFile.name + "|" + Math.round(dur);
  if (key === watchedKey) return;
  watchedKey = key;
  const title = myFile.name.replace(VIDEO_EXT, "");
  // Dosya katalogdaki bir filmle eşleştiyse afişiyle birlikte kaydedilir.
  const tm = typeof catalogWatched === "function" ? catalogWatched() : null;
  send(tm ? { type: "watched", title: nowTm.title, tm } : { type: "watched", title });
});

// ---------- Klavye ----------
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, [contenteditable]") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!fileLoaded || !$("readyOverlay").hidden) return;
  // Büyük harf kilidi açıkken de çalışsın (F, K, M ...).
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === " " || k === "k") { togglePlay(); e.preventDefault(); }
  else if (k === "ArrowLeft" || k === "j") { skip(-10); tapFx("left", "−10"); e.preventDefault(); }
  else if (k === "ArrowRight" || k === "l") { skip(10); tapFx("right", "+10"); e.preventDefault(); }
  else if (k === "ArrowUp") { video.muted = false; setVol(Math.min(1, Math.round(volNow() * 10 + 1) / 10)); showVolHud(); showCtrls(); e.preventDefault(); }
  else if (k === "ArrowDown") { setVol(Math.max(0, Math.round(volNow() * 10 - 1) / 10)); showVolHud(); showCtrls(); e.preventDefault(); }
  else if (k === "f") $("fsBtn").click();
  else if (k === "n" && e.shiftKey && !$("cNext").hidden) $("cNext").click();
  else if (k === "m") { $("cMute").click(); showVolHud(); }
});

// Esc açık oynatıcı menüsünü kapatır.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && menusOpen()) { closePlayerMenus(); scheduleHide(); }
});

// Klavyeyle ses değişince üstte küçük gösterge.
const volHud = document.createElement("div");
volHud.className = "volHud";
volHud.setAttribute("aria-hidden", "true");
volHud.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z" class="fill"/><path d="M16 9a4 4 0 0 1 0 6"/></svg><b class="vhBar"><i></i></b><span></span>';
pWrap.appendChild(volHud);
let volHudTimer = 0;
function showVolHud() {
  const v = video.muted ? 0 : Math.round(volNow() * 100);
  volHud.querySelector("i").style.setProperty("--v", v + "%");
  volHud.querySelector("span").textContent = v ? "%" + v : "Sessiz";
  volHud.classList.add("on");
  clearTimeout(volHudTimer);
  volHudTimer = setTimeout(() => volHud.classList.remove("on"), 900);
}

// ---------- Bilgisayarda ipuçları ve kısayol listesi ----------
// Fareyle düğmenin üstüne gelince adı ve kısayolu görünür (room-polish.css).
const finePointer = matchMedia("(hover: hover) and (pointer: fine)").matches;
const PLAYER_KBD = { cPlay: "K", cBack2: "←", cFwd2: "→", cMute: "M", fsBtn: "F", cNext: "Shift+N" };
function tipButtons() {
  if (!finePointer || document.documentElement.classList.contains("tv")) return;
  for (const b of document.querySelectorAll("#ctrls .cBtn")) {
    if (PLAYER_KBD[b.id]) b.dataset.kbd = "  ·  " + PLAYER_KBD[b.id];
    if (!b.getAttribute("aria-label") && b.title) b.setAttribute("aria-label", b.title);
    b.removeAttribute("title"); // tarayıcının kendi ipucu ikinci kez çıkmasın
  }
}
// tv.js (html.tv) ve pip.js (küçük pencere düğmesi) bu dosyadan sonra yüklenir.
window.addEventListener("load", () => { tipButtons(); addKbdRow(); });

const KBD_ROWS = [
  [["Boşluk", "K"], "Oynat / durdur"],
  [["←", "J"], "10 sn geri"],
  [["→", "L"], "10 sn ileri"],
  [["↑", "↓"], "Ses aç / kıs"],
  [["M"], "Sesi kapat / aç"],
  [["F"], "Tam ekran"],
  [["Shift", "N"], "Sonraki bölüm"],
  [["G", "H"], "Altyazı 0,5 sn geri / ileri"],
  [["C"], "Altyazıyı göster / gizle"],
  [["Esc"], "Menüyü kapat"],
  [["?"], "Bu liste"],
];
let kbdDlg = null;
function openKbdHelp() {
  if (!kbdDlg) {
    kbdDlg = document.createElement("div");
    kbdDlg.className = "linkDlg";
    kbdDlg.hidden = true;
    const card = document.createElement("div");
    card.className = "linkDlgCard kbdCard";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Klavye kısayolları");
    card.tabIndex = -1;
    const head = document.createElement("div");
    head.className = "listHead";
    head.innerHTML = '<strong>Klavye kısayolları</strong><button class="iconBtn" type="button" aria-label="Kapat"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
    head.querySelector("button").addEventListener("click", closeKbdHelp);
    const list = document.createElement("div");
    list.className = "kbdList";
    for (const [keys, what] of KBD_ROWS) {
      const row = document.createElement("div");
      row.className = "kbdRow";
      const t = document.createElement("span");
      t.textContent = what;
      const kk = document.createElement("span");
      kk.className = "kbdKeys";
      for (const k of keys) { const el = document.createElement("kbd"); el.textContent = k; kk.appendChild(el); }
      row.append(t, kk);
      list.appendChild(row);
    }
    const note = document.createElement("p");
    note.className = "kbdNote";
    note.textContent = "Videoya çift tıklamak da tam ekranı açar.";
    card.append(head, list, note);
    kbdDlg.appendChild(card);
    kbdDlg.addEventListener("click", (e) => { if (e.target === kbdDlg) closeKbdHelp(); });
    document.body.appendChild(kbdDlg);
  }
  kbdDlg.hidden = false;
  kbdDlg.firstChild.focus();
}
function closeKbdHelp() { if (kbdDlg) kbdDlg.hidden = true; }
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, [contenteditable]") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (kbdDlg && !kbdDlg.hidden && (e.key === "Escape" || e.key === "?")) { closeKbdHelp(); e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (e.key === "?" && !$("app").hidden) { openKbdHelp(); e.preventDefault(); }
});
// Görüntü menüsünde de bulunsun (yalnızca fareli bilgisayarda).
function addKbdRow() {
  if (!finePointer || document.documentElement.classList.contains("tv") || $("smKbd")) return;
  const row = document.createElement("button");
  row.type = "button";
  row.id = "smKbd";
  row.className = "vmRow";
  row.innerHTML = "<span><strong>Klavye kısayolları</strong><small>Oynat, sar, ses, tam ekran</small></span>";
  const k = document.createElement("span");
  k.className = "kbdKeys";
  k.innerHTML = "<kbd>?</kbd>";
  row.appendChild(k);
  row.addEventListener("click", (e) => { e.stopPropagation(); closePlayerMenus(); openKbdHelp(); });
  $("setMenu").appendChild(row);
}

// Kontrol çubuğunun gerçek yüksekliği: altyazı kontrollerin arkasında kalmasın.
(function measureCtrls() {
  const bottom = document.querySelector("#ctrls .cBottom");
  const set = () => pWrap.style.setProperty("--ctrlH", bottom.offsetHeight + "px");
  if (window.ResizeObserver) new ResizeObserver(set).observe(bottom);
  window.addEventListener("resize", set);
  set();
})();

// Çerçeveyi videonun oranına yaklaştır (4:3 ile 2.4:1 arası); dikey videoda
// kontrol çubuğu siyah boşlukta kalmasın.
video.addEventListener("loadedmetadata", () => {
  const r = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
  pWrap.style.setProperty("--ar", String(Math.min(2.4, Math.max(4 / 3, r))));
});

// Süreye dokununca geçen / kalan süre arasında geçer (Ayarlar > Oynatma ile aynı tercih).
$("cTime").addEventListener("click", (e) => {
  e.stopPropagation();
  let on = false;
  try { on = localStorage.getItem("sw-remain") === "1"; localStorage.setItem("sw-remain", on ? "0" : "1"); } catch {}
  renderTime();
  if (typeof showCtrls === "function") showCtrls();
});

// ---------- Yükleniyor göstergesi ----------
// Sarınca ya da veri gelmeyince video son karede durur; bu "dondu" gibi
// görünüyordu. Kısa bekleyişlerde (yarım saniyeden az) hiç çıkmaz.
(function vLoadInit() {
  const el = $("vLoad");
  if (!el) return;
  let timer = 0;
  const busy = () => !!video.currentSrc && !pWrap.classList.contains("empty") &&
    (video.seeking || (!video.paused && video.readyState < 3));
  const check = () => {
    if (busy()) {
      if (el.hidden && !timer) timer = setTimeout(() => { timer = 0; if (busy()) el.hidden = false; }, 450);
    } else {
      clearTimeout(timer); timer = 0;
      el.hidden = true;
    }
  };
  for (const ev of ["waiting", "seeking", "seeked", "playing", "canplay", "canplaythrough", "pause", "play", "emptied", "loadeddata", "timeupdate", "error"]) {
    video.addEventListener(ev, check);
  }
  setInterval(check, 1000);
})();
