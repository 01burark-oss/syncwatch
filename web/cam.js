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
    toast(err && err.name === "NotFoundError" ? "Kamera bulunamadı" : "Kamera izni verilmedi");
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
    if (cp && cp.sig === sig) continue;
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
    renderCams();
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState !== "failed") return;
    if (cpeers.get(peerId) !== cp) return;
    closeCamPeer(peerId, false);
    renderCams();
    setTimeout(syncCamPeers, 2000); // arayan taraf yeniden dener
  };
  return cp;
}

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
  sendSignal(peerId, { kind: "c-offer", sdp: cp.pc.localDescription.sdp });
}

let camChain = Promise.resolve();
function handleCamSignal(m) {
  camChain = camChain.then(() => onCamSignal(m)).catch((err) => console.warn("[SyncWatch] kamera", err));
}

async function onCamSignal(m) {
  const from = m.fromId;
  const d = m.data;
  if (d.kind === "c-offer") {
    closeCamPeer(from, false);
    const cp = newCamPeer(from, "");
    await cp.pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
    if (camOn && camStream) for (const t of camStream.getVideoTracks()) cp.pc.addTrack(t, camStream);
    await flushCamIce(cp);
    const answer = await cp.pc.createAnswer();
    await cp.pc.setLocalDescription(answer);
    limitCamBitrate(cp.pc);
    sendSignal(from, { kind: "c-answer", sdp: cp.pc.localDescription.sdp });
  } else if (d.kind === "c-answer") {
    const cp = cpeers.get(from);
    if (cp && cp.pc.signalingState === "have-local-offer") {
      await cp.pc.setRemoteDescription({ type: "answer", sdp: d.sdp });
      await flushCamIce(cp);
    }
  } else if (d.kind === "c-ice") {
    const cp = cpeers.get(from);
    if (!cp || !d.candidate) return;
    if (!cp.pc.remoteDescription) cp.pendingIce.push(d.candidate);
    else await cp.pc.addIceCandidate(d.candidate).catch(() => {});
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
  if (sayBye) sendSignal(peerId, { kind: "c-bye" });
  try { cp.pc.close(); } catch {}
}

// ---------- Pencereler ----------
// Videonun sağ üst köşesinde: karşı tarafın görüntüsü ve (daha küçük) kendi
// görüntün. Dokununca büyür / küçülür.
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
    keep.add(m.id);
    camTile(m.id, m.name, cp.stream, false);
  }
  if (camOn && camStream) { keep.add("self"); camTile("self", "", camStream, true); }
  for (const el of [...layer.children]) {
    if (!keep.has(el.dataset.key)) { el.querySelector("video").srcObject = null; el.remove(); }
  }
}
