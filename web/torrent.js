// Torrent kaynağı: odaya bir magnet ya da .torrent linki eklenir, iki taraf da
// dosyayı aynı kaynaktan kendi cihazına indirir, sonra birlikte izlenir.
//
// - Android ve Windows uygulamasında indirme uygulamanın içinde yapılır (Rust
//   tarafı, mobile/src-tauri/torrent). Bitince dosya tarayıcı deposuna (OPFS)
//   alınır ve diğer indirilen dosyalar gibi açılır.
// - Tarayıcılar torrent ağına bağlanamaz; orada link kullanıcının kendi torrent
//   programında açılır ve inen dosya "İzlenecek dosyayı seç" ile seçilir.
//
// Uygulama yalnızca odaya eklenen linki indirir. Film kartındaki torrent
// seçenekleri (filmtorrents.js) de seçilen magneti odaya ekler; ayrı bir
// torrent arama ekranı yoktur.
//
// app.js / transfer.js'teki genel değişken ve fonksiyonları kullanır:
//   $, send, toast, showNotice, members, myId, myName, myFile, fileLoaded,
//   nativeApp, desktopApp, WIN_APP_URL, onWindows, loadFile, opfsSink, opfsCopy, fmtSize, fmtDuration, diag
"use strict";

let roomTorrent = null;      // { url, by, file: {name,size} | null }
let tJob = null;             // uygulamadaki indirme: { url, phase, st, copying, copied, error }
let tNative = null;          // null: bilinmiyor, true/false: uygulamada torrent indirici var mı
let tPoll = 0;
const tPeers = new Map();    // üye kimliği -> { name, pct, phase }

// ---------- Link tanıma ----------
function parseTorrentLink(raw) {
  const v = String(raw || "").trim();
  if (/^magnet:\?/i.test(v)) {
    if (!/[?&]xt=urn:bt(ih:([a-f0-9]{40}|[a-z2-7]{32})|mh:[a-f0-9]{68})(&|$)/i.test(v)) return null;
    let name = "";
    try { name = new URLSearchParams(v.slice(v.indexOf("?") + 1)).get("dn") || ""; } catch {}
    return { kind: "magnet", url: v, name };
  }
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!/\.torrent$/i.test(u.pathname)) return null;
  let name = "";
  try { name = decodeURIComponent(u.pathname.split("/").pop() || "").replace(/\.torrent$/i, ""); } catch {}
  return { kind: "file", url: u.href, name };
}

// Link kutularına yapıştırılan şey torrent linkiyse odaya ekler. Değilse false döner.
function tryTorrentLink(raw) {
  const t = parseTorrentLink(raw);
  if (!t) return /^magnet:/i.test(String(raw || "").trim()) ? "bad" : false;
  send({ type: "torrent", url: t.url });
  return true;
}

function torrentTitle() {
  if (!roomTorrent) return "";
  if (roomTorrent.file) return roomTorrent.file.name;
  if (tJob && tJob.st && tJob.st.title) return tJob.st.title;
  const t = parseTorrentLink(roomTorrent.url);
  return (t && t.name) || "";
}

// ---------- Uygulamadaki indirici ----------
function tInvoke(cmd, args) {
  const T = window.__TAURI_INTERNALS__;
  if (!(nativeApp || desktopApp) || !T || typeof T.invoke !== "function") return Promise.reject(new Error("yok"));
  return T.invoke(cmd, args || {});
}

// Uygulamada torrent indirici var mı? (Eski APK'da yok.) Köprü sayfadan biraz
// sonra hazır olabildiği için birkaç kez denenir.
async function probeNative() {
  if (!nativeApp && !desktopApp) { tNative = false; return; }
  for (let i = 0; i < 6; i++) {
    try {
      const st = await tInvoke("torrent_status");
      tNative = true;
      // Sayfa yenilendiyse ama uygulama indirmeyi sürdürüyorsa kaldığı yerden göster.
      if (st && st.phase !== "idle" && !tJob) {
        const url = safeGet("sw-torrent-job");
        if (url) { tJob = { url, phase: st.phase, st }; startPoll(); }
        else tInvoke("torrent_cancel", { delete: false }).catch(() => {});
      }
      renderTorrent();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  tNative = false;
  renderTorrent();
}

const T_ERRORS = {
  meta_timeout: "Torrent bilgisi alınamadı. Kaynakta kimse (seed) olmayabilir; biraz sonra tekrar dene.",
  no_video: "Bu torrentte video dosyası yok.",
  bad_link: "Torrent linki açılamadı. Linki kontrol et.",
  failed: "İndirme durdu.",
};

// Karşı taraf hangi dosyayı izliyor? Aynısı inisin.
function wantedFile() {
  if (roomTorrent && roomTorrent.file) return roomTorrent.file;
  const m = members.find((x) => x.id !== myId && x.file && x.file.size > 0);
  return m ? { name: m.file.name, size: m.file.size } : null;
}

function b64(buf) {
  let bin = "";
  const u = new Uint8Array(buf);
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(bin);
}
function unb64(s) {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

async function startTorrent() {
  if (!roomTorrent || !tNative) return;
  if (tJob && !["error", "idle"].includes(tJob.phase)) return;
  const url = roomTorrent.url;
  const job = tJob = { url, phase: "meta", st: null };
  renderTorrent();
  try {
    const want = wantedFile();
    // Bu dosya daha önce indiyse yeniden indirme.
    if (want && typeof opfsCopy === "function") {
      const f = await opfsCopy(want).catch(() => null);
      if (f && tJob === job) { tJob = null; f._src = "indirme"; toast("Film bu cihazda zaten var, açılıyor"); loadFile(f); renderTorrent(); return; }
    }
    const args = { wantName: want ? want.name : null, wantSize: want ? want.size : null, link: null, data: null };
    const t = parseTorrentLink(url);
    if (t && t.kind === "file") {
      // .torrent dosyasını sunucu üzerinden al, içeriğini uygulamaya ver.
      const res = await fetch("/api/torrentfile?url=" + encodeURIComponent(url));
      if (!res.ok) throw new Error("bad_link");
      args.data = b64(await res.arrayBuffer());
    } else args.link = url;
    if (tJob !== job) return;
    await tInvoke("torrent_start", args);
    safeSet("sw-torrent-job", url);
    startPoll();
  } catch (err) {
    if (tJob !== job) return;
    job.phase = "error";
    job.error = T_ERRORS[err && err.message] || T_ERRORS.failed;
    diag(`torrent başlatılamadı: ${err && err.message}`);
    renderTorrent();
  }
}

function startPoll() {
  clearInterval(tPoll);
  tPoll = setInterval(pollTorrent, 1000);
  pollTorrent();
}

let tLastSent = "";
function sendProgress(pct, phase) {
  const key = `${Math.floor(pct)}|${phase}`;
  if (key === tLastSent) return;
  tLastSent = key;
  send({ type: "tprog", pct: Math.floor(pct), phase });
}

async function pollTorrent() {
  const job = tJob;
  if (!job || job.copying) return;
  let st;
  try { st = await tInvoke("torrent_status"); } catch { return; }
  if (tJob !== job || job.copying) return;
  job.st = st;
  job.phase = st.phase;
  if (st.phase === "idle") { stopJob(); return; }
  if (st.phase === "error") {
    clearInterval(tPoll);
    job.error = T_ERRORS[st.error] || T_ERRORS.failed;
    diag(`torrent hata ${st.error}: ${String(st.detail || "").slice(0, 300)}`);
    sendProgress(0, "error");
  } else if (st.phase === "choose") {
    // Biz beklerken karşı taraf dosyayı seçtiyse sormadan onu indir.
    const want = wantedFile();
    const f = want && (st.files.find((x) => x.size === want.size && x.name === want.name) || st.files.find((x) => x.size === want.size));
    if (f) { chooseFile(f); return; }
  } else if (st.phase === "downloading") {
    if (st.file && roomTorrent && !roomTorrent.file) send({ type: "torrentFile", name: st.file.name, size: st.file.size });
    sendProgress(st.total_bytes ? (st.done_bytes / st.total_bytes) * 100 : 0, "downloading");
  } else if (st.phase === "done") {
    clearInterval(tPoll);
    copyToStore(job);
  }
  bgTorrent();
  renderTorrent();
}

function chooseFile(f) {
  if (!tJob) return;
  tJob.phase = "downloading";
  send({ type: "torrentFile", name: f.name, size: f.size });
  tInvoke("torrent_choose", { index: f.index }).catch(() => {});
  renderTorrent();
}

// İnen dosyayı uygulamanın alanından tarayıcı deposuna al; sonra diğer
// indirilen dosyalar gibi açılır ve uygulamadaki kopya silinir.
async function copyToStore(job) {
  const info = job.st.file;
  job.copying = true;
  job.copied = 0;
  renderTorrent();
  let sink = null;
  try {
    sink = typeof opfsSink === "function" ? await opfsSink({ name: info.name, size: info.size }) : null;
    if (!sink) throw new Error("Bu cihazda dosya saklanamıyor.");
    // Kopyalama yarıda kaldıysa kaldığı yerden sürer.
    const had = await sink.reopen();
    if (had <= info.size) job.copied = had;
    else throw new Error("Depodaki kopya bozuk.");
    const CHUNK = 2 * 1024 * 1024;
    while (job.copied < info.size) {
      if (tJob !== job) { await sink.abort().catch(() => {}); return; }
      const part = unb64(await tInvoke("torrent_read", { offset: job.copied, len: CHUNK }));
      if (!part.length) break;
      sink.write(part);
      await sink.flush();
      if (sink.failed) throw sink.failed;
      job.copied += part.length;
      renderTorrent();
    }
    const file = await sink.finish(info);
    if (file.size !== info.size) throw new Error("Dosya eksik kaydedildi.");
    if (tJob !== job) return;
    tJob = null;
    try { localStorage.removeItem("sw-torrent-job"); } catch {}
    tInvoke("torrent_cancel", { delete: true }).catch(() => {});
    sendProgress(100, "done");
    bgTorrent();
    renderTorrent();
    toast("İndirme bitti");
    loadFile(file);
    if (typeof offerSave === "function") offerSave(file);
  } catch (err) {
    if (sink) sink.abort().catch(() => {});
    if (tJob !== job) return;
    job.copying = false;
    job.phase = "error";
    job.error = err && err.name === "QuotaExceededError"
      ? "Cihazda yer kalmadı. Biraz yer açıp tekrar dene; inen kısım yeniden indirilmez."
      : "İnen dosya kaydedilemedi. Tekrar dene; inen kısım yeniden indirilmez.";
    diag(`torrent kopyalama hatası ${err && err.name}: ${err && err.message}`);
    bgTorrent();
    renderTorrent();
  }
}

function stopJob(deleteFiles) {
  clearInterval(tPoll);
  if (tJob) {
    tJob = null;
    try { localStorage.removeItem("sw-torrent-job"); } catch {}
    tInvoke("torrent_cancel", { delete: !!deleteFiles }).catch(() => {});
    sendProgress(0, "idle");
  }
  bgTorrent();
  renderTorrent();
}

// Arka planda / ekran kilitliyken sürsün (uygulamada bildirimli servis varsa).
let tBgOn = false;
function bgTorrent() {
  const bg = window.SyncWatchBg;
  if (!bg) return;
  try {
    const st = tJob && tJob.st;
    const active = tJob && ["meta", "downloading", "done"].includes(tJob.phase);
    if (!active) { if (tBgOn) { tBgOn = false; bg.stop(); } return; }
    const pct = st && st.total_bytes ? Math.floor((st.done_bytes / st.total_bytes) * 100) : 0;
    const title = `İndiriliyor: ${torrentTitle() || "torrent"}`;
    const text = tJob.copying ? "Kaydediliyor…" : tJob.phase === "meta" ? "Torrent bilgisi alınıyor…" : `%${pct}`;
    if (!tBgOn) tBgOn = !!bg.start(title, text, pct);
    else bg.update(title, text, pct);
  } catch {}
}

// ---------- Arayüz ----------
function othersLine() {
  const parts = [];
  for (const [id, p] of tPeers) {
    if (!members.some((m) => m.id === id)) { tPeers.delete(id); continue; }
    if (p.phase === "downloading") parts.push(`${p.name}: %${p.pct}`);
    else if (p.phase === "done") parts.push(`${p.name} indirdi`);
  }
  // Dosyayı açmış olan (ör. bilgisayarda kendi programıyla indiren) hazır sayılır.
  const f = roomTorrent && roomTorrent.file;
  if (f) for (const m of members) {
    if (m.id !== myId && m.file && m.file.size === f.size && !tPeers.has(m.id)) parts.push(`${m.name} hazır`);
  }
  return parts.join(" · ");
}

function renderTorrent() {
  const box = $("torrentBox");
  if (!box) return;
  const rt = roomTorrent;
  const job = tJob;
  const mini = $("tMini");
  // Video açıkken süren indirme videonun altında görünür.
  const showMini = !!job && $("placeholder").hidden;
  mini.hidden = !showMini;
  if (!rt && !job) { box.hidden = true; $("placeholder").classList.remove("tBusy"); return; }
  box.hidden = false;
  const title = torrentTitle();
  const st = job && job.st;
  const busy = !!job && job.phase !== "error";
  $("placeholder").classList.toggle("tBusy", busy);

  $("tText").textContent = rt
    ? `${rt.by} bir torrent kaynağı ekledi${title ? `: “${title}”` : "."}`
    : `“${title}”`;
  const files = $("tFiles");
  files.textContent = "";
  files.hidden = !(job && job.phase === "choose" && st);
  if (!files.hidden) {
    const h = document.createElement("small");
    h.textContent = "Bu torrentte birden fazla video var. Hangisini izleyeceksiniz?";
    files.appendChild(h);
    for (const f of [...st.files].sort((a, b) => a.path.localeCompare(b.path, "tr", { numeric: true }))) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "vmRow";
      const s = document.createElement("span");
      const n = document.createElement("strong");
      n.textContent = f.name;
      const z = document.createElement("small");
      z.textContent = fmtSize(f.size);
      s.append(n, z);
      b.appendChild(s);
      b.addEventListener("click", () => chooseFile(f));
      files.appendChild(b);
    }
  }

  let pct = 0;
  let line = "";
  if (job) {
    if (job.copying) {
      pct = st.file.size ? (job.copied / st.file.size) * 100 : 100;
      line = `Kaydediliyor… %${Math.floor(pct)}`;
    } else if (job.phase === "meta") line = "Torrent bilgisi alınıyor… Bu bir dakika kadar sürebilir.";
    else if (job.phase === "choose") line = "";
    else if (job.phase === "downloading" && st && st.total_bytes) {
      pct = (st.done_bytes / st.total_bytes) * 100;
      line = `%${Math.floor(pct)} · ${fmtSize(st.done_bytes)} / ${fmtSize(st.total_bytes)}`;
      if (st.speed > 0) line += ` · ${fmtSize(st.speed)}/sn · ${fmtDuration((st.total_bytes - st.done_bytes) / st.speed)} kaldı`;
      line += st.peers ? ` · ${st.peers} kaynak` : " · kaynak aranıyor…";
    } else if (job.phase === "downloading") line = "Başlıyor…";
    else if (job.phase === "error") line = job.error;
  }
  const others = othersLine();
  $("tProg").hidden = !(job && (job.phase === "downloading" || job.copying));
  $("tBar").style.width = pct.toFixed(1) + "%";
  $("tLine").textContent = [line, others].filter(Boolean).join(job && job.phase === "error" ? " " : " — ");
  $("tLine").hidden = !$("tLine").textContent;

  const go = $("tGo"), open = $("tOpen");
  go.hidden = !(tNative && rt && (!job || job.phase === "error"));
  go.textContent = job && job.phase === "error" ? "Tekrar dene" : "İndir ve izle";
  // Tarayıcıda (ya da eski uygulamada) link kendi torrent programında açılır.
  // Eski uygulamada link açılamaz (WebView magnet linkini tanımaz); orada yalnızca kopyalanır.
  open.hidden = !(rt && tNative === false && !nativeApp);
  if (rt) open.href = rt.url;
  // Windows tarayıcısında: uygulamayı kurarsa link doğrudan uygulamada iner.
  $("tApp").hidden = !(rt && tNative === false && !nativeApp && !desktopApp && onWindows);
  $("tCopy").hidden = !rt || busy;
  $("tStop").hidden = !job || job.copying;
  $("tStop").textContent = job && job.phase === "error" ? "Vazgeç" : "Durdur";
  $("tRemove").hidden = !rt || !!job;

  let note = "";
  if (rt && tNative === false) {
    note = nativeApp
      ? "Bu sürümde uygulama içi torrent indirme yok. Uygulamayı güncelle ya da linki bir torrent uygulamasında aç."
      : "Link bilgisayarındaki torrent programında (ör. qBittorrent) açılır. İnince dosyayı yukarıdan seç."
        + (rt.file ? ` İzlenecek dosya: “${rt.file.name}”.` : "");
    if (!nativeApp && /Android/i.test(navigator.userAgent)) note = "Android uygulamasında torrent doğrudan uygulamanın içinde iner. Tarayıcıda ise link bir torrent uygulamasında açılır.";
    else if (!nativeApp && onWindows) note = "Windows uygulamasında torrent doğrudan uygulamanın içinde iner. Tarayıcıda ise link torrent programında (ör. qBittorrent) açılır; inince dosyayı yukarıdan seç."
      + (rt.file ? ` İzlenecek dosya: “${rt.file.name}”.` : "");
  } else if (rt && tNative && !job) note = desktopApp
    ? "Herkes kendi cihazına indirir; indirme bitince film kendiliğinden açılır."
    : "Herkes kendi cihazına indirir. İndirirken mobil veri kullanıyorsan kotana dikkat et.";
  else if (job && job.phase === "downloading") note = "Uygulamayı kapatma; indirme bitince video kendiliğinden açılır.";
  $("tNote").textContent = note;
  $("tNote").hidden = !note;

  if (showMini) {
    $("tMiniFill").style.width = pct.toFixed(1) + "%";
    $("tMiniText").textContent = `“${title || "torrent"}” ${line || "hazırlanıyor…"}`;
  }
}

function onTorrentMessage(m) {
  if (m.type === "tprog") {
    tPeers.set(m.id, { name: m.name, pct: m.pct, phase: m.phase });
    renderTorrent();
    return;
  }
  if (!m.url) {
    roomTorrent = null;
    tPeers.clear();
    if (m.by && m.by !== myName) toast(`${m.by} torrent kaynağını kaldırdı`);
    renderTorrent();
    return;
  }
  const isNew = !roomTorrent || roomTorrent.url !== m.url;
  roomTorrent = { url: m.url, by: m.by, file: m.file || null };
  if (isNew) {
    tPeers.clear();
    // Başka bir torrent iniyorsa bırak.
    if (tJob && tJob.url !== m.url) stopJob(true);
    if (!m.quiet && m.by !== myName && fileLoaded) {
      showNotice(`${m.by} odaya bir torrent kaynağı ekledi.`, tNative
        ? { label: "İndir", onClick: startTorrent }
        : { label: "Linki kopyala", onClick: copyTorrentLink });
    }
  }
  renderTorrent();
}

async function copyTorrentLink() {
  if (!roomTorrent) return;
  try { await navigator.clipboard.writeText(roomTorrent.url); toast("Torrent linki kopyalandı"); }
  catch { window.prompt("Torrent linki:", roomTorrent.url); }
}

$("tGo").addEventListener("click", startTorrent);
$("tCopy").addEventListener("click", copyTorrentLink);
$("tStop").addEventListener("click", () => stopJob(tJob && tJob.phase === "error"));
$("tMiniStop").addEventListener("click", () => stopJob(false));
$("tRemove").addEventListener("click", () => send({ type: "torrent", url: "" }));
$("tOpen").addEventListener("click", () => {
  toast(/^magnet:/i.test(roomTorrent ? roomTorrent.url : "") ? "Torrent programın açılıyor…" : "Torrent dosyası iniyor; torrent programınla aç");
});
// Sayfaya dönünce ilerlemeyi hemen tazele.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && tJob) pollTorrent(); });

probeNative();
