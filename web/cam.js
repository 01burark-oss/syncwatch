// Küçük kamera penceresi (isteğe bağlı). Kamerasını açan kişinin görüntüsü
// odadaki herkese gider; izlemek için kendi kameranı açman gerekmez.
// Zayıf internet ve cihaz düşünülerek küçük tutulur: 320x240, 15 kare/sn,
// en fazla ~150 kbps. Ses buradan gitmez (sesli sohbet ayrı).
//
// app.js ve transfer.js'teki genel değişken/fonksiyonları kullanır:
//   myId, members, send, sendSignal, toast, $, iceServersCache, ICE_FALLBACK, loadIceServers
"use strict";

const CAM_MAX_BITRATE = 150000;
let camOn = false;
let camStream = null;
let camBusy = false;
const cpeers = new Map(); // peerId -> { pc, sig, pendingIce, stream }
const camBig = new Set(); // büyütülmüş pencereler

$("camBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  if (camBusy) return;
  if (camOn) stopCam(); else startCam();
});

function setCamBtn() {
  const b = $("camBtn");
  b.classList.toggle("on", camOn);
  b.classList.toggle("busy", camBusy);
  b.setAttribute("aria-pressed", camOn ? "true" : "false");
  b.title = camOn ? "Kameranı kapat" : "Kameranı aç";
}

async function startCam() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast("Bu tarayıcı kamerayı desteklemiyor"); return; }
  camBusy = true;
  setCamBtn();
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15, max: 15 }, facingMode: "user" },
    });
  } catch (err) {
    camBusy = false;
    setCamBtn();
    const n = err && err.name;
    toast(n === "NotFoundError" || n === "OverconstrainedError" ? "Kamera bulunamadı"
      : n === "NotReadableError" || n === "AbortError" ? "Kamera açılamadı · başka bir uygulama kullanıyor olabilir"
      : n === "NotAllowedError" || n === "SecurityError" ? "Kamera izni verilmedi · tarayıcının adres çubuğundan izin verebilirsin"
      : "Kamera açılamadı");
    return;
  }
  // Kamera başka yerden kapatılırsa (izin geri alındı, cihaz çıkarıldı) düğme de kapansın.
  for (const t of camStream.getVideoTracks()) t.addEventListener("ended", () => { if (camOn) stopCam(); });
  await loadIceServers();
  camBusy = false;
  camOn = true;
  setCamBtn();
  send({ type: "cam", on: true });
  toast("Kameran açık · karşı taraf seni köşede görüyor");
  renderCams();
  syncCamPeers();
}

function stopCam() {
  camOn = false;
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null;
  setCamBtn();
  send({ type: "cam", on: false });
  renderCams();
  syncCamPeers();
}

// Her presence mesajında çağrılır (app.js).
function onCamPresence() {
  syncCamPeers();
  renderCams();
}

// İkiden biri kamerasını açtıysa aralarında bağlantı olur. Çakışmasın diye
// küçük kimlikli taraf arar; kamera durumu değişince bağlantıyı o yeniler.
function syncCamPeers() {
  const others = members.filter((m) => m.id !== myId);
  for (const id of [...cpeers.keys()]) {
    const m = others.find((o) => o.id === id);
    if (!m || !(camOn || m.cam)) closeCamPeer(id, false);
  }
  if (!myId) return;
  for (const m of others) {
    if (!(camOn || m.cam) || m.away || myId > m.id) continue;
    const sig = (camOn ? "1" : "0") + (m.cam ? "1" : "0");
    const cp = cpeers.get(m.id);
    if (cp && cp.sig === sig) {
      // Sunucu bağlantısı geri geldi: kopukken gönderilen ICE yenileme kaybolmuş olabilir.
      rtcKick(cp, camHealer(m.id, cp), false);
      continue;
    }
    closeCamPeer(m.id, false);
    callCamPeer(m.id, sig).catch((err) => console.warn("[SyncWatch] kamera", err));
  }
}

// Sunucuya yeni kimlikle bağlanınca eski bağlantılar geçersiz kalır.
function resetCamPeers() {
  for (const id of [...cpeers.keys()]) closeCamPeer(id, false);
}

function newCamPeer(peerId, sig) {
  const pc = new RTCPeerConnection({ iceServers: iceServersCache || ICE_FALLBACK });
  const cp = { pc, sig, pendingIce: [], stream: null };
  cpeers.set(peerId, cp);
  pc.onicecandidate = (e) => { if (e.candidate) sendSignal(peerId, { kind: "c-ice", candidate: e.candidate }); };
  pc.ontrack = (e) => {
    cp.stream = e.streams[0] || new MediaStream([e.track]);
    // Görüntü gelmiyorsa (karşının uygulaması arka planda, kamerası durdu) donmuş
    // kare ya da siyah kutu gösterilmesin; kareler gelince pencere geri gelir.
    e.track.addEventListener("mute", () => { if (cpeers.get(peerId) === cp) renderCams(); });
    e.track.addEventListener("unmute", () => { if (cpeers.get(peerId) === cp) renderCams(); });
    renderCams();
  };
  pc.onconnectionstatechange = () => {
    if (cpeers.get(peerId) !== cp) return;
    rtcOnState(cp, camHealer(peerId, cp));
    // Hiç bağlanamadıysa (ilk kurulum) eski yol: kapat, arayan taraf biraz sonra yeniden dener.
    if (pc.connectionState !== "failed" || cp.connected) return;
    closeCamPeer(peerId, false);
    renderCams();
    setTimeout(syncCamPeers, 2000);
  };
  // Sinyal kaybolduysa bağlantı hiç kurulmaz ve aynı durumda yeniden denenmezdi.
  cp.timer = setTimeout(() => {
    if (cpeers.get(peerId) !== cp || pc.connectionState === "connected") return;
    closeCamPeer(peerId, false);
    renderCams();
    syncCamPeers();
  }, PEER_CONNECT_MS);
  return cp;
}

// Ağ değişince kamera bağlantısı da yıkılmadan ICE yenilenir (voice.js rtcHeal).
function camHealer(peerId, cp) {
  return {
    alive: () => cpeers.get(peerId) === cp,
    caller: () => !!myId && myId < peerId,
    restart: () => { camChain = camChain.then(() => rtcStep(restartCamIce(peerId, cp))).catch((err) => console.warn("[SyncWatch] kamera", err)); },
    ask: () => sendSignal(peerId, { kind: "c-restart" }),
    rebuild: () => { closeCamPeer(peerId, false); renderCams(); syncCamPeers(); },
    log: (t) => { if (typeof diag === "function") diag(`kamera: ${t}`); },
  };
}
async function restartCamIce(peerId, cp) {
  const h = camHealer(peerId, cp);
  if (!h.alive()) return;
  const sdp = await rtcRestartOffer(cp.pc, h.alive, null);
  if (sdp) sendSignal(peerId, { kind: "c-offer", sdp, restart: true, oid: (cp.oid = rtcOid()) });
}
onNetworkChange(() => {
  for (const [id, cp] of cpeers) if (cp.connected) rtcKick(cp, camHealer(id, cp), true);
});

function limitCamBitrate(pc) {
  for (const s of pc.getSenders()) {
    if (!s.track || s.track.kind !== "video") continue;
    const p = s.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = CAM_MAX_BITRATE;
    p.encodings[0].maxFramerate = 15;
    s.setParameters(p).catch(() => {});
  }
}

async function callCamPeer(peerId, sig) {
  const cp = newCamPeer(peerId, sig);
  if (camOn && camStream) for (const t of camStream.getVideoTracks()) cp.pc.addTrack(t, camStream);
  else cp.pc.addTransceiver("video", { direction: "recvonly" });
  const offer = await cp.pc.createOffer();
  if (cpeers.get(peerId) !== cp) return;
  await cp.pc.setLocalDescription(offer);
  limitCamBitrate(cp.pc);
  sendSignal(peerId, { kind: "c-offer", sdp: cp.pc.localDescription.sdp, oid: (cp.oid = rtcOid()) });
}

let camChain = Promise.resolve();
function handleCamSignal(m) {
  camChain = camChain.then(() => rtcStep(onCamSignal(m))).catch((err) => console.warn("[SyncWatch] kamera", err));
}

async function onCamSignal(m) {
  const from = m.fromId;
  const d = m.data;
  if (d.kind === "c-offer") {
    if (d.restart) {
      // ICE yenileme: aynı bağlantı kalır, yalnızca yeni adaylar.
      const cp = cpeers.get(from);
      if (!cp || !cp.pc.remoteDescription || cp.pc.signalingState !== "stable") { sendSignal(from, { kind: "c-reset" }); return; }
      await cp.pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
      const answer = await cp.pc.createAnswer();
      await cp.pc.setLocalDescription(answer);
      sendSignal(from, { kind: "c-answer", sdp: cp.pc.localDescription.sdp, oid: d.oid });
      return;
    }
    closeCamPeer(from, false);
    const cp = newCamPeer(from, "");
    await cp.pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
    if (camOn && camStream) for (const t of camStream.getVideoTracks()) cp.pc.addTrack(t, camStream);
    await flushCamIce(cp);
    const answer = await cp.pc.createAnswer();
    await cp.pc.setLocalDescription(answer);
    limitCamBitrate(cp.pc);
    sendSignal(from, { kind: "c-answer", sdp: cp.pc.localDescription.sdp, oid: d.oid });
  } else if (d.kind === "c-answer") {
    const cp = cpeers.get(from);
    // Yalnızca son teklifin yanıtı: kamera açılıp kapanınca bağlantı yenilenir, eski
    // teklifin geç gelen yanıtı yenisine uygulanmasın.
    if (cp && cp.pc.signalingState === "have-local-offer" && (!d.oid || d.oid === cp.oid)) {
      await cp.pc.setRemoteDescription({ type: "answer", sdp: d.sdp });
      await flushCamIce(cp);
    }
  } else if (d.kind === "c-ice") {
    const cp = cpeers.get(from);
    if (!cp || !d.candidate) return;
    if (!cp.pc.remoteDescription) cp.pendingIce.push(d.candidate);
    else await cp.pc.addIceCandidate(d.candidate).catch(() => {});
  } else if (d.kind === "c-restart") {
    const cp = cpeers.get(from);
    if (cp) rtcKick(cp, camHealer(from, cp), true);
  } else if (d.kind === "c-reset") {
    closeCamPeer(from, false);
    renderCams();
    syncCamPeers();
  } else if (d.kind === "c-bye") {
    closeCamPeer(from, false);
    renderCams();
  }
}

async function flushCamIce(cp) {
  const list = cp.pendingIce;
  cp.pendingIce = [];
  for (const c of list) await cp.pc.addIceCandidate(c).catch(() => {});
}

function closeCamPeer(peerId, sayBye) {
  const cp = cpeers.get(peerId);
  if (!cp) return;
  cpeers.delete(peerId);
  clearTimeout(cp.timer);
  clearTimeout(cp.healTimer);
  if (sayBye) sendSignal(peerId, { kind: "c-bye" });
  try { cp.pc.close(); } catch {}
}

// ---------- Pencereler ----------
// Videonun bir köşesinde (varsayılan sağ üst): karşı tarafın görüntüsü ve
// (daha küçük) kendi görüntün. Dokununca büyür / küçülür; sürükleyince en
// yakın köşeye yerleşir ve konum hatırlanır.
const CAM_POS_KEY = "sw-campos"; // "tr" | "tl" | "br" | "bl"
function applyCamPos(pos) {
  const layer = $("camLayer");
  layer.classList.toggle("posL", pos[1] === "l");
  layer.classList.toggle("posB", pos[0] === "b");
}
applyCamPos(/^[tb][lr]$/.test(safeGet(CAM_POS_KEY) || "") ? safeGet(CAM_POS_KEY) : "tr");

(function camDrag() {
  const layer = $("camLayer");
  let start = null; // { id, x, y }
  let dragging = false;
  let swallowClick = false;
  layer.addEventListener("pointerdown", (e) => {
    if (!e.target.closest(".camTile") || (e.pointerType === "mouse" && e.button !== 0)) return;
    start = { id: e.pointerId, x: e.clientX, y: e.clientY };
    dragging = false;
    swallowClick = false;
    // Parmak/fare pencerenin dışına çıkınca da hareketi biz alalım.
    try { e.target.closest(".camTile").setPointerCapture(e.pointerId); } catch {}
  });
  layer.addEventListener("pointermove", (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!dragging) {
      if (Math.hypot(dx, dy) < 8) return;
      dragging = true;
      layer.classList.add("dragging");
    }
    layer.style.transform = `translate(${dx}px, ${dy}px)`;
  });
  const end = (e) => {
    if (!start || e.pointerId !== start.id) return;
    start = null;
    if (!dragging) return;
    dragging = false;
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 300);
    const wrap = $("videoWrap").getBoundingClientRect();
    const r = layer.getBoundingClientRect();
    const dock = $("videoWrap").classList.contains("dockOpen") ? Math.min(340, innerWidth * 0.4) : 0;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const pos = (cy > wrap.top + wrap.height / 2 ? "b" : "t") + (cx < wrap.left + (wrap.width - dock) / 2 ? "l" : "r");
    layer.style.transform = "";
    layer.classList.remove("dragging");
    applyCamPos(pos);
    safeSet(CAM_POS_KEY, pos);
  };
  layer.addEventListener("pointerup", end);
  layer.addEventListener("pointercancel", end);
  // Sürükleme bitince gelen tıklama pencereyi büyütmesin.
  layer.addEventListener("click", (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; } }, true);
})();

function camTile(key, name, stream, self) {
  const layer = $("camLayer");
  let el = layer.querySelector(`[data-key="${key}"]`);
  if (!el) {
    el = document.createElement("button");
    el.type = "button";
    el.dataset.key = key;
    const v = document.createElement("video");
    v.autoplay = true;
    v.muted = true;
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    const label = document.createElement("span");
    el.append(v, label);
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      if (camBig.has(key)) camBig.delete(key); else camBig.add(key);
      el.classList.toggle("big", camBig.has(key));
    });
    layer.appendChild(el);
  }
  el.className = "camTile" + (self ? " self" : "") + (camBig.has(key) ? " big" : "");
  el.setAttribute("aria-label", self ? "Kameran" : `${name} kamerası`);
  el.querySelector("span").textContent = self ? "Sen" : name;
  const v = el.querySelector("video");
  if (v.srcObject !== stream) {
    v.srcObject = stream;
    v.play().catch(() => {});
  }
  return el;
}

function renderCams() {
  const layer = $("camLayer");
  const keep = new Set();
  for (const m of members) {
    if (m.id === myId || !m.cam) continue;
    const cp = cpeers.get(m.id);
    if (!cp || !cp.stream) continue;
    const vt = cp.stream.getVideoTracks()[0];
    if (!vt || vt.muted || vt.readyState === "ended") continue;
    keep.add(m.id);
    camTile(m.id, m.name, cp.stream, false);
  }
  if (camOn && camStream) { keep.add("self"); camTile("self", "", camStream, true); }
  for (const el of [...layer.children]) {
    if (!keep.has(el.dataset.key)) { el.querySelector("video").srcObject = null; el.remove(); }
  }
}
