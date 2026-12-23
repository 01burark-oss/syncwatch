// Sesli sohbet (WebRTC, yalnızca ses).
// Varsayılan: tarayıcının kendi yankı/gürültü engellemesi, mikrofon sesi
// doğrudan gönderilir (en az gecikme ve bozulma). İsteyen "Güçlü gürültü
// engelleme"yi açabilir: o zaman tarayıcının engellemesi kapanır ve yerine
// RNNoise (yapay zekâ tabanlı) çalışır; ikisi üst üste binip konuşmayı kesmesin.
// Opus mono 64 kbps, paket kaybına karşı FEC açık; bağlantı zayıflarsa tarayıcı
// bit hızını kendisi düşürür. Biri konuşurken video sesi otomatik kısılır.
//
// app.js ve transfer.js'teki genel değişken/fonksiyonları kullanır:
//   myId, members, send, sendSignal, toast, $, iceServersCache, ICE_FALLBACK,
//   loadIceServers, video
"use strict";

const VOICE_BITRATE = 64000;  // Opus ortalama hedef (Discord ile aynı)
const VOICE_MAX_BITRATE = 64000;
const SPEAK_LEVEL = 0.025;   // bu seviyenin üstü "konuşuyor" sayılır
const DUCK_TO = 0.3;         // konuşma sırasında video sesi bu orana iner
const DUCK_RELEASE_MS = 900;
const NS_KEY = "sw-strong-ns";
const PEER_CONNECT_MS = 20000; // ses/kamera bağlantısı bu sürede kurulamazsa yeniden denenir
const ICE_RESTART_WAIT_MS = 1000; // "disconnected" kendiliğinden düzelmezse bu kadar sonra ICE yenilenir
const ICE_RESTART_GAP_MS = 3000;  // iki ICE yenileme arasında en az bu kadar

let voiceOn = false;
let micStream = null;        // mikrofonun kendisi
let sendStream = null;       // karşıya giden ses (güçlü modda RNNoise çıkışı)
let micChain = null;         // { ctx, nodes, rn } yalnız güçlü modda
let micDefaultGroup = "";    // mikrofon açılırken "varsayılan" cihazın groupId'si (Bluetooth takılınca değişir)
let audioCtx = null;         // konuşanı algılamak için
let strongNs = readStrongNs();
// Sesli sohbete butona dokununca bağlanılır, bas konuş varsayılan açık: mikrofon
// yalnızca buton (ya da V tuşu) basılıyken karşıya ses gönderir.
// Menüden kapatılınca mikrofon hep açık kalır.
const PTT_KEY = "sw-ptt3";
let pttMode = (() => { try { return localStorage.getItem(PTT_KEY) !== "0"; } catch { return true; } })();
let pttHeld = false;
const vpeers = new Map(); // peerId -> { pc, audio, analyser, buf, pendingIce, speaking }
let seenVoice = new Set();  // önceki presence'ta sesli sohbette olanlar

function readStrongNs() {
  try { return localStorage.getItem(NS_KEY) === "1"; } catch { return false; }
}

// ---------- Aç / kapat ----------
$("voiceBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  if (!voiceOn) joinVoice();
  else toggleVoiceMenu();
});
$("vmLeave").addEventListener("click", () => { closeVoiceMenu(); leaveVoice(); });
$("vmNs").addEventListener("click", () => setStrongNs(!strongNs));
$("vmPtt").addEventListener("click", () => {
  pttMode = !pttMode;
  try { localStorage.setItem(PTT_KEY, pttMode ? "1" : "0"); } catch {}
  pttHeld = false;
  dropHold();
  applyMicGate();
  renderVoiceMenu();
  toast(pttMode ? "Bas konuş açık" : "Mikrofon açık · konuştuğun her şey duyulur");
});

// ---------- Bas konuş ----------
function applyMicGate() {
  const on = voiceOn && (!pttMode || pttHeld);
  if (sendStream) for (const t of sendStream.getAudioTracks()) t.enabled = on;
  const b = $("pttBtn");
  b.hidden = !(voiceOn && pttMode);
  b.classList.toggle("talking", voiceOn && pttMode && pttHeld);
  $("voiceBtn").classList.toggle("live", voiceOn && on);
}
let lastAloneHint = 0;
// Bas konuş sırasında mikrofondan gerçekten ses geliyor mu, karşıya gidiyor mu?
let micMeter = null; // { an, buf }
let holdInfo = null;
function micLevel() {
  if (!micMeter) return -1;
  micMeter.an.getFloatTimeDomainData(micMeter.buf);
  let p = 0;
  for (const x of micMeter.buf) p = Math.max(p, Math.abs(x));
  return p;
}
async function sentBytes() {
  let n = 0;
  for (const v of vpeers.values()) {
    try { (await v.pc.getStats()).forEach((r) => { if (r.type === "outbound-rtp" && r.kind === "audio") n += r.bytesSent || 0; }); } catch {}
  }
  return n;
}
function startHold() {
  const h = { t: Date.now(), peak: 0, bytes0: 0, timer: 0 };
  holdInfo = h;
  sentBytes().then((b) => { h.bytes0 = b; });
  h.timer = setInterval(() => { h.peak = Math.max(h.peak, micLevel()); }, 100);
}
// Ölçümü sonuçsuz bırak (bas konuş kapandı, sesli sohbetten çıkıldı): zamanlayıcı kalmasın.
function dropHold() {
  if (holdInfo) clearInterval(holdInfo.timer);
  holdInfo = null;
}
async function endHold() {
  const h = holdInfo;
  holdInfo = null;
  if (!h) return;
  clearInterval(h.timer);
  const dur = (Date.now() - h.t) / 1000;
  if (dur < 1.5) return;
  const sent = (await sentBytes()) - h.bytes0;
  const t = micStream && micStream.getAudioTracks()[0];
  const ts = sendStream && sendStream.getAudioTracks()[0];
  vdiag(`bas konuş ${dur.toFixed(1)}sn seviye=${h.peak.toFixed(3)} giden=${sent}B mik="${t ? t.label.slice(0, 40) : "-"}" muted=${t ? t.muted : "-"} enabled=${ts ? ts.enabled : "-"} eş=${vpeers.size}`);
  if (h.peak >= 0 && h.peak < 0.003) toast("Mikrofonundan ses gelmiyor. Tarayıcıda doğru mikrofonun seçili olduğunu ve sessize alınmadığını kontrol et.");
}
function talk(on) {
  if (!pttMode || !voiceOn || pttHeld === on) return;
  if (on) startHold(); else endHold();
  // Sesli sohbet artık isteğe bağlı: karşı taraf katılmadıysa konuşan bilsin.
  if (on && !members.some((m) => m.id !== myId && m.voice) && Date.now() - lastAloneHint > 8000) {
    lastAloneHint = Date.now();
    toast("Karşı taraf sesli sohbette değil, seni duyamaz. Onun da mikrofon butonuna dokunması gerek.");
  }
  pttHeld = on;
  applyMicGate();
}
(function bindPtt() {
  const b = $("pttBtn");
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); try { b.setPointerCapture(e.pointerId); } catch {} talk(true); });
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(ev, () => talk(false));
  b.addEventListener("click", (e) => e.stopPropagation());
  b.addEventListener("contextmenu", (e) => e.preventDefault());
  // Klavyeyle odaklanan düğme: Boşluk / Enter basılıyken konuşur.
  b.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault(); e.stopPropagation();
    if (!e.repeat) talk(true);
  });
  b.addEventListener("keyup", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); talk(false); } });
  b.addEventListener("blur", () => talk(false));
  document.addEventListener("keydown", (e) => {
    // Ctrl+V (yapıştır) ya da yazı alanındayken V konuşma başlatmasın.
    if ((e.key === "v" || e.key === "V") && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey
      && !(e.target.closest && e.target.closest("input, textarea, select, [contenteditable]"))) talk(true);
  });
  document.addEventListener("keyup", (e) => { if (e.key === "v" || e.key === "V") talk(false); });
  window.addEventListener("blur", () => talk(false));
  // Telefonda uygulama arka plana geçince parmak kalkmasa da bas konuş bırakılsın.
  document.addEventListener("visibilitychange", () => { if (document.hidden) talk(false); });
})();
document.addEventListener("click", (e) => {
  if (!$("voiceMenu").hidden && !e.target.closest("#voiceMenu")) closeVoiceMenu();
});

function toggleVoiceMenu() {
  const m = $("voiceMenu");
  $("peopleMenu").hidden = true;
  $("fileMenu").hidden = true;
  m.hidden = !m.hidden;
  renderVoiceMenu();
}
function closeVoiceMenu() { $("voiceMenu").hidden = true; }
function renderVoiceMenu() {
  $("vmPtt").setAttribute("aria-checked", pttMode ? "true" : "false");
  $("vmPttSub").textContent = pttMode
    ? "Açık · konuşurken butonu basılı tut (bilgisayarda V)"
    : "Kapalı · mikrofon hep açık";
  $("vmNs").setAttribute("aria-checked", strongNs ? "true" : "false");
  $("vmNsSub").textContent = strongNs
    ? "Açık · fan, klavye, sokak sesini siler"
    : "Kapalı · tarayıcının normal engellemesi çalışıyor";
}

function vdiag(t) {
  if (typeof diag === "function") diag(`ses: ${t} ice=${(iceServersCache || []).length}${(iceServersCache || []).some((x) => JSON.stringify(x.urls).includes("turn")) ? "+turn" : ""} ptt=${pttMode ? 1 : 0}`);
}

let voiceJoining = false;
async function joinVoice() {
  if (voiceOn || voiceJoining) return; // çift dokunuşta mikrofon iki kez açılmasın
  voiceJoining = true;
  try { await joinVoiceNow(); } finally { voiceJoining = false; }
}
async function joinVoiceNow() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast("Bu tarayıcı mikrofonu desteklemiyor");
    return;
  }
  setVoiceBtn("busy");
  ensureAudioCtx(); // dokunuş anında oluşsun (iOS)
  try {
    await openMic(strongNs);
  } catch (err) {
    vdiag(`mikrofon açılamadı ${err && err.name}`);
    setVoiceBtn("off");
    toast(micErrorText(err));
    return;
  }
  await loadIceServers();
  voiceOn = true;
  pttHeld = false;
  applyMicGate();
  send({ type: "voice", on: true });
  vdiag(`katıldı, sohbette ${members.filter((m) => m.id !== myId && m.voice).length} kişi`);
  setVoiceBtn("on");
  toast(sameNetworkPeer() ? "Aynı ağdasınız: yankı olmaması için iki tarafta da kulaklık takın"
    : pttMode ? "Sesli sohbete bağlandın · konuşmak için “Bas konuş”u basılı tut"
    : "Sesli sohbettesin · en iyi ses için kulaklık tak");
  syncVoicePeers();
}

function micErrorText(err) {
  const n = err && err.name;
  if (n === "NotFoundError" || n === "OverconstrainedError") return "Mikrofon bulunamadı";
  if (n === "NotReadableError" || n === "AbortError") return "Mikrofon açılamadı · başka bir uygulama kullanıyor olabilir";
  if (n === "NotAllowedError" || n === "SecurityError") return "Mikrofon izni verilmedi · tarayıcının adres çubuğundan izin verebilirsin";
  return "Mikrofon açılamadı";
}

// Mikrofonu aç; güçlü modda RNNoise'tan geçir. micStream ve sendStream'i kurar.
async function openMic(strong) {
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: { ideal: true },
      noiseSuppression: { ideal: !strong }, // güçlü modda RNNoise yapıyor
      autoGainControl: { ideal: true },
      channelCount: { ideal: 1 },
    },
  });
  let out = mic;
  let chain = null;
  if (strong) {
    chain = await buildRnnoiseChain(mic);
    if (chain) out = chain.stream;
    else {
      // Olmadıysa tarayıcının kendi engellemesiyle devam et.
      mic.getTracks().forEach((t) => t.stop());
      strongNs = false;
      toast("Bu cihazda güçlü gürültü engelleme çalışmıyor");
      return openMic(false);
    }
  }
  micStream = mic;
  sendStream = out;
  micChain = chain;
  micMeter = null;
  // Cihaz çıkarıldı (Bluetooth kulaklık koptu, kablo çekildi) ya da izin geri alındı:
  // sessizce ölü mikrofonla kalınmasın, varsayılan mikrofon yeniden açılsın.
  for (const t of mic.getAudioTracks()) t.addEventListener("ended", () => { if (voiceOn && micStream === mic) micLost(); });
  try {
    ensureAudioCtx();
    if (audioCtx) {
      const an = audioCtx.createAnalyser();
      an.fftSize = 1024;
      const src = audioCtx.createMediaStreamSource(mic);
      src.connect(an);
      micMeter = { an, src, buf: new Float32Array(an.fftSize) };
    }
  } catch {}
  micDefaultGroup = await defaultMicGroup();
}

// Tarayıcının "varsayılan" mikrofon kaydı (yalnız masaüstü Chrome/Edge'de var).
async function defaultMicGroup() {
  try {
    const d = (await navigator.mediaDevices.enumerateDevices()).find((x) => x.kind === "audioinput" && x.deviceId === "default");
    return d ? d.groupId : "";
  } catch { return ""; }
}

// Verilen mikrofon takımını kapat (genel değişkenlere dokunmaz).
function releaseMic(m) {
  if (m.micChain) {
    for (const n of m.micChain.nodes) { try { n.disconnect(); } catch {} }
    try { m.micChain.rn.port.postMessage("destroy"); } catch {}
    try { m.micChain.ctx.close(); } catch {}
  }
  if (m.micMeter) { try { m.micMeter.src.disconnect(); } catch {} }
  if (m.sendStream && m.sendStream !== m.micStream) m.sendStream.getTracks().forEach((t) => t.stop());
  if (m.micStream) m.micStream.getTracks().forEach((t) => t.stop());
}

function closeMic() {
  releaseMic({ micStream, sendStream, micChain, micMeter });
  micChain = null;
  micMeter = null;
  micStream = null;
  sendStream = null;
}

// Görüşmeyi kesmeden mikrofonu yeniden aç (mod değişti, cihaz değişti) ve yeni
// sesi mevcut bağlantılara tak. Başarısızsa eskisi kalır ve false döner.
let micSwapping = false;
async function swapMic(strong) {
  if (micSwapping || !voiceOn) return false;
  micSwapping = true;
  const old = { micStream, sendStream, micChain, micMeter };
  try {
    await openMic(strong);
  } catch (err) {
    micStream = old.micStream; sendStream = old.sendStream; micChain = old.micChain; micMeter = old.micMeter;
    micSwapping = false;
    vdiag(`mikrofon yeniden açılamadı ${err && err.name}`);
    return false;
  }
  if (!voiceOn) { // açılırken sesli sohbetten çıkıldı
    releaseMic({ micStream, sendStream, micChain, micMeter });
    micStream = sendStream = micChain = micMeter = null;
    micSwapping = false;
    return false;
  }
  applyMicGate();
  const track = sendStream.getAudioTracks()[0];
  for (const vp of vpeers.values()) {
    for (const s of vp.pc.getSenders()) {
      if (s.track && s.track.kind === "audio") await s.replaceTrack(track).catch(() => {});
    }
  }
  releaseMic(old);
  micSwapping = false;
  return true;
}

// Görüşmeyi kesmeden modu değiştir.
async function setStrongNs(on) {
  if (micSwapping) return;
  strongNs = on;
  try { localStorage.setItem(NS_KEY, on ? "1" : "0"); } catch {}
  renderVoiceMenu();
  if (!voiceOn) return;
  if (!(await swapMic(on))) toast("Mikrofon değiştirilemedi");
  renderVoiceMenu();
}

// Mikrofon kendiliğinden kapandı: yenisini aç. Hiç yoksa sohbette kalınır (karşıyı
// duymaya devam edersin), cihaz takılınca devicechange yeniden dener.
let micLostAt = 0;
async function micLost() {
  if (micSwapping) return; // zaten yenisi açılıyor
  vdiag("mikrofon kapandı (cihaz çıkarıldı?)");
  if (await swapMic(strongNs)) {
    if (Date.now() - micLostAt > 5000) toast("Mikrofon değişti · ses yeni cihazdan gidiyor");
  } else if (voiceOn && Date.now() - micLostAt > 5000) {
    toast("Mikrofon bağlantısı koptu · karşı taraf seni duyamıyor");
  }
  micLostAt = Date.now();
}

// Kulaklık takıldı / çıkarıldı: kullanılan mikrofon gittiyse ya da tarayıcının
// varsayılanı değiştiyse yeni varsayılana geç.
let devTimer = 0;
async function micDevicesChanged() {
  if (!voiceOn || !micStream || micSwapping) return;
  const t = micStream.getAudioTracks()[0];
  if (!t || t.readyState === "ended") { micLost(); return; }
  let inputs;
  try { inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput"); } catch { return; }
  const id = (t.getSettings && t.getSettings().deviceId) || "";
  const def = inputs.find((d) => d.deviceId === "default");
  const gone = !!id && inputs.some((d) => d.deviceId) && !inputs.some((d) => d.deviceId === id);
  const moved = def && micDefaultGroup && def.groupId && def.groupId !== micDefaultGroup;
  if (!gone && !moved) return;
  vdiag(`mikrofon cihazı değişti (${gone ? "çıkarıldı" : "varsayılan değişti"})`);
  if (await swapMic(strongNs)) toast("Mikrofon değişti · ses yeni cihazdan gidiyor");
}
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener("devicechange", () => {
    clearTimeout(devTimer);
    devTimer = setTimeout(micDevicesChanged, 700); // takılırken birkaç olay art arda gelir
  });
}

// mic -> RNNoise -> karşı taraf. Kendi AudioContext'i, cihazın doğal hızında
// (RNNoise 48 kHz ister; cihaz farklıysa yeniden örnekleme sesi titretmesin
// diye hiç açılmaz).
let rnnoiseWasm = null;
async function buildRnnoiseChain(mic) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !window.AudioWorkletNode) return null;
  let ctx = null;
  try {
    ctx = new AC({ latencyHint: "interactive" });
    if (ctx.sampleRate !== 48000 || !ctx.audioWorklet) { ctx.close(); return null; }
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    await ctx.audioWorklet.addModule("vendor/rnnoise/worklet.js");
    if (!rnnoiseWasm) {
      const simd = WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11]));
      const r = await fetch(simd ? "vendor/rnnoise/rnnoise_simd.wasm" : "vendor/rnnoise/rnnoise.wasm");
      if (!r.ok) throw new Error("wasm " + r.status);
      rnnoiseWasm = await r.arrayBuffer();
    }
    const src = ctx.createMediaStreamSource(mic);
    const rn = new AudioWorkletNode(ctx, "@sapphi-red/web-noise-suppressor/rnnoise", {
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { maxChannels: 1, wasmBinary: rnnoiseWasm.slice(0) },
    });
    const dst = ctx.createMediaStreamDestination();
    dst.channelCount = 1;
    src.connect(rn);
    rn.connect(dst);
    return { ctx, nodes: [src, rn, dst], rn, stream: dst.stream };
  } catch (err) {
    console.warn("[SyncWatch] gürültü engelleme açılamadı", err);
    try { ctx && ctx.close(); } catch {}
    return null;
  }
}

// Aynı internet bağlantısından biri sesli sohbette mi (aynı ev/oda olabilir)?
function sameNetworkPeer() {
  const me = members.find((m) => m.id === myId);
  return !!(me && me.net && members.some((m) => m.id !== myId && m.net === me.net));
}

function leaveVoice() {
  voiceOn = false;
  closeVoiceMenu();
  send({ type: "voice", on: false });
  for (const id of [...vpeers.keys()]) closeVoicePeer(id, true);
  closeMic();
  pttHeld = false;
  dropHold();
  applyMicGate();
  setVoiceBtn("off");
  unduck();
  // Ses bağlamı boşta da cihazın ses donanımını uyanık tutar (pil): katılınca yeniden açılır.
  if (audioCtx) { try { audioCtx.close(); } catch {} audioCtx = null; }
}

function setVoiceBtn(state) {
  const b = $("voiceBtn");
  b.classList.toggle("on", state === "on");
  b.classList.toggle("busy", state === "busy");
  b.setAttribute("aria-pressed", state === "on" ? "true" : "false");
  b.title = state === "on" ? "Ses ayarları" : "Sesli sohbete katıl";
  renderVoiceHint();
}

// Başkası sesli sohbetteyse ve ben değilsem butonda küçük bir işaret.
function renderVoiceHint() {
  const others = members.some((m) => m.id !== myId && m.voice);
  $("voiceBtn").classList.toggle("invite", !voiceOn && others);
}

// Her presence mesajında çağrılır (app.js).
function onVoicePresence() {
  const now = new Set(members.filter((m) => m.voice).map((m) => m.id));
  for (const m of members) {
    if (m.id !== myId && m.voice && !seenVoice.has(m.id) && !voiceOn) {
      toast(`${m.name} sesli sohbete katıldı · mikrofona dokun`);
    }
  }
  seenVoice = now;
  renderVoiceHint();
  syncVoicePeers();
}

// Sesli sohbetteki herkesle bağlantı olsun; çakışmasın diye küçük kimlikli
// taraf aramayı başlatır.
function syncVoicePeers() {
  const inVoice = members.filter((m) => m.id !== myId && m.voice);
  for (const id of [...vpeers.keys()]) {
    if (!voiceOn || !inVoice.some((m) => m.id === id)) closeVoicePeer(id, false);
  }
  if (!voiceOn || !myId) return;
  for (const m of inVoice) {
    if (m.away) continue; // kopukken arama ona ulaşmaz; dönünce presence yeniden aratır
    const vp = vpeers.get(m.id);
    if (!vp && myId < m.id) callVoicePeer(m.id);
    // Sunucu bağlantısı geri geldi: kopukken gönderilen ICE yenileme kaybolmuş olabilir.
    else if (vp) rtcKick(vp, voiceHealer(m.id, vp), false);
  }
}

// Sunucuya yeniden bağlanınca (yeni kimlik) tüm ses bağlantılarını bırak;
// sonraki presence ile yeniden kurulur.
function resetVoicePeers() {
  for (const id of [...vpeers.keys()]) closeVoicePeer(id, false);
}

// ---------- Kopan bağlantıyı onarma (ses ve kamera ortak) ----------
// Ağ değişince (Wi-Fi → mobil veri, modem yeniden başladı) eski aday çifti ölür.
// Bağlantıyı yıkıp baştan kurmak yerine önce ICE yenilenir (yeni adaylar, aynı
// bağlantı): ses/görüntü ~1 sn'de geri gelir. PEER_CONNECT_MS içinde düzelmezse
// eski yol: bağlantı kapatılıp baştan kurulur. Yenileme teklifini çakışmasın diye
// yalnızca arayan taraf (küçük kimlik) yapar; öbür taraf ondan ister.
// e: { pc, connected, healing, timer, healTimer, restartAt }
// h: { alive(), caller(), restart(), ask(), rebuild(), log(t) }
function rtcBroken(pc) {
  const c = pc.connectionState, i = pc.iceConnectionState;
  return c === "disconnected" || c === "failed" || i === "disconnected" || i === "failed";
}
// connectionstatechange'de çağrılır. Bağlandıysa onarım süresini (ms) ya da -1 döner.
function rtcOnState(e, h) {
  if (!h.alive()) return -1;
  const st = e.pc.connectionState;
  if (st === "connected") {
    clearTimeout(e.timer); clearTimeout(e.healTimer);
    const took = e.healing ? Date.now() - e.healing : -1;
    e.healing = 0;
    e.connected = true;
    return took;
  }
  if (e.connected && (st === "disconnected" || st === "failed")) rtcHeal(e, h, st === "failed" ? 0 : ICE_RESTART_WAIT_MS);
  return -1;
}
function rtcHeal(e, h, delay) {
  if (!e.healing) {
    e.healing = Date.now();
    h.log("koptu, ICE yenileniyor");
    clearTimeout(e.timer);
    e.timer = setTimeout(() => {
      if (!h.alive() || e.pc.connectionState === "connected") return;
      h.log("ICE yenileme tutmadı, baştan kuruluyor");
      h.rebuild();
    }, PEER_CONNECT_MS);
  }
  clearTimeout(e.healTimer);
  e.healTimer = setTimeout(() => rtcKick(e, h, false), delay);
}
// force: bağlantı sağlam görünse de yenile (ağ değişti, eski yol ölmüş olabilir).
function rtcKick(e, h, force) {
  if (!h.alive() || !e.connected) return;
  if (!force && !rtcBroken(e.pc)) return;
  const wait = ICE_RESTART_GAP_MS - (Date.now() - (e.restartAt || 0));
  if (wait > 0) {
    clearTimeout(e.healTimer);
    // Az önce yenilendi (zaten şimdiki ağda): yalnızca hâlâ kopuksa yinele.
    e.healTimer = setTimeout(() => rtcKick(e, h, false), wait);
    return;
  }
  e.restartAt = Date.now();
  if (h.caller()) h.restart(); else h.ask();
}
// Sinyal sırasındaki tek bir adım en fazla bu kadar bekletir. Bağlantı bir işlem
// sürerken kapatılırsa (karşı taraf kamerayı açtı, bağlantı yenilendi) o işlemin
// sözü hiç sonuçlanmayabiliyor; o zaman sıra sonsuza kadar tıkanıp sonraki bütün
// teklif/yanıtlar bekliyordu (kamera "bağlanıyor"da kalıyordu).
const SIGNAL_STEP_MS = 8000;
function rtcStep(p) {
  let t = 0;
  return Promise.race([p, new Promise((r) => { t = setTimeout(r, SIGNAL_STEP_MS); })]).finally(() => clearTimeout(t));
}
// Teklif kimliği: yanıt hangi teklife ait? Bağlantı yenilenirken eski teklifin geç
// gelen yanıtı yeni teklife uygulanıp bağlantıyı bozmasın.
function rtcOid() { return Math.random().toString(36).slice(2, 10); }

// Yenileme teklifini hazırla (arayan taraf). Sinyal sırası içinde çağrılmalı.
async function rtcRestartOffer(pc, alive, tune) {
  try {
    if (iceServersCache) pc.setConfiguration({ ...pc.getConfiguration(), iceServers: iceServersCache });
  } catch {}
  const offer = await pc.createOffer({ iceRestart: true });
  if (!alive()) return null;
  await pc.setLocalDescription({ type: "offer", sdp: tune ? tune(offer.sdp) : offer.sdp });
  return pc.localDescription.sdp;
}
// Ağ değişti: tarayıcı çevrimiçi oldu ya da telefon Wi-Fi ile mobil veri arasında geçti.
const netChangeFns = [];
function onNetworkChange(fn) { netChangeFns.push(fn); }
(function watchNetwork() {
  let t = 0;
  const fire = (why) => {
    clearTimeout(t);
    t = setTimeout(() => { for (const f of netChangeFns) { try { f(why); } catch (err) { console.warn("[SyncWatch]", err); } } }, 400);
  };
  window.addEventListener("online", () => fire("online"));
  const c = navigator.connection;
  if (c && c.addEventListener && "type" in c) {
    // "change" hız tahmini değişince de gelir; yalnızca bağlantı türü değişince say.
    let type = c.type;
    c.addEventListener("change", () => { if (c.type !== type) { type = c.type; if (type !== "none") fire("type " + type); } });
  }
})();

function voiceHealer(peerId, vp) {
  return {
    alive: () => vpeers.get(peerId) === vp && voiceOn,
    caller: () => !!myId && myId < peerId,
    restart: () => { voiceChain = voiceChain.then(() => rtcStep(restartVoiceIce(peerId, vp))).catch((err) => console.warn("[SyncWatch] ses", err)); },
    ask: () => sendSignal(peerId, { kind: "v-restart" }),
    rebuild: () => { closeVoicePeer(peerId, false); syncVoicePeers(); },
    log: (t) => vdiag(t),
  };
}
async function restartVoiceIce(peerId, vp) {
  const h = voiceHealer(peerId, vp);
  if (!h.alive()) return;
  const sdp = await rtcRestartOffer(vp.pc, h.alive, tuneOpus);
  if (sdp) sendSignal(peerId, { kind: "v-offer", sdp, restart: true, oid: (vp.oid = rtcOid()) });
}
onNetworkChange((why) => {
  for (const [id, vp] of vpeers) {
    if (!vp.connected) continue;
    vdiag(`ağ değişti (${why}), ICE yenileniyor`);
    rtcKick(vp, voiceHealer(id, vp), true);
  }
});

// ---------- Bağlantı ----------
function newVoicePeer(peerId) {
  const pc = new RTCPeerConnection({ iceServers: iceServersCache || ICE_FALLBACK });
  const vp = { pc, audio: null, analyser: null, buf: null, pendingIce: [], speaking: false };
  vpeers.set(peerId, vp);
  pc.onicecandidate = (e) => { if (e.candidate) sendSignal(peerId, { kind: "v-ice", candidate: e.candidate }); };
  pc.ontrack = (e) => attachRemoteAudio(peerId, vp, e.streams[0] || new MediaStream([e.track]));
  pc.onconnectionstatechange = () => {
    if (vpeers.get(peerId) !== vp) return;
    const wasConnected = vp.connected;
    const healed = rtcOnState(vp, voiceHealer(peerId, vp));
    if (pc.connectionState === "connected") {
      if (healed >= 0) { vdiag(`ses yeniden bağlandı (ICE yenilendi, ${(healed / 1000).toFixed(1)} sn)`); return; }
      if (wasConnected) return;
      pc.getStats().then((st) => {
        let pair = null;
        st.forEach((r) => { if (r.type === "candidate-pair" && r.state === "succeeded" && r.nominated) pair = r; });
        const loc = pair && st.get(pair.localCandidateId);
        vdiag(`ses bağlandı ${loc ? loc.candidateType : "?"}`);
      }).catch(() => vdiag("ses bağlandı"));
    }
    // Hiç bağlanamadıysa (ilk kurulum) eski yol: kapat, arayan taraf biraz sonra yeniden dener.
    if (pc.connectionState === "failed" && !vp.connected) {
      vdiag("ses bağlantısı kurulamadı (failed)");
      closeVoicePeer(peerId, false);
      setTimeout(() => syncVoicePeers(), 2000);
    }
  };
  const out = sendStream || micStream;
  for (const t of out.getAudioTracks()) pc.addTrack(t, out);
  // Sinyal mesajı kaybolursa (sunucu bağlantısı o an kopuktu) bağlantı hiç kurulmaz ve
  // yeniden de denenmezdi: belli bir sürede bağlanmazsa bırakıp baştan kur.
  vp.timer = setTimeout(() => {
    if (vpeers.get(peerId) !== vp || pc.connectionState === "connected") return;
    vdiag(`ses bağlantısı kurulamadı (zaman aşımı, ${pc.connectionState})`);
    closeVoicePeer(peerId, false);
    syncVoicePeers();
  }, PEER_CONNECT_MS);
  return vp;
}

async function callVoicePeer(peerId) {
  const vp = newVoicePeer(peerId);
  try {
    const offer = await vp.pc.createOffer();
    if (vpeers.get(peerId) !== vp) return;
    await vp.pc.setLocalDescription({ type: "offer", sdp: tuneOpus(offer.sdp) });
    limitBitrate(vp.pc);
    sendSignal(peerId, { kind: "v-offer", sdp: vp.pc.localDescription.sdp, oid: (vp.oid = rtcOid()) });
  } catch (err) {
    console.warn("[SyncWatch] ses", err);
    if (vpeers.get(peerId) === vp) closeVoicePeer(peerId, false);
  }
}

let voiceChain = Promise.resolve();
function handleVoiceSignal(m) {
  voiceChain = voiceChain.then(() => rtcStep(onVoiceSignal(m))).catch((err) => console.warn("[SyncWatch] ses", err));
}

async function onVoiceSignal(m) {
  const from = m.fromId;
  const d = m.data;
  if (d.kind === "v-offer") {
    if (!voiceOn) { sendSignal(from, { kind: "v-bye" }); return; }
    if (d.restart) {
      // ICE yenileme: aynı bağlantı kalır, yalnızca yeni adaylar.
      const vp = vpeers.get(from);
      if (!vp || !vp.pc.remoteDescription || vp.pc.signalingState !== "stable") { sendSignal(from, { kind: "v-reset" }); return; }
      await vp.pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
      const answer = await vp.pc.createAnswer();
      await vp.pc.setLocalDescription({ type: "answer", sdp: tuneOpus(answer.sdp) });
      sendSignal(from, { kind: "v-answer", sdp: vp.pc.localDescription.sdp, oid: d.oid });
      return;
    }
    closeVoicePeer(from, false);
    const vp = newVoicePeer(from);
    await vp.pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
    await flushVoiceIce(vp);
    const answer = await vp.pc.createAnswer();
    await vp.pc.setLocalDescription({ type: "answer", sdp: tuneOpus(answer.sdp) });
    limitBitrate(vp.pc);
    sendSignal(from, { kind: "v-answer", sdp: vp.pc.localDescription.sdp, oid: d.oid });
  } else if (d.kind === "v-answer") {
    const vp = vpeers.get(from);
    // Geç gelen ya da yinelenen yanıt (ICE yenileme) bağlantıyı bozmasın.
    if (vp && vp.pc.signalingState === "have-local-offer" && (!d.oid || d.oid === vp.oid)) { await vp.pc.setRemoteDescription({ type: "answer", sdp: d.sdp }); await flushVoiceIce(vp); }
  } else if (d.kind === "v-restart") {
    // Karşı taraf ağ değiştirdi: arayan biziz, ICE'ı yenile.
    const vp = vpeers.get(from);
    if (vp) rtcKick(vp, voiceHealer(from, vp), true);
  } else if (d.kind === "v-reset") {
    // Yenileme teklifi karşıda bir bağlantıya denk gelmedi: baştan kur.
    closeVoicePeer(from, false);
    syncVoicePeers();
  } else if (d.kind === "v-ice") {
    const vp = vpeers.get(from);
    if (!vp || !d.candidate) return;
    if (!vp.pc.remoteDescription) vp.pendingIce.push(d.candidate);
    else await vp.pc.addIceCandidate(d.candidate).catch(() => {});
  } else if (d.kind === "v-bye") {
    closeVoicePeer(from, false);
  }
}

async function flushVoiceIce(vp) {
  const list = vp.pendingIce;
  vp.pendingIce = [];
  for (const c of list) await vp.pc.addIceCandidate(c).catch(() => {});
}

function closeVoicePeer(peerId, sayBye) {
  const vp = vpeers.get(peerId);
  if (!vp) return;
  vpeers.delete(peerId);
  clearTimeout(vp.timer);
  if (sayBye) sendSignal(peerId, { kind: "v-bye" });
  try { vp.pc.close(); } catch {}
  clearTimeout(vp.healTimer);
  if (vp.src) { try { vp.src.disconnect(); } catch {} }
  if (vp.audio) { vp.audio.srcObject = null; vp.audio.remove(); }
  setSpeaking(peerId, false);
}

// Opus'u konuşma için ayarla: mono, düşük bit hızı, DTX ve FEC.
function tuneOpus(sdp) {
  const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
  if (!m) return sdp;
  const pt = m[1];
  // DTX kapalı: sessizlikte paket kesmek, gürültü engellemeyle birlikte
  // kelime başlarını yutup sesi kesik kesik yapabiliyor.
  const extra = { usedtx: "0", useinbandfec: "1", stereo: "0", "sprop-stereo": "0", maxplaybackrate: "48000", maxaveragebitrate: String(VOICE_BITRATE) };
  const re = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  if (re.test(sdp)) {
    return sdp.replace(re, (_, params) => {
      const map = new Map(params.split(";").map((kv) => kv.split("=")));
      for (const [k, v] of Object.entries(extra)) map.set(k, v);
      return `a=fmtp:${pt} ` + [...map].map(([k, v]) => `${k}=${v}`).join(";");
    });
  }
  return sdp.replace(m[0], `${m[0]}\r\na=fmtp:${pt} ` + Object.entries(extra).map(([k, v]) => `${k}=${v}`).join(";"));
}

function limitBitrate(pc) {
  for (const s of pc.getSenders()) {
    if (!s.track || s.track.kind !== "audio") continue;
    const p = s.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = VOICE_MAX_BITRATE;
    p.encodings[0].priority = "high";
    p.encodings[0].networkPriority = "high";
    s.setParameters(p).catch(() => {});
  }
}

// ---------- Karşı tarafın sesi ----------
function ensureAudioCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state !== "running" && audioCtx.state !== "closed") audioCtx.resume().catch(() => {});
}

function attachRemoteAudio(peerId, vp, stream) {
  if (!vp.audio) {
    const a = document.createElement("audio");
    a.autoplay = true;
    a.setAttribute("playsinline", "");
    a.hidden = true;
    document.body.appendChild(a);
    vp.audio = a;
  }
  vp.audio.srcObject = stream;
  vp.audio.play().catch((err) => {
    vdiag(`ses çalınamadı ${err && err.name}`);
    toast("Sesi duymak için ekrana bir kez dokun");
    // Dokunuşta tekrar dene (tarayıcı/uygulama otomatik oynatmayı engelledi).
    const retry = () => { for (const v of vpeers.values()) if (v.audio) v.audio.play().catch(() => {}); if (audioCtx) audioCtx.resume().catch(() => {}); };
    document.addEventListener("pointerdown", retry, { once: true, capture: true });
  });
  // Konuşmayı algılamak için ses seviyesini ölç.
  if (audioCtx && !vp.analyser) {
    try {
      const src = audioCtx.createMediaStreamSource(stream);
      const an = audioCtx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      vp.src = src;
      vp.analyser = an;
      vp.buf = new Float32Array(an.fftSize);
    } catch {}
  }
}

// iOS/Safari ses bağlamını ilk dokunuşta açar (ya da kesintiden sonra sürdürür).
// Sesli sohbette değilken boşuna ses bağlamı kurulmasın.
document.addEventListener("pointerdown", () => {
  if (!voiceOn) return;
  ensureAudioCtx();
  for (const vp of vpeers.values()) if (vp.audio && vp.audio.paused) vp.audio.play().catch(() => {});
}, { passive: true });

// ---------- Konuşanı göster, video sesini kıs ----------
let userVolume = 1;
let ducked = false;
let lastSpeech = 0;
let duckSetting = false;

video.addEventListener("volumechange", () => {
  if (!duckSetting) userVolume = ducked ? video.volume / DUCK_TO : video.volume;
});

function setVideoVolume(v) {
  duckSetting = true;
  video.volume = Math.max(0, Math.min(1, v));
  setTimeout(() => { duckSetting = false; }, 0);
}

// Kullanıcının seçtiği düzey: biri konuşurken film kısık çalsa da ayar bozulmasın.
function wantedVolume() { return ducked ? userVolume : video.volume; }
function pickVolume(v) {
  userVolume = v;
  setVideoVolume(ducked ? v * DUCK_TO : v);
}

function duck() {
  if (ducked) return;
  ducked = true;
  setVideoVolume(userVolume * DUCK_TO);
}

function unduck() {
  if (!ducked) return;
  ducked = false;
  setVideoVolume(userVolume);
}

function setSpeaking(peerId, on) {
  const el = document.querySelector(`.avatar[data-id="${peerId}"]`);
  if (el) el.classList.toggle("speaking", on);
  if (typeof sitSpeak === "function") sitSpeak(peerId, on); // köşedeki karakterin başında dalga
}

// Kendi konuşman: mikrofon açıkken (bas konuşta basılıyken) ses düzeyi.
function selfSpeaking() {
  if (!voiceOn || !micMeter || (pttMode && !pttHeld)) return false;
  micMeter.an.getFloatTimeDomainData(micMeter.buf);
  let sum = 0;
  for (const x of micMeter.buf) sum += x * x;
  return Math.sqrt(sum / micMeter.buf.length) > SPEAK_LEVEL;
}

setInterval(() => {
  if (typeof sitSpeak === "function" && myId && (voiceOn || micMeter)) sitSpeak(myId, selfSpeaking());
  if (!vpeers.size) { unduck(); return; }
  let anyone = false;
  for (const [id, vp] of vpeers) {
    if (!vp.analyser) continue;
    vp.analyser.getFloatTimeDomainData(vp.buf);
    let sum = 0;
    for (let i = 0; i < vp.buf.length; i++) sum += vp.buf[i] * vp.buf[i];
    const level = Math.sqrt(sum / vp.buf.length);
    const speaking = level > SPEAK_LEVEL;
    vp.speaking = speaking;
    setSpeaking(id, speaking); // avatarlar yeniden çizilebildiği için her seferinde
    if (speaking) anyone = true;
  }
  const now = Date.now();
  if (anyone) { lastSpeech = now; duck(); }
  else if (ducked && now - lastSpeech > DUCK_RELEASE_MS) unduck();
}, 120);
