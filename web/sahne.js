// Sahneyi hisseden karakterler: köşedeki iki karakter altyazıdan sahnenin
// havasını sezer. Ağ mesajı yok, her cihaz kendi altyazısından karar verir.
//  - Sokulma: iki satır arasında en az 40 sn boşluk varsa (uzun sessiz sahne),
//    boşluğun 10. saniyesinde ikisi 6 sn birbirine sokulur.
//  - İrkilme: 10 sn içinde en az 5 satır ve en az biri ünlemliyse (gergin,
//    hızlı sahne) ikisi şaşırır.
// İkisi toplam 4 dakikada bir olur. Çıkmaz: video duraklatılmışken, son 5 sn'de
// dokunma/kumanda varken, eller ayrıyken (bağlantı takılması), altyazı yokken,
// az hareket ve hafif kipte. Öncelik en düşüktür (oturan.js sitSahne).
// Kullandıkları: subs.js subCues, subOffset; app.js video, fileLoaded;
// oturan.js sitShown, sitKopuk, sitSahne.
"use strict";

// Eşikler (sn / ms). Testte değiştirilebilsin diye tek nesnede.
var SAHNE_ESIK = {
  bosluk: 40,       // bu kadar sessiz boşluk sokulma sayılır
  bosAn: 10,        // boşluğun kaçıncı saniyesinde
  sokulMs: 6000,    // sokulma süresi
  yogunPencere: 10, // irkilme penceresi
  yogunSatir: 5,    // pencerede en az bu kadar satır
  ara: 240000,      // iki sahne hareketi arasında en az
  dokunma: 5000,    // son dokunmadan/kumandadan sonra bu kadar bekle
};
let sahneSon = 0, sahneGirdi = 0, sahneBos = -1, sahneYogun = -1;

for (const ev of ["pointerdown", "keydown", "wheel", "touchstart"]) {
  document.addEventListener(ev, () => { sahneGirdi = Date.now(); }, { capture: true, passive: true });
}

// t anında (altyazı saatiyle) başlamış son satırın sırası; yoksa -1.
function sahneSira(t) {
  let lo = 0, hi = subCues.length - 1, i = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (subCues[mid].start <= t) { i = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return i;
}

function sahneBak() {
  if (typeof subCues === "undefined" || !subCues.length || typeof sitSahne !== "function") return;
  if (!fileLoaded || video.paused || document.hidden) return;
  const h = document.documentElement.classList;
  if (h.contains("calm") || h.contains("lite")) return;
  if (!sitShown() || sitKopuk()) return;
  const now = Date.now(), E = SAHNE_ESIK;
  if (now - sahneGirdi < E.dokunma || now - sahneSon < E.ara) return;
  const t = video.currentTime - (subOffset || 0);
  const i = sahneSira(t);
  if (i < 0) return;

  // Sokulma: önceki satır bitmiş, sıradaki uzakta.
  const c = subCues[i], next = subCues[i + 1];
  if (next && t >= c.end && sahneBos !== i) {
    const gap = next.start - c.end, inGap = t - c.end;
    if (gap >= E.bosluk && inGap >= E.bosAn && inGap < E.bosAn + 3) {
      sahneBos = i;
      if (sitSahne("sokul", E.sokulMs)) { sahneSon = now; return; }
    }
  }

  // İrkilme: son 10 sn'de başlayan satırlar.
  let n = 0, bang = false;
  for (let k = i; k >= 0 && subCues[k].start > t - E.yogunPencere; k--) {
    n++;
    if (!bang && /!/.test(subCues[k].text || "")) bang = true;
  }
  if (n >= E.yogunSatir && bang && sahneYogun !== i) {
    sahneYogun = i;
    if (sitSahne("irkil")) sahneSon = now;
  }
}
setInterval(sahneBak, 1000);
