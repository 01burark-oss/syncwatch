// Birlikte başlama: film bu odada henüz hiç oynamadıysa ikiniz de "Hazırım" deyince
// 3-2-1 kendiliğinden başlar. Biri "Hazırım" demeden (perdedeyken) film başlamaz.
//
// Basış bu cihazda tutulur (ilkAt) ve karşı tarafın dosyası açılınca odaya
// {type:"readyAsk", first:true, age} olarak gider; geri sayımı sunucu başlatır.
// Basış 3 dakikada eskir; ekran kapanınca / başka uygulamaya geçilince geri çekilir,
// dönünce (hâlâ yeniyse) yeniden gider. Film bir kez oynadıysa buradaki hiçbir şey
// çalışmaz, eski yol (player.js requestPlay) geçerlidir.
//
// app.js: members, myId, myName, state, ask, connected, fileLoaded, unlocked, myFile,
// sameFile, send. player.js: othersWithFile, renderRoomBar.
"use strict";

const ILK_MS = 180000;
let filmFirst = false; // sunucu: açık dosyaların hiçbiri bu odada henüz oynamadı
let ilkAt = 0;         // "Hazırım"a (ya da oynata) bastığım an; 0 = basılmadı / eskidi
let ilkKey = "";       // hangi dosya için basıldı
let ilkEski = "";      // basışı eskiyen dosya: "Hâlâ orada mısın?"
let ilkOynat = false;  // açıkça oynata basıldı: dosyalar farklı olsa da sor
let ilkSent = 0;
let ilkSoru = false;   // odada açık soru vardı

const ilkFile = () => (myFile ? `${myFile.size}|${myFile.name}` : "");
const ilkAcik = () => filmFirst && connected && fileLoaded && !!state && !state.playing;
// Dosyası açık olan karşı taraf (kendi ikinci cihazın sayılmaz).
const ilkKarsi = () => othersWithFile().filter((m) => m.name !== myName);
const ilkOnay = (id) => !!ask && (ask.id === id || ask.ok.includes(id));

// "Yamur'u", "burak'ı", "Ayşe'yi"
function ilkEk(name) {
  const s = String(name).toLocaleLowerCase("tr");
  const v = s.match(/[aıoueiöü]/g);
  if (!v || !/\p{L}$/u.test(s)) return `${name} kişisini`;
  const ek = { a: "ı", "ı": "ı", o: "u", u: "u", e: "i", i: "i", "ö": "ü", "ü": "ü" }[v[v.length - 1]];
  return `${name}'${/[aıoueiöü]$/.test(s) ? "y" : ""}${ek}`;
}
const ilkAdlar = (list) => [...new Set(list.map((m) => m.name))].map(ilkEk).join(" ve ");

// "Hazırım"a basıldı. Film daha önce oynadıysa false: eski yol işler.
function ilkBas(oynat) {
  ilkAt = Date.now();
  ilkKey = ilkFile();
  ilkEski = "";
  ilkOynat = !!oynat;
  ilkSent = 0;
  ilkBak();
  return ilkAcik();
}

// Oynata basıldı (player.js requestPlay). true: burada karşılandı.
function ilkPlay() {
  if (!ilkAcik()) return false;
  if (!ilkKarsi().length) {
    // Yalnızsın. Kendi öbür cihazında da açıksa ikisi birlikte başlasın, soru sorulmaz.
    if (!othersWithFile().length) return false;
    send({ type: "countdown", position: video.currentTime });
    return true;
  }
  if (!unlocked) $("readyBtn").click(); else ilkBas(true);
  return true;
}

// Odadaki durum değişince ve saniyede bir: basışı odaya bildir ya da geri çek.
function ilkBak() {
  const now = Date.now();
  // İnerken izlemeden asıl dosyaya geçerken izin bir an kalkar; basış yalnız başka dosyada silinir.
  if (ilkAt && fileLoaded && ilkKey !== ilkFile()) ilkAt = 0;
  if (ilkAt && now - ilkAt > ILK_MS) {
    ilkAt = 0;
    if (ilkAcik()) ilkEski = ilkKey;
  }
  if (connected && now - ilkSent > 3000) {
    const mine = ilkOnay(myId);
    const ok = ilkAt && unlocked && ilkAcik() && !document.hidden;
    if (ask && ask.first && mine && !ok) { ilkSent = now; send({ type: "readyCancel" }); }
    else if (ok && !mine) {
      const karsi = ilkKarsi();
      // "Devam et" ile açıldıysa önce kaldığı yere sarılsın (devam.js).
      const sarilacak = typeof cwPending !== "undefined" && cwPending && cwPending.until > now && now - ilkAt < 3000;
      if (ask && !ask.first) { ilkSent = now; send({ type: "readyOk" }); } // sayfasını yenilememiş eski istemci sordu
      else if (!sarilacak && karsi.length && (ask || ilkOynat || karsi.every((m) => sameFile(m.file, myFile)))) {
        ilkSent = now;
        send({ type: "readyAsk", first: true, age: now - ilkAt });
      }
    }
  }
  renderRoomBar();
  renderReadyText();
}
setInterval(() => { if (filmFirst || ilkAt) ilkBak(); }, 1000);
document.addEventListener("visibilitychange", () => { ilkSent = 0; ilkBak(); });

// app.js mesaj döngüsü çağırır (presence / state / ready).
function ilkMesaj(m) {
  if (m.type === "presence") filmFirst = m.first === true;
  // Oynadı: bundan sonrası eski yol. Durum yeniden "hiç oynamadı" olursa presence söyler.
  if (m.type === "state" && m.playing) { filmFirst = false; ilkAt = 0; ilkEski = ""; }
  // Biri sardı ya da odayı aldıysa sunucu soruyu siler; basışım yeniyse az sonra yeniden gitsin.
  if (m.type === "ready") { if (!m.ask && ilkSoru) ilkSent = Date.now() - 2700; ilkSoru = !!m.ask; }
  ilkBak();
}

// Videonun üstündeki satır (player.js renderRoomBar). null: buranın işi değil.
function ilkBar() {
  if (!ilkAcik() || (ask && !ask.first)) return null;
  if (!unlocked) return ask ? { text: "" } : null; // perdedeki yazı söylüyor
  const karsi = ilkKarsi();
  if (ilkAt) {
    if (!karsi.length) {
      const bos = members.filter((m) => m.id !== myId && m.name !== myName);
      return bos.length ? { text: `${ilkAdlar(bos)} bekliyoruz · videosu açık değil` } : null;
    }
    if (!ask && !ilkOynat && !karsi.every((m) => sameFile(m.file, myFile))) return null; // "Hangisini izleyeceksiniz?" soruluyor
    const eksik = karsi.filter((m) => m.away || !karsi.some((x) => x.name === m.name && ilkOnay(x.id)));
    return {
      text: `${ilkAdlar(eksik.length ? eksik : karsi)} bekliyoruz…`,
      btn: "Hemen başlat",
      fn: () => send({ type: "countdown", position: state ? state.position : video.currentTime }),
    };
  }
  const hazir = karsi.filter((m) => ilkOnay(m.id));
  if (hazir.length) return { text: `${hazir[0].name} hazır, seni bekliyor`, btn: "Hazırım", fn: () => ilkBas(true) };
  if (karsi.length && ilkEski && ilkEski === ilkFile()) return { text: "Hâlâ orada mısın?", btn: "Hazırım", fn: () => ilkBas(true) };
  return null;
}

// "Hazırım" düğmesinin altındaki yazı (app.js renderReadyText). "": eski yazı.
function ilkYazi() {
  if (!ilkAcik()) return "";
  const karsi = ilkKarsi();
  const hazir = karsi.find((m) => ilkOnay(m.id));
  if (hazir) return `${hazir.name} hazır · sen de basınca başlıyor`;
  if (!members.some((m) => m.id !== myId && m.name !== myName)) return "";
  if (!karsi.every((m) => sameFile(m.file, myFile))) return "";
  return "İkiniz de basınca film kendiliğinden başlar.";
}
