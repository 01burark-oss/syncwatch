// Davet cevabı: çağırdığın kişi bildirimdeki "10 dakikaya" düğmesine bastıysa, o gelene kadar
// oda başlığında "Karşı taraf bekleniyor" yerine kaç dakikaya geleceği yazar.
// Sunucudan "gelecek" mesajı gelir (worker/index.ts comingSoon); app.js çağırır.
"use strict";

let gelecekler = []; // [{ name, at }], at: sunucu saati (ms)
let gelecekT = 0;

// Oda başlığının yazısı; kimse haber vermediyse boş.
function gelecekYazi() {
  const now = serverNow();
  const g = gelecekler.filter((x) => x.at > now - 5 * 60_000).sort((a, b) => a.at - b.at)[0];
  if (!g) return "";
  const dk = Math.ceil((g.at - now) / 60_000);
  return dk > 0 ? `${g.name} geliyor · ${dk} dk` : `${g.name} birazdan burada`;
}

function onGelecek(m) {
  gelecekler = (Array.isArray(m.items) ? m.items : []).filter((x) => x && x.name && Number(x.at));
  if (m.yeni) toast(`${m.yeni} 10 dakikaya geliyor`);
  clearInterval(gelecekT);
  if (gelecekler.length) {
    gelecekT = setInterval(() => {
      if (connected && !members.some((x) => x.id !== myId)) renderPeople();
      if (!gelecekYazi()) clearInterval(gelecekT);
    }, 15_000);
  }
  renderPeople();
}
