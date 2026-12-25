// Cihazdan cihaza dosya aktarımı (WebRTC veri kanalı).
// Dosya sunucuya hiç uğramaz; sunucu yalnızca bağlantı kurulurken gereken
// küçük "sinyal" mesajlarını iki taraf arasında taşır.
//
// app.js'teki şu genel değişken/fonksiyonları kullanır:
//   myId, members, myFile, myFileObj, send, loadFile, toast, $
"use strict";

// Bağlantı sunucuları sunucudan alınır (TURN tanımlıysa onu da içerir).
const ICE_FALLBACK = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
let iceServersCache = null;
let iceFetchedAt = 0;
function loadIceServers() {
  if (iceServersCache && Date.now() - iceFetchedAt < 12 * 3600 * 1000) return Promise.resolve(iceServersCache);
  // Giriş yapılmadan (401) ya da hata olursa önbelleğe alma: giriş sonrası
  // tekrar sorulsun, yoksa TURN 12 saat boyunca hiç kullanılmaz.
  return fetch("/api/ice")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error("ice " + r.status))))
    .then((d) => {
      if (!Array.isArray(d.iceServers) || !d.iceServers.length) return ICE_FALLBACK;
      iceServersCache = d.iceServers; iceFetchedAt = Date.now(); return iceServersCache;
    })
    .catch(() => ICE_FALLBACK);
}
loadIceServers();
const CHUNK = 64 * 1024;
const HIGH_WATER = 4 * 1024 * 1024;   // gönderim tamponu bu kadar dolunca bekle
const LOW_WATER = 1 * 1024 * 1024;
// Hız için aktarım birkaç "şerit"e bölünür: cihazdan cihaza her şerit ayrı bir
// bağlantıdır (her birinin kendi tıkanıklık denetimi var), odadaki dosyada her
// şerit ayrı bir Range isteğidir. Parçalar sırayla diske yazılır, bu yüzden
// "kaldığı yerden devam" eskisi gibi dosyanın diskteki boyutuna bakar.
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const LANES = IS_ANDROID ? 3 : 4;
const P2P_SEG = 4 * 1024 * 1024;
const CLOUD_SEG = 4 * 1024 * 1024;
// Film baştan kesintisiz kısımla açılır: ilk 8 MB küçük parçalarla istenir ki
// bütün şeritler önce filmin başını getirsin. Aradaki 1 MB'lık basamak şart:
// doğrudan 4 MB'a geçince hat filme ancak yeterken kesintisiz kısım yerinde
// sayıyor, erken başlayan film ~30. saniyede takılıyordu (benzetim).
const segLen = (at, segSize) => {
  if (at < 8 * 1024 * 1024) return Math.min(256 * 1024, 8 * 1024 * 1024 - at, segSize);
  if (at < 64 * 1024 * 1024) return Math.min(1024 * 1024, 64 * 1024 * 1024 - at, segSize);
  return segSize;
};
const UP_LANES = 4;
const SIDE_LANE = 9; // inerken izlemede sıra dışı aralıklar için ayrı şerit

// ---------- Ortak ----------
const peers = new Map(); // peerId -> { pc, role, ... }

// Aktarım sorunlarını teşhis için odaya kısa not bırak (kullanıcıya gösterilmez).
function diag(text) {
  try { send({ type: "diag", text: `${text} | ${navigator.userAgent.slice(0, 160)}` }); } catch {}
}
function fileDiag(f) {
  if (!f) return "dosya yok";
  return `src=${f._src || "?"} handle=${!!f._handle} size=${f.size} lm=${f.lastModified} type=${f.type || "-"}`;
}

function sendSignal(to, data) {
  send({ type: "signal", to, data });
}

// Şerit 0 eski sürümlerle aynı anahtarı (peerId) kullanır.
const laneKey = (peerId, lane) => (lane ? `${peerId}#${lane}` : peerId);

function newPc(peerId, lane, sid) {
  const pc = new RTCPeerConnection({ iceServers: iceServersCache || ICE_FALLBACK });
  pc.onicecandidate = (e) => {
    if (!e.candidate) return;
    const d = { kind: "ice", candidate: e.candidate };
    if (lane) d.lane = lane;
    if (sid) d.sid = sid;
    sendSignal(peerId, d);
  };
  return pc;
}

function closeLane(key) {
  const p = peers.get(key);
  if (!p) return;
  peers.delete(key);
  try { p.channel && p.channel.close(); } catch {}
  try { p.pc.close(); } catch {}
}

// Bir kişiyle olan bütün şeritleri kapat.
function closePeer(peerId) {
  for (const key of [...peers.keys()]) {
    if (key === peerId || key.startsWith(peerId + "#")) closeLane(key);
  }
}

function peerLanes(peerId, role) {
  const list = [];
  for (const [key, p] of peers) {
    if ((key === peerId || key.startsWith(peerId + "#")) && (!role || p.role === role)) list.push(p);
  }
  return list;
}

// Dosyayı [offset, size) aralığında parçalara böler. Şeritler take() ile parça
// alır, gelen veriyi push() ile verir. Veri sink'e hep sırayla yazılır; sırası
// gelmemiş parçalar bellekte bekler (en fazla ahead × segSize bayt).
function segPlan(dl, offset, segSize, ahead) {
  const size = dl.file.size;
  const segs = new Map(); // başlangıç -> { a, b, got, parts }
  const queue = [];       // şeridi düşen, başka şeride verilecek parçalar
  const sideQueue = [];   // sıra dışı istenen küçük aralıklar (inerken izleme)
  let next = offset;      // henüz kimseye verilmemiş ilk bayt
  let head = offset;      // diske yazılmış son konum
  let headA = offset;     // head'in içinde olduğu parçanın başı
  let waiters = [];
  const wake = () => { const w = waiters; waiters = []; for (const f of w) f(); };
  const pump = () => {
    for (;;) {
      const s = segs.get(headA);
      if (!s) break;
      // Parça yazıldıktan sonra burada kullanılmaz: depo işçisine kopyalanmadan
      // devredilebilir (own). Boyut devirden önce alınır.
      for (const part of s.parts) { const n = part.byteLength; dl.sink.write(part, true); head += n; }
      s.parts = [];
      if (s.got < s.b - s.a) break;
      segs.delete(headA);
      headA = s.b;
    }
  };
  return {
    take() {
      if (queue.length) return queue.shift();
      if (next >= size || next - head >= ahead * segSize) return null;
      const seg = { a: next, b: Math.min(next + segLen(next, segSize), size), got: 0, parts: [] };
      next = seg.b;
      segs.set(seg.a, seg);
      return seg;
    },
    // Sıra dışı küçük bir aralık (ör. MP4 dizini dosyanın sonunda): diske
    // yazılmaz, belleğe toplanıp isteyene verilir. Yalnızca yan şerit alır.
    side(a, b) {
      return new Promise((res) => { sideQueue.push({ a, b, got: 0, parts: [], isSide: true, done: res }); wake(); });
    },
    takeSide: () => sideQueue.shift() || null,
    push(seg, buf) {
      if (seg.isSide) {
        seg.parts.push(buf);
        seg.got += buf.byteLength;
        if (seg.got >= seg.b - seg.a && seg.done) { const f = seg.done; seg.done = null; f(new Blob(seg.parts)); }
        return;
      }
      const before = head;
      seg.parts.push(buf);
      seg.got += buf.byteLength;
      dl.received += buf.byteLength;
      if (!dl.ilkT) { dl.ilkT = performance.now(); dl.ilkB = dl.received; }
      pump();
      if (head === before) return;
      wake();
      // Açılacak kadar indiyse film beklemeden açılır (dlstream.js).
      if (!dl.streaming && !dl.noStream && typeof dlsAcilabilir === "function") queueMicrotask(dlsAcilabilir);
    },
    // Parça yarım kaldı: gelen kısmı korunur, kalanını başka şerit ister.
    requeue(seg) {
      if (seg.isSide) { if (seg.done && !sideQueue.includes(seg)) { sideQueue.push(seg); wake(); } return; }
      if (queue.includes(seg)) return;
      queue.push(seg);
      queue.sort((x, y) => x.a - y.a);
      wake();
    },
    wait: () => new Promise((res) => waiters.push(res)),
    finished: () => head >= size,
    head: () => head,
    // "Devam et": bellekte bekleyen parçalar atılmaz, yarım kalanlar yeniden
    // istenir. Toplam eldeki bayt sayısını döndürür.
    adopt(newDl) {
      dl = newDl;
      let total = head;
      for (const s of segs.values()) {
        for (const part of s.parts) total += part.byteLength;
        if (s.got < s.b - s.a && !queue.includes(s)) queue.push(s);
      }
      queue.sort((x, y) => x.a - y.a);
      return total;
    },
  };
}

// Devam ederken eski plan, diske yazılan konumla uyuşuyorsa yeniden kullanılır.
function planFor(dl, offset, segSize) {
  const old = dl.oldPlan;
  dl.oldPlan = null;
  if (old && old.head() === offset && !old.finished()) {
    dl.received = old.adopt(dl);
    dl.lastBytes = dl.received;
    return old;
  }
  return segPlan(dl, offset, segSize, LANES + 2);
}

// Sinyaller sırayla işlenmeli: ICE adayları uzak açıklama ayarlanmadan
// gelirse kaybolmasın diye kuyruğa alınır.
let signalChain = Promise.resolve();
function handleSignal(m) {
  signalChain = signalChain.then(() => handleSignalNow(m)).catch((err) => console.warn("[SyncWatch] sinyal", err));
  return signalChain;
}

async function addIce(p, candidate) {
  if (!p.pc.remoteDescription) { (p.pendingIce = p.pendingIce || []).push(candidate); return; }
  await p.pc.addIceCandidate(candidate).catch((err) => console.warn("[SyncWatch] ICE", err));
}

async function flushIce(p) {
  const list = p.pendingIce || [];
  p.pendingIce = [];
  for (const c of list) await p.pc.addIceCandidate(c).catch(() => {});
}

// Yeniden denemeden kalan eski mesajlar yeni bağlantıya karışmasın.
function sameSession(p, d) {
  return !p.sid || !d.sid || p.sid === d.sid;
}

async function handleSignalNow(m) {
  const from = m.fromId;
  const d = m.data || {};
  try {
    if (d.kind === "offer") await onOffer(from, m.from, d);
    else if (d.kind === "answer") {
      const p = peers.get(laneKey(from, d.lane));
      if (p && sameSession(p, d)) {
        await p.pc.setRemoteDescription({ type: "answer", sdp: d.sdp });
        await flushIce(p);
        if (p.onAnswer) p.onAnswer(d);
      }
    } else if (d.kind === "ice") {
      const p = peers.get(laneKey(from, d.lane));
      if (p && d.candidate && sameSession(p, d)) await addIce(p, d.candidate);
    } else if (d.kind === "refile") {
      // Gönderen dosyayı yeniden seçti: yarım kalan indirmeyi sürdür.
      const m = members.find((x) => x.id === from);
      if (m && download && download.peerId === from && download.state === "failed" && d.file &&
          d.file.name === download.file.name && d.file.size === download.file.size) {
        startDownload({ ...m, file: { ...(m.file || {}), name: d.file.name, size: d.file.size } }, true);
      }
    } else if (d.kind === "reject") {
      if (download && download.peerId === from) failDownload(d.reason || "Karşı taraf dosyayı gönderemedi.");
    }
  } catch (err) {
    console.warn("[SyncWatch] sinyal", err);
  }
}

// ---------- Gönderen taraf ----------
const uploads = new Map(); // peerId -> { name, sent, size }

async function onOffer(peerId, peerName, d) {
  const f = myFileObj;
  // v2: indiren taraf birkaç şerit açar ve her şeritten parça parça ister.
  // Eski sürüm (v yok) tek kanaldan baştan sona akıtılır.
  const v2 = d.v === 2;
  const lane = v2 ? (Number(d.lane) | 0) : 0;
  if (!lane) diag(`offer geldi from=${peerName} offset=${d.offset || 0} v=${d.v || 1} ${fileDiag(f)}`);
  if (!f || !d.file || f.name !== d.file.name || f.size !== d.file.size) {
    if (!lane) sendSignal(peerId, { kind: "reject", reason: "Karşı taraf dosyayı değiştirmiş ya da kapatmış." });
    return;
  }
  const key = laneKey(peerId, lane);
  if (lane) closeLane(key); else closePeer(peerId);
  const pc = newPc(peerId, lane, d.sid);
  // warm: karşı taraf kartı görünce bağlantıyı önden kurdu, henüz bir şey
  // istemedi (hazirlik.js). İlk istekte "indiriyor" sayılır.
  const p = { pc, role: "send", sid: d.sid, warm: v2 && !!lane && !!d.warm };
  peers.set(key, p);
  if (p.warm) {
    // Yeni oturum: aynı kişinin yarım kalmış eski şeritleri kapanır (şerit 0 yolundaki closePeer gibi).
    for (const [k, x] of [...peers]) if (x.role === "send" && x.sid !== p.sid && (k === peerId || k.startsWith(peerId + "#"))) closeLane(k);
    uploadIdle(peerId);
  }
  if (v2 && !lane) {
    uploads.set(peerId, { name: peerName, sent: Math.max(0, Math.min(d.offset || 0, f.size)), size: f.size, at: Date.now() });
    renderUploads();
  }

  pc.ondatachannel = (e) => {
    const ch = e.channel;
    p.channel = ch;
    ch.binaryType = "arraybuffer";
    ch.bufferedAmountLowThreshold = LOW_WATER;
    if (v2) {
      serveLane(peerId, peerName, ch, f, p);
      ch.onclose = () => {
        if (peers.get(key) !== p) return;
        closeLane(key);
        uploadIdle(peerId);
      };
      return;
    }
    const start = () => {
      if (p.started) return;
      p.started = true;
      streamFile(peerId, peerName, ch, f, Math.max(0, Math.min(d.offset || 0, f.size)));
    };
    // Bazı tarayıcılarda kanal "datachannel" olayında zaten açık gelir.
    if (ch.readyState === "open") start(); else ch.onopen = start;
    ch.onclose = () => { uploads.delete(peerId); renderUploads(); closePeer(peerId); };
  };

  await pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
  await flushIce(p);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  const reply = { kind: "answer", sdp: answer.sdp };
  if (v2) { reply.v = 2; reply.lane = lane; reply.sid = d.sid; if (p.warm) reply.warm = 1; }
  sendSignal(peerId, reply);
}

// Veri isteyen şerit kalmadıysa gönderim göstergesi kalkar.
function uploadIdle(peerId) {
  if (peerLanes(peerId, "send").some((x) => !x.warm)) return;
  if (uploads.delete(peerId)) renderUploads();
}

// v2 şeridi: indiren taraf {get:[a,b]} ile aralık ister, o aralık gönderilir.
function serveLane(peerId, peerName, ch, file, p) {
  const ref = { file };
  let busy = Promise.resolve();
  ch.onmessage = (e) => {
    if (typeof e.data !== "string") return;
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    if (!msg || !Array.isArray(msg.get)) return;
    const a = Number(msg.get[0]), b = Number(msg.get[1]);
    if (!(a >= 0 && b > a && b <= ref.file.size)) return;
    if (p.warm) {
      p.warm = false;
      if (!uploads.has(peerId)) uploads.set(peerId, { name: peerName, sent: a, size: ref.file.size, at: Date.now() });
      renderUploads();
    }
    busy = busy.then(() => sendRange(peerId, peerName, ch, ref, a, b));
  };
}

async function sendRange(peerId, peerName, ch, ref, a, b) {
  // Kanal beklerken kapanırsa söz de çözülür (yoksa okunan blok bellekte asılı kalırdı).
  const waitDrain = () => new Promise((res) => {
    const done = () => { ch.onbufferedamountlow = null; ch.removeEventListener("close", done); res(); };
    ch.onbufferedamountlow = done;
    ch.addEventListener("close", done);
  });
  let pos = a;
  try {
    while (pos < b) {
      if (ch.readyState !== "open") return;
      const blockEnd = Math.min(pos + HIGH_WATER, b);
      const buf = await readBlock(ref, pos, blockEnd);
      for (let i = 0; i < buf.byteLength; i += CHUNK) {
        if (ch.readyState !== "open") return;
        if (ch.bufferedAmount > HIGH_WATER) await waitDrain();
        ch.send(buf.slice(i, Math.min(i + CHUNK, buf.byteLength)));
      }
      pos = blockEnd;
      const up = uploads.get(peerId);
      if (up) { up.sent = Math.min(up.size, up.sent + buf.byteLength); up.at = Date.now(); renderUploads(); }
    }
  } catch (err) {
    console.warn("[SyncWatch] gönderim", err);
    diag(`gönderim hatası ${err && err.name}: ${err && err.message} pos=${pos} ${fileDiag(ref.file)}`);
    const unreadable = err && (err.name === "NotReadableError" || err.name === "NotFoundError");
    const reason = unreadable
      ? `${myName} tarafında dosya okunamadı. Ondan aynı dosyayı yeniden seçmesini iste, seçince indirme kendiliğinden devam eder.`
      : `${myName} tarafında gönderim durdu.`;
    try { ch.send(JSON.stringify({ error: reason, refile: unreadable })); } catch {}
    if (unreadable && !needRefile.has(peerId)) { needRefile.add(peerId); askRefile(peerName); }
    uploads.delete(peerId);
    renderUploads();
  }
}

// Chrome, seçildikten sonra diskte dokunulan dosyanın eski kopyasını okumaz
// (NotReadableError). Elimizde dosya tutamacı varsa taze kopyasını alırız,
// kullanıcının dosyayı yeniden seçmesine gerek kalmaz.
async function freshFile(file) {
  const h = file && file._handle;
  if (!h || !h.getFile) return null;
  try {
    const f = await h.getFile();
    if (f.size !== file.size || f.name !== file.name) return null;
    f._handle = h;
    f._src = (file._src || "?") + "+taze";
    const i = recentFiles.indexOf(file);
    if (i >= 0) recentFiles[i] = f;
    if (myFileObj === file) myFileObj = f;
    return f;
  } catch { return null; }
}

async function readBlock(ref, a, b) {
  for (let attempt = 0; ; attempt++) {
    try { return await ref.file.slice(a, b).arrayBuffer(); }
    catch (err) {
      diag(`okuma denemesi ${attempt} ${err && err.name} a=${a} ${fileDiag(ref.file)}`);
      if (attempt >= 2) throw err;
      const f = await freshFile(ref.file);
      if (f) ref.file = f;
      else await new Promise((r) => setTimeout(r, 500));
    }
  }
}

// Dosya okunamadığı için indiremeyen kişiler; dosya yeniden seçilince
// onlara haber verilir ve indirme kendiliğinden kaldığı yerden sürer.
const needRefile = new Set();
let refileWarn = null;

function askRefile(peerName) {
  refileWarn = {
    text: `Dosyan okunamadı, ${peerName} indiremiyor. Aynı dosyayı yeniden seç, indirme kendiliğinden devam eder.`,
    action: { label: "Dosyayı tekrar seç", onClick: () => $("fileInput2").click() },
  };
  showNotice(refileWarn.text, refileWarn.action);
  toast("Dosyan okunamadı, yeniden seçmen gerekiyor");
}

function onMyFileChanged() {
  if (!needRefile.size) return;
  refileWarn = null;
  for (const id of needRefile) sendSignal(id, { kind: "refile", file: { name: myFileObj.name, size: myFileObj.size } });
  needRefile.clear();
  checkFiles();
}

async function streamFile(peerId, peerName, ch, file, offset) {
  const up = { name: peerName, sent: offset, size: file.size, at: Date.now() };
  uploads.set(peerId, up);
  renderUploads();
  const ref = { file };
  let pos = offset;
  // Kanal beklerken kapanırsa söz de çözülür (yoksa okunan blok bellekte asılı kalırdı).
  const waitDrain = () => new Promise((res) => {
    const done = () => { ch.onbufferedamountlow = null; ch.removeEventListener("close", done); res(); };
    ch.onbufferedamountlow = done;
    ch.addEventListener("close", done);
  });
  try {
    while (pos < ref.file.size) {
      if (ch.readyState !== "open") return;
      // Dosyayı 4 MB'lık bloklar halinde oku, 64 KB'lık parçalarla gönder.
      const blockEnd = Math.min(pos + HIGH_WATER, ref.file.size);
      const buf = await readBlock(ref, pos, blockEnd);
      for (let i = 0; i < buf.byteLength; i += CHUNK) {
        if (ch.readyState !== "open") return;
        if (ch.bufferedAmount > HIGH_WATER) await waitDrain();
        ch.send(buf.slice(i, Math.min(i + CHUNK, buf.byteLength)));
      }
      pos = blockEnd;
      up.sent = pos;
      up.at = Date.now();
      renderUploads();
    }
    ch.send(JSON.stringify({ done: true }));
  } catch (err) {
    console.warn("[SyncWatch] gönderim", err);
    diag(`gönderim hatası ${err && err.name}: ${err && err.message} pos=${pos} ${fileDiag(ref.file)}`);
    const unreadable = err && (err.name === "NotReadableError" || err.name === "NotFoundError");
    const reason = unreadable
      ? `${myName} tarafında dosya okunamadı. Ondan aynı dosyayı yeniden seçmesini iste, seçince indirme kendiliğinden devam eder.`
      : `${myName} tarafında gönderim durdu.`;
    try { ch.send(JSON.stringify({ error: reason, refile: unreadable })); } catch {}
    if (unreadable) { needRefile.add(peerId); askRefile(peerName); }
    uploads.delete(peerId);
    renderUploads();
  }
}

// Karşı taraf cihazdan cihaza indirirken bizdeki gösterge. Her 4 MB'lık blokta
// çağrılır; en fazla saniyede dört kez çizilir (önceden her çağrı zamanlayıcıyı
// baştan kurduğu için hızlı aktarımda yazı hiç güncellenmiyordu).
let uploadsTimer = 0;
function renderUploads() {
  if (uploadsTimer) return;
  uploadsTimer = setTimeout(() => { uploadsTimer = 0; renderUploadUi(); }, 250);
}

// ---------- İndiren taraf ----------
// Burada aynı anda TEK indirme vardır. Arkada inen sıradaki bölüm bu yüzden
// tamamen ayrı durur (siradaki.js; yalnızca opfsSink ortak). Tekil olanlar: `download` (wireLane, laneNext, bulut şeridi ve saniyelik
// ölçüm "download === dl" diye bakar), `peers` anahtarları (kişi#şerit: aynı
// kişiden 1..LANES ve SIDE_LANE dolu, closePeer hepsini kapatır), autoTries /
// autoTimer, ekrandaki kart ve mini çubuk. Gönderende onOffer yalnızca açık
// dosyayı (myFileObj) verir, `uploads` kişi başına tektir ve warm teklif aynı
// kişinin başka sid'li şeritlerini kapatır. Paylaşılabilenler: segPlan, sink'ler
// (her birinin kendi işçisi var; masaüstündeki "akis" klasörü hariç, tek kopya tutar).
let download = null;
// { peerId, peerName, file:{name,size}, received, sink, startedAt, lastBytes, lastT, speed, state }

function offerFor() {
  // İndirilebilecek dosya: bizde dosya yokken başkasının seçtiği dosya.
  if (myFile) return null;
  return members.find((m) => m.id !== myId && m.file && m.file.size > 0) || null;
}

function renderOffer() {
  const box = $("offer");
  const art = (name) => { if (typeof acWaitArt === "function") acWaitArt(name, box); };
  const prep = (m) => { if (typeof onHatIste === "function") onHatIste(m); };
  const hide = () => { box.hidden = true; art(""); prep(null); };
  // Ne zaman başlayacağı yalnızca önceki indirmelerden güvenle biliniyorsa yazar.
  const sure = (t) => { $("offerSure").textContent = t; $("offerSure").hidden = !t; };
  if (download && download.state !== "idle") { hide(); return; }
  if (!myFile && storageAvailable && shared) {
    box.hidden = false;
    offerLine(shared.by, shared.name, `odaya yükledi (${fmtSize(shared.size)}).`);
    art(shared.name);
    prep(null);
    const same = members.find((x) => x.file && x.file.size === shared.size && x.file.duration > 0);
    sure(typeof offerSure === "function" ? offerSure("cloud", "", shared.size, same ? same.file.duration : 0) : "");
    $("offerBtn").textContent = "İndir ve izle";
    $("offerNote").textContent = "İnternetin koparsa indirme kaldığı yerden devam eder.";
    $("offerBtn").onclick = () => startCloudDownload(shared);
    return;
  }
  const m = offerFor();
  if (!m) { hide(); return; }
  autoOpenCopy(m.file);
  box.hidden = false;
  const local = localCopies.get(m.file.size);
  art(baseName(m.file));
  if (local) {
    // Film bu bilgisayarda var: indirmek yerine tek dokunuşla aç.
    prep(null);
    sure("");
    $("offerText").textContent = `${m.name} “${baseName(m.file)}” dosyasını açtı. Bu film bilgisayarında var: “${local.name}”.`;
    $("offerNote").textContent = "Dosya erişimi için tarayıcı bir kez izin isteyebilir.";
    $("offerBtn").textContent = "Bilgisayarımdakini aç";
    $("offerBtn").onclick = () => openLocalCopy(local);
    return;
  }
  $("offerBtn").textContent = "İndir ve izle";
  offerLine(m.name, baseName(m.file), `açtı (${fmtSize(m.file.size)}).`);
  prep(m);
  sure(typeof offerSure === "function" ? offerSure("peer", m.name, m.file.size, m.file.duration) : "");
  $("offerNote").textContent = "Dosya doğrudan onun cihazından gelir, indirme bitene kadar onun sayfası açık kalmalı.";
  $("offerBtn").onclick = () => startDownload(m);
}

// Kartın yazısı. Film tanındıysa üstünde afişi ve adı durur (acWaitArt), dosya
// adı yerine kısa hali yazar (acilis.css); asıl ad ipucunda kalır.
function offerLine(who, name, rest) {
  const el = $("offerText");
  const full = document.createElement("span"), short = document.createElement("span");
  full.className = "ofLong"; full.textContent = `“${name}” dosyasını`;
  short.className = "ofShort"; short.textContent = "bunu";
  el.replaceChildren(`${who} `, full, short, ` ${rest}`);
  el.title = name;
}

// Eski sürümler indirilen dosyayı "boyut-ad" adıyla açıyordu: öneki gösterme.
function baseName(info) {
  const p = `${info.size}-`;
  return info.name.startsWith(p) ? info.name.slice(p.length) : info.name;
}
const localCopies = new Map(); // boyut -> { name, size, handle }
async function openLocalCopy(rec) {
  try {
    let perm = await rec.handle.queryPermission({ mode: "read" });
    if (perm !== "granted") perm = await rec.handle.requestPermission({ mode: "read" });
    if (perm !== "granted") { toast("Dosyaya erişim izni verilmedi"); return; }
    const f = await rec.handle.getFile();
    if (f.size !== rec.size) { localCopies.delete(rec.size); toast("Dosya değişmiş ya da taşınmış, elle seç"); renderOffer(); return; }
    f._handle = rec.handle;
    f._src = "picker";
    loadFile(f);
  } catch {
    localCopies.delete(rec.size);
    toast("Dosya bulunamadı (taşınmış ya da silinmiş olabilir), elle seç");
    renderOffer();
  }
}

// Karşı tarafın açtığı film bu cihaza daha önce tam indiyse (tarayıcının
// deposunda duruyorsa) yeniden indirmeden kendiliğinden aç.
const autoTried = new Set();
async function autoOpenCopy(info) {
  const key = `${info.size}-${info.name}`;
  if (autoTried.has(key) || typeof opfsCopy !== "function") return;
  autoTried.add(key);
  // Bu dosya açılırken sayfa çöktüyse tekrar tekrar açıp döngüye girmesin.
  if (typeof crashedOpening !== "undefined" && crashedOpening && crashedOpening.size === info.size && crashedOpening.name === info.name) return;
  const f = await opfsCopy({ name: baseName(info), size: info.size });
  if (!f) {
    // Bilgisayarda daha önce seçilmiş aynı boyutta dosya var mı?
    const rec = typeof findHandle === "function" ? await findHandle(info.size) : null;
    if (!rec || myFile) return;
    localCopies.set(info.size, rec);
    let perm = "prompt";
    try { perm = await rec.handle.queryPermission({ mode: "read" }); } catch {}
    if (perm === "granted") { toast("Film bilgisayarında var, açılıyor"); openLocalCopy(rec); }
    else renderOffer();
    return;
  }
  if (myFile || (download && download.state !== "idle" && download.state !== "failed")) return;
  f._src = "indirme";
  toast("Film bu cihazda zaten var, açılıyor");
  loadFile(f);
}

// İndirme sürerken kullanıcı başka bir video açtıysa inen film onu kapatıp
// odayı durdurmaz: yalnızca haber verilir, isterse ona geçer.
function openSource() {
  if (linkMode && linkInfo) return linkInfo.dl ? "" : `${linkInfo.kind}|${linkInfo.url || linkInfo.name}`;
  return myFileObj ? `dosya|${myFileObj.name}|${myFileObj.size}` : "";
}
let readyNote = null; // checkFiles gösterir; başka video açılınca kalkar
function openDownloaded(file, before, open) {
  const now = openSource();
  if (!now || now === before) { open(); return; }
  if (now === `dosya|${file.name}|${file.size}`) return; // aynı film zaten açık
  rememberFile(file);
  readyNote = { text: `“${file.name}” indirildi.`, action: [
    { label: "Ona geç", onClick: open },
    { label: "Kapat", alt: true, onClick: () => { readyNote = null; checkFiles(); } },
  ] };
  checkFiles();
}

async function startDownload(m, resume) {
  const fileInfo = { name: m.file.name, size: m.file.size };
  let sink;
  if (resume && download && download.sink && !download.sinkBroken && download.file.name === fileInfo.name && download.file.size === fileInfo.size) {
    sink = download.sink;
  } else {
    try {
      sink = await makeSink(fileInfo);
    } catch (err) {
      if (err && err.name === "AbortError") return; // kullanıcı kaydetme penceresini kapattı
      sink = memorySink();
    }
  }

  const oldPlan = resume && download && download.sink === sink ? download.plan : null;
  const before = resume && download ? download.before : openSource();
  const offset = await sink.reopen();
  download = {
    source: "peer", oldPlan, before,
    peerId: m.id, peerName: m.name, file: fileInfo, received: offset, startAt: offset, sink,
    lastBytes: offset, lastT: performance.now(), speed: 0, state: "connecting",
  };
  if (typeof dlStreamAdopt === "function") dlStreamAdopt(download);
  // Kart görünürken kurulmuş bağlantı varsa ilk parça hemen ondan istenir.
  const hat = !resume && typeof onHatAl === "function" ? onHatAl(m) : null;
  renderDownload();

  closePeer(m.id);
  if (hat) { startOnReady(download, hat); return; }
  download.sid = Math.random().toString(36).slice(2, 10);
  await openLane(download, 0, offset);
}

// Önden kurulmuş bağlantıyla başla: karşı tarafın v2 olduğu biliniyor, şerit 0
// hiç açılmaz; hazır şerit + kalanları birlikte çalışır.
function startOnReady(dl, hat) {
  const key = laneKey(dl.peerId, hat.lane);
  peers.set(key, hat);
  dl.sid = hat.sid;
  dl.warm = true;
  dl.plan = planFor(dl, dl.received, P2P_SEG);
  if (dl.plan.finished()) { finishDownload(dl); return; }
  diag("önden kurulan bağlantı kullanıldı");
  wireLane(dl, hat, key);
  if (hat.channel.readyState === "open") hat.channel.onopen();
  for (let i = 1; i <= LANES; i++) if (i !== hat.lane) openLane(dl, i, 0).catch(() => {});
  // Hazır bağlantı bu arada sessizce ölmüşse filmin başı onu beklemesin.
  setTimeout(() => {
    const others = [...peers].some(([k, x]) => k !== key && x.role === "recv" && !x.sideOnly && x.channel.readyState === "open");
    if (hat.seg && others && performance.now() - hat.lastData > 2800) laneLost(dl, hat, key, "Bağlantı koptu.");
  }, 3000);
}

// Bir şerit aç. Şerit 0 her zaman açılır; karşı taraf v2 yanıtı verirse
// diğerleri de açılır, vermezse (eski sürüm) dosya tek kanaldan akar.
async function openLane(dl, lane, offset) {
  const peerId = dl.peerId;
  const key = laneKey(peerId, lane);
  closeLane(key);
  const pc = newPc(peerId, lane, dl.sid);
  const ch = pc.createDataChannel("file", { ordered: true });
  ch.binaryType = "arraybuffer";
  const p = { pc, channel: ch, role: "recv", sid: dl.sid, lane, seg: null, lastData: performance.now(), sideOnly: lane === SIDE_LANE };
  peers.set(key, p);
  wireLane(dl, p, key);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  if (download !== dl || peers.get(key) !== p) return;
  const d = { kind: "offer", sdp: offer.sdp, file: dl.file, v: 2, lane, sid: dl.sid };
  if (!lane) d.offset = offset;
  if (dl.warm) d.warm = 1;
  sendSignal(peerId, d);
}

function wireLane(dl, p, key) {
  const { pc, channel: ch, lane } = p;
  const live = () => download === dl && peers.get(key) === p;
  const noLink = "Doğrudan bağlantı kurulamadı. İkinizden biri başka bir ağa (ör. telefonun interneti) geçip tekrar deneyebilir.";

  p.onAnswer = (d) => {
    if (lane || d.v !== 2 || dl.plan || !live()) return;
    dl.plan = planFor(dl, dl.received, P2P_SEG);
    if (dl.plan.finished()) { finishDownload(dl); return; }
    for (let i = 1; i < LANES; i++) openLane(dl, i, 0).catch(() => {});
  };
  ch.onopen = () => {
    if (!live()) return;
    if (dl.state === "connecting") { dl.state = "receiving"; renderDownload(); }
    laneNext(dl, p);
  };
  ch.onmessage = (e) => {
    if (!live()) return;
    if (typeof e.data === "string") {
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.done) { if (!dl.plan) finishDownload(dl); }
      else if (msg.error) { dl.waitRefile = !!msg.refile; failDownload(msg.error); }
      return;
    }
    if (!dl.plan) {
      dl.sink.write(e.data);
      dl.received += e.data.byteLength;
      return;
    }
    const seg = p.seg;
    if (!seg) return;
    p.lastData = performance.now();
    dl.plan.push(seg, e.data);
    if (seg.got >= seg.b - seg.a) {
      p.seg = null;
      if (dl.plan.finished()) finishDownload(dl); else laneNext(dl, p);
    }
  };
  ch.onclose = () => laneLost(dl, p, key, "Bağlantı koptu.");
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed") laneLost(dl, p, key, dl.state === "connecting" ? noLink : "Bağlantı koptu.");
  };
  // Bağlantı 25 saniyede kurulamazsa vazgeç.
  setTimeout(() => { if (ch.readyState !== "open") laneLost(dl, p, key, noLink); }, 25000);
}

// Boştaki şeride sıradaki parçayı iste.
function laneNext(dl, p) {
  if (!dl.plan || p.seg || p.channel.readyState !== "open") return;
  const seg = p.sideOnly ? dl.plan.takeSide() : dl.plan.take();
  if (!seg) {
    if (p.waiting) return;
    p.waiting = true;
    dl.plan.wait().then(() => {
      p.waiting = false;
      if (download === dl && dl.state === "receiving") laneNext(dl, p);
    });
    return;
  }
  p.seg = seg;
  p.lastData = performance.now();
  try { p.channel.send(JSON.stringify({ get: [seg.a + seg.got, seg.b] })); } catch {}
}

// Bir şerit düştü: yarım parçasını diğerleri tamamlar. Hiç şerit kalmadıysa
// indirme durur ve "Devam et" kaldığı yerden sürdürür.
function laneLost(dl, p, key, reason) {
  if (download !== dl || peers.get(key) !== p) return;
  if (dl.state === "done" || dl.state === "saving" || dl.state === "failed") return;
  closeLane(key);
  if (dl.plan && p.seg) { dl.plan.requeue(p.seg); p.seg = null; }
  if (p.sideOnly) return;
  const rest = peerLanes(dl.peerId, "recv").filter((x) => !x.sideOnly).length;
  if (!dl.plan || !rest || (!p.lane && dl.state === "connecting")) { failDownload(reason); return; }
  diag(`şerit ${p.lane} düştü, kalan=${rest}`);
}

// Parçası olduğu halde veri getirmeyen şeridi bırak (diğerleri çalışıyorsa).
setInterval(() => {
  const dl = download;
  if (!dl || !dl.plan || dl.source !== "peer" || dl.state !== "receiving") return;
  const now = performance.now();
  const lanes = [...peers].filter(([, p]) => p.role === "recv" && p.seg);
  if (!lanes.some(([, p]) => now - p.lastData < 3000)) return;
  for (const [key, p] of lanes) {
    if (now - p.lastData > 10000) laneLost(dl, p, key, "Bağlantı koptu.");
  }
}, 2000);

async function finishDownload(dl) {
  // Son parça ile "bitti" mesajı aynı anda gelirse iki kez kaydedilmesin.
  if (dl.state === "saving" || dl.state === "done") return;
  dl.state = "saving";
  renderDownload();
  if (dl.peerId) closePeer(dl.peerId);
  // failDownload "saving" durumunu yok sayar; buradan gelen hatalar sayılsın.
  const fail = (reason) => { dl.state = "receiving"; failDownload(reason); };
  try {
    if (dl.received < dl.file.size) {
      fail(`Dosya eksik geldi.`);
      return;
    }
    const file = await dl.sink.finish(dl.file);
    diag(`indirme bitti ${dl.sink.kind} alınan=${dl.received} dosya=${file.size}/${dl.file.size}`);
    if (file.size !== dl.file.size) {
      // Yazma sessizce başarısız olduysa (ör. telefonda yer kalmadı) boş/eksik
      // dosyayı açıp "biçim desteklenmiyor" dememek için burada dur.
      // Bu kayıt yeri bozuk: "Devam et" yeni bir yere baştan yazsın.
      dl.received = 0;
      dl.sinkBroken = true;
      fail("Dosya cihaza kaydedilemedi. Sayfayı yenileyip tekrar indir.");
      return;
    }
    dl.state = "done";
    download = null;
    renderDownload();
    toast("İndirme bitti");
    // Film inerken izleniyorsa oynatma kaldığı yerden bu dosyaya geçer.
    const save = () => { if (dl.sink.kind !== "disk") offerSave(file); };
    if (typeof dlStreamFinish === "function" && dlStreamFinish(dl, file)) save();
    else openDownloaded(file, dl.before, () => { loadFile(file); save(); });
  } catch (err) {
    console.warn(err);
    diag(`kaydetme hatası ${err && err.name}: ${err && err.message}`);
    fail(err && err.name === "QuotaExceededError" ? "Cihazda yer kalmadı. Ayarlar > İndirilenler'den eski filmleri silip tekrar dene." : "Dosya kaydedilemedi.");
  }
}

function failDownload(reason) {
  const dl = download;
  if (!dl || dl.state === "failed" || dl.state === "saving" || dl.state === "done") return;
  diag(`indirme durdu: ${reason} alınan=${dl.received}/${dl.file.size} durum=${dl.state}`);
  dl.state = "failed";
  dl.error = reason;
  if (dl.ctrl) dl.ctrl.abort();
  if (dl.peerId) closePeer(dl.peerId);
  dl.sink.pause().catch(() => {});
  renderDownload();
  scheduleAutoResume(dl);
}

function cancelDownload() {
  const dl = download;
  if (!dl) return Promise.resolve();
  if (dl.ctrl) dl.ctrl.abort();
  if (dl.peerId) closePeer(dl.peerId);
  // Depo kapanınca çözülür (İndirilenler'den silmeden önce beklenir).
  const closed = dl.sink.abort().catch(() => {});
  if (typeof dlStreamClose === "function") dlStreamClose(dl);
  download = null;
  renderDownload();
  renderOffer();
  if (typeof checkFiles === "function") checkFiles();
  return closed;
}

// Diske yaz (Chrome/Edge masaüstü) ya da belleğe topla (diğerleri).
async function makeSink(fileInfo) {
  // Android Chrome'da kaydetme penceresi var ama seçilen klasöre yazılan büyük
  // dosya 0 B kalıyor (2026-12-07, Chrome 158). Telefonda OPFS kullan.
  if (window.showSaveFilePicker && !/Android/i.test(navigator.userAgent)) {
    const ext = (fileInfo.name.match(/\.[a-z0-9]+$/i) || [""])[0];
    const handle = await window.showSaveFilePicker({
      suggestedName: fileInfo.name,
      types: ext ? [{ description: "Video", accept: { "video/*": [ext] } }] : undefined,
    });
    return teeSink(diskSink(handle), fileInfo);
  }
  // Telefon / Android uygulaması: kaydetme penceresi yok. Videoyu belleğe değil
  // tarayıcının kendi depolamasına (OPFS) yaz; büyük dosyada uygulama çökmez,
  // kesilirse kaldığı yerden sürer. Desteklenmiyorsa belleğe topla.
  try { const s = await opfsSink(fileInfo); if (s) return s; } catch (err) { diag(`opfs yok: ${err && err.name}`); }
  return memorySink();
}

async function opfsSink(fileInfo) {
  if (!navigator.storage || !navigator.storage.getDirectory) return null;
  if (typeof siraDevret === "function") await siraDevret(fileInfo); // arkada iniyorsa buraya devredilir
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle("indirilenler", { create: true });
  const fname = `${fileInfo.size}-${fileInfo.name.replace(/[\\/:*?"<>|]/g, "_")}`;
  // Eski indirmeler durur: kullanıcı Ayarlar > İndirilenler'den kendisi siler.
  const handle = await dir.getFileHandle(fname, { create: true });
  if (!handle.createWritable) return null;
  if (navigator.storage.persist) navigator.storage.persist().catch(() => {});
  // Önce inerken okunabilen depo denenir; olmazsa eski yol (bitince okunur).
  const sink = (await akisSink("indirilenler", fname, handle)) || diskSink(handle);
  sink.kind = "opfs";
  sink.opfsName = fname; // İndirilenler, inmekte olan dosyayı bundan tanır
  const finish = sink.finish;
  sink.finish = async () => {
    const f = await finish();
    // Depodaki ad "boyut-ad"; odaya ve ekrana asıl ad gitsin.
    const g = new File([f], fileInfo.name, { type: f.type || guessType(fileInfo.name) });
    g._opfsName = fname;
    g._src = "indirme";
    return g;
  };
  return sink;
}

// ---------- İnerken okunabilen depo (akis-depo.js işçisi) ----------
// İşçi tek dosya açık tutar, bu yüzden her sink'in kendi işçisi vardır: odadan
// inen dosyayla torrentten kopyalanan dosya aynı anda yazılırsa karışmasın.
function akisIsci(onWriteError) {
  let w = null;
  let seq = 0;
  const waiters = new Map();
  return {
    call(op, args) {
      if (!w) {
        w = new Worker("akis-depo.js");
        w.onmessage = (e) => {
          const m = e.data;
          if (m.writeError) { onWriteError(m.writeError); return; }
          const x = waiters.get(m.id);
          if (!x) return;
          waiters.delete(m.id);
          if (m.error) { const err = new Error(m.error.message); err.name = m.error.name; x.rej(err); } else x.res(m);
        };
        w.onerror = () => {
          const err = new Error("depo işçisi çalışmadı");
          for (const x of waiters.values()) x.rej(err);
          waiters.clear();
          w = null;
        };
      }
      const id = ++seq;
      return new Promise((res, rej) => {
        waiters.set(id, { res, rej });
        w.postMessage({ id, op, ...args });
      });
    },
    write(buf, transfer) { if (w) w.postMessage({ op: "write", buf }, transfer || []); },
    // Dosya kapandı: işçi bırakılır (gerekirse call yenisini açar).
    end() { if (w && !waiters.size) { w.terminate(); w = null; } },
  };
}

// OPFS'te yerinde yazan sink: yazılan kısım indirme sürerken read() ile okunur.
// handle verilirse finish() o dosyayı döndürür (telefon); verilmezse bu yalnızca
// geçici bir kopyadır (masaüstünde teeSink). Açılamazsa null.
async function akisSink(dirName, name, handle, only) {
  if (typeof Worker === "undefined" || !navigator.storage || !navigator.storage.getDirectory) return null;
  let written = 0;
  let open = false;
  const isci = akisIsci((err) => sink.onWriteError(err));
  const akisCall = isci.call;
  const sink = {
    kind: "disk",
    readable: true,
    async reopen(max) {
      sink.failed = null;
      if (open && max == null) written = (await akisCall("flush", { resume: true })).size;
      else {
        written = (await akisCall("open", { dir: dirName, name, only: !!only, max })).size;
        open = true;
      }
      return written;
    },
    // own: çağıran bu veriyi bir daha kullanmayacak. O zaman işçiye kopyalanmadan
    // devredilir; ana iş parçacığı her parçayı bir kez daha kopyalamaz.
    write(buf, own) {
      if (!open || sink.failed) return;
      const n = buf.byteLength;
      const ab = !own ? null : buf instanceof ArrayBuffer ? buf
        : buf.buffer instanceof ArrayBuffer && buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength ? buf.buffer : null;
      isci.write(buf, ab ? [ab] : null);
      written += n;
    },
    onWriteError(err) {
      if (sink.failed) return;
      sink.failed = err;
      diag(`depoya yazma hatası ${err.name}: ${err.message} yazılan=${written}`);
      if (sink.onFail) sink.onFail(err);
      else if (download && download.sink === sink) {
        failDownload(err.name === "QuotaExceededError"
          ? "Cihazda yer kalmadı. Ayarlar > İndirilenler'den eski filmleri silip tekrar dene, kaldığı yerden devam eder."
          : "Dosya cihaza yazılamadı.");
      }
    },
    available() { return open && !sink.failed ? written : 0; },
    async read(a, len) { return (await akisCall("read", { a, len })).buf; },
    async flush() { if (open) await akisCall("flush"); },
    // Durunca dosya açık kalır: inen kısım izlenmeye devam edebilsin.
    async pause() { if (open) await akisCall("flush").catch(() => {}); },
    async finish() {
      await akisCall("close");
      open = false;
      isci.end();
      if (sink.failed) throw sink.failed;
      const f = await handle.getFile();
      f._handle = handle;
      f._src = "indirme";
      return f;
    },
    async abort() {
      if (!open) return;
      open = false;
      await akisCall("close").catch(() => {});
      isci.end();
    },
    async remove() {
      open = false;
      await akisCall("remove", { dir: dirName, name }).catch(() => {});
      isci.end();
    },
  };
  try {
    await sink.reopen();
    // İlk açılışta dosya kapatılır; indirme başlarken reopen yeniden açar.
    return sink;
  } catch (err) {
    diag(`okunabilir depo yok: ${err && err.name}: ${err && err.message}`);
    return null;
  }
}

// Masaüstünde dosya kullanıcının seçtiği yere yazılır ve bitene kadar oradan
// okunamaz. İnerken izlenebilsin diye inen veri tarayıcı deposundaki geçici
// bir kopyaya da yazılır; indirme bitince kopya silinir.
async function teeSink(disk, fileInfo) {
  let cache = null;
  try {
    cache = await akisSink("akis", `${fileInfo.size}-${fileInfo.name.replace(/[\\/:*?"<>|]/g, "_")}`, null, true);
  } catch {}
  if (!cache) return disk;
  const drop = () => { const c = cache; cache = null; disk.readable = false; if (c) c.remove(); };
  cache.onFail = drop; // kopyaya yer kalmadıysa indirme sürer, yalnızca inerken izleme kapanır
  const reopen = disk.reopen.bind(disk), write = disk.write.bind(disk), abort = disk.abort.bind(disk);
  disk.readable = true;
  disk.reopen = async () => {
    const off = await reopen();
    if (cache) {
      try { if ((await cache.reopen(off)) !== off) drop(); } catch { drop(); }
    }
    return off;
  };
  disk.write = (buf) => { write(buf); if (cache) cache.write(buf); };
  disk.available = () => (cache ? cache.available() : 0);
  disk.read = (a, len) => cache.read(a, len);
  disk.abort = async () => { drop(); await abort(); };
  disk.dropCache = drop;
  return disk;
}

function diskSink(handle) {
  let writable = null;
  let chain = Promise.resolve();
  let written = 0;
  // Aynı akışı iki kez kapatmak (ör. bitiş ile hata aynı anda) yazılanı
  // kaybettirebiliyor: kapatma tek bir sözle yapılır.
  let closing = null;
  const closeW = () => {
    if (!writable) return closing || Promise.resolve();
    const w = writable;
    writable = null;
    closing = w.close().finally(() => { if (closing === c) closing = null; });
    const c = closing;
    return c;
  };
  return {
    kind: "disk",
    async reopen() {
      // Daha önce yarım kaldıysa, yazılmış kısmı koru ve sonuna ekle.
      await chain.catch(() => {});
      chain = Promise.resolve();
      try { await closeW(); } catch {}
      this.failed = null;
      const existing = (await handle.getFile()).size;
      written = existing;
      writable = await handle.createWritable({ keepExistingData: existing > 0 });
      if (existing > 0) await writable.seek(existing);
      return existing;
    },
    write(buf) {
      chain = chain.then(() => writable.write(buf)).then(() => { written += buf.byteLength; });
      chain.catch((err) => {
        if (this.failed) return;
        this.failed = err;
        diag(`diske yazma hatası ${err && err.name}: ${err && err.message} yazılan=${written}`);
        if (download && download.sink === this) {
          failDownload(err && err.name === "QuotaExceededError"
            ? "Cihazda yer kalmadı. Ayarlar > İndirilenler'den eski filmleri silip tekrar dene, kaldığı yerden devam eder."
            : "Dosya cihaza yazılamadı.");
        }
      });
    },
    flush() { return chain; },
    async pause() { await chain.catch(() => {}); await closeW(); },
    async finish() {
      await chain;
      await closeW();
      const f = await handle.getFile();
      f._handle = handle;
      f._src = "indirme";
      return f;
    },
    async abort() { if (writable) { await writable.abort(); writable = null; } },
  };
}

function memorySink() {
  let parts = [];
  let size = 0;
  return {
    kind: "memory",
    async reopen() { return size; },
    write(buf) { parts.push(buf); size += buf.byteLength; },
    async pause() {},
    async finish(info) {
      const f = new File(parts, info.name, { type: guessType(info.name) });
      parts = [];
      return f;
    },
    async abort() { parts = []; size = 0; },
  };
}

function guessType(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  return { mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", mov: "video/quicktime" }[ext] || "";
}

// Bellekteki dosyayı istenirse cihaza kaydetmek için link.
function offerSave(file) {
  const a = $("saveLink");
  if (a.href && a.href.startsWith("blob:")) URL.revokeObjectURL(a.href);
  a.textContent = "Cihaza kaydet";
  a._file = file;
  if (/ SyncWatchApp/.test(navigator.userAgent)) {
    // Android uygulamasının WebView'i blob linkini indiremez; dosyayı
    // uygulamanın kendi köprüsüyle telefonun İndirilenler klasörüne yaz.
    if (!window.SyncWatchNative) return; // eski APK
    a.removeAttribute("href");
    a.removeAttribute("download");
    a.onclick = (e) => { e.preventDefault(); saveToPhone(file); };
    a.hidden = false;
    return;
  }
  a.onclick = null;
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.hidden = false;
}

let phoneSaving = false;
let lastSavePct = -1;
async function saveToPhone(file) {
  if (phoneSaving) return;
  if (!file.size) { toast("Dosya boş (0 B), kaydedilecek bir şey yok"); return; }
  phoneSaving = true;
  const a = $("saveLink");
  const N = window.SyncWatchNative;
  let id = "";
  try {
    id = N.begin(file.name, file.type || guessType(file.name) || "video/*");
    if (!id) throw new Error("başlamadı");
    toast("Telefona kaydediliyor…");
    const CH = 3 * 1024 * 1024; // 3'ün katı: base64 parçaları ek dolgu almasın
    for (let pos = 0; pos < file.size; pos += CH) {
      const buf = new Uint8Array(await file.slice(pos, pos + CH).arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      if (!N.write(id, btoa(bin))) throw new Error("yazılamadı");
      const pct = Math.floor(((pos + buf.length) / file.size) * 100);
      a.textContent = `Kaydediliyor · %${pct}`;
      if (a.hidden && pct % 10 === 0 && pct !== lastSavePct) { lastSavePct = pct; toast(`Telefona kaydediliyor · %${pct}`); }
    }
    const where = N.finish(id);
    if (!where) throw new Error("bitmedi");
    a.textContent = "Telefona kaydedildi";
    toast(`Kaydedildi: ${where}`);
  } catch (err) {
    if (id) try { N.abort(id); } catch {}
    diag(`telefona kaydetme: ${err && err.message}`);
    a.textContent = "Cihaza kaydet";
    toast("Telefona kaydedilemedi. Telefonda yer olduğundan emin ol.");
  } finally {
    phoneSaving = false;
  }
}

// İlerleme göstergesi
// Mini çubuğun yazısı iki satır: üstte yüzde ve kalan süre (en önemlisi,
// telefonda kesilmesin), altta dosya adı ya da inerken izleme notu.
function miniText(el, main, sub) {
  let a = el.firstElementChild, b = a && a.nextElementSibling;
  if (!a || !b || !a.classList.contains("mMain")) {
    el.textContent = "";
    a = document.createElement("span"); a.className = "mMain";
    b = document.createElement("span"); b.className = "mSub";
    el.append(a, b);
  }
  if (a.textContent !== main) a.textContent = main;
  if (b.textContent !== (sub || "")) b.textContent = sub || "";
  b.hidden = !sub;
  el.title = sub ? `${main}\n${sub}` : main;
}

// Henüz hiç veri gelmedi mi (bağlandı ama ilk parça yolda)?
const dlNoData = (dl) => dl.state === "receiving" && dl.received <= (dl.startAt || 0) && !(dl.speed > 0);

// Video açıkken başka videoya geçmek için indiriliyorsa ilerleme videonun altında görünür.
function renderDlMini(dl) {
  const box = $("dlMini");
  const show = !!dl && $("placeholder").hidden;
  box.hidden = !show;
  if (!show) return;
  const pct = dl.file.size ? Math.min(100, (dl.received / dl.file.size) * 100) : 0;
  setBar($("dlMiniFill"), pct);
  box.classList.toggle("failed", dl.state === "failed");
  let main, sub = dl.file.name;
  if (dl.state === "connecting") main = dl.source === "cloud" ? "Başlıyor…" : `${dl.peerName} ile bağlanılıyor…`;
  else if (dl.state === "saving") main = "Kaydediliyor…";
  else if (dl.state === "failed") { main = `İndirme durdu · %${Math.floor(pct)} indi`; sub = dl.error; }
  else if (dlNoData(dl)) main = "Başlıyor…";
  else {
    const eta = dl.eta != null ? fmtKalan(dl.eta) : "";
    main = `%${Math.floor(pct)}` + (eta ? ` · ${eta} kaldı` : ` · ${fmtSize(dl.received)} / ${fmtSize(dl.file.size)}`);
    // İnerken izleniyorsa: takılmadan izlemek için ne kadar kaldığı.
    if (dl.streaming) {
      const hint = typeof bufHint === "function" ? bufHint() : "";
      sub = "İnerken izleniyor" + (hint ? ` · ${hint}` : "");
    }
  }
  miniText($("dlMiniText"), main, sub);
  const btn = $("dlMiniCancel");
  const label = dl.state === "failed" ? "Devam et" : "Vazgeç";
  if (btn.textContent !== label) btn.textContent = label;
  btn.classList.toggle("primary", dl.state === "failed");
  btn.classList.toggle("ghost", dl.state !== "failed");
}
$("dlMiniCancel").addEventListener("click", () => {
  if (download && download.state === "failed") $("dlRetry").click();
  else cancelDownload();
});

function renderDownload() {
  const box = $("download");
  const dl = download;
  if (window.SyncWatchBg) setTimeout(bgSync, 0);
  renderDlMini(dl);
  $("placeholder").classList.toggle("busy", !!dl);
  if (typeof acWaitArt === "function") acWaitArt(dl ? dl.file.name : "", box);
  if (!dl) { box.hidden = true; renderOffer(); return; }
  box.hidden = false;
  renderOffer(); // kart ve hazırlığı kalkar
  box.classList.toggle("failed", dl.state === "failed");
  const pct = dl.file.size ? Math.min(100, (dl.received / dl.file.size) * 100) : 0;
  setBar($("dlBar"), pct);
  if ($("dlTitle").textContent !== dl.file.name) { $("dlTitle").textContent = dl.file.name; $("dlTitle").title = dl.file.name; }
  $("dlRetry").hidden = dl.state !== "failed";
  const line = $("dlLine");
  if (dl.state === "connecting") setPlainLine(line, dl.source === "cloud" ? "Başlıyor…" : `${dl.peerName} ile bağlantı kuruluyor…`);
  else if (dlNoData(dl)) setPlainLine(line, dl.source === "cloud" ? "Başlıyor…" : `${dl.peerName} gönderiyor, ilk parça yolda…`);
  else if (dl.state === "receiving") {
    const eta = dl.eta != null ? fmtKalan(dl.eta) : "";
    setStatLine(line, `%${Math.floor(pct)} · ${fmtSize(dl.received)} / ${fmtSize(dl.file.size)}`,
      dl.speed > 0 ? `${fmtSize(dl.speed)}/sn` + (eta ? ` · ${eta} kaldı` : "") : "hız ölçülüyor…");
  } else if (dl.state === "saving") setPlainLine(line, "Kaydediliyor…");
  else if (dl.state === "failed") setPlainLine(line, dl.waitRefile
    ? `${dl.error} (%${Math.floor(pct)} indi)`
    : `${dl.error} %${Math.floor(pct)} indi, kaldığı yerden devam edebilirsin.`);
}

setInterval(() => {
  const dl = download;
  if (!dl || dl.state !== "receiving") return;
  const now = performance.now();
  // 20 saniye hiç veri gelmezse takıldı say; "Devam et" kaldığı yerden sürer.
  if (dl.received !== dl.lastBytes) { dl.lastProgress = now; autoTries = 0; }
  else if (now - (dl.lastProgress || now) > 20000) {
    failDownload(dl.source === "peer"
      ? `${dl.peerName} tarafından veri gelmiyor. Onun SyncWatch sekmesi açık ve dosyası seçili olmalı.`
      : "İndirme durdu.");
    return;
  } else if (!dl.lastProgress) dl.lastProgress = now;
  // Hız son birkaç saniyenin ortalaması; kalan süre zıplamadan güncellenir.
  const meter = dl.meter || (dl.meter = hizOlcer());
  meter.add(dl.received, now);
  dl.speed = meter.speed();
  dl.eta = meter.eta(dl.file.size - dl.received);
  dl.lastBytes = dl.received;
  dl.lastT = now;
  if (typeof hizTut === "function") hizTut(dl, now);
  renderDownload();
}, 1000);

$("dlCancel").addEventListener("click", cancelDownload);
$("dlRetry").addEventListener("click", () => {
  const dl = download;
  if (!dl) return;
  if (dl.source === "cloud") { startCloudDownload(dl.shared, true); return; }
  const m = members.find((x) => x.id === dl.peerId) ||
    members.find((x) => x.id !== myId && x.file && x.file.name === dl.file.name && x.file.size === dl.file.size);
  if (!m) { dl.error = "Dosyayı paylaşan kişi şu an odada değil."; renderDownload(); return; }
  startDownload(m, true);
});

// ---------- Kendiliğinden devam ----------
// Bağlantı koparsa (ör. telefon arka plandayken ağ değişti) "Devam et"e basmayı
// beklemeden birkaç kez kendisi dener; uygulamaya dönünce ya da internet gelince hemen dener.
let autoTries = 0;
let autoTimer = 0;
function canAutoResume(dl) {
  if (!dl || download !== dl || dl.state !== "failed") return false;
  if (dl.waitRefile || dl.sinkBroken) return false;
  return !/Durduruldu|yer kalmadı|artık odada değil|kaydedilemedi|eksik geldi/.test(dl.error || "");
}
function scheduleAutoResume(dl) {
  clearTimeout(autoTimer);
  if (!canAutoResume(dl) || autoTries >= 20) return;
  const wait = Math.min(30000, 3000 * 2 ** Math.min(autoTries, 4));
  autoTimer = setTimeout(() => autoResume(dl), wait);
}
function autoResume(dl) {
  clearTimeout(autoTimer);
  if (!canAutoResume(dl)) return;
  autoTries++;
  diag(`kendiliğinden devam deneme=${autoTries} alınan=${dl.received}/${dl.file.size}`);
  $("dlRetry").click();
  // Karşı taraf odada değilse indirme "failed" kalır; biraz sonra tekrar dene.
  if (download === dl && dl.state === "failed") scheduleAutoResume(dl);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && download) { autoTries = 0; autoResume(download); }
});
window.addEventListener("online", () => { if (download) autoResume(download); });
// Odaya yükleme internet koptuğu için durduysa (kullanıcı duraklatmadıysa)
// internet gelince ya da sayfaya dönülünce kaldığı parçadan sürer.
function uploadAutoResume() {
  if (upload && upload.state === "failed" && upload.file === myFileObj && navigator.onLine !== false) startUpload();
}
window.addEventListener("online", () => setTimeout(uploadAutoResume, 1000));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") uploadAutoResume(); });

// ---------- Arka planda sürsün (Android uygulaması) ----------
// Uygulama arka plana alınınca ya da ekran kilitlenince Android sayfayı durdurabilir.
// Aktarım sürerken bildirimli bir servis açılır; telefonu ve Wi-Fi'yi uyanık tutar.
const bgNative = window.SyncWatchBg || null;
let bgOn = false;
let bgLast = "";
function bgState() {
  const dl = download;
  if (dl && dl.state !== "done" && (dl.state !== "failed" || (canAutoResume(dl) && autoTries < 20))) {
    const pct = dl.file.size ? Math.floor((dl.received / dl.file.size) * 100) : 0;
    let text = `%${pct} · ${fmtSize(dl.received)} / ${fmtSize(dl.file.size)}`;
    if (dl.state === "connecting") text = "Bağlanılıyor…";
    else if (dl.state === "saving") text = "Kaydediliyor…";
    else if (dl.state === "failed") text = `Bağlantı bekleniyor · %${pct}`;
    else if (dl.eta != null && fmtKalan(dl.eta)) text += ` · ${fmtKalan(dl.eta)} kaldı`;
    return { title: `İndiriliyor: ${dl.file.name}`, text, pct };
  }
  if (upload && upload.state === "uploading") {
    const pct = Math.floor((upload.sent / upload.file.size) * 100);
    return { title: `Odaya yükleniyor: ${upload.file.name}`, text: `%${pct}`, pct };
  }
  const ups = [...uploads.values()].filter((u) => u.sent < u.size && Date.now() - u.at < 60000);
  if (ups.length) {
    const u = ups[0];
    const pct = Math.floor((u.sent / u.size) * 100);
    return { title: `${u.name} dosyanı indiriyor`, text: `%${pct}`, pct };
  }
  return null;
}
function bgSync() {
  if (!bgNative) return;
  const st = bgState();
  try {
    if (!st) {
      // Servis torrentle ortak (torrent.js bgTorrent): torrent sürüyorsa kapatma.
      if (bgOn) { bgOn = false; bgLast = ""; if (typeof tBgOn === "undefined" || !tBgOn) bgNative.stop(); }
      return;
    }
    const key = `${st.title}|${st.text}|${st.pct}`;
    if (!bgOn) bgOn = !!bgNative.start(st.title, st.text, st.pct);
    else if (key !== bgLast) bgNative.update(st.title, st.text, st.pct);
    bgLast = key;
  } catch {}
}
if (bgNative) setInterval(bgSync, 2000);

// ---------- Biçimlendirme ----------
function fmtSize(b) {
  if (!(b > 0)) return "0 KB"; // henüz hiç inmemişken "1 KB" yazmasın
  if (b >= 1e9) return (b / 1e9).toFixed(2).replace(".", ",") + " GB";
  if (b >= 1e6) return (b / 1e6).toFixed(1).replace(".", ",") + " MB";
  return Math.max(1, Math.round(b / 1e3)) + " KB";
}

function fmtDuration(s) {
  s = Math.round(s);
  if (s < 60) return `${s} sn`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} dk`;
  return `${Math.floor(m / 60)} sa ${m % 60} dk`;
}

// Kalan süre: rakam her saniye zıplamasın diye kaba adımlarla yazılır.
function fmtKalan(s) {
  if (!(s >= 0) || !isFinite(s)) return "";
  if (s < 10) return "birkaç sn";
  if (s < 60) return `${Math.round(s / 5) * 5} sn`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `${m} dk`;
  const r = Math.round((m % 60) / 5) * 5;
  const h = Math.floor(m / 60) + (r === 60 ? 1 : 0);
  return r && r !== 60 ? `${h} sa ${r} dk` : `${h} sa`;
}

// Hız ve kalan süre ölçer. Şeritler veriyi parça parça, aralıklı getirdiği
// için anlık hız çok dalgalanıyordu (7 MB/sn → 800 KB/sn → 4 MB/sn). Hız son
// birkaç saniyedeki toplam inenden ölçülür; kalan süre her ölçümde kendiliğinden
// geri sayar ve yeni tahmine yavaşça yaklaşır.
function hizOlcer(pencere) {
  const win = pencere || 8000;
  let samples = [];   // [zaman, bayt]
  let eta = null, etaT = 0;
  return {
    add(bytes, now) {
      now = now || performance.now();
      samples.push([now, bytes]);
      while (samples.length > 2 && now - samples[0][0] > win) samples.shift();
    },
    // bayt/sn; henüz ölçülemediyse 0.
    speed() {
      if (samples.length < 2) return 0;
      const a = samples[0], b = samples[samples.length - 1];
      const dt = (b[0] - a[0]) / 1000;
      return dt < 1.5 ? 0 : Math.max(0, (b[1] - a[1]) / dt);
    },
    // Kalan saniye (yumuşatılmış); bilinmiyorsa null.
    eta(left) {
      const now = performance.now();
      const sp = this.speed();
      if (!(left > 0)) { eta = 0; etaT = now; return 0; }
      if (!(sp > 0)) { eta = null; return null; }
      const raw = left / sp;
      if (eta == null) eta = raw;
      else {
        const pred = Math.max(0, eta - (now - etaT) / 1000);
        // Tahmin çok saptıysa (ör. hız yarıya indi) beklemeden ona geç.
        eta = raw > pred * 2 || raw < pred / 2 ? raw : pred + (raw - pred) * 0.2;
      }
      etaT = now;
      return eta;
    },
    reset() { samples = []; eta = null; },
  };
}

// İlerleme çubuğu: genişlik yerine kaydırma (transform) ile dolar; tarayıcı
// her karede yerleşimi yeniden hesaplamaz, dolum akıcı görünür (kaynak.css).
function setBar(el, pct) {
  if (!el) return;
  const v = Math.max(0, Math.min(100, pct || 0));
  el.style.width = "";
  el.style.transform = `translateX(${(v - 100).toFixed(2)}%)`;
}

// İlerleme satırı iki parça: solda yüzde ve boyut, sağda hız ve kalan süre.
// Telefonda satır sözcük ortasından değil, parçalar arasından kırılır.
// extra verilirse altta ayrı bir satır olur (ör. torrentte "Ayşe: %40").
function setStatLine(el, left, right, extra) {
  if (!el) return;
  let a = el.firstElementChild;
  if (!a || !a.classList.contains("stL")) {
    el.textContent = "";
    a = document.createElement("span"); a.className = "stL";
    const b = document.createElement("span"); b.className = "stR";
    const c = document.createElement("span"); c.className = "stX";
    el.append(a, b, c);
  }
  const b = a.nextElementSibling, c = b.nextElementSibling;
  const put = (x, t) => { t = t || ""; if (x.textContent !== t) x.textContent = t; x.hidden = !t; };
  put(a, left); put(b, right); put(c, extra);
  el.classList.add("stLine");
}
// Düz yazıya dön (hata, "Kaydediliyor…" gibi).
function setPlainLine(el, text) {
  if (!el) return;
  el.classList.remove("stLine");
  if (el.textContent !== text) el.textContent = text;
}

// ======================================================================
// Odaya yükleme (Cloudflare R2). Dosya parçalar halinde, birkaç koldan yüklenir;
// yarıda kalırsa tamamlanan parçalar hatırlanır ve kalandan devam edilir.
// ======================================================================
let upload = null; // { file, st, saveKey, sent, speed, lastBytes, lastT, state, xhr, error }

async function api(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Sunucu hatası"), { status: res.status });
  return data;
}

function sharedMatchesMine() {
  return shared && myFileObj && shared.name === myFileObj.name && shared.size === myFileObj.size;
}

// Odaya yüklenen bayt: biten parçalar + şu an yüklenen parçaların gönderilen kısmı.
function uploadBytes(up) {
  let bytes = up.sent;
  for (const v of up.live.values()) bytes += v;
  return Math.min(bytes, up.file.size);
}

function renderUploadUi() {
  const btn = $("uploadBtn");
  const info = $("uploadInfo");
  const bar = $("upProgress");
  const setInfo = (t) => { if (info.textContent !== t) info.textContent = t; info.hidden = !t; };
  const setBtn = (t) => { if (btn.textContent !== t) btn.textContent = t; };
  // Duraklatılmış / yarım kalmış yükleme başka bir dosyanınsa bırak: yeni film açılınca
  // "Devam et" yeni filmi yüklüyordu. Yarım kalan parçalar kayıtlı, o film açılınca sürer.
  if (upload && upload.state !== "uploading" && !(myFileObj && myFileObj.name === upload.file.name && myFileObj.size === upload.file.size)) upload = null;
  if (upload) {
    const pct = (uploadBytes(upload) / upload.file.size) * 100;
    bar.hidden = false;
    setBar(bar.firstElementChild, pct);
    bar.classList.toggle("paused", upload.state !== "uploading");
    btn.hidden = false;
    if (upload.state === "uploading") {
      setBtn("Duraklat");
      const eta = upload.eta != null ? fmtKalan(upload.eta) : "";
      setInfo(`Odaya yükleniyor · %${Math.floor(pct)}` + (eta ? ` · ${eta} kaldı` : ""));
    } else {
      setBtn("Devam et");
      setInfo(upload.error ? `${upload.error} (%${Math.floor(pct)})` : `Duraklatıldı · %${Math.floor(pct)}`);
    }
    return;
  }
  // Cihazdan cihaza gönderirken de aynı ince çubuk dolar.
  const peerUps = [...uploads.values()].filter((u) => u.sent < u.size && Date.now() - u.at < 60000);
  bar.hidden = !peerUps.length;
  if (peerUps.length) {
    bar.classList.remove("paused");
    setBar(bar.firstElementChild, Math.max(...peerUps.map((u) => (u.sent / u.size) * 100)));
    setInfo(peerUps.map((u) => `${u.name} indiriyor · %${Math.floor((u.sent / u.size) * 100)}`).join(", "));
  }
  if (storageAvailable && sharedMatchesMine()) {
    btn.hidden = true;
    if (!peerUps.length) setInfo("Odaya yüklendi");
    return;
  }
  btn.hidden = !(storageAvailable && myFileObj);
  setBtn("Odaya yükle");
  if (!peerUps.length) setInfo("");
}

$("uploadBtn").addEventListener("click", () => {
  if (upload && upload.state === "uploading") {
    upload.state = "paused";
    for (const x of [...upload.xhrs]) x.abort();
    renderUploadUi();
    return;
  }
  startUpload();
});

async function startUpload() {
  const f = myFileObj;
  if (!f) return;
  const saveKey = `sw-up:${roomId}:${f.name}:${f.size}`;
  let st = null;
  try { st = JSON.parse(safeGet(saveKey) || "null"); } catch {}
  upload = { file: f, st, saveKey, sent: 0, speed: 0, lastBytes: 0, lastT: performance.now(), state: "uploading", xhrs: new Set(), live: new Map(), error: "" };
  const up = upload;
  renderUploadUi();
  try {
    if (!st) {
      const r = await api("/api/upload/start", { room: roomId, name: f.name, size: f.size });
      st = up.st = { key: r.key, uploadId: r.uploadId, partSize: r.partSize, parts: [] };
      safeSet(saveKey, JSON.stringify(st));
    }
    const total = Math.ceil(f.size / st.partSize);
    const done = new Set(st.parts.map((p) => p.partNumber));
    up.sent = st.parts.reduce((s, p) => s + Math.min(st.partSize, f.size - (p.partNumber - 1) * st.partSize), 0);
    up.lastBytes = up.sent;

    // Parçalar aynı anda birkaç koldan yüklenir. Biten parçalar kaydedildiği
    // için yarıda kalırsa yalnızca eksik parçalar yeniden yüklenir.
    const todo = [];
    for (let n = 1; n <= total; n++) if (!done.has(n)) todo.push(n);
    let stop = false;
    const lane = async () => {
      while (todo.length && !stop && up.state === "uploading") {
        const n = todo.shift();
        const start = (n - 1) * st.partSize;
        const blob = f.slice(start, Math.min(start + st.partSize, f.size));
        let part = null;
        for (let attempt = 0; attempt < 6 && !part; attempt++) {
          if (stop || up.state !== "uploading") return;
          try {
            part = await putPart(up, st, n, blob);
          } catch (err) {
            if (stop || up.state !== "uploading") return;
            if (err.status === 404) throw Object.assign(new Error("expired"), { expired: true });
            await new Promise((r) => setTimeout(r, Math.min(30000, 1000 * 2 ** attempt)));
          }
        }
        if (!part) throw new Error("İnternet bağlantısı koptu.");
        st.parts.push(part);
        up.sent += blob.size;
        safeSet(saveKey, JSON.stringify(st));
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(UP_LANES, todo.length) }, lane));
    } catch (err) {
      stop = true;
      for (const x of [...up.xhrs]) x.abort();
      throw err;
    }
    if (up.state !== "uploading") return;

    await api("/api/upload/complete", { room: roomId, key: st.key, uploadId: st.uploadId, parts: st.parts, by: myName });
    try { localStorage.removeItem(saveKey); } catch {}
    upload = null;
    toast("Dosya odaya yüklendi");
    renderUploadUi();
  } catch (err) {
    if (err.expired || err.status === 404) {
      // Yarım kalan yükleme sunucuda süresi dolmuş: baştan başla.
      try { localStorage.removeItem(saveKey); } catch {}
      upload = null;
      return startUpload();
    }
    if (upload !== up) return;
    up.state = "failed";
    // fetch'in İngilizce hata yazısı ("Failed to fetch") kullanıcıya gitmesin.
    up.error = err.name === "TypeError" ? "İnternet bağlantısı koptu." : (err.message || "Yükleme durdu.");
    renderUploadUi();
  }
}

// Bir parçayı XHR ile yükle (fetch yükleme ilerlemesini göstermiyor).
function putPart(up, st, n, blob) {
  const xhr = new XMLHttpRequest();
  up.xhrs.add(xhr);
  return new Promise((resolve, reject) => {
    const q = new URLSearchParams({ key: st.key, uploadId: st.uploadId, n: String(n) });
    xhr.open("PUT", "/api/upload/part?" + q);
    xhr.upload.onprogress = (e) => { up.live.set(n, e.loaded); renderUploadProgress(up); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); } catch { reject(new Error("bad")); }
      } else reject(Object.assign(new Error("http"), { status: xhr.status }));
    };
    xhr.onerror = () => reject(new Error("net"));
    xhr.onabort = () => reject(new Error("abort"));
    xhr.send(blob);
  }).finally(() => { up.xhrs.delete(xhr); up.live.delete(n); });
}

// XHR ilerleme olayları her kolda saniyede onlarca kez gelir; ekran en fazla
// saniyede dört kez çizilir.
function renderUploadProgress(up) {
  if (up.drawT) return;
  up.drawT = setTimeout(() => {
    up.drawT = 0;
    if (upload !== up) return;
    const bytes = uploadBytes(up);
    const meter = up.meter || (up.meter = hizOlcer());
    meter.add(bytes);
    up.speed = meter.speed();
    up.eta = meter.eta(up.file.size - bytes);
    renderUploadUi();
  }, 250);
}

// Odadaki dosyayı R2'den indir; kesilirse Range ile kaldığı yerden devam et.
async function startCloudDownload(sh, resume) {
  const fileInfo = { name: sh.name, size: sh.size };
  let sink;
  if (resume && download && download.sink && !download.sinkBroken && download.shared && download.shared.key === sh.key) {
    sink = download.sink;
  } else {
    try {
      sink = await makeSink(fileInfo);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      sink = memorySink();
    }
  }
  const oldPlan = resume && download && download.sink === sink ? download.plan : null;
  const before = resume && download ? download.before : openSource();
  const offset = await sink.reopen();
  const ctrl = new AbortController();
  const dl = {
    source: "cloud", oldPlan, before, shared: sh, ctrl, file: fileInfo, received: offset, startAt: offset, sink,
    lastBytes: offset, lastT: performance.now(), speed: 0, state: "connecting",
  };
  download = dl;
  if (typeof dlStreamAdopt === "function") dlStreamAdopt(dl);
  renderDownload();

  try {
    const url = dl.url = "/api/files/" + sh.key.split("/").map(encodeURIComponent).join("/");
    // Dosya aynı anda birkaç Range isteğiyle iner; parçalar sırayla yazılır.
    const plan = dl.plan = planFor(dl, offset, CLOUD_SEG);
    let n = 0;
    const fatal = (msg) => Object.assign(new Error(msg), { fatal: true });
    const lane = async () => {
      // Tek bir şeridin anlık ağ hatası bütün indirmeyi durdurmasın: parça
      // diğer şeritlere bırakılır, bu şerit kısa bir beklemeden sonra yeniden dener.
      let fails = 0;
      for (;;) {
        if (download !== dl || dl.state === "failed" || plan.finished()) return;
        const seg = plan.take();
        if (!seg) { await plan.wait(); continue; }
        try {
          const res = await fetch(url, { headers: { Range: `bytes=${seg.a + seg.got}-${seg.b - 1}` }, signal: ctrl.signal });
          if (res.status === 404) throw fatal("Dosya artık odada değil.");
          if (!res.ok) throw new Error("İndirme başlamadı.");
          if (res.status !== 206) throw fatal("Sunucu devam etmeye izin vermedi.");
          if (dl.state === "connecting") { dl.state = "receiving"; renderDownload(); }
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (download !== dl || dl.state === "failed") { reader.cancel().catch(() => {}); return; }
            plan.push(seg, value);
            // Diske yazma ağdan yavaşsa bellek dolmasın.
            if (sink.flush && ++n % 64 === 0) await sink.flush();
          }
          if (seg.got < seg.b - seg.a) throw new Error("Bağlantı koptu.");
          fails = 0;
        } catch (err) {
          plan.requeue(seg);
          if (err.fatal || err.name === "AbortError" || download !== dl || dl.state === "failed" || ++fails > 3) throw err;
          await new Promise((r) => setTimeout(r, 800 * fails));
        }
      }
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    if (download !== dl || dl.state === "failed") return;
    if (!plan.finished()) throw new Error("Bağlantı koptu.");
    finishDownload(dl);
  } catch (err) {
    if (download !== dl || dl.state === "failed") return;
    failDownload(err.name === "AbortError" ? "Durduruldu." : (err.message === "Failed to fetch" || err.name === "TypeError" ? "Bağlantı koptu." : err.message));
  }
}
