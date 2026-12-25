// ---------- Odadan indirirken izleme ----------
// Odadaki dosya (buluttan ya da karşı cihazdan) inerken, inen kısım oynatıcıda
// açılır. Video, service worker'ın sunduğu /akis/v adresinden okur; sw.js her
// isteği bu sayfaya sorar, sayfa da inen dosyanın hazır kısmından yanıtlar
// (transfer.js içindeki okunabilir sink). Dosya baştan sona sırayla indiği için
// ileri sarılan yer inene kadar beklenir. MP4 dizini gibi dosyanın sonunda
// duran küçük kısımlar sıra dışı istenir. Açılamazsa eski yol: bitince açılır.
const DLS_CHUNK = 1024 * 1024;
const DLS_TAIL_MAX = 32 * 1024 * 1024; // sondan en fazla bu kadarı sıra dışı istenir
const DLS_MIN_START = 512 * 1024;
let dlsOk = false;   // service worker /akis/ adresini sunuyor mu
let dls = null;      // açık akış: { dl, name, size, opened, retries, tail, file }

async function dlsProbe() {
  try {
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) { dlsOk = false; return; }
    const r = await fetch("/akis/ping", { cache: "no-store" });
    dlsOk = r.ok && (await r.text()).trim() === "ok";
  } catch { dlsOk = false; }
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("controllerchange", dlsProbe);
  navigator.serviceWorker.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || m.type !== "akis" || !e.ports[0]) return;
    dlsServe(m.start).then(
      (r) => e.ports[0].postMessage(r, r.buf ? [r.buf] : []),
      () => e.ports[0].postMessage({ ok: false, status: 500 }),
    );
  });
  navigator.serviceWorker.ready.then(() => setTimeout(dlsProbe, 300));
  dlsProbe();
}

// Dosyanın sonundaki bir aralığı sıra dışı iste (belleğe).
function dlsTail(s, start) {
  const t = s.tail;
  if (t && t.a <= start && (t.buf || Date.now() - t.t < 45000)) return;
  const dl = s.dl;
  const tail = s.tail = { a: start, buf: null, t: Date.now() };
  let job;
  if (dl.source === "cloud") {
    job = fetch(dl.url, { headers: { Range: `bytes=${start}-${s.size - 1}` }, signal: dl.ctrl.signal })
      .then((r) => { if (r.status !== 206) throw new Error("aralık yok"); return r.arrayBuffer(); });
  } else {
    if (!dl.plan) return;
    // Sıra dışı istekler için ayrı bir şerit açılır (diğerleri dolu olabilir).
    if (!peers.get(laneKey(dl.peerId, SIDE_LANE))) openLane(dl, SIDE_LANE, 0).catch(() => {});
    job = dl.plan.side(start, s.size).then((blob) => blob.arrayBuffer());
  }
  job.then(
    (buf) => { if (s.tail === tail) tail.buf = new Uint8Array(buf); },
    () => { if (s.tail === tail) s.tail = null; },
  );
}

// sw.js'ten gelen okuma isteği: start'tan itibaren en fazla 1 MB.
async function dlsServe(start) {
  const s = dls;
  if (!s) return { ok: false, status: 404 };
  const total = s.size;
  if (!(start >= 0) || start >= total) return { ok: false, status: 416, total };
  const mime = guessType(s.name) || "video/mp4";
  const until = Date.now() + 25000;
  for (;;) {
    if (dls !== s) return { ok: false, status: 404 };
    if (s.file) {
      // İndirme bitti, oynatıcı birazdan asıl dosyaya geçecek.
      const buf = await s.file.slice(start, Math.min(start + DLS_CHUNK, total)).arrayBuffer();
      return { ok: true, buf, total, mime };
    }
    const sink = s.dl.sink;
    if (!sink.readable) { dlsGiveUp(s, "depo okunamıyor"); return { ok: false, status: 503 }; }
    const head = sink.available();
    if (start < head) {
      try {
        const buf = await sink.read(start, Math.min(DLS_CHUNK, head - start));
        if (buf && buf.byteLength) return { ok: true, buf, total, mime };
      } catch {}
    } else {
      const t = s.tail;
      if (t && t.buf && start >= t.a && start < t.a + t.buf.byteLength) {
        const off = start - t.a;
        const buf = t.buf.slice(off, Math.min(off + DLS_CHUNK, t.buf.byteLength)).buffer;
        return { ok: true, buf, total, mime };
      }
      if (total - start <= DLS_TAIL_MAX && start - head > 256 * 1024) dlsTail(s, start);
    }
    if (Date.now() > until) return { ok: false, status: 503 };
    await new Promise((r) => setTimeout(r, 150));
  }
}

function dlsDetach(s) {
  clearTimeout(s.retryTimer);
  clearTimeout(s.openTimer);
  video.removeEventListener("error", s.onError);
  video.removeEventListener("loadedmetadata", s.onMeta);
  if (s.buf && typeof bufClear === "function") bufClear(s.buf);
  if (s.dl) s.dl.streaming = false;
  if (dls === s) dls = null;
}

// Kullanıcı başka bir dosya ya da link açtıysa akış artık bizim değil.
function dlsStillOurs() {
  const s = dls;
  if (!s) return false;
  if (linkMode === "stream" && linkInfo && linkInfo.kind === "stream" && linkInfo.dl) return true;
  s.dl.noStream = true;
  dlsDetach(s);
  return false;
}

// Akış videosunu kapatıp boş video ekranına dön.
function dlsCloseView(s) {
  const ours = dls === s && dlsStillOurs();
  dlsDetach(s);
  if (!ours) return;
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
  checkFiles();
}

function dlsGiveUp(s, why) {
  if (dls !== s) return;
  diag(`inerken izleme açılamadı: ${why}`);
  s.dl.noStream = true;
  const opened = s.opened;
  dlsCloseView(s);
  if (opened) toast("İnerken izleme kesildi; indirme bitince film açılacak");
  renderDownload();
}

function dlsOpen(dl) {
  const s = dls = { dl, name: dl.file.name, size: dl.file.size, retries: 0, retryTimer: 0, openTimer: 0, opened: false, tail: null, file: null };
  const src = () => `/akis/v?n=${Date.now()}`;
  unlocked = false;
  dl.streaming = true;
  linkInfo = { kind: "stream", url: "", name: s.name, dl: true };
  linkMode = "stream";
  pWrap.classList.add("linkMode");
  $("videoWrap").classList.remove("empty");
  $("placeholder").hidden = true;
  $("fileBar").hidden = false;
  $("fileName").textContent = shownName(s.name);
  $("fileName").title = s.name;
  if (typeof catalogMatch === "function") catalogMatch(s.name);

  s.onMeta = () => {
    if (dls !== s || !dlsStillOurs()) return;
    clearTimeout(s.openTimer);
    if (s.opened) {
      // Hata sonrası yeniden açıldı: kaldığı yere dön (odaya "sardı" gitmesin).
      if (s.resumeAt > 0) { ourSeek = true; video.currentTime = s.resumeAt; }
      return;
    }
    if (!video.videoWidth && !video.videoHeight) { dlsGiveUp(s, "görüntü yok"); return; }
    s.opened = true;
    fileLoaded = true;
    // Boyut 0 gider: bu cihaz dosyayı henüz başkasına gönderemez. Aynı dosya
    // olduğu süreden anlaşılır; indirme bitince gerçek boyut gider.
    myFile = { name: s.name, size: 0, duration: video.duration || 0 };
    $("cTitle").textContent = shownName(s.name);
    send({ type: "file", file: myFile });
    $("readyOverlay").hidden = false;
    checkFiles();
    s.buf = { size: s.size, sequential: true, have: () => (s.file ? s.size : s.dl.sink.available ? s.dl.sink.available() : 0), done: () => !!s.file,
      // Şeritler parçaları sıra dışı getirir; hız toplam inenden ölçülür.
      progress: () => s.dl.received,
      // İndirmenin film açılmadan önce ölçülmüş hızı: eşik sıfırdan ölçmeyi beklemez.
      seed: () => { const d = s.dl, sn = (performance.now() - (d.ilkT || Infinity)) / 1000; return sn >= 1.5 ? (d.received - d.ilkB) / sn : -1; } };
    if (typeof bufSet === "function") bufSet(s.buf);
    diag(`inerken izleme açıldı ${video.videoWidth}x${video.videoHeight} ${Math.round(video.duration)}sn`);
    renderDownload();
  };
  s.onError = () => {
    if (dls !== s || !dlsStillOurs()) return;
    const e = video.error;
    if (!s.opened) {
      if (++s.retries <= 2) { s.retryTimer = setTimeout(() => { if (dls === s) video.src = src(); }, 1500); return; }
      dlsGiveUp(s, `hata ${e && e.code} ${e && e.message}`);
      return;
    }
    // Oynarken hata: o kısım zamanında inmedi. Kaldığı yerden yeniden dene.
    // Bekleme art arda gelen hatalarda uzar; bir dakika sorunsuz geçtiyse baştan başlar.
    if (Date.now() - (s.lastErr || 0) > 60000) s.retries = 0;
    s.lastErr = Date.now();
    s.retries++;
    s.resumeAt = video.currentTime || s.resumeAt || 0;
    diag(`inerken izleme koptu (${e && e.code}) ${Math.round(s.resumeAt)}sn deneme=${s.retries}`);
    clearTimeout(s.retryTimer);
    s.retryTimer = setTimeout(() => { if (dls === s) video.src = src(); }, Math.min(8000, 1000 * s.retries));
  };
  video.addEventListener("loadedmetadata", s.onMeta);
  video.addEventListener("error", s.onError);
  // Dizin dosyanın sonundaysa gelmesi sürebilir; çok uzarsa vazgeç.
  s.openTimer = setTimeout(() => dlsGiveUp(s, "zaman aşımı"), 90000);
  video.src = src();
  renderDownload();
}

// İndirme ilerledikçe: açılabilecek hale geldiyse filmi aç. transfer.js her yeni
// parçada çağırır; saniyelik yoklama başka video kapanınca vb. için durur.
function dlsAcilabilir() {
  const dl = download;
  if (dls) return;
  if (!dl || dl.state !== "receiving" || !dlsOk || dl.noStream || dl.streaming) return;
  if (fileLoaded || linkMode || myFileObj) return; // başka bir şey izleniyor
  const sink = dl.sink;
  if (!sink.readable || !sink.available) return;
  if (dl.source !== "cloud" && !dl.plan) return; // eski sürüm gönderici: aralık istenemez
  if (sink.available() < Math.min(DLS_MIN_START, dl.file.size)) return;
  dlsOpen(dl);
}
setInterval(() => { if (dls) dlsStillOurs(); else dlsAcilabilir(); }, 1000);

// "Devam et" yeni bir indirme nesnesi kurar: aynı dosyaysa akış ona bağlanır.
function dlStreamAdopt(dl) {
  const s = dls;
  if (!s) return;
  if (s.dl.sink === dl.sink) { s.dl = dl; dl.streaming = true; s.tail = s.tail && s.tail.buf ? s.tail : null; }
  else dlsCloseView(s);
}

// Vazgeçildi.
function dlStreamClose(dl) {
  if (dls && dls.dl === dl) dlsCloseView(dls);
}

// İndirme bitti: oynatma kaldığı yerden asıl dosyaya geçer. Akış yoksa false.
function dlStreamFinish(dl, file) {
  const s = dls;
  if (!s || s.dl !== dl || !dlsStillOurs()) return false;
  if (!s.opened) { dlsDetach(s); leaveLinkMode(); return false; }
  const wasUnlocked = unlocked;
  s.file = file;
  dlsDetach(s);
  leaveLinkMode();
  loadFile(file);
  const t0 = Date.now();
  const iv = setInterval(() => {
    if (myFileObj === file && fileLoaded) {
      clearInterval(iv);
      if (dl.sink.dropCache) dl.sink.dropCache();
      if (wasUnlocked && !unlocked) {
        unlocked = true;
        $("readyOverlay").hidden = true;
        applyState(true);
      }
    } else if (Date.now() - t0 > 30000) { clearInterval(iv); if (dl.sink.dropCache) dl.sink.dropCache(); }
  }, 100);
  return true;
}
