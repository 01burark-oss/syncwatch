// ---------- Bu bölüm oynarken sıradaki bölüm karşıya insin ----------
// Birkaç bölümü birlikte seçen taraf (cwQueue, devam.js) sıradakinin adını ve
// boyunu odaya bildirir (`file.next`). Bu bölümü bütünüyle elinde olan telefon,
// sıradakini ondan arkada, tek ve ayrı bir bağlantıdan çeker. İnen dosya
// "indirilenler" deposuna düşer ve son açılanlara eklenir; bölüm bitince
// devam.js onu eldeki dosya olarak bulur (cwLocalNext) ve kendisi açar.
//
// - Asıl indirme (transfer.js) ile hiçbir şey paylaşmaz: `download` ve `peers`
//   tek indirmeye göredir. Sinyalleri "s-" ile başlar, eski sürümler yok sayar.
// - Ses ve film önce gelir: biri konuşurken, oda bir takılmayı beklerken ya da
//   asıl indirme / yükleme sürerken veri istenmez ve gönderilmez.
// - #139'un ön hazırlığı (cwPrep) başladıysa bu geri çekilir. Torrente dokunmaz.
// - Yarım kalan dosya silinmez, kaldığı yerden sürer.
//
// Kullandıkları: app.js (members, myFile, myFileObj, state, hold, sameFile,
// rememberFile, opfsCopy), transfer.js (opfsSink, readBlock, loadIceServers,
// sendSignal, download, uploads, upload), voice.js, devam.js.
"use strict";

const SIRA_SEG = 1024 * 1024;        // bir istekte bu kadar
const SIRA_ON = 2;                   // aynı anda en çok bu kadar istek yolda
const SIRA_TAMPON = 256 * 1024;      // gönderenin tamponu küçük: konuşma başlayınca hat çabuk boşalsın
const SIRA_PAY = 500 * 1024 * 1024;  // indikten sonra cihazda en az bu kadar yer kalsın
const SIRA_SUS_MS = 3000;            // son sesten bu kadar sonra sürer
const SIRA_HOLD_MS = 10000;          // takılma geçtikten bu kadar sonra sürer

const siraAyni = (a, b) => !!a && !!b && a.name === b.name && a.size === b.size;
const siraAnahtar = (f) => `${f.name}|${f.size}`;

// ---------- Ne zaman durulur ----------
let siraSesT = 0, siraHoldT = 0;
setInterval(() => {
  if (typeof voiceOn !== "undefined" && voiceOn) {
    let ses = selfSpeaking();
    for (const vp of vpeers.values()) if (vp.speaking) ses = true;
    if (ses) siraSesT = Date.now();
  }
  if (hold || (!video.paused && video.readyState < 3)) siraHoldT = Date.now();
}, 200);
const siraMesgul = () => Date.now() - siraSesT < SIRA_SUS_MS || Date.now() - siraHoldT < SIRA_HOLD_MS;
const siraMobil = () => {
  const c = navigator.connection;
  return !!c && (c.type === "cellular" || !!c.saveData);
};

// ---------- Gönderen ----------
// Yalnızca birlikte seçilmiş dosyalar arasındaki bir sonraki bölüm.
function siraBul() {
  const cur = myFileObj && myFile && fileLoaded && myFile.size > 0 ? cwEpOf(myFile.name) : null;
  if (!cur || siraMobil()) return null;
  const next = { season: cur.s, episode: cur.e + 1 };
  return cwQueue.find((f) => f !== myFileObj && cwIsEp(f.name, next, cur)) || null;
}
function siraIlan() {
  if (!myFile || !fileLoaded) return;
  const f = siraBul();
  if (f ? siraAyni(f, myFile.next) : !myFile.next) return;
  if (f) myFile.next = { name: f.name, size: f.size }; else delete myFile.next;
  send({ type: "file", file: myFile });
}

const siraVeren = new Map(); // kişi -> { pc, ch, sid, file, ice, son }
function siraVerKapat(id) {
  const v = siraVeren.get(id);
  if (!v) return;
  siraVeren.delete(id);
  try { v.pc.close(); } catch {}
}
// Kendimiz de sıradaki bölüme geçtiysek yarım kalan aynı dosya verilmeye devam eder.
function siraVerilir(info) {
  const f = cwQueue.find((x) => siraAyni(x, info));
  return f && !siraMobil() && (f === siraBul() || siraAyni(f, myFileObj)) ? f : null;
}
const siraVerBekle = () => siraMesgul() ||
  [...uploads.values()].some((u) => u.sent < u.size && Date.now() - u.at < 60000) ||
  !!(upload && upload.state === "uploading");

async function siraTeklif(from, d) {
  siraVerKapat(from);
  const file = siraVerilir(d.file);
  if (!file) { sendSignal(from, { kind: "s-yok", sid: d.sid }); return; }
  const pc = new RTCPeerConnection({ iceServers: iceServersCache || ICE_FALLBACK });
  const v = { pc, ch: null, sid: d.sid, file, ice: [], son: 0 };
  siraVeren.set(from, v);
  siraBagla(from, v);
  pc.onconnectionstatechange = () => { if (/^(failed|closed)$/.test(pc.connectionState) && siraVeren.get(from) === v) siraVerKapat(from); };
  pc.ondatachannel = (e) => {
    const ch = v.ch = e.channel;
    let sira = Promise.resolve();
    ch.onclose = () => { if (siraVeren.get(from) === v) siraVerKapat(from); };
    ch.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      const a = m && Array.isArray(m.get) ? Number(m.get[0]) : NaN, b = a >= 0 ? Number(m.get[1]) : NaN;
      if (!(b > a && b <= file.size)) return;
      sira = sira.then(() => siraGonder(from, v, a, b)).catch((err) => {
        diag(`sıradaki bölüm gönderilemedi ${err && err.name}: ${err && err.message}`);
        if (siraVeren.get(from) === v) siraVerKapat(from);
      });
    };
  };
  await pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
  await siraIceBosalt(v);
  await pc.setLocalDescription(await pc.createAnswer());
  sendSignal(from, { kind: "s-answer", sdp: pc.localDescription.sdp, sid: d.sid });
}

async function siraGonder(from, v, a, b) {
  const { ch } = v, ref = { file: v.file };
  const acik = () => siraVeren.get(from) === v && ch.readyState === "open";
  for (let pos = a; pos < b;) {
    // Beklerken arada bir haber gider ki alıcı bağlantıyı ölü sanmasın.
    for (let n = 0; acik() && siraVerBekle(); n++) {
      if (n % 20 === 0) ch.send('{"bekle":1}');
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!acik()) return;
    const son = Math.min(pos + SIRA_TAMPON, b);
    const buf = await readBlock(ref, pos, son);
    for (let i = 0; i < buf.byteLength; i += CHUNK) {
      while (acik() && ch.bufferedAmount > SIRA_TAMPON) await siraBosal(ch);
      if (!acik()) return;
      ch.send(buf.slice(i, i + CHUNK));
    }
    pos = son;
    v.son = Date.now();
  }
}
function siraBosal(ch) {
  return new Promise((res) => {
    const bitti = () => { clearTimeout(t); ch.removeEventListener("bufferedamountlow", bitti); ch.removeEventListener("close", bitti); res(); };
    const t = setTimeout(bitti, 1000);
    ch.bufferedAmountLowThreshold = SIRA_TAMPON / 2;
    ch.addEventListener("bufferedamountlow", bitti);
    ch.addEventListener("close", bitti);
  });
}

// ---------- Bağlantı mesajları ----------
function siraBagla(id, x) {
  x.pc.onicecandidate = (e) => { if (e.candidate) sendSignal(id, { kind: "s-ice", candidate: e.candidate, sid: x.sid }); };
}
async function siraIceBosalt(x) {
  for (const c of x.ice.splice(0)) await x.pc.addIceCandidate(c).catch(() => {});
}
let siraZincir = Promise.resolve();
function handleSiraSignal(m) {
  siraZincir = siraZincir.then(async () => {
    const d = m.data, from = m.fromId;
    if (d.kind === "s-offer") return siraTeklif(from, d);
    const s = sira && sira.peerId === from && sira.pc && sira.sid === d.sid ? sira : null;
    if (d.kind === "s-answer" && s) {
      await s.pc.setRemoteDescription({ type: "answer", sdp: d.sdp });
      await siraIceBosalt(s);
    } else if (d.kind === "s-yok" && s) siraKoptu(s, s.pc);
    else if (d.kind === "s-ice" && d.candidate) {
      const v = siraVeren.get(from);
      const x = s || (v && v.sid === d.sid ? v : null);
      if (!x) return;
      if (x.pc.remoteDescription) await x.pc.addIceCandidate(d.candidate).catch(() => {});
      else x.ice.push(d.candidate);
    }
  }).catch((err) => console.warn("[SyncWatch] sıradaki bölüm", err));
}

// ---------- Alan ----------
let sira = null; // { peerId, file, icin, sink, acilis, got, asked, pc, ch, sid, ice, sonVeri, sonra, hata, gorun }
let siraKapanan = Promise.resolve(); // en son bırakılanın deposu kapandı mı
let siraBaslar = false;            // yer ve depo denetimi sürüyor
const siraBakildi = new Set();     // cihazda tam kopyası arandı
const siraOlmaz = new Set();       // bu oturumda denenmeyecekler (yer yok, yazılamadı)
const SIRA_YOK = "sw-sira-yok";    // vazgeçilenler: sayfa yenilense de yeniden başlamasın
const siraVazgecilen = () => { try { return JSON.parse(sessionStorage.getItem(SIRA_YOK) || "[]"); } catch { return []; } };
function siraVazYaz(f) {
  try { sessionStorage.setItem(SIRA_YOK, JSON.stringify([...siraVazgecilen(), siraAnahtar(f)].slice(-20))); } catch {}
}

// Şimdilik yalnız tarayıcı deposuna indiren cihazlar (telefon, TV): bilgisayarda
// her indirme kayıt penceresi ister. Ağın Wi-Fi ya da kablo olduğu bilinmeli.
const siraAlir = () => !(window.showSaveFilePicker && !IS_ANDROID) &&
  !!navigator.connection && /^(wifi|ethernet)$/.test(navigator.connection.type) && !navigator.connection.saveData;
const siraPrepVar = () => !!cwPrep && cwPrep.phase !== "error";

// Kimden, hangi dosya? Yoksa null.
function siraHedef() {
  if (!roomId || !fileLoaded || !myFile || !myFileObj || linkMode || siraPrepVar() || !siraAlir()) return null;
  const cur = cwEpOf(myFile.name);
  if (!cur) return null;
  const next = { season: cur.s, episode: cur.e + 1 };
  if (cwLocalNext(next)) return null;
  // Gönderen bizden önce o bölüme geçtiyse yarım kalan sürer.
  if (sira) {
    const m = members.find((x) => x.id === sira.peerId && x.file);
    if (m && sira.icin === fileKey(myFileObj) && (siraAyni(m.file, sira.file) || (siraAyni(m.file.next, sira.file) && sameFile(m.file, myFile)))) return { m, file: sira.file };
  }
  for (const m of members) {
    const f = m.id !== myId && !m.away && m.file && m.file.next;
    if (!f || !(f.size > 0) || !sameFile(m.file, myFile) || !cwIsEp(f.name, next, cur)) continue;
    const k = siraAnahtar(f);
    if (!siraOlmaz.has(k) && !siraVazgecilen().includes(k)) return { m, file: { name: f.name, size: f.size } };
  }
  return null;
}
const siraAsilVar = () => !!download || (typeof tJob !== "undefined" && !!tJob && !tJob.finished);
const siraBekle = () => siraMesgul() || siraAsilVar();

async function siraYerVar(file) {
  let var_ = 0;
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("indirilenler");
    var_ = (await (await dir.getFileHandle(`${file.size}-${file.name.replace(/[\\/:*?"<>|]/g, "_")}`)).getFile()).size;
  } catch {}
  const e = await navigator.storage.estimate();
  return e.quota - e.usage >= file.size - var_ + SIRA_PAY;
}

async function siraBasla(h) {
  const k = siraAnahtar(h.file);
  siraBaslar = true;
  try {
    if (!siraBakildi.has(k)) {
      siraBakildi.add(k);
      const f = await opfsCopy(h.file);
      if (f) { f._src = "indirme"; siraHazir(f); return; }
    }
    if (!state || !state.playing || siraBekle()) return;
    if (!(await siraYerVar(h.file))) { siraOlmaz.add(k); diag("sıradaki bölüm: yer yok"); return; }
    const simdi = siraHedef(); // beklerken durum değişmiş olabilir
    if (sira || !simdi || simdi.m.id !== h.m.id || !siraAyni(simdi.file, h.file) || siraBekle()) return;
    const s = sira = { peerId: h.m.id, file: h.file, icin: fileKey(myFileObj), sink: null, got: 0, asked: 0, pc: null, ch: null, sid: "", ice: [], sonVeri: 0, sonra: 0, hata: 0, gorun: false };
    s.acilis = (async () => {
      const sink = await opfsSink(s.file);
      if (!sink) throw new Error("depo yok");
      s.sink = sink;
      sink.onFail = (err) => siraYazilamadi(s, err);
      s.got = s.asked = await sink.reopen();
      if (s.got > s.file.size) throw new Error("depodaki kopya bozuk");
    })();
    await s.acilis;
    if (sira === s) diag(`sıradaki bölüm iniyor, başlangıç=${s.got}/${s.file.size}`);
  } catch (err) {
    siraOlmaz.add(k);
    diag(`sıradaki bölüm başlamadı ${err && err.name}: ${err && err.message}`);
    if (sira && siraAyni(sira.file, h.file)) siraBirak();
  } finally { siraBaslar = false; }
}

function siraYazilamadi(s, err) {
  if (sira !== s) return;
  siraOlmaz.add(siraAnahtar(s.file));
  diag(`sıradaki bölüm yazılamadı ${err && err.name}`);
  siraBirak();
}

function siraPcKapat(s) {
  const pc = s.pc;
  s.pc = s.ch = null;
  s.ice = [];
  s.asked = s.got;
  if (pc) { pc.onconnectionstatechange = null; try { pc.close(); } catch {} }
}
// Bağlantı koptu: inen kısım durur, artan aralıklarla yeniden bağlanılır.
function siraKoptu(s, pc) {
  if (sira !== s || !pc || s.pc !== pc) return;
  siraPcKapat(s);
  s.gorun = false;
  s.sonra = Date.now() + Math.min(60000, 3000 * 2 ** Math.min(s.hata++, 5));
  siraCiz();
}

async function siraKur(s) {
  s.sid = Math.random().toString(36).slice(2, 10);
  s.sonVeri = Date.now();
  const pc = s.pc = new RTCPeerConnection({ iceServers: iceServersCache || ICE_FALLBACK });
  siraBagla(s.peerId, s);
  const ch = s.ch = pc.createDataChannel("sira", { ordered: true });
  ch.binaryType = "arraybuffer";
  const canli = () => sira === s && s.pc === pc;
  pc.onconnectionstatechange = () => { if (pc.connectionState === "failed") siraKoptu(s, pc); };
  ch.onclose = () => siraKoptu(s, pc);
  ch.onopen = () => { if (canli()) { s.gorun = true; s.sonVeri = Date.now(); siraCiz(); siraIste(s); } };
  ch.onmessage = (e) => {
    if (!canli()) return;
    s.sonVeri = Date.now();
    if (typeof e.data === "string") return; // gönderen bekliyor
    s.hata = 0;
    s.got += e.data.byteLength;
    s.sink.write(e.data, true);
    if (s.got >= s.file.size) void siraBitir(s);
    else if (s.got % SIRA_SEG === 0 || s.got === s.asked) siraIste(s);
  };
  try {
    await pc.setLocalDescription(await pc.createOffer());
    if (canli()) sendSignal(s.peerId, { kind: "s-offer", sdp: pc.localDescription.sdp, file: s.file, sid: s.sid });
  } catch { siraKoptu(s, pc); }
}

// Sıradaki parçaları iste. Diske yazma ağdan yavaşsa önce o beklenir.
async function siraIste(s) {
  if (s.istiyor) return;
  s.istiyor = true;
  try {
    while (sira === s && s.ch && s.ch.readyState === "open" && !siraBekle() &&
        s.asked < s.file.size && s.asked - s.got < SIRA_ON * SIRA_SEG) {
      await s.sink.flush();
      if (sira !== s || !s.ch || s.ch.readyState !== "open") return;
      const b = Math.min(s.file.size, (Math.floor(s.asked / SIRA_SEG) + 1) * SIRA_SEG);
      s.ch.send(JSON.stringify({ get: [s.asked, b] }));
      s.asked = b;
    }
  } catch (err) { siraYazilamadi(s, err); } finally { s.istiyor = false; }
}

async function siraBitir(s) {
  if (s.bitiyor) return;
  s.bitiyor = true;
  siraPcKapat(s);
  try {
    const f = await (s.bitis = s.sink.finish(s.file));
    if (s.sink.failed || f.size !== s.file.size) throw s.sink.failed || new Error(`eksik ${f.size}/${s.file.size}`);
    if (sira !== s) return; // bu arada vazgeçildi; dosya İndirilenler'de duruyor
    sira = null;
    siraCiz();
    diag(`sıradaki bölüm indi ${f.size}`);
    siraHazir(f);
  } catch (err) { siraYazilamadi(s, err); }
}

// Dosya cihazda: bundan sonrası devam.js'in bildiği yol.
function siraHazir(f) {
  rememberFile(f);
  const c = cwCard;
  if (c && myFile && cwIsEp(f.name, c.next, cwEpOf(myFile.name))) {
    // "Hazırlansın mı?" sorusu boşa düştü (#139 elde dosya varken zaten sormaz).
    if (c.mode === "offer") cwCloseCard();
    // Bölüm biz inerken bitti, kart "elde yok" diyordu: artık var, geri sayım başlasın.
    else if (c.mode === "manual") cwShowCard(c.next, "count");
  }
  checkFiles();
}

// Bırak: bağlantı ve depo kapanır, inen kısım silinmez. Depo kapanınca çözülür.
function siraBirak() {
  const s = sira;
  if (!s) return Promise.resolve();
  sira = null;
  siraPcKapat(s);
  siraCiz();
  return siraKapanan = (s.acilis || Promise.resolve()).catch(() => {})
    .then(() => s.bitiyor ? s.bitis : s.sink && s.sink.pause()).catch(() => {})
    .then(() => s.sink && !s.bitiyor && s.sink.abort()).catch(() => {});
}
function siraVazgec() {
  if (!sira) return Promise.resolve();
  siraVazYaz(sira.file);
  return siraBirak();
}
// transfer.js opfsSink: aynı dosyayı asıl indirme (ya da başka bir yol) yazacak.
// Depo dosyası tek elden açılabilir; önce buradaki kapanır, o kaldığı yerden sürer.
function siraDevret(info) {
  if (sira && sira.file !== info && siraAyni(sira.file, info)) void siraBirak();
  return siraKapanan;
}

// ---------- İndirilenler penceresi (indirilenler.js) ----------
const siraDepoAdi = (f) => `${f.size}-${f.name.replace(/[\\/:*?"<>|]/g, "_")}`;
const siraTutuyor = (ad) => !!sira && siraDepoAdi(sira.file) === ad;
// Dosya silindi: hem yeniden inmesin hem de artık olmayan kopya açılmaya çalışılmasın.
function siraSilindi(ad) {
  for (const f of recentFiles.filter((x) => x._opfsName === ad && x !== myFileObj)) {
    recentFiles.splice(recentFiles.indexOf(f), 1);
    siraVazYaz(f);
  }
}

// app.js yokSure: hat dolu, sunucunun yanıtı gecikebilir.
const siraAkiyor = () => (!!sira && !!sira.pc && sira.asked > sira.got) ||
  [...siraVeren.values()].some((v) => Date.now() - v.son < 5000);

function siraCiz() { $("siraMini").hidden = !(sira && sira.gorun); }
$("siraVazgec").addEventListener("click", () => { void siraVazgec(); });

function siraTik() {
  siraIlan();
  for (const [id, v] of siraVeren) {
    if (!siraVerilir(v.file) || (connected && !members.some((m) => m.id === id))) siraVerKapat(id);
  }
  // Oda bağlantısı kısa süre koptu: cihazdan cihaza aktarım sürebilir.
  if (!connected && roomId) return;
  const h = siraHedef(), s = sira;
  if (!s) { if (h && !siraBaslar) void siraBasla(h); return; }
  if (!h || h.m.id !== s.peerId || !siraAyni(h.file, s.file)) { void siraBirak(); return; }
  if (!s.sink || siraBaslar || s.bitiyor) return;
  if (s.got >= s.file.size) { void siraBitir(s); return; }
  if (!s.pc) {
    if (!siraBekle() && !h.m.away && Date.now() >= s.sonra) void siraKur(s);
    return;
  }
  // Bağlanamadı ya da istenen veri gelmiyor.
  if (Date.now() - s.sonVeri > 25000 && (s.ch.readyState !== "open" || s.asked > s.got)) { siraKoptu(s, s.pc); return; }
  if (s.ch.readyState === "open") {
    if (s.asked <= s.got) s.sonVeri = Date.now();
    void siraIste(s);
  }
}
setInterval(siraTik, 1000);
if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener("change", siraTik);
