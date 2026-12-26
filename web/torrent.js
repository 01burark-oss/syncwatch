// Torrent kaynağı: odaya bir magnet ya da .torrent linki eklenir, iki taraf da
// dosyayı aynı kaynaktan kendi cihazına indirir, sonra birlikte izlenir.
//
// - Android ve Windows uygulamasında indirme uygulamanın içinde yapılır (Rust
//   tarafı, mobile/src-tauri/torrent). Uygulama destekliyorsa film inerken
//   izlenir: <video> inmekte olan dosyayı uygulamanın özel adresinden
//   (swstream) okur, indirici oynatılan yere öncelik verir. Desteklemiyorsa
//   (eski sürüm) indirme bitince dosya tarayıcı deposuna (OPFS) alınıp açılır.
// - Tarayıcılar torrent ağına bağlanamaz; orada link kullanıcının kendi torrent
//   programında açılır ve inen dosya "İzlenecek dosyayı seç" ile seçilir.
//
// Uygulama yalnızca odaya eklenen linki indirir. Film kartındaki torrent
// seçenekleri (filmtorrents.js) de seçilen magneti odaya ekler; ayrı bir
// torrent arama ekranı yoktur.
//
// app.js / transfer.js'teki genel değişken ve fonksiyonları kullanır:
//   $, send, toast, showNotice, members, myId, myName, myFile, fileLoaded,
//   nativeApp, desktopApp, WIN_APP_URL, onWindows, loadFile, opfsSink, opfsCopy, fmtSize, diag,
//   hizOlcer, fmtKalan, setBar, setStatLine, setPlainLine, miniText
"use strict";

let roomTorrent = null;      // { url, by, file: {name,size} | null }
let tJob = null;             // uygulamadaki indirme: { url, phase, st, copying, copied, error, streaming, noStream }
let tStreamOk = false;       // uygulama inerken izlemeyi destekliyor mu
let tNative = null;          // null: bilinmiyor, true/false: uygulamada torrent indirici var mı
let tPoll = 0;
const tPeers = new Map();    // üye kimliği -> { name, pct, phase }

// Önbellekle izleme: az yerli cihazda (TV) film diske tam inmez; uygulama
// oynatılan yerin çevresini en çok bu kadarlık bir önbellekte tutar. Telefonda
// ve Windows'ta uygulama bunu yalnızca cihazda filme yetecek yer yoksa açar.
const T_CACHE_TV = 500 * 1000 * 1000;
function tIsTv() {
  if (/ SyncWatchTV/.test(navigator.userAgent)) return true;
  try { return localStorage.getItem("sw-tv") === "1"; } catch { return false; }
}
// Bu indirme önbellekle mi izleniyor? (Uygulama karar verir, durumda bildirir.)
function tCached(job) { return !!(job && job.st && job.st.cache_limit > 0); }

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

// İptal bitmeden yeni indirme başlatılmaz: geç kalan iptal yeni işi de durdururdu.
let tCancelP = Promise.resolve();
function tCancel(deleteFiles) {
  tCancelP = tCancelP.then(() => tInvoke("torrent_cancel", { delete: !!deleteFiles })).catch(() => {});
  return tCancelP;
}

// Uygulamada torrent indirici var mı? (Eski APK'da yok.) Köprü sayfadan biraz
// sonra hazır olabildiği için birkaç kez denenir.
async function probeNative() {
  if (!nativeApp && !desktopApp) { tNative = false; return; }
  for (let i = 0; i < 6; i++) {
    try {
      const st = await tInvoke("torrent_status");
      tNative = true;
      probeStream();
      // Sayfa yenilendiyse ama uygulamada bir indirme duruyorsa: yalnızca oda
      // hâlâ aynı torrenti gösteriyorsa kaldığı yerden sürer (bkz. adoptLeft).
      // Kendiliğinden sahiplenilmez; yoksa odadan çıkıp başka film açınca eski
      // film açılırdı.
      if (st && st.phase !== "idle" && !tJob) {
        const url = safeGet("sw-torrent-job");
        if (url) {
          tLeft = { url, st };
          adoptLeft();
          setTimeout(dropLeft, 20000);
        } else tCancel(false);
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

// Önceki sayfadan kalan indirme: { url, st }.
let tLeft = null;
function adoptLeft() {
  const l = tLeft;
  if (!l || tJob || !roomTorrent || roomTorrent.url !== l.url) return;
  tLeft = null;
  tJob = { url: l.url, phase: l.st.phase, st: l.st };
  startPoll();
}
// Oda o torrenti göstermiyorsa (odadan çıkıldı, başka film seçildi) bırakılır.
// Dosya silinmez; sonraki indirme başlarken uygulama eskisini temizler.
function dropLeft() {
  if (!tLeft) return;
  tLeft = null;
  try { localStorage.removeItem("sw-torrent-job"); } catch {}
  if (!tJob) tCancel(false);
}

// ---------- İnerken izleme ----------
// Android ve Windows'ta uygulamanın özel protokolü bu adresten sunulur.
const STREAM_BASE = window.SW_STREAM_BASE || "http://swstream.localhost/";
let tLastName = "";          // bu sayfada en son açılan akışın dosya adı
let tStream = null;          // açık akış: { job, url, name, size, retries, retryTimer }

async function probeStream() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(STREAM_BASE + "ping", { cache: "no-store", signal: ctrl.signal });
    clearTimeout(timer);
    tStreamOk = r.ok && (await r.text()).trim() === "ok";
  } catch { tStreamOk = false; }
  if (!tStreamOk && typeof diag === "function" && tNative) diag("torrent: inerken izleme yok (uygulama eski ya da adres engelli)");
}

// Akış videosunu kapatıp boş video ekranına dön.
function closeStreamView() {
  const s = tStream;
  if (!s) return;
  tStream = null;
  clearTimeout(s.retryTimer);
  clearTimeout(s.openTimer);
  video.removeEventListener("error", s.onError);
  if (s.offMeta) s.offMeta();
  if (s.buf && typeof bufClear === "function") bufClear(s.buf);
  if (typeof linkMode === "undefined" || linkMode !== "stream") return; // başka bir şey açılmış
  leaveLinkMode();
  try { video.pause(); } catch {}
  video.removeAttribute("src");
  video.load();
  fileLoaded = false;
  myFile = null;
  send({ type: "file", file: null });
  $("videoWrap").classList.add("empty");
  $("placeholder").hidden = false;
  $("fileBar").hidden = true;
  $("readyOverlay").hidden = true;
  if (typeof renderOffer === "function") { renderOffer(); renderUploadUi(); }
  checkFiles();
}

let tCorsYok = false;   // akış CORS ile açılamadı: bu oturumda CORS'suz açılır
let tCorsTamam = false; // bir kez açıldı, sonraki hatalar CORS'tan değildir
// yedek.js sorar: bu hata önce CORS'suz yeniden denenecek mi (yedek oynatıcı beklesin)?
const tCorsDene = () => !!tStream && !tStream.opened && !tCorsYok && !tCorsTamam;
// İnmekte olan dosyayı oynatıcıda aç. Açılamazsa eski yola (bitince aç) dönülür.
function openStream(job) {
  const info = job.st.file;
  const prevName = myFile ? myFile.name : tLastName;
  if (tStream) closeStreamView();
  // Önceki kaynağı bırak (yerel dosya ya da link).
  if (myFileObj && typeof savePos === "function") savePos(myFileObj, video.currentTime);
  leaveLinkMode();
  myFileObj = null;
  fileLoaded = false;
  unlocked = false;
  try { video.pause(); } catch {}
  if (video.src && video.src.startsWith("blob:")) URL.revokeObjectURL(video.src);

  const s = tStream = { job, name: info.name, size: info.size, retries: 0, retryTimer: 0, openTimer: 0, opened: false };
  const src = () => `${STREAM_BASE}v?n=${Date.now()}`;
  job.streaming = true;
  linkInfo = { kind: "stream", url: "", name: info.name };
  linkMode = "stream";
  pWrap.classList.add("linkMode");
  $("videoWrap").classList.remove("empty");
  $("placeholder").hidden = true;
  $("fileBar").hidden = false;
  $("fileName").textContent = shownName(info.name);
  $("fileName").title = info.name;
  if (typeof catalogMatch === "function") catalogMatch(info.name);

  const giveUp = (why) => {
    if (tStream !== s) return;
    diag(`torrent akış açılamadı: ${why}`);
    // Önbellekle izlerken dosya hiç tamamlanmaz: "bitince aç" yolu yok.
    if (tCached(job)) {
      closeStreamView();
      job.phase = "error";
      job.error = "Bu video cihazda yer az olduğu için yalnızca inerken izlenebilir, ama burada açılamadı.";
      clearInterval(tPoll);
      tCancel(true);
      sendProgress(0, "error");
      renderTorrent();
      return;
    }
    job.streaming = false;
    job.noStream = true;
    closeStreamView();
    toast("İnerken izleme bu dosyada açılamadı; indirme bitince açılacak");
    renderTorrent();
  };
  const onMeta = () => {
    if (tStream !== s || !streamStillOurs()) return;
    clearTimeout(s.openTimer);
    if (s.opened) {
      // Hata sonrası yeniden açıldı: kaldığı yere dön (odaya "sardı" gitmesin).
      if (s.resumeAt > 0) { ourSeek = true; video.currentTime = s.resumeAt; }
      return;
    }
    s.opened = true;
    if (!tCorsYok) tCorsTamam = true;
    if (!video.videoWidth && !video.videoHeight) { giveUp("görüntü yok"); return; }
    fileLoaded = true;
    if (video.paused) expectPaused = true; // bkz. loadFile
    // Boyut 0 gider: bu cihaz dosyayı başkasına gönderemez (henüz tam değil).
    // Aynı dosya olduğu süreden anlaşılır.
    myFile = { name: info.name, size: 0, duration: video.duration || 0 };
    tLastName = info.name;
    // Başka bir filmden geçildiyse oda hâlâ eski filmin konumunda: bu filmi
    // odada izleyen yoksa başa al (loadFile da aynısını yapar).
    if (prevName && prevName !== info.name && !members.some((m) => m.id !== myId && m.file && sameFile(m.file, myFile))
      && typeof state !== "undefined" && state && (state.playing || state.position > 5)) {
      send({ type: "pause", position: 0, gecis: info.name });
    }
    $("cTitle").textContent = shownName(info.name);
    if (typeof renderOffer === "function") { renderOffer(); renderUploadUi(); }
    send({ type: "file", file: myFile });
    $("readyOverlay").hidden = false;
    checkFiles();
    // Takılmadan izleme eşiği: inen toplam bayt ve dosya boyutu.
    s.buf = { size: info.size, sequential: false, have: () => (job.st && job.st.done_bytes) || 0, done: () => !!job.finished || job.phase === "done",
      // done_bytes yalnızca biten parçaları sayar, sıçrar; hız ağdan gelenden ölçülür.
      progress: () => job.flow || 0,
      gate: (dur, pos, speed) => tGate(job, info.size, dur, pos, speed) };
    // Önbellekte ileriye en çok önbellek kadar birikir: eşik ona göre.
    if (tCached(job)) {
      s.buf.gate = (dur, pos, speed) => tCacheGate(job, info.size, dur, pos, speed);
      // Önbellekte oynatılan yerden ileriye kaç saniyelik kısım var (altyazı eşitleme okur).
      s.buf.aheadTime = (dur) => ((job.st && job.st.ahead_bytes) || 0) / info.size * dur;
    }
    if (typeof bufSet === "function") bufSet(s.buf);
    diag(`torrent akış açıldı ${video.videoWidth}x${video.videoHeight} ${Math.round(video.duration)}sn`);
    renderTorrent();
  };
  // Kareler okunabilsin (jenerik.js): akış CORS ile açılır. Uygulama izin vermezse
  // eskisi gibi açılır. Ayar yalnız bu yükleme içindir, sonraki linklere bulaşmaz.
  const ac = () => {
    if (!tCorsYok) {
      video.crossOrigin = "anonymous";
      video.addEventListener("loadstart", () => video.removeAttribute("crossorigin"), { once: true });
    }
    video.src = src();
  };
  s.onError = () => {
    if (tStream !== s || !streamStillOurs()) return;
    const e = video.error;
    if (tCorsDene()) { tCorsYok = true; diag(`torrent akış: CORS olmadan (${e && e.code})`); ac(); return; }
    // Açılmadan hata: bu dosya inerken oynatılamıyor (ya da adres engelli).
    if (!s.opened) {
      if (++s.retries <= 2) { s.retryTimer = setTimeout(() => { if (tStream === s) ac(); }, 1500); return; }
      giveUp(`hata ${e && e.code} ${e && e.message}`);
      return;
    }
    // Oynarken hata: o kısım zamanında inmedi. Kaldığı yerden yeniden dene.
    // Bekleme art arda gelen hatalarda uzar; bir dakika sorunsuz geçtiyse baştan başlar.
    if (Date.now() - (s.lastErr || 0) > 60000) s.retries = 0;
    s.lastErr = Date.now();
    s.retries++;
    s.resumeAt = video.currentTime || s.resumeAt || 0;
    diag(`torrent akış koptu (${e && e.code}) ${Math.round(s.resumeAt)}sn deneme=${s.retries}`);
    clearTimeout(s.retryTimer);
    s.retryTimer = setTimeout(() => {
      if (tStream !== s) return;
      ac();
      // Oda oynuyorsa senkron döngüsü yeniden başlatır.
    }, Math.min(8000, 1000 * s.retries));
  };
  video.addEventListener("loadedmetadata", onMeta);
  video.addEventListener("error", s.onError);
  s.offMeta = () => video.removeEventListener("loadedmetadata", onMeta);
  // Üst bilgi (ör. sonda duran MP4 dizini) inene kadar bekleyebilir; çok uzarsa vazgeç.
  s.openTimer = setTimeout(() => giveUp("zaman aşımı"), 120000);
  ac();
}

// Kullanıcı başka bir dosya ya da link açtıysa akış artık bizim değil.
function streamStillOurs() {
  const s = tStream;
  if (!s) return false;
  if (typeof linkMode !== "undefined" && linkMode === "stream" && linkInfo && linkInfo.kind === "stream" && !linkInfo.dl) return true;
  tStream = null;
  clearTimeout(s.retryTimer);
  clearTimeout(s.openTimer);
  video.removeEventListener("error", s.onError);
  if (s.offMeta) s.offMeta();
  if (s.buf && typeof bufClear === "function") bufClear(s.buf);
  if (s.job) {
    s.job.streaming = false;
    s.job.noStream = true;
    // Önbellekle izlenen film bırakıldı: önbelleği tutmanın anlamı yok.
    if (tCached(s.job) && tJob === s.job) setTimeout(() => { if (tJob === s.job) stopJob(true); }, 0);
    // İndirme bitmişti: yapılacak iş kalmadı. Dosya uygulamada kalır, sonraki indirmede temizlenir.
    if (s.job.finished && tJob === s.job) {
      tJob = null;
      try { localStorage.removeItem("sw-torrent-job"); } catch {}
      setTimeout(renderTorrent, 0);
    }
  }
  return false;
}

// İnerken izlenen film bitince: uygulamadaki kopya yer kaplıyor, silinebilsin.
// Karşı taraf bir an önce bitirirse oda durur ve bizde "ended" hiç gelmez;
// bu yüzden sona çok yakın durmak da bitmiş sayılır.
function streamEnded() {
  const s = tStream;
  if (!s || s.endAsked || !streamStillOurs() || !(video.duration > 0) || !isFinite(video.duration)) return;
  if (!video.ended && video.duration - video.currentTime > 1.5) return;
  s.endAsked = true;
  if (tCached(s.job)) {
    showNotice("Film bitti. Önbellekte duran kısım silinsin mi?", { label: "Sil, yer aç", onClick: () => { stopJob(true); toast("Önbellek silindi"); } });
    return;
  }
  showNotice(`Film bitti. İndirilen video bu cihazda ${fmtSize(s.size)} yer kaplıyor.`, { label: "Sil, yer aç", onClick: () => { stopJob(true); toast("Video silindi"); } });
}
video.addEventListener("ended", streamEnded);
video.addEventListener("pause", streamEnded);

// Önbellekle izlerken takılmadan izleme eşiği (buffer.js bufGate çağırır).
// İleride en çok önbellek kadar birikebilir; hız filmin akışından yavaşsa
// önbellek dolana kadar beklenir, daha fazlası zaten tutulamaz.
function tCacheGate(job, size, dur, pos, speed) {
  const st = job.st || {};
  const have = st.ahead_bytes || 0;
  const cap = st.ahead_cap || 0;
  if (speed < 0) return { ok: false, eta: null, need: cap, have, speed: 0 };
  // Ortalama hız inen kısmın ucundan ölçülürdü; o uç oynatmayla da ilerler.
  // Burada uygulamanın ölçtüğü anlık indirme hızı kullanılır.
  speed = Math.max(0, st.speed || 0);
  const rate = size / dur;
  const remainSec = Math.max(0, dur - pos);
  const remain = remainSec * rate;
  let need = Math.max(Math.min(BUF_MIN_SEC, remainSec) * rate, remain - speed * BUF_SAFETY * remainSec);
  need = Math.min(need, remain, cap * 0.9);
  if (have >= need) return { ok: true, eta: 0, need, have, speed };
  return { ok: false, eta: speed > 0 ? Math.ceil((need - have) / speed) : null, need, have, speed };
}

// Dosyanın tamamı inerken izleme eşiği. İleri sarınca atlanan kısmın inmesi
// beklenmez: yalnızca izlenen yerden sonrası filme yetişmeli.
function tGate(job, size, dur, pos, speed) {
  const st = job.st || {};
  const done = st.done_bytes || 0;
  if (speed < 0) return { ok: false, eta: null, need: size, have: done, speed: 0 };
  const rate = size / dur;
  const remainSec = Math.max(0, dur - pos);
  const remain = remainSec * rate;
  // Eski uygulama sürümü later_bytes bildirmez: inenlerin hepsi izlenen yerden
  // önce olabilir, en azı hesaplanır.
  const known = st.later_bytes != null;
  const have = Math.min(remain, known ? st.later_bytes : Math.max(0, done - pos * rate));
  // Hat filmin iki katından hızlıysa birkaç saniyelik pay yeter.
  const pay = speed * BUF_SAFETY >= rate * 2 ? 2 : BUF_MIN_SEC;
  let need = Math.max(0, remain - speed * BUF_SAFETY * remainSec);
  if (known) need = Math.max(need, Math.min(pay, remainSec) * rate);
  need = Math.min(need, remain);
  if (have >= need) return { ok: true, eta: 0, need, have, speed };
  return { ok: false, eta: speed > 0 ? Math.ceil((need - have) / speed) : null, need, have, speed };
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
  // Film kartından seçilen dosya (çok bölümlü torrentte doğru bölüm) ipucu.
  // Boyutu bilinmiyor; indirici dosyayı adıyla eşleştirir.
  if (roomTorrent && roomTorrent.hint) return { name: roomTorrent.hint, size: 0 };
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

// next verilirse (devam.js, sıradaki bölüm) aynı torrentteki başka bir dosyaya
// geçilir: { name: tahmini dosya adı, pick: dosya seçici, onNone: torrentte yoksa }.
// Seçenek listesinden "download" verilirse dosya oynatıcıyı açmadan indirilir.
async function startTorrent(opts) {
  if (!roomTorrent || !tNative) return;
  const mode = typeof opts === "string" ? opts : "watch";
  const next = opts && typeof opts === "object" ? opts : null;
  const pick = next && typeof next.pick === "function" ? next.pick : null;
  if (pick) {
    // Önceki iş bırakılır; uygulama yeni indirmeye başlarken eskisini kendisi durdurur.
    clearInterval(tPoll);
    closeStreamView();
    tLastSent = "";
  } else if (tJob && !["error", "idle"].includes(tJob.phase)) {
    // İndirme sürerken aynı kaynakta "İzle"ye basılırsa inen kısmı izlemeye aç.
    if (mode === "watch" && tJob.downloadOnly && tJob.url === roomTorrent.url) {
      tJob.downloadOnly = false;
      if (tJob.st && tJob.st.phase === "downloading" && tJob.st.file && tJob.st.done_bytes > 0 && tStreamOk && !tJob.noStream) {
        openStream(tJob);
      }
      renderTorrent();
    }
    return;
  }
  const url = roomTorrent.url;
  tLeft = null; // yeni indirme başlarken uygulama eskisini kendisi durdurur
  const before = typeof openSource === "function" ? openSource() : "";
  const job = tJob = { url, before, phase: "meta", st: null, pick, onNone: pick ? next.onNone : null, downloadOnly: mode === "download" };
  renderTorrent();
  try {
    const want = pick ? { name: String(next.name || ""), size: 0 } : wantedFile();
    // Bu dosya daha önce indiyse yeniden indirme.
    // Yalnızca bu torrentin kayıtlı dosyası için: karşı tarafın o an açık olan
    // (belki eski filme ait) dosyası yüzünden eski film açılmasın.
    if (want && want.size > 0 && roomTorrent.file && want === roomTorrent.file && typeof opfsCopy === "function") {
      const f = await opfsCopy(want).catch(() => null);
      if (f && tJob === job) {
        tJob = null;
        f._src = "indirme";
        if (job.downloadOnly) {
          if (typeof rememberFile === "function") rememberFile(f);
          toast("Dosya bu cihazda zaten var; cihaza kaydediliyor…");
          saveDownloadedFile(f);
        } else {
          toast("Film bu cihazda zaten var, açılıyor");
          loadFile(f);
        }
        renderTorrent();
        return;
      }
    }
    const args = { wantName: want ? want.name : null, wantSize: want ? want.size : null, link: null, data: null };
    // TV'de her zaman önbellekle; diğer cihazlarda uygulama yere bakıp karar verir.
    if (tIsTv() && !job.downloadOnly) args.cache = T_CACHE_TV;
    const t = parseTorrentLink(url);
    if (t && t.kind === "file") {
      // .torrent dosyasını sunucu üzerinden al, içeriğini uygulamaya ver.
      const res = await fetch("/api/torrentfile?url=" + encodeURIComponent(url));
      if (!res.ok) throw new Error("bad_link");
      args.data = b64(await res.arrayBuffer());
    } else args.link = url;
    await tCancelP;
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

// Önceki sorgu yanıtlanmadan yenisi gitmez: zayıf cihazda (TV) uygulama
// meşgulken saniyede bir gelen sorgular üst üste binip yükü artırıyordu.
let tPolling = false;
let tBaslik = null; // { url, ad }: torrentin kendi adı; iş bitince de bilinsin (devam.js)
async function pollTorrent() {
  const job = tJob;
  if (!job || job.copying || tPolling) return;
  let st;
  tPolling = true;
  try { st = await tInvoke("torrent_status"); } catch { return; } finally { tPolling = false; }
  if (tJob !== job || job.copying) return;
  job.st = st;
  job.phase = st.phase;
  if (st.title) tBaslik = { url: job.url, ad: st.title };
  if (st.phase === "idle") { stopJob(); return; }
  tMeasure(job, st);
  // Sıradaki bölüm isteniyordu ama uygulama başka dosyayı seçti (torrentte tek
  // video var): bu torrentte sıradaki bölüm yok.
  if (job.pick && !job.picked && st.file && (st.phase === "downloading" || st.phase === "done")) {
    if (!job.pick(st.file)) { pickNone(job); return; }
    job.picked = true;
  }
  if (st.phase === "error") {
    clearInterval(tPoll);
    // Linux/Android 28, Windows 112: disk dolu.
    job.error = /No space left|os error (28|112)\b/i.test(st.detail || "") ? "Cihazda yer kalmadı. Ayarlar > İndirilenler'den eski filmleri silip tekrar dene."
      : T_ERRORS[st.error] || T_ERRORS.failed;
    diag(`torrent hata ${st.error}: ${String(st.detail || "").slice(0, 300)}`);
    sendProgress(0, "error");
  } else if (st.phase === "choose") {
    // Biz beklerken karşı taraf dosyayı seçtiyse sormadan onu indir.
    if (job.pick) {
      const nx = st.files.find(job.pick);
      if (nx) { job.picked = true; chooseFile(nx); } else pickNone(job);
      return;
    }
    const want = wantedFile();
    const f = want && (
      st.files.find((x) => x.size === want.size && x.name === want.name)
      || (want.size > 0 ? st.files.find((x) => x.size === want.size) : null)
      || st.files.find((x) => x.name === want.name)
      || st.files.find((x) => x.name.toLocaleLowerCase("tr") === want.name.toLocaleLowerCase("tr"))
    );
    if (f) { chooseFile(f); return; }
  } else if (st.phase === "downloading") {
    if (st.file && roomTorrent && (!roomTorrent.file || (job.picked && roomTorrent.file.name !== st.file.name))) send({ type: "torrentFile", name: st.file.name, size: st.file.size });
    if (tCached(job)) sendProgress(st.ahead_cap ? Math.min(100, (st.ahead_bytes / st.ahead_cap) * 100) : 0, "cache");
    else sendProgress(st.total_bytes ? (st.done_bytes / st.total_bytes) * 100 : 0, "downloading");
    // İlk veriler gelince filmi inerken aç.
    if (job.streaming) streamStillOurs();
    else if (!job.downloadOnly && tStreamOk && !job.noStream && st.file && st.done_bytes > 0) openStream(job);
  } else if (st.phase === "done") {
    clearInterval(tPoll);
    if (job.streaming && streamStillOurs()) {
      // Film zaten oynuyor: dosya uygulamada kalır, oradan izlenmeye devam eder.
      if (!job.finished) { job.finished = true; sendProgress(100, "done"); toast("İndirme bitti"); }
    } else copyToStore(job);
  }
  bgTorrent();
  renderTorrent();
}

// Hız ve kalan süre: uygulamanın bildirdiği anlık hız saniyeden saniyeye çok
// oynuyor; inen toplamdan birkaç saniyelik ortalama alınır (transfer.js hizOlcer).
function tMeasure(job, st) {
  if (st.phase !== "downloading") { job.meter = job.etaMeter = null; job.eta = null; return; }
  if (tCached(job) || !st.total_bytes) {
    // Önbellekle izlemede inen toplam anlamlı değil: bildirilen hız yumuşatılır.
    job.spd = job.spd > 0 ? job.spd * 0.75 + (st.speed || 0) * 0.25 : (st.speed || 0);
    job.eta = null;
    return;
  }
  // Büyük parçalı torrentte done_bytes dakikada birkaç kez sıçrar (parça bitince);
  // ölçüm ağdan gelen bayttan yapılır. Eski uygulama onu bildirmez, anlık hız toplanır.
  const now = performance.now();
  if (st.fetched_bytes > 0) job.flow = st.fetched_bytes;
  else job.flow = (job.flow || 0) + (st.speed || 0) * Math.min(5, (now - (job.flowT || now)) / 1000);
  job.flowT = now;
  const meter = job.meter || (job.meter = hizOlcer());
  // Kalan süre uzun ortalamadan: sarınca hız birkaç saniye düşer, süre zıplamasın.
  const uzun = job.etaMeter || (job.etaMeter = hizOlcer(45000));
  meter.add(job.flow);
  uzun.add(job.flow);
  job.spd = meter.speed() || st.speed || 0;
  const left = st.total_bytes - st.done_bytes;
  job.eta = uzun.speed() > 0 ? uzun.eta(left) : st.speed > 0 ? left / st.speed : null;
}

// İstenen dosya torrentte yok: işi bırak, soranı haberdar et.
function pickNone(job) {
  clearInterval(tPoll);
  if (tJob === job) tJob = null;
  try { localStorage.removeItem("sw-torrent-job"); } catch {}
  tCancel(false);
  sendProgress(0, "idle");
  bgTorrent();
  renderTorrent();
  if (job.onNone) job.onNone();
}

function chooseFile(f) {
  if (!tJob) return;
  tJob.phase = "downloading";
  send({ type: "torrentFile", name: f.name, size: f.size });
  tInvoke("torrent_choose", { index: f.index }).catch(() => {});
  renderTorrent();
}

// "İndir" ile inen dosyayı cihazın İndirilenler klasörüne kaydet.
function saveDownloadedFile(file) {
  if (!file) return;
  if (window.SyncWatchNative && typeof saveToPhone === "function") { saveToPhone(file); return; }
  try {
    const a = document.createElement("a");
    const url = URL.createObjectURL(file);
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    if (typeof diag === "function") diag(`dosya kaydedilemedi: ${err && err.message}`);
    toast("Dosya kaydedilemedi; açmak için tekrar İzle'ye bas.");
  }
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
    tCancel(true);
    sendProgress(100, "done");
    bgTorrent();
    renderTorrent();
    if (job.downloadOnly) {
      if (typeof rememberFile === "function") rememberFile(file);
      toast("İndirme bitti; cihaza kaydediliyor…");
      saveDownloadedFile(file);
    } else {
      toast("İndirme bitti");
      openDownloaded(file, job.before, () => { loadFile(file); if (typeof offerSave === "function") offerSave(file); });
    }
  } catch (err) {
    if (sink) sink.abort().catch(() => {});
    if (tJob !== job) return;
    job.copying = false;
    job.phase = "error";
    job.error = err && err.name === "QuotaExceededError"
      ? "Cihazda yer kalmadı. Ayarlar > İndirilenler'den eski filmleri silip tekrar dene; inen kısım yeniden indirilmez."
      : "İnen dosya kaydedilemedi. Tekrar dene; inen kısım yeniden indirilmez.";
    diag(`torrent kopyalama hatası ${err && err.name}: ${err && err.message}`);
    bgTorrent();
    renderTorrent();
  }
}

function stopJob(deleteFiles) {
  clearInterval(tPoll);
  closeStreamView();
  if (tJob) {
    tJob = null;
    try { localStorage.removeItem("sw-torrent-job"); } catch {}
    tCancel(!!deleteFiles);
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
    const active = tJob && !tJob.finished && ["meta", "downloading", "done"].includes(tJob.phase);
    // Servis odadan indirme/yüklemeyle ortak (transfer.js bgSync): o sürüyorsa kapatma.
    if (!active) { if (tBgOn) { tBgOn = false; if (bgOn) bgLast = ""; else bg.stop(); } return; }
    const cached = tCached(tJob);
    const pct = cached ? (st.ahead_cap ? Math.min(100, Math.floor((st.ahead_bytes / st.ahead_cap) * 100)) : 0)
      : st && st.total_bytes ? Math.floor((st.done_bytes / st.total_bytes) * 100) : 0;
    const title = `${cached ? "İzleniyor" : "İndiriliyor"}: ${torrentTitle() || "torrent"}`;
    const text = tJob.copying ? "Kaydediliyor…" : tJob.phase === "meta" ? "Torrent bilgisi alınıyor…"
      : cached ? `Önbellekte ${fmtSize(st.ahead_bytes)} hazır` : `%${pct}`;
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
    else if (p.phase === "cache") parts.push(`${p.name} inerken izliyor`);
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
  // Kaynak eklenince boş oynatıcıda filmin görseli ve başlık logosu görünür (acilis.js).
  if (typeof acWaitArt === "function") acWaitArt(rt || job ? torrentTitle() : "", box);
  // Video açıkken süren indirme videonun altında görünür.
  const showMini = !!job && !job.finished && $("placeholder").hidden;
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
  files.hidden = !(job && job.phase === "choose" && st);
  // Liste her saniyelik yenilemede baştan kurulmaz: kurulunca kumanda/klavye
  // odağı ve kaydırma yeri kayboluyordu. Yalnızca dosyalar değişince çizilir.
  const filesKey = files.hidden ? "" : st.files.map((f) => `${f.index}:${f.size}`).join(",");
  if (files.dataset.key !== filesKey) {
    files.dataset.key = filesKey;
    files.textContent = "";
  }
  if (!files.hidden && !files.firstChild) {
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

  // Satır iki parça (bkz. transfer.js setStatLine): solda yüzde/boyut, sağda
  // hız, kalan süre ve kaynak sayısı. Hız ve kalan süre yumuşatılır, zıplamaz.
  let pct = 0;
  let left = "", right = "", plain = "", mainMini = "";
  if (job) {
    const spd = job.spd > 0 ? job.spd : 0;
    const peersTxt = st && st.peers ? `${st.peers} kaynak` : "kaynak aranıyor…";
    if (job.copying) {
      pct = st.file.size ? (job.copied / st.file.size) * 100 : 100;
      plain = mainMini = `Kaydediliyor… %${Math.floor(pct)}`;
    } else if (job.phase === "meta") {
      plain = "Torrent bilgisi alınıyor… Bu bir dakika kadar sürebilir.";
      mainMini = "Torrent bilgisi alınıyor…";
    }
    else if (job.phase === "choose") plain = "";
    else if (job.phase === "downloading" && st && tCached(job)) {
      pct = st.ahead_cap ? Math.min(100, (st.ahead_bytes / st.ahead_cap) * 100) : 0;
      left = mainMini = `Önbellek: ileride ${fmtSize(st.ahead_bytes)} hazır`;
      right = [spd > 0 ? `${fmtSize(spd)}/sn` : "", peersTxt].filter(Boolean).join(" · ");
    } else if (job.phase === "downloading" && st && st.total_bytes) {
      pct = (st.done_bytes / st.total_bytes) * 100;
      const eta = job.eta != null ? fmtKalan(job.eta) : "";
      left = `%${Math.floor(pct)} · ${fmtSize(st.done_bytes)} / ${fmtSize(st.total_bytes)}`;
      right = [spd > 0 ? `${fmtSize(spd)}/sn` : "", eta ? `${eta} kaldı` : "", peersTxt].filter(Boolean).join(" · ");
      mainMini = `%${Math.floor(pct)}` + (eta ? ` · ${eta} kaldı` : spd > 0 ? ` · ${fmtSize(spd)}/sn` : ` · ${peersTxt}`);
    } else if (job.phase === "downloading") plain = mainMini = "Başlıyor…";
    else if (job.phase === "error") plain = job.error;
  }
  const others = othersLine();
  $("tProg").hidden = !(job && (job.phase === "downloading" || job.copying));
  $("tProg").classList.toggle("failed", !!job && job.phase === "error");
  setBar($("tBar"), pct);
  const tl = $("tLine");
  if (left) setStatLine(tl, left, right, others);
  else setPlainLine(tl, [plain, others].filter(Boolean).join(job && job.phase === "error" ? " " : " — "));
  tl.hidden = !tl.textContent;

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
  else if (job && job.phase === "downloading" && job.downloadOnly) note =
    "Uygulamayı kapatma; indirme bitince dosya cihazına kaydedilir.";
  else if (job && job.phase === "downloading" && tCached(job)) note =
    `Cihazda yer az olduğu için film diske tam inmiyor: izlediğin yerin çevresi en çok ${fmtSize(st.cache_limit)} yer tutuyor. Önbellekte olmayan bir yere sararsan o kısım yeniden iner.`;
  else if (job && job.phase === "downloading") note = tStreamOk && !job.noStream
    ? "Uygulamayı kapatma; ilk kısım inince film açılır ve inerken izlenir."
    : "Uygulamayı kapatma; indirme bitince video kendiliğinden açılır.";
  $("tNote").textContent = note;
  $("tNote").hidden = !note;

  if (showMini) {
    setBar($("tMiniFill"), pct);
    mini.classList.toggle("failed", job.phase === "error");
    const hint = job.streaming && typeof bufHint === "function" ? bufHint() : "";
    const sub = job.phase === "error" ? job.error
      : job.streaming ? "İnerken izleniyor" + (hint ? ` · ${hint}` : "") : (title || "torrent");
    miniText($("tMiniText"), job.phase === "error" ? "İndirme durdu" : (mainMini || "Hazırlanıyor…"), sub);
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
    if (tLeft && tLeft.url !== m.url) dropLeft();
    if (!m.quiet && m.by !== myName && fileLoaded) {
      showNotice(`${m.by} odaya bir torrent kaynağı ekledi.`, tNative
        ? { label: "İndir", onClick: () => startTorrent("watch") }
        : { label: "Linki kopyala", onClick: copyTorrentLink });
    }
  }
  adoptLeft();
  renderTorrent();
}

async function copyTorrentLink() {
  if (!roomTorrent) return;
  try { await navigator.clipboard.writeText(roomTorrent.url); toast("Torrent linki kopyalandı"); }
  catch { window.prompt("Torrent linki:", roomTorrent.url); }
}

$("tGo").addEventListener("click", () => startTorrent("watch"));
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
