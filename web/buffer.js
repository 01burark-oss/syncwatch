// ---------- Takılmadan izleme eşiği ----------
// Film inerken izleniyorsa (torrent ya da odadan indirme), "şimdi başlarsak
// sonuna kadar takılmadan biter mi" sorusuna bakılır: ölçülen ortalama indirme
// hızıyla kalan indirme süresi, filmin kalan süresinden kısa olmalı. Değilse
// oda, yetecek kadar birikene dek bekler ve tahmini süreyi gösterir.
//
// Kaynak (bufSet ile verilir):
//   size        dosyanın bayt boyutu
//   have()      inmiş bayt (sıralı kaynakta baştan itibaren kesintisiz kısım)
//   done()      indirme bitti mi
//   progress()  isteğe bağlı: hız ölçümü için toplam inen bayt (have() sıçramalı ilerliyorsa)
//   seed()      isteğe bağlı: kendi ölçümü oluşana kadar kullanılacak hız (bilinmiyorsa -1)
//   gate(dur, pos, speed)  isteğe bağlı: kaynağın kendi hesabı (önbellekle izleme)
//   sequential  true ise have() baştan itibaren kesintisizdir (odadan indirme);
//               torrentte parçalar karışık iner, motor izlenen yeri öne alır
const BUF_WINDOW_MS = 60000;  // ortalama hız bu süre üzerinden ölçülür
const BUF_SAFETY = 0.85;      // hızın bu kadarına güvenilir (dalgalanma payı)
const BUF_MIN_SEC = 10;       // izlenen yerin önünde en az bu kadar saniye olsun
let bufSrc = null;
let bufSkip = false;          // "beklemeden devam et": bir sonraki gerçek takılmaya kadar
let bufSamples = [];          // [zaman, bayt]
let bufPassAt = 0;            // eşik en son ne zaman geçildi (hemen yeniden bekletme)

function bufSet(src) {
  bufSrc = src;
  bufSkip = false;
  bufSamples = [];
  bufPassAt = 0;
}
function bufClear(src) {
  if (src && bufSrc !== src) return;
  bufSrc = null;
  bufSamples = [];
}

// Son bir dakikanın ortalama hızı (bayt/sn). Henüz ölçülemediyse -1.
function bufSpeed() {
  const v = bufOwnSpeed();
  return v < 0 && bufSrc && bufSrc.seed ? bufSrc.seed() : v;
}
function bufOwnSpeed() {
  if (bufSamples.length < 2) return -1;
  const a = bufSamples[0], b = bufSamples[bufSamples.length - 1];
  const dt = (b[0] - a[0]) / 1000;
  if (dt < 4) return -1;
  return Math.max(0, (b[1] - a[1]) / dt);
}

// Saf hesap (testte de kullanılır): pos saniyesinden izlemeye başlamak için
// en az kaç bayt inmiş olmalı.
function bufNeed(size, duration, pos, speed, sequential) {
  const remain = Math.max(0, duration - pos);
  const rate = size / duration; // ortalama bayt/sn
  let need = size - speed * BUF_SAFETY * remain;
  const ahead = Math.min(BUF_MIN_SEC, remain) * rate;
  need = Math.max(need, sequential ? (pos * rate) + ahead : ahead);
  return Math.min(size, Math.max(0, need));
}

// Şu anki durum. null: eşik uygulanmıyor (inerken izleme yok ya da bitti).
// { ok, eta (sn; bilinmiyorsa null), need, have, speed }
function bufGate() {
  const src = bufSrc;
  if (!src || src.done()) return null;
  const dur = video.duration;
  if (!(dur > 0) || !isFinite(dur) || !(src.size > 0)) return null;
  const have = src.have();
  const speed = bufSpeed();
  if (bufSkip) return { ok: true, eta: 0, need: 0, have, speed, skipped: true };
  if (speed < 0) return { ok: false, eta: null, need: src.size, have, speed: 0 };
  const pos = state && !state.playing ? state.position : video.currentTime;
  // Kaynağın kendi eşiği varsa (önbellekle izleme, torrent.js) o kullanılır.
  if (typeof src.gate === "function") return src.gate(dur, pos || 0, speed);
  const need = bufNeed(src.size, dur, pos || 0, speed, !!src.sequential);
  if (have >= need) return { ok: true, eta: 0, need, have, speed };
  return { ok: false, eta: speed > 0 ? Math.ceil((need - have) / speed) : null, need, have, speed };
}

function bufEtaText(eta) {
  if (eta == null) return "";
  if (eta < 50) return "bir dakikadan az";
  const m = Math.round(eta / 60);
  if (m < 60) return `yaklaşık ${m} dk`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `yaklaşık ${h} sa ${r} dk` : `yaklaşık ${h} sa`;
}

// İndirme satırına eklenen kısa not.
function bufHint() {
  const g = bufGate();
  if (!g || g.skipped) return "";
  if (g.ok) return "takılmadan izlenebilir";
  if (g.eta == null) return g.speed === 0 && bufSamples.length > 4 ? "veri gelmiyor" : "hız ölçülüyor…";
  return `takılmadan izlemek için ${bufEtaText(g.eta)} daha`;
}

// Bekleyen taraf "beklemeden devam et" dedi (ya da karşı taraf oynattı):
// eşik bir sonraki gerçek takılmaya kadar aranmaz.
function bufSkipNow() { if (bufSrc) bufSkip = true; }
// Video gerçekten takıldı: eşik yeniden geçerli.
function bufOnStall() { bufSkip = false; }

setInterval(() => {
  const src = bufSrc;
  if (!src) return;
  const now = Date.now();
  bufSamples.push([now, src.progress ? src.progress() : src.have()]);
  while (bufSamples.length > 2 && now - bufSamples[0][0] > BUF_WINDOW_MS) bufSamples.shift();
}, 1000);
