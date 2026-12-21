// Video linkleriyle birlikte izleme: YouTube ya da doğrudan video linki
// (mp4, webm, m3u8). Link odaya kaydedilir, herkes aynı linki açar; oynatma
// senkronu yerel dosyadakiyle aynı çalışır.
//
// YouTube'da <video> yerine YouTube oynatıcısı çalışır. Uygulamanın geri
// kalanı hep `video` ile konuştuğu için, YouTube açıkken `video`nun
// currentTime / paused / play() gibi özellikleri YouTube oynatıcısına
// yönlendirilir ve olaylar (play, pause, timeupdate…) taklit edilir.
//
// app.js'teki genel değişken/fonksiyonları kullanır:
//   $, video, send, toast, showNotice, checkFiles, myFile, myFileObj,
//   fileLoaded, unlocked, members, myId, myName, fmtTime, safeGet, safeSet
"use strict";

let linkMode = null;   // null | "direct" | "hls" | "youtube" | "stream" (torrent inerken, bkz. torrent.js)
let linkInfo = null;   // { kind, url, id?, name }
let roomLink = null;   // odadaki link { url, by }
let hls = null;

// ---------- Linki çözümle ----------
function parseYtTime(v) {
  if (!v) return 0;
  if (/^\d+$/.test(v)) return Number(v);
  const m = String(v).match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) : 0;
}

function parseLink(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const h = u.hostname.replace(/^(www|m|music)\./, "");
  let id = null;
  if (h === "youtu.be") id = u.pathname.slice(1).split("/")[0];
  else if (h === "youtube.com" || h === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([\w-]+)/);
      if (m) id = m[2];
    }
  }
  if (id && /^[\w-]{6,20}$/.test(id)) {
    return { kind: "youtube", id, url: u.href, start: parseYtTime(u.searchParams.get("t") || u.searchParams.get("start")), name: "YouTube videosu" };
  }
  let name = "";
  try { name = decodeURIComponent(u.pathname.split("/").pop() || ""); } catch {}
  return { kind: /\.m3u8$/i.test(u.pathname) ? "hls" : "direct", url: u.href, name: name || u.hostname };
}

// ---------- YouTube ----------
let yt = null;
let ytApi = null;
let ytPaused = true;
let ytBuffering = false;
let ytVol = 1, ytMuted = false;
let ytTick = 0;
let ytMetaSent = false;
let ytPlayResolvers = [];

function loadYtApi() {
  if (ytApi) return ytApi;
  ytApi = new Promise((res, rej) => {
    if (window.YT && window.YT.Player) { res(window.YT); return; }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(window.YT); };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => { ytApi = null; rej(new Error("yt")); };
    document.head.appendChild(s);
  });
  return ytApi;
}

function fire(type) { video.dispatchEvent(new Event(type)); }
function fireSoon(type) { setTimeout(() => fire(type), 0); }

const SHIM_PROPS = ["currentTime", "duration", "paused", "seeking", "readyState", "buffered",
  "playbackRate", "volume", "muted", "videoWidth", "videoHeight", "play", "pause"];

function installShim() {
  const def = (k, get, set) => Object.defineProperty(video, k, { configurable: true, get, set: set || (() => {}) });
  def("currentTime", () => (yt && yt.getCurrentTime ? yt.getCurrentTime() || 0 : 0), (t) => {
    if (!yt || !yt.seekTo) return;
    fire("seeking");
    yt.seekTo(Math.max(0, Number(t) || 0), true);
    fireSoon("seeked");
    fireSoon("timeupdate");
  });
  def("duration", () => (yt && yt.getDuration ? yt.getDuration() || NaN : NaN));
  def("paused", () => ytPaused);
  def("seeking", () => false);
  def("readyState", () => (ytBuffering ? 2 : 4));
  def("buffered", () => {
    const d = (yt && yt.getDuration && yt.getDuration()) || 0;
    const end = d * ((yt && yt.getVideoLoadedFraction && yt.getVideoLoadedFraction()) || 0);
    return { length: 1, start: () => 0, end: () => end };
  });
  // YouTube yalnızca 0,25'lik hız adımlarını destekler; küçük hız
  // düzeltmeleri yok sayılır, büyük farklar atlayarak düzeltilir.
  def("playbackRate", () => 1, () => {});
  def("volume", () => ytVol, (v) => { ytVol = Math.max(0, Math.min(1, v)); if (yt && yt.setVolume) yt.setVolume(Math.round(ytVol * 100)); fireSoon("volumechange"); });
  def("muted", () => ytMuted, (m) => { ytMuted = !!m; if (yt) { if (ytMuted) yt.mute(); else yt.unMute(); } fireSoon("volumechange"); });
  def("videoWidth", () => 16);
  def("videoHeight", () => 9);
  Object.defineProperty(video, "play", { configurable: true, writable: true, value: () => {
    if (ytPaused) { ytPaused = false; fireSoon("play"); }
    if (yt && yt.playVideo) yt.playVideo();
    // Tarayıcı izin vermezse YouTube oynamaz; bunu "reddedildi" diye bildir.
    return new Promise((res, rej) => {
      ytPlayResolvers.push(res);
      setTimeout(() => {
        const st = yt && yt.getPlayerState ? yt.getPlayerState() : -1;
        if (st === 1 || st === 3) res();
        else if (!ytPaused) {
          ytPaused = true;
          rej(new DOMException("blocked", "NotAllowedError"));
          fireSoon("pause");
        } else res();
      }, 2500);
    });
  } });
  Object.defineProperty(video, "pause", { configurable: true, writable: true, value: () => {
    if (!ytPaused) { ytPaused = true; fireSoon("pause"); }
    if (yt && yt.pauseVideo) yt.pauseVideo();
  } });
}

function removeShim() {
  for (const k of SHIM_PROPS) {
    if (Object.prototype.hasOwnProperty.call(video, k)) delete video[k];
  }
}

function onYtState(e) {
  const S = window.YT.PlayerState;
  ytBuffering = e.data === S.BUFFERING;
  if (e.data === S.PLAYING) {
    // Biz istemeden başladıysa (ör. YouTube sarınca kendiliğinden oynattı)
    // hemen durdur; oynatma kararı yalnızca odadan gelir.
    if (ytPaused) { yt.pauseVideo(); return; }
    ytPlayResolvers.splice(0).forEach((r) => r());
    fire("playing");
  } else if (e.data === S.PAUSED || e.data === S.ENDED) {
    // Reklam ya da video sonu gibi YouTube'un kendi durdurması.
    if (!ytPaused) { ytPaused = true; fire("pause"); }
    if (e.data === S.ENDED) fire("ended");
  } else if (e.data === S.BUFFERING) {
    fire("waiting");
  }
  ytMeta();
}

function ytMeta() {
  if (ytMetaSent || !yt || !yt.getDuration) return;
  const d = yt.getDuration();
  if (!(d > 0)) return;
  ytMetaSent = true;
  const data = yt.getVideoData ? yt.getVideoData() : null;
  if (data && data.title && linkInfo) linkInfo.name = data.title;
  fire("durationchange");
  fire("loadedmetadata");
}

async function startYoutube(info) {
  const box = $("ytBox");
  box.hidden = false;
  ytPaused = true; ytBuffering = false; ytMetaSent = false;
  ytVol = video.volume; ytMuted = video.muted;
  installShim();
  let Y;
  try { Y = await loadYtApi(); } catch {
    linkFailed("YouTube'a ulaşılamadı. İnternet bağlantını kontrol edip tekrar dene.");
    return;
  }
  if (linkInfo !== info) return;
  // iframe'i kendimiz kuruyoruz ki "autoplay" izni baştan olsun.
  const q = new URLSearchParams({ enablejsapi: "1", controls: "0", disablekb: "1", fs: "0", rel: "0",
    playsinline: "1", iv_load_policy: "3", modestbranding: "1", start: String(Math.floor(info.start || 0)), origin: location.origin });
  const fr = document.createElement("iframe");
  fr.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(info.id)}?${q}`;
  fr.allow = "autoplay; encrypted-media; picture-in-picture";
  fr.title = "YouTube";
  box.innerHTML = "";
  box.appendChild(fr);
  yt = new Y.Player(fr, {
    events: {
      onReady: () => {
        if (linkInfo !== info) return;
        yt.setVolume(Math.round(ytVol * 100));
        if (ytMuted) yt.mute();
        // Süre bazen hemen gelmez: kısa bir süre yokla.
        let n = 0;
        const poll = setInterval(() => { ytMeta(); if (ytMetaSent || ++n > 40) clearInterval(poll); }, 250);
      },
      onStateChange: onYtState,
      onError: (e) => {
        const c = e && e.data;
        linkFailed(c === 101 || c === 150
          ? "Bu videonun sahibi başka sitelerde oynatılmasına izin vermiyor. Başka bir video dene."
          : "Bu YouTube videosu açılamadı. Linki kontrol edip tekrar dene.");
      },
    },
  });
  clearInterval(ytTick);
  ytTick = setInterval(() => { if (!ytPaused) fire("timeupdate"); fire("progress"); }, 250);
}

function stopYoutube() {
  clearInterval(ytTick);
  ytPlayResolvers = [];
  if (yt) { try { yt.destroy(); } catch {} yt = null; }
  const box = $("ytBox");
  box.innerHTML = "";
  box.hidden = true;
  removeShim();
}

// ---------- HLS (m3u8) ----------
function loadHlsLib() {
  if (window.Hls) return Promise.resolve(window.Hls);
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.13/hls.min.js";
    s.onload = () => (window.Hls ? res(window.Hls) : rej(new Error("hls")));
    s.onerror = () => rej(new Error("hls"));
    document.head.appendChild(s);
  });
}

// ---------- Aç / kapat ----------
function leaveLinkMode() {
  if (!linkMode) return;
  if (linkMode === "youtube") stopYoutube();
  if (hls) { try { hls.destroy(); } catch {} hls = null; }
  pWrap.classList.remove("ytMode", "linkMode");
  linkMode = null;
  linkInfo = null;
}

function linkFailed(text) {
  const info = linkInfo;
  leaveLinkMode();
  // Açılmayan linki biz koyduysak odadan da kaldır.
  if (info && roomLink && roomLink.url === info.url && roomLink.by === myName) send({ type: "link", url: "" });
  fileLoaded = false;
  myFile = null;
  send({ type: "file", file: null });
  $("videoWrap").classList.add("empty");
  $("placeholder").hidden = false;
  $("fileBar").hidden = true;
  $("readyOverlay").hidden = true;
  if (typeof renderOffer === "function") { renderOffer(); renderUploadUi(); }
  checkFiles();
  setLinkError(text);
  if (info) $("linkInput").value = info.url;
}

function setLinkError(text) {
  const el = $("linkErr");
  el.textContent = text || "";
  el.hidden = !text;
}

// Linki aç. fromRoom: oda zaten bu linkte (tekrar duyurma).
function openLink(raw, fromRoom) {
  const info = parseLink(raw);
  if (!info) { setLinkError("Bu bir video linki gibi görünmüyor. YouTube, mp4/m3u8 ya da torrent (magnet) linki yapıştır."); return false; }
  setLinkError("");
  if (linkInfo && linkInfo.url === info.url && fileLoaded) return true;

  const switched = fileLoaded && !fromRoom; // başka bir videodan bu linke geçiliyor
  // Önceki kaynağı bırak (yerel dosya ya da başka link).
  if (myFileObj && typeof savePos === "function") savePos(myFileObj, video.currentTime);
  leaveLinkMode();
  myFileObj = null;
  fileLoaded = false;
  unlocked = false;
  try { video.pause(); } catch {}
  if (video.src && video.src.startsWith("blob:")) URL.revokeObjectURL(video.src);
  video.removeAttribute("src");
  video.load();

  linkInfo = info;
  linkMode = info.kind;
  pWrap.classList.add("linkMode");
  pWrap.classList.toggle("ytMode", info.kind === "youtube");
  $("videoWrap").classList.remove("empty");
  $("placeholder").hidden = true;
  $("fileBar").hidden = false;
  $("fileName").textContent = shownName(info.name);
  $("fileName").title = info.url;
  if (!fromRoom) send({ type: "link", url: info.url });

  const onMeta = () => {
    video.removeEventListener("error", onErr);
    if (linkInfo !== info) return;
    fileLoaded = true;
    myFile = { name: info.name, size: 0, duration: video.duration || 0, link: info.url };
    $("fileName").textContent = shownName(info.name);
    $("cTitle").textContent = shownName(info.name);
    // Oda hâlâ önceki videonun konumunda: bu linki izleyen yoksa başa al (loadFile da aynısını yapar).
    if (switched && !members.some((m) => m.id !== myId && sameFile(m.file, myFile))) send({ type: "pause", position: info.start || 0 });
    // Dosya adlı linkler de katalogla eşleşsin (kaldığın yer, izlemeye devam et).
    if (info.kind !== "youtube" && typeof catalogMatch === "function") catalogMatch(info.name, true);
    if (typeof renderOffer === "function") { renderOffer(); renderUploadUi(); }
    send({ type: "file", file: { name: myFile.name, size: 0, duration: myFile.duration } });
    $("readyOverlay").hidden = false;
    checkFiles();
  };
  const onErr = () => {
    video.removeEventListener("loadedmetadata", onMeta);
    if (linkInfo !== info) return;
    linkFailed("Bu link oynatılamadı. Linkin doğrudan videoya gittiğinden emin ol (mp4, webm, m3u8) ya da YouTube linki dene.");
  };
  video.addEventListener("loadedmetadata", onMeta, { once: true });

  if (info.kind === "youtube") {
    startYoutube(info);
  } else if (info.kind === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) {
    video.addEventListener("error", onErr, { once: true });
    loadHlsLib().then((Hls) => {
      if (linkInfo !== info) return;
      if (!Hls.isSupported()) { onErr(); return; }
      hls = new Hls();
      hls.on(Hls.Events.ERROR, (_, d) => { if (d && d.fatal) onErr(); });
      hls.loadSource(info.url);
      hls.attachMedia(video);
    }, onErr);
  } else {
    video.addEventListener("error", onErr, { once: true });
    video.src = info.url;
  }
  return true;
}

// Yerel dosya açılınca link modundan çık; odadaki linki de kaldır ki yeni
// gelenler eski linke düşmesin.
function onLocalFileOpened() {
  const wasLink = !!linkMode;
  leaveLinkMode();
  if (wasLink && roomLink) send({ type: "link", url: "" });
}

// Odadan gelen link mesajı.
function onLinkMessage(m) {
  if (!m.url) {
    roomLink = null;
    return;
  }
  roomLink = { url: m.url, by: m.by };
  if (linkInfo && linkInfo.url === m.url) return;
  const fromOther = m.by && m.by !== myName;
  // Henüz bir şey açmadıysak doğrudan aç; bir şey izliyorsak sor.
  if (!fileLoaded && !linkMode) {
    openLink(m.url, true);
    if (fromOther && !m.quiet) toast(`${m.by} bir video linki açtı`);
  } else if (fromOther) {
    showNotice(`${m.by} bir video linki açtı.`, { label: "Ona geç", onClick: () => openLink(m.url, true) });
  }
}

// ---------- Arayüz ----------
// Torrent linki (magnet / .torrent) video gibi açılmaz; odaya kaynak olarak
// eklenir (bkz. torrent.js). Torrent linkiyse true döner.
function handledAsTorrent(raw, onError) {
  const r = typeof tryTorrentLink === "function" ? tryTorrentLink(raw) : false;
  if (r === "bad") { onError("Magnet linki eksik ya da bozuk görünüyor."); return true; }
  if (r) toast("Torrent kaynağı odaya eklendi");
  return !!r;
}

$("linkForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (handledAsTorrent($("linkInput").value, setLinkError)) {
    if ($("linkErr").hidden) $("linkInput").value = "";
    return;
  }
  openLink($("linkInput").value, false);
});
$("linkInput").addEventListener("input", () => setLinkError(""));

// Link penceresi (oda içindeyken "Link aç").
function askLink() {
  $("linkDlg").hidden = false;
  $("linkDlgErr").hidden = true;
  const inp = $("linkDlgInput");
  inp.value = "";
  setTimeout(() => inp.focus(), 30);
}
function closeLinkDlg() { $("linkDlg").hidden = true; }
$("linkDlgForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("linkDlgInput").value;
  let tErr = "";
  if (handledAsTorrent(v, (t) => { tErr = t; })) {
    if (tErr) { $("linkDlgErr").textContent = tErr; $("linkDlgErr").hidden = false; }
    else closeLinkDlg();
    return;
  }
  if (!parseLink(v)) {
    $("linkDlgErr").textContent = "Bu bir video linki gibi görünmüyor.";
    $("linkDlgErr").hidden = false;
    return;
  }
  closeLinkDlg();
  openLink(v, false);
});
// Yazmaya başlayınca eski hata yazısı kalksın.
$("linkDlgInput").addEventListener("input", () => { $("linkDlgErr").hidden = true; });
$("linkDlgCancel").addEventListener("click", closeLinkDlg);
$("linkDlg").addEventListener("click", (e) => { if (e.target === $("linkDlg")) closeLinkDlg(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("linkDlg").hidden) closeLinkDlg(); });

// Odadayken herhangi bir yere link yapıştırmak da açar.
document.addEventListener("paste", (e) => {
  if ($("app").hidden) return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  const text = (e.clipboardData && e.clipboardData.getData("text")) || "";
  if (!/^(https?:\/\/|magnet:\?)/i.test(text.trim())) return;
  e.preventDefault();
  if (handledAsTorrent(text, toast)) return;
  if (!openLink(text, false)) toast("Bu bir video linki gibi görünmüyor");
});

$("fmLink").addEventListener("click", () => { closeMenus(); askLink(); });
$("sLink").addEventListener("click", () => { closeSheet(); askLink(); });
