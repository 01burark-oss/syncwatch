// Film açılış ekranı: bir film ya da dizi açılırken oynatıcıda filmin geniş
// görseli arka planda, filmin kendi yazı biçimindeki başlığı (logo) ortada durur.
// Logo yoksa adı büyük yazıyla yazılır. Video oynamaya hazır olunca yavaşça
// kaybolur; "Hazırım" ekranı o sırada ortaya çıkar.
// catalog.js catalogMatch() çağırır: acilisStart(dosya adı), acilisMatched(eşleşme).
const AC_IMG = "https://image.tmdb.org/t/p/";
const AC_MIN_ART = 1400;     // görsel göründüyse en az bu kadar kalsın (göz kırpması gibi olmasın)
const AC_WAIT_MATCH = 2500;  // video hazır ama film henüz bulunmadıysa en çok bu kadar beklenir
const AC_MAX = 120000;       // hiçbir şey olmazsa bu süreden sonra kendiliğinden kalkar

const acEl = document.createElement("div");
acEl.id = "acilis";
acEl.className = "acilis";
acEl.hidden = true;
acEl.setAttribute("aria-hidden", "true");
acEl.innerHTML = `<div class="acBack"></div><div class="acShade"></div>
  <div class="acMid"><div class="acTitle"></div><div class="acSub"></div><div class="acSpin"><i></i></div></div>`;
$("video").insertAdjacentElement("afterend", acEl);

let ac = null;          // { seq, t0, artAt, matched, ready, loadPending, timer }
let acSeq = 0;

function acilisStart(name) {
  acClear(true);
  const s = ac = { seq: ++acSeq, t0: Date.now(), artAt: 0, matched: false, ready: false, loadPending: true, name };
  acEl.classList.remove("acOut", "acArt", "acLogoOn", "acReady");
  acEl.querySelector(".acBack").style.backgroundImage = "";
  const title = acEl.querySelector(".acTitle");
  title.textContent = "";
  acEl.querySelector(".acSub").textContent = "";
  acEl.hidden = false;
  $("videoWrap").classList.add("acOn");
  s.timer = setInterval(() => acTick(s), 400);
}

async function acilisMatched(d) {
  const s = ac;
  if (!s) return;
  s.matched = true;
  if (!d || !d.item) { acTick(s); return; }
  const it = d.item;
  let sub = it.year ? String(it.year) : "";
  if (Number.isInteger(d.season) && Number.isInteger(d.episode)) sub = `${d.season}. sezon · ${d.episode}. bölüm`;
  acEl.querySelector(".acSub").textContent = sub;
  const title = acEl.querySelector(".acTitle");
  const text = document.createElement("span");
  text.className = "acText";
  text.textContent = it.title;
  title.replaceChildren(text);
  acEl.classList.add("acArt");
  s.artAt = Date.now();
  const a = await catApi(`/api/tmdb/art?type=${it.type}&id=${it.id}`);
  if (ac !== s) return;
  const big = it.poster && !(a && a.backdrop);
  const back = a && a.backdrop ? AC_IMG + "w1280" + a.backdrop : big ? AC_IMG + "w780" + it.poster : "";
  if (back) acLoadImg(back, () => {
    if (ac !== s) return;
    const b = acEl.querySelector(".acBack");
    b.classList.toggle("poster", big);
    b.style.backgroundImage = `url("${back}")`;
    b.classList.add("on");
  });
  if (a && a.logo) {
    // Logo .svg olabilir; ekranda düzgün görünsün diye her zaman PNG boyutu istenir.
    const src = AC_IMG + "w500" + a.logo.replace(/\.svg$/, ".png");
    acLoadImg(src, (img) => {
      if (ac !== s) return;
      img.alt = it.title;
      img.className = "acLogo" + (a.logoRatio && a.logoRatio < 1.6 ? " tall" : "");
      title.replaceChildren(img);
      acEl.classList.add("acLogoOn");
    });
  }
}

function acLoadImg(src, done) {
  const img = new Image();
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.onload = () => done(img);
  img.src = src;
}

function acTick(s) {
  if (ac !== s) return;
  const now = Date.now();
  const wrap = $("videoWrap");
  // Oynatıcı boşaldıysa (kaynak kapandı, hata) ya da YouTube'a geçildiyse kalk.
  if (wrap.classList.contains("empty") || !$("ytBox").hidden || now - s.t0 > AC_MAX) { acClear(); return; }
  if (!s.ready) return;
  acEl.classList.add("acReady");
  if (!s.matched && now - s.t0 < AC_WAIT_MATCH) return;
  if (s.artAt && now - s.artAt < AC_MIN_ART) return;
  acClear();
}

function acClear(instant) {
  const s = ac;
  ac = null;
  if (s) clearInterval(s.timer);
  $("videoWrap").classList.remove("acOn");
  if (acEl.hidden) return;
  if (instant || !s) { acEl.hidden = true; acEl.classList.remove("acOut"); return; }
  acEl.classList.add("acOut");
  setTimeout(() => { if (!ac) { acEl.hidden = true; acEl.classList.remove("acOut"); } }, 600);
}

// Yeni kaynak yüklenmeye başlayınca önceki dosyanın "hazır" durumu sayılmaz.
video.addEventListener("loadstart", () => { if (ac) ac.loadPending = false; });
const acOnReady = () => {
  if (!ac || ac.ready) return;
  // Yeni kaynak yüklenmeye başlamadan gelen olaylar eski dosyaya aittir.
  if (ac.loadPending) return;
  ac.ready = true;
  acTick(ac);
};
video.addEventListener("loadeddata", acOnReady);
video.addEventListener("canplay", acOnReady);
video.addEventListener("playing", () => { if (ac) { ac.ready = true; ac.matched = true; ac.artAt = 0; acTick(ac); } });
video.addEventListener("error", () => { if (ac && !ac.loadPending) acClear(); });
