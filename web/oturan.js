// Ön sıradaki siz: oynatıcının sol alt köşesinde ikinizin küçük karakteri
// el ele durur (sağdaki aynalanır, uzanan kollar ortada buluşur). Biri tepki (emoji) attığında karakterler o tepkiye göre hareket eder.
// Odadaki "react" mesajını kullanır; ayrıca bağlantı durumunu (presence, pos) izler.
// Kullandıkları (app.js): $, members, myId, myName, initials,
// hold, serverNow, expectedPosition; player.js: peerPos.
// Çağrılır: app.js renderPeople() -> sitRender(), player.js onReact() -> sitReact(m).
// Hafif tutuldu: yalnızca CSS transform/opacity animasyonu, tepki yokken hiçbir şey çalışmaz.

// Her tepkinin karakterlere etkisi: gönderen ne yapar, öbürü ne yapar.
// me: gönderenin hali, other: öbürünün ona tepkisi (biraz gecikmeyle, başının
// üstünde kendi küçük emojisi oPop ile), box: ikisinin birlikte hareketi.
// saril: birlikte sarılma çizimi varsa "hemen" tek tek tepkinin yerine geçer, "sonra"
// tepkiler bitip yan yana gelince oynar (ağlayanı öbürü sarılarak teselli eder).
const SIT_MOODS = {
  "❤️": { me: "love", other: "love", oPop: "☺️", saril: "hemen", both: "lean", box: "love", fx: ["❤️", "💕", "💖"], n: 9 },
  "😂": { me: "laugh", other: "laugh", oPop: "🤭", box: "laugh", fx: ["HA", "HA", "😂"], n: 7, text: true },
  "😮": { me: "shock", other: "shock", oPop: "😱", fx: ["!", "!", "?!"], n: 5, text: true, bucket: true },
  "😢": { me: "sad", other: "comfort", oPop: "🤗", saril: "sonra", box: "sad", cloud: true },
  "😡": { me: "angry", other: "startle", oPop: "😳", fx: ["💢", "💢"], n: 3, steam: true },
  "👍": { me: "nod", other: "nod", oPop: "👌", box: "hop", fx: ["✨", "⭐"], n: 6 },
  "🔥": { me: "hype", other: "hype", oPop: "😎", box: "hype", fx: ["🔥", "🔥", "✨"], n: 10 },
  "🍿": { me: "throw", other: "catch", oPop: "😋", box: "hop" },
};

function sitBox() {
  let box = $("sitBox");
  if (!box) {
    box = document.createElement("div");
    box.id = "sitBox";
    box.className = "sitBox";
    box.setAttribute("aria-hidden", "true");
    const wrap = $("videoWrap");
    wrap.insertBefore(box, $("camLayer"));
    // Hangi hareket başlarsa başlasın (tepki, yaslanma, kopma, yürüme) çift çizimi
    // ekrana çizilmeden önce bırakılır; hepsi bitince geri gelir.
    // Film açılıp kutu ilk kez görününce ölçüler ve birlikte giriş (sitGirisBak).
    new ResizeObserver(() => { sitHands(); sitCiftBak(); }).observe(box);
    new MutationObserver(sitCiftBak).observe(box, { attributes: true, attributeFilter: ["class", "data-mood"], subtree: true });
  }
  return box;
}

// Hazır çizilmiş karakterler (ör. fotoğraftan çizdirilen piksel sanat):
// web/avatarlar/liste.json  {"hesapadı": {"normal": "x.png", "gulme": "...", ...,
//   "seq": {"kizgin": {"src": "x-kizgin-anim.png", "n": 8, "fps": 10, "loop": 1}}}}
// seq: o tepki için kare kare animasyon (kareler tek şeritte yan yana, normal kareyle aynı boyda).
// "order": [0,1,2,3,4,3,4] gibi kare sırası (0 tabanlı); yoksa 0..n-1.
// "yurume": sağa bakan yerinde yürüme şeridi; "loop": true (gelip giderken sürekli döner),
// "hiz": saniyede karakter boyunun kaçı kadar kayar (ayaklar yerde kaymasın).
// "cak": çak şeridi (resmin sağındaki kol kalkar, 4. karede vurur); yoksa "mutlu" oynar.
// "yaslan": omzuna yaslanma; "giris" bir kez, sonra "order" bırakılana kadar döner,
// bitince "cikis" (yoksa girişin tersi). Bkz. sitYaslan.
// "boy": resmin boy çarpanı (ikisinin boy farkı çift çizimindekiyle aynı olsun);
// "orta": normal karede ayakların ortası (soldan oran).
// Ayrıca "ciftler": iki kişinin el ele çizildiği boşta şeritleri, bkz. sitCift.
// Hesap adı küçük harfle anahtardır. Olmayan ifade için "normal" kullanılır.
// Listede olmayan hesabın karakteri hiç görünmez; odadaki çizimi olan tek başına durur.
const SIT_FRAME = { giris: "mutlu", cak: "cak", shy: "utanma", love: "mutlu", comfort: "normal", laugh: "gulme", shock: "sasirma", sad: "uzgun", angry: "kizgin", nod: "mutlu", hype: "mutlu", catch: "mutlu", throw: "normal", startle: "sasirma", idle: "bos" };
let sitList = null;
fetch("avatarlar/liste.json", { cache: "no-cache" })
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then((d) => {
    sitList = d && typeof d === "object" ? d : {};
    for (const k of Object.keys(sitList)) for (const f of Object.values(sitList[k] || {})) if (typeof f === "string" && f.endsWith(".png")) { const i = new Image(); i.src = "avatarlar/" + f; }
    const box = document.getElementById("sitBox");
    if (box) { box.textContent = ""; sitRender(); }
    sitPreloadSeq();
  });
function sitFrames(name) {
  const k = (name || "").toLocaleLowerCase("tr");
  const f = sitList && sitList[k];
  return f && f.normal ? f : null;
}

function sitChar(box, id, name, self) {
  let el = box.querySelector(`.sitAv[data-id="${CSS.escape(id)}"]`);
  if (!el) {
    el = document.createElement("div");
    el.className = "sitAv" + (self ? " self" : "");
    el.dataset.id = id;
    el.dataset.n = name || "?";
    const fr = sitFrames(name);
    el.classList.add("img");
    if (fr.boy) el.style.setProperty("--boy", fr.boy);
    const im = document.createElement("img");
    im.className = "sitImg";
    im.alt = "";
    im.src = "avatarlar/" + fr.normal;
    im.addEventListener("load", () => {
      // Yeni gelenin resmi inince kendi karakterin yana kayar (atlamasın).
      const s = !self && box.querySelector(".sitAv.self"), x = s && box._selfX;
      sitHands();
      if (s && x != null) sitKay(s, x);
      if (el._giris) { el._giris = false; sitEnter(el); }
    }, { once: true });
    el.appendChild(im);
    el._yeni = true;
    const tag = document.createElement("span");
    tag.className = "sitTag";
    el.appendChild(tag);
  }
  if (el._yeni && sitTalk.get(id) && sitTalk.get(id).shown) requestAnimationFrame(() => sitTalkShow(id, true));
  el.querySelector(".sitTag").textContent = self ? "Sen" : initials(name || "?");
  el.title = self ? "Sen" : name;
  return el;
}

// Odada kim varsa: karşı taraf solda, sen sağda (yan yana oturuyorsunuz).
function sitRender() {
  if (typeof members === "undefined" || !$("videoWrap")) return;
  const box = sitBox();
  if (!sitOn) { box.classList.remove("on", "duo"); sitCiftBak(); return; }
  const me = members.find((m) => m.id === myId);
  // Yalnız kendi çizimi olan hesaplar (liste.json) görünür.
  const digerleri = members.filter((m) => m.id !== myId && sitFrames(m.name));
  const other = digerleri.find((m) => !m.away) || digerleri[0];
  const want = [];
  // Biri gelip gidince kendi karakterin yer değiştirir: atlamasın, kaysın (aşağıda).
  const selfOld = box.classList.contains("on") && box.querySelector(".sitAv.self");
  const selfX = selfOld ? selfOld.getBoundingClientRect().left : null;
  // Odaya yeni giren karşı taraf kendi tarafından yürüyerek gelir (olmazsa "mutlu"
  // şeridiyle belirir); ilk açılışta odada olanlar ve kendi girişin değil.
  sitGirisBak(box); // köşede yalnızken görünüyorsan birlikte giriş hakkı biter
  if (typeof roomId !== "undefined" && sitOda !== roomId) { sitOda = roomId; sitGirisBekle = !!roomId; }
  if (!members.length) sitKnown = null;
  else if (!sitKnown) sitKnown = new Set(members.map((m) => m.id));
  if (sitKnown) for (const id of [...sitKnown]) if (!members.some((m) => m.id === id)) sitKnown.delete(id); // çıkan dönerse yine yürüsün
  if (other) {
    const el = sitChar(box, other.id, other.name, false);
    if (el._cikis) sitYuruDur(el); // giderken geri döndü
    if (el._yeni && !sitKnown.has(other.id)) {
      el.classList.add("giris");
      setTimeout(() => { if (!el._girdi) { el._girdi = true; el.classList.remove("giris"); } }, 3000); // resim hiç yüklenmezse de görünsün
      if (el.classList.contains("img") && !el.querySelector(".sitImg").complete) el._giris = true;
      else requestAnimationFrame(() => sitEnter(el));
    }
    want.push(el);
  }
  // Odadan çıkan karşı taraf yürüyerek kendi tarafından çıkar, sonra kaybolur.
  let cikan = null;
  if (!other && members.length) {
    const eski = [...box.querySelectorAll(".sitAv:not(.self)")].find((x) => x._cikis || (x.dataset.id === sitOtherId && sitYuruHazir(x)));
    if (eski) { cikan = eski._cikis ? null : eski; want.push(eski); }
  }
  for (const x of box.querySelectorAll(".sitAv")) if (x._cikis && !want.includes(x)) sitYuruDur(x);
  if (sitKnown) for (const m of members) sitKnown.add(m.id);
  sitOtherId = other ? other.id : "";
  const benimAd = (me && me.name) || myName;
  if (myId && sitFrames(benimAd)) want.push(sitChar(box, myId, benimAd, true));
  for (const el of [...box.children]) if (!want.includes(el) && !el.classList.contains("sitCift")) el.remove();
  want.forEach((el, i) => { if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null); });
  for (const el of want) el._yeni = false;
  box.classList.toggle("on", want.length > 0);
  box.classList.toggle("duo", want.length > 1);
  if (want.length < 2) sitApartReset(box);
  sitLeanApply("");
  sitHands();
  if (selfX != null) sitKay(selfOld, selfX);
  const selfNow = box.querySelector(".sitAv.self");
  box._selfX = selfNow && box.classList.contains("on") ? selfNow.getBoundingClientRect().left : null;
  if (cikan) {
    cikan._cikis = true;
    const bitti = () => {
      const s = box.querySelector(".sitAv.self"), x = s && s.getBoundingClientRect().left;
      cikan._cikis = false; cikan.remove(); sitRender();
      if (s) sitKay(s, x);
    };
    if (!sitYuru(cikan, false, bitti)) { bitti(); return; }
  }
  // Odadakilerin animasyon şeritleri ilk tepkiden önce insin.
  for (const el of want) {
    const f = sitFrames(el.dataset.n);
    if (f && f.seq) for (const v of Object.values(f.seq)) if (v && v.src) sitStrip(v.src);
  }
}

// Hazır çizimlerde boşta duran karede uzanan elin ucu resmin "el" oranındadır
// (soldan); sağdaki aynalı. İkinciyi elleri buluşacak kadar sola çeker.
function sitHands() {
  const box = document.getElementById("sitBox");
  if (!box) return;
  const [a, b] = box.querySelectorAll(".sitAv");
  if (!a || !b) return;
  const fa = sitFrames(a.dataset.n), fb = sitFrames(b.dataset.n);
  const ia = a.querySelector(".sitImg"), ib = b.querySelector(".sitImg");
  if (!fa || !fb || !ia || !ib || !ia.offsetWidth || !ib.offsetWidth) { b.style.removeProperty("--hold"); return; }
  const hold = -((1 - (fa.el || 0.85)) * ia.offsetWidth + (1 - (fb.el || 0.85)) * ib.offsetWidth) - 2;
  b.style.setProperty("--hold", Math.round(hold) + "px");
  sitCiftYer(box, a, b, fa, fb, ia, ib);
  sitCiftBak();
}
addEventListener("resize", () => sitHands());

// ---------- El ele çift çizimi ----------
// İkisinin elleri kenetli, tek resimde çizildiği boşta şeridi. liste.json:
//   "ciftler": [{ "sol": "yamur", "sag": "buwwak", "src", "n", "fps", "order", "kisa",
//                 "oran": kare eni / boyu, "orta": [soldakinin, sağdakinin ayak ortası (enin oranı)],
//                 "yasla": { "yamur": { "src", "n", "fps", "giris", "order", "cikis" }, ... },
//                 "sokul": { ... },
//                 "saril": { "src", "n", "fps", "order" },
//                 "yuru": { "yamur": { "src", "n", "fps", "order", "hiz" }, ... } }]
// "yasla": o kişinin ötekinin omzuna yaslandığı, yine kenetli elli birlikte çizim (sitCiftHal). "sokul": baş başa
// (ikisi birden basılı ya da sessiz sahne). "saril": sarılma, bir kez oynar (sitSaril).
// "cak": el çakma, bir kez oynar ("vurus": ellerin değdiği kare, emoji o an patlar).
// "yuru": el ele sağa yürüme; anahtar solda duran kişidir, bunlar aynalanmaz (sitGirisBak).
// Yerler ters ise (ör. Yamur kendi ekranında sağda) aynı şerit aynalanır.
// Boştayken kutu önce "yakin" olur (tek çizimler çiftteki yerlerine kayar), yerlerine
// varınca "cift" (tek çizimler gizlenir, çift görünür). Bir hareket başlayınca ikisi de
// kalkar: tek çizimler aynı yerde belirip oradan ayrılır, böylece geçişte sıçrama olmaz.
const SIT_YAKIN_MS = 460; // oturan.css'teki margin/translate geçişinden uzun
function sitCift(a, b) {
  const liste = sitList && sitList.ciftler;
  if (!Array.isArray(liste) || !a || !b) return null;
  const x = (a.dataset.n || "").toLocaleLowerCase("tr"), y = (b.dataset.n || "").toLocaleLowerCase("tr");
  for (const c of liste) {
    if (c.sol === x && c.sag === y) return { c, ters: false };
    if (c.sol === y && c.sag === x) return { c, ters: true };
  }
  return null;
}
// Çift resmini, soldaki tek çizimin ayağı çifttekiyle üst üste gelecek şekilde koyar;
// sağdakinin çiftteki yerine kayması için --cift boşluğunu hesaplar.
function sitCiftYer(box, a, b, fa, fb, ia, ib) {
  const bul = sitCift(a, b);
  let el = box.querySelector(".sitCift");
  if (!bul) { if (el) el.remove(); return; }
  const { c, ters } = bul;
  if (!el) { el = document.createElement("div"); el.className = "sitCift"; box.appendChild(el); }
  if (el._c !== c) {
    el._c = c;
    sitCiftGoster(el, c, 0);
    const pic = sitStrip(c.src);
    if (!pic.complete) pic.addEventListener("load", sitCiftBak, { once: true });
    for (const y of [...Object.values(c.yasla || {}), c.sokul, c.saril, c.cak, sitCiftYuru(a, b)]) if (y) sitStrip(y.src);
  }
  el._ters = ters;
  sitCiftAyna(el);
  const H = ia.offsetHeight / (fa.boy || 1), W = H * c.oran;
  const sol = ters ? 1 - c.orta[1] : c.orta[0], sag = ters ? 1 - c.orta[0] : c.orta[1];
  const ayakA = (fa.orta || 0.5) * ia.offsetWidth, ayakB = (1 - (fb.orta || 0.5)) * ib.offsetWidth; // sağdaki aynalı
  el.style.width = W + "px";
  el.style.height = H + "px";
  el.style.left = ayakA - sol * W + "px";
  b.style.setProperty("--cift", ayakA + (sag - sol) * W - ayakB - ia.offsetWidth + "px");
}
function sitCiftUygun(box) {
  if (!sitOn || !box.classList.contains("duo")) return false;
  if (["apart", "kopuk", "lean", "basbasa"].some((k) => box.classList.contains(k))) return false;
  if (box.classList.contains("sokul") && !sitCiftYaslar(box)) return false;
  const el = box.querySelector(".sitCift"), els = [...box.querySelectorAll(".sitAv")];
  if (!el || !el._c || els.length !== 2 || !sitCift(els[0], els[1])) return false;
  const pic = sitStrip(el._c.src);
  if (!pic.complete || !pic.naturalWidth) return false;
  return els.every((x) => !x.dataset.mood && !["seq", "giris", "yasla"].some((k) => x.classList.contains(k)));
}
function sitCiftBak() {
  const box = document.getElementById("sitBox");
  if (!box) return;
  if (sitGirisBak(box)) return;
  const uygun = sitCiftUygun(box);
  // Sınıflar yalnız değişince yazılır (gözlemci kendini tetiklemesin).
  if (uygun !== box.classList.contains("yakin")) {
    clearTimeout(box._ciftT);
    if (uygun) {
      box.classList.add("yakin");
      box._ciftT = setTimeout(() => { if (sitCiftUygun(box)) box.classList.add("cift"); }, SIT_YAKIN_MS);
    } else box.classList.remove("yakin", "cift");
  }
  sitCiftHal(box);
}
// Yerler tersse çift resmi aynalanır; yürüme iki diziliş için ayrı çizildiğinden aynalanmaz.
function sitCiftAyna(el) {
  const yuru = el._c && Object.values(el._c.yuru || {}).includes(el._sq), t = !!el._ters && !yuru;
  if (el.classList.contains("ters") !== t) el.classList.toggle("ters", t);
}
// Çift resminde sq şeridinin k. karesini gösterir.
function sitCiftGoster(el, sq, k) {
  const n = sq.n || 8;
  if (el._sq !== sq) {
    el._sq = sq;
    el.style.backgroundImage = `url("avatarlar/${sq.src}")`;
    el.style.backgroundSize = `${n * 100}% 100%`;
    sitCiftAyna(el);
  }
  el.style.backgroundPosition = `${(k / (n - 1)) * 100}% 0`;
}
// Kareleri bir kez oynatır; bitince son() çağrılır.
function sitCiftKare(box, sq, order, son) {
  const el = box.querySelector(".sitCift");
  clearInterval(box._ciftI);
  if (!el) return;
  let k = 0;
  const tick = () => {
    if (k >= order.length) { clearInterval(box._ciftI); son(); return; }
    box._ciftK = order[k++];
    sitCiftGoster(el, sq, box._ciftK);
  };
  box._ciftI = setInterval(tick, 1000 / (sq.fps || 5));
  tick();
}
function sitCiftDur(box) {
  const el = box.querySelector(".sitCift");
  clearInterval(box._ciftI);
  box._ciftY = null;
  if (box._yuruA) { box._yuruA.onfinish = null; box._yuruA.cancel(); box._yuruA = null; }
  if (el && el._c) sitCiftGoster(el, el._c, 0);
}
// Bu ikilinin birlikte yaslanma çizimi hazır mı? Hazırsa omza yaslanma, baş başa ve
// sahnedeki sokulma tek tek şeritler yerine bununla oynar.
function sitCiftYaslar(box) {
  const el = box.querySelector(".sitCift"), els = box.querySelectorAll(".sitAv");
  if (!el || !el._c || !el._c.yasla || !box.classList.contains("duo") || !sitCift(els[0], els[1])) return null;
  const hazir = [el._c, ...Object.values(el._c.yasla), el._c.sokul].every((x) => { if (!x) return true; const p = sitStrip(x.src); return p.complete && p.naturalWidth; });
  return hazir ? el._c.yasla : null;
}
// Şimdi oynaması gereken yaslanma: biri basılıysa onun "yasla" şeridi, ikisi birden
// basılıysa ya da sessiz sahnede baş başa "sokul" şeridi.
function sitCiftIstek(box) {
  const y = sitCiftYaslar(box);
  if (!y) return null;
  const yaslanan = [...sitLeaners.keys()].map((id) => box.querySelector(`.sitAv[data-id="${CSS.escape(id)}"]`))
    .map((el) => el && y[(el.dataset.n || "").toLocaleLowerCase("tr")]).filter(Boolean);
  if (yaslanan.length > 1 || (!yaslanan.length && box.classList.contains("sokul"))) return box.querySelector(".sitCift")._c.sokul || yaslanan[0] || Object.values(y)[0];
  return yaslanan[0] || null;
}
// Çift görünürken: yaslanma başlayınca "giris" bir kez, sonra "order" döner, bırakınca
// "cikis" ve boştaki ilk kare. Çift gizlenince (tepki vb.) hepsi durur, dönünce yeniden başlar.
function sitCiftHal(box) {
  if (!box.classList.contains("cift")) { if (box._ciftI || box._ciftY) { sitCiftDur(box); box._ciftI = 0; } return; }
  const y = box._ciftY;
  if (y && (y.saril || y.yuru)) return; // sarılma/yürüme bitince kendisi yeniden bakar
  const sar = (box._ciftSaril || 0) > Date.now() && sitSarilSq(box, box._ciftAd);
  if (sar) {
    box._ciftSaril = 0;
    box._ciftY = { sq: sar, saril: true };
    sitSarilOyna(box, sar, sar.order);
    return;
  }
  const sq = sitCiftIstek(box);
  if (sq && (!y || y.cikis)) {
    // Çıkarken yeniden yaslanırsa bulunduğu kareden sürer.
    const g = sq.giris || [], at = y ? g.indexOf(box._ciftK) : -1;
    box._ciftY = { sq, cikis: false };
    const don = () => sitCiftKare(box, sq, sq.order, don);
    sitCiftKare(box, sq, g.slice(at + 1).concat(sq.order), don);
  } else if (sq && y.sq !== sq) {
    // Biri yaslanırken öteki de yaslandı (ya da biri bıraktı): baş zaten omuzda, doğrudan geç.
    y.sq = sq;
    const don = () => sitCiftKare(box, sq, sq.order, don);
    don();
  } else if (!sq && y && !y.cikis) {
    y.cikis = true;
    const g = y.sq.giris || [], at = g.indexOf(box._ciftK);
    sitCiftKare(box, y.sq, at >= 0 ? g.slice(0, at).reverse() : y.sq.cikis || [...g].reverse(), () => { sitCiftDur(box); sitCiftHal(box); });
  }
}

// ---------- El ele geliş ----------
// Odada ikiniz varken film ilk açıldığında (köşe ilk kez görününce) ikisi soldan el ele
// yürüyerek köşeye gelir. Oda başına bir kez; sen köşedeyken sonradan gelen eskisi gibi
// tek başına yürür (sitYuru). Az hareket, hafif kip ve TV'de yok.
let sitOda = "", sitGirisBekle = false;
function sitCiftYuru(a, b) {
  const bul = sitCift(a, b);
  return (bul && bul.c.yuru && bul.c.yuru[(a.dataset.n || "").toLocaleLowerCase("tr")]) || null;
}
// Oynatıcı film açılış görseli ya da "Hazırım" ekranıyla örtülü mü?
function sitOrtulu() {
  return !fileLoaded || !$("readyOverlay").hidden || $("videoWrap").classList.contains("acOn");
}
// Örtü kalkınca bekleyen giriş başlasın.
{
  const g = new MutationObserver(() => { const box = document.getElementById("sitBox"); if (box && sitGirisBekle) sitCiftBak(); });
  g.observe($("readyOverlay"), { attributes: true, attributeFilter: ["hidden"] });
  g.observe($("videoWrap"), { attributes: true, attributeFilter: ["class"] });
}
// Bekleyen giriş varsa başlatır. true: ekran örtülü ya da çizimler iniyor, kutu gizli bekliyor.
function sitGirisBak(box) {
  if (!sitGirisBekle || !sitOn || !members.length || !box.getClientRects().length) return false;
  const vazgec = () => { sitGirisBekle = false; clearTimeout(box._bekleT); box._bekleT = 0; box.classList.remove("bekle"); return false; };
  const [a, b] = box.querySelectorAll(".sitAv"), sq = b && sitCiftYuru(a, b);
  if (!b && sitOrtulu()) return false; // "Hazırım" ekranındayken henüz köşede sayılmaz
  if (!sq || !sitYuruKipGenel()) return vazgec();
  // Sınıf yalnız yokken yazılır (gözlemci kendini tetiklemesin).
  const bekle = () => { if (!box.classList.contains("bekle")) box.classList.add("bekle"); return true; };
  if (sitOrtulu()) return bekle();
  const pic = sitStrip(sq.src);
  if (!sitCiftUygun(box) || !pic.complete || !pic.naturalWidth) {
    if (box._bekleT) return bekle();
    pic.addEventListener("load", sitCiftBak, { once: true });
    box._bekleT = setTimeout(() => { vazgec(); sitCiftBak(); }, 1500);
    return bekle();
  }
  vazgec();
  sitBeraberGel(box, sq);
  return false;
}
function sitBeraberGel(box, sq) {
  const H = box.querySelector(".sitCift").offsetHeight, wrap = document.getElementById("videoWrap");
  const edge = box.getBoundingClientRect().right - wrap.getBoundingClientRect().left;
  const speed = H * (sq.hiz || 0.85), dur = Math.min(2200, Math.max(1400, (edge / speed) * 1000));
  if (!sitClaim("elele", dur + 400)) return;
  clearTimeout(box._ciftT);
  box.classList.add("yakin", "cift");
  sitCiftDur(box);
  box._ciftY = { sq, yuru: true };
  const don = () => sitCiftKare(box, sq, sq.order, don);
  don();
  const off = `translateX(${-Math.round(speed * dur / 1000)}px)`;
  const a = box.animate([{ transform: off, opacity: 0 }, { opacity: 1, offset: 0.12 }, { transform: "none" }], { duration: dur, easing: "linear" });
  box._yuruA = a;
  a.onfinish = () => { sitCiftDur(box); sitHeart(box); sitCiftHal(box); };
}

// ---------- Sarılma ----------
// İkisinin birlikte sarılma çizimi hazırsa şeridi, değilse (kopuk, yürüyor, inmemiş) null.
function sitSarilSq(box, ad = "saril") {
  const el = box.querySelector(".sitCift"), els = [...box.querySelectorAll(".sitAv")];
  const sq = el && el._c && el._c[ad];
  if (!sq || !box.classList.contains("duo") || box.classList.contains("kopuk") || !sitCift(els[0], els[1])) return null;
  if (els.some((x) => x._yuru || x.classList.contains("giris"))) return null;
  return [el._c, sq].every((x) => { const p = sitStrip(x.src); return p.complete && p.naturalWidth; }) ? sq : null;
}
function sitSarilOyna(box, sq, order) {
  const v = sq.vurus == null ? -1 : order.indexOf(sq.vurus);
  if (v > 0) { // vuruş karesine gelince beklenen patlama
    sitCiftKare(box, sq, order.slice(0, v), () => {
      sitCiftKare(box, sq, order.slice(v), () => { sitCiftDur(box); sitCiftHal(box); });
      const f = box._vurus; box._vurus = null;
      if (f) f();
    });
    return;
  }
  sitCiftKare(box, sq, order, () => { sitCiftDur(box); sitCiftHal(box); });
}
// Hemen sarılırlar: süren tepkiler kesilir, uzaktalarsa önce yan yana kayarlar.
// Zaten sarılıyorlarsa bırakmaz, sarılmayı uzatırlar.
function sitSaril(box, ad = "saril") {
  for (const el of box.querySelectorAll(".sitAv")) { clearTimeout(el._sitD); sitActBitir(el); }
  clearTimeout(box._apT); clearTimeout(box._fxT); clearTimeout(box._leanT);
  box.classList.remove("apart", "lean");
  if (box.dataset.fx) box.classList.remove("fx-" + box.dataset.fx);
  const y = box._ciftY;
  if (y && y.saril) {
    const sq = sitSarilSq(box, ad);
    if (!sq) return;
    if (ad !== "saril" || y.sq !== sq) { y.sq = sq; sitSarilOyna(box, sq, sq.order); return; }
    const k = box._ciftK, o = y.sq.order; // 1-2 yaklaşma, 3-5 sarılı, 6-7 ayrılma
    sitSarilOyna(box, y.sq, o.slice(o.indexOf(k >= 6 ? 2 : k >= 3 ? 4 : k + 1)));
    return;
  }
  box._ciftAd = ad;
  box._ciftSaril = Date.now() + 2500;
  sitCiftBak();
}
// Süren tek kişilik tepkiyi hemen bitirir, normal kareye döner.
function sitActBitir(el) {
  if (el._yuru) return;
  sitYaslanDur(el, true);
  clearTimeout(el._sitT); clearInterval(el._seqI);
  el.querySelectorAll(".sitSeq").forEach((x) => x.remove());
  el.classList.remove("seq");
  el.dataset.mood = "";
  const im = el.querySelector(".sitImg"), fr = sitFrames(el.dataset.n);
  if (im && fr) im.src = "avatarlar/" + fr.normal;
}

// Şeridi olmayan hareketin yerine geçen (ör. çak şeridi yoksa mutlu).
const SIT_YEDEK = { cak: "mutlu" };
function sitAct(el, mood, ms) {
  if (!el || el._yuru) return; // yürürken tepki vermez
  sitYaslanDur(el, true); // yaslanırken tepki gelirse önce tepki, sonra yine yaslanır (aşağıda)
  clearTimeout(el._sitT);
  el.dataset.mood = "";
  void el.offsetWidth; // aynı tepki arka arkaya gelirse animasyon baştan başlasın
  el.dataset.mood = mood;
  const im = el.querySelector(".sitImg"), fr = im && sitFrames(el.dataset.n);
  let key = SIT_FRAME[mood];
  if (fr && !(fr.seq && fr.seq[key]) && !fr[key] && SIT_YEDEK[key]) key = SIT_YEDEK[key];
  const sq = fr && fr.seq && fr.seq[key];
  clearInterval(el._seqI);
  let seqEl = el.querySelector(".sitSeq");
  if (seqEl) seqEl.remove();
  el.classList.remove("seq");
  const pic = sq && sq.src && sitStrip(sq.src);
  if (sq && im.offsetWidth && pic.complete && pic.naturalWidth) {
    // Kare kare animasyon: tek şerit resim (kareler yan yana), CSS steps() ile oynar.
    // Kareler sırayla JS ile değiştirilir; "order" verilirse kareler o sırayla
    // (tekrarlı) oynar, ör. ayağını 4 kez vurması için 3,4,3,4...
    const n = sq.n || 8, fps = sq.fps || 10, loops = sq.loop || 1;
    let order = Array.isArray(sq.order) && sq.order.length ? sq.order : [...Array(n).keys()];
    if (loops > 1) order = [].concat(...Array(loops).fill(order));
    const dur = order.length / fps;
    seqEl = document.createElement("div");
    seqEl.className = "sitSeq";
    // pad: [üst, yan] şeridin normal kareden ne kadar büyük olduğu (zıplayan, yere düşen kova vb. için)
    const [pt, ps] = Array.isArray(sq.pad) ? sq.pad : [0, 0];
    seqEl.style.width = im.offsetWidth * (1 + 2 * ps) + "px";
    seqEl.style.height = im.offsetHeight * (1 + pt) + "px";
    seqEl.style.left = -im.offsetWidth * ps + "px";
    seqEl.style.top = -im.offsetHeight * pt + "px";
    seqEl.style.backgroundImage = `url("avatarlar/${sq.src}")`;
    seqEl.style.backgroundSize = `${n * 100}% 100%`;
    const show = (k) => { seqEl.style.backgroundPosition = `${n > 1 ? (k / (n - 1)) * 100 : 0}% 0`; };
    show(order[0]);
    let step = 0;
    el._seqI = setInterval(() => {
      step++;
      if (step >= order.length) { clearInterval(el._seqI); return; }
      show(order[step]);
    }, 1000 / fps);
    el.classList.add("seq");
    el.insertBefore(seqEl, im);
    ms = Math.max(ms, dur * 1000 + (sq.hold || 0));
  } else if (fr) im.src = "avatarlar/" + (fr[key] || fr.normal);
  el._sitT = setTimeout(() => {
    clearInterval(el._seqI);
    el.dataset.mood = "";
    el.classList.remove("seq");
    const q = el.querySelector(".sitSeq");
    if (q) q.remove();
    if (fr) im.src = "avatarlar/" + fr.normal;
    const kutu = document.getElementById("sitBox");
    if (sitLeaners.has(el.dataset.id) && !(kutu && sitCiftYaslar(kutu))) sitYaslan(el, true, true);
  }, ms);
}

// Boşta: hazır çizimin "bos" animasyonu varsa (nefes alma, göz kırpma) birkaç
// saniyede bir bir kez oynar; tepki sırasında ya da video arkada değilken oynamaz.
function sitIdleLoop() {
  setTimeout(() => {
    const box = document.getElementById("sitBox");
    if (box && box.classList.contains("on") && !document.hidden && !box.classList.contains("apart") && !sitHigher(0)) {
      const cift = box.querySelector(".sitCift");
      if (box.classList.contains("cift") && cift) {
        // El ele çizim: bazen yalnız göz kırparlar, bazen birbirlerine bakıp gülümserler.
        const c = cift._c;
        if (!box._ciftY) sitCiftKare(box, c, (Math.random() < 0.4 && c.kisa) || c.order || [...Array(c.n || 8).keys()], () => sitCiftDur(box));
      } else if (!box.classList.contains("yakin")) for (const el of box.querySelectorAll(".sitAv.img")) {
        // Bağlantısı takılan karşı taraf soluk ve hareketsiz bekler.
        if (box.classList.contains("kopuk") && !el.classList.contains("self")) continue;
        const fr = sitFrames(el.dataset.n);
        if (!el.dataset.mood && fr && fr.seq && fr.seq.bos && Math.random() < 0.7) sitAct(el, "idle", 0);
      }
    }
    sitIdleLoop();
  }, 4000 + Math.random() * 4000);
}
sitIdleLoop();

// Animasyon şeritlerini odada boş bir anda önceden indir (ilk tepkide beklemesin).
// Şeritler bir kez indirilir; inmemiş şerit oynatılmaz (yoksa karakter bir an
// kaybolurdu), o tepkide tek kare gösterilir.
const sitStrips = {};
function sitStrip(src) {
  let i = sitStrips[src];
  if (!i) { i = sitStrips[src] = new Image(); i.decoding = "async"; i.src = "avatarlar/" + src; }
  return i;
}
function sitPreloadSeq() {
  if (!sitList) return;
  // Odadakilerinkini hemen, kalanları boşta.
  const box = document.getElementById("sitBox");
  const here = box ? [...box.querySelectorAll(".sitAv")].map((x) => (x.dataset.n || "").toLocaleLowerCase("tr")) : [];
  const warm = (k) => { for (const v of Object.values((sitList[k] || {}).seq || {})) if (v && v.src) sitStrip(v.src); };
  here.forEach(warm);
  const go = () => Object.keys(sitList).forEach(warm);
  setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(go) : go()), 3000);
}

// Karakterin başının üstünde küçük emoji.
function sitPop(el, emoji) {
  const p = document.createElement("span");
  p.className = "sitPop";
  p.textContent = emoji;
  el.appendChild(p);
  setTimeout(() => p.remove(), 1500);
}

// Mısır: atanın elinden öbürüne doğru birkaç tane uçar.
function sitPopcorn(from, to) {
  const box = $("sitBox");
  if (!box || !from) return;
  const dir = to ? (to.offsetLeft > from.offsetLeft ? 1 : -1) : 1;
  const dist = to ? Math.abs(to.offsetLeft - from.offsetLeft) : 40;
  for (let i = 0; i < 9; i++) {
    const k = document.createElement("span");
    k.className = "sitCorn";
    k.textContent = "🍿";
    k.style.left = from.offsetLeft + from.offsetWidth / 2 + "px";
    k.style.setProperty("--dx", dir * (dist * (0.6 + Math.random() * 0.8)) + "px");
    k.style.setProperty("--up", -(18 + Math.random() * 30) + "px");
    k.style.animationDelay = i * 60 + "ms";
    box.appendChild(k);
    setTimeout(() => k.remove(), 1300 + i * 60);
  }
}

function sitReact(m) {
  if (!m || !m.emoji || !sitOn) return;
  const box = $("sitBox");
  if (!box || !box.classList.contains("on")) sitRender();
  const b = $("sitBox");
  if (!b) return;
  const sender = b.querySelector(`.sitAv[data-id="${CSS.escape(m.fromId || "")}"]`);
  const others = [...b.querySelectorAll(".sitAv")].filter((x) => x !== sender);
  const map = SIT_MOODS[m.emoji] || { me: "nod", other: "nod" };
  if (b.classList.contains("bekle")) return;
  if (b._ciftY && b._ciftY.yuru) { // el ele yürürken tepki vermez, emojisi başının üstünde çıkar
    if (sender) sitPop(sender, m.emoji);
    return;
  }
  const saril = map.saril && sitSarilSq(b) ? map.saril : "";
  b._ciftSaril = 0;
  b._vurus = null; // yeni tepki bekleyen çakı keser
  if (saril === "hemen") {
    sitClaim("emoji", 3800, m.emoji);
    if (sender) sitPop(sender, m.emoji);
    sitSaril(b);
    for (const o of others) if (map.oPop) o._sitD = setTimeout(() => sitPop(o, map.oPop), sender ? 380 : 0);
    if (map.fx) sitBurst(b, map.fx, map.n || 6, !!map.text);
    return;
  }
  // Emoji tepkisi en öncelikli harekettir: süren daha düşük hareketleri keser.
  sitClaim("emoji", 2300, m.emoji);
  if (sender) { sitAct(sender, map.me, 2000); sitPop(sender, m.emoji); }
  // Öbürü önce bir an ona bakar, sonra tepkisini verir.
  for (const o of others) {
    clearTimeout(o._sitD);
    o._sitD = setTimeout(() => {
      sitAct(o, map.other, 1700);
      if (map.oPop) sitPop(o, map.oPop);
    }, sender ? 380 : 0);
  }
  if (saril === "sonra") {
    sitClaim("emoji", 6300, m.emoji);
    b._ciftAd = "saril";
    b._ciftSaril = Date.now() + 5000; // yan yana gelince (sitCiftHal)
  }
  if (map.both === "lean") {
    b.classList.remove("lean"); void b.offsetWidth; b.classList.add("lean");
    clearTimeout(b._leanT);
    b._leanT = setTimeout(() => b.classList.remove("lean"), 2200);
  }
  if (m.emoji === "🍿") sitPopcorn(sender, others[0]);
  // Tepki sırasında eller bırakılır, her biri kendi başına hareket eder; sonra yine el ele.
  b.classList.add("apart");
  clearTimeout(b._apT);
  b._apT = setTimeout(() => b.classList.remove("apart"), 2300);
  if (map.box && !(sender && sender.classList.contains("seq"))) {
    b.classList.remove("fx-" + b.dataset.fx);
    void b.offsetWidth;
    b.dataset.fx = map.box;
    b.classList.add("fx-" + map.box);
    clearTimeout(b._fxT);
    b._fxT = setTimeout(() => b.classList.remove("fx-" + map.box), 2000);
  }
  if (map.fx) sitBurst(b, map.fx, map.n || 6, !!map.text);
  if (map.cloud && sender) sitCloud(sender);
  const drawn = sender && sitFrames(sender.dataset.n);
  if (map.steam && sender && !(drawn && (drawn.cizili || []).includes("buhar"))) sitSteam(sender);
  if (map.bucket && !(sender && sender.classList.contains("seq"))) sitBucket(sender || b.querySelector(".sitAv"));
}

// Kızgının kafasından iki yana buhar fışkırır.
function sitSteam(el) {
  for (let i = 0; i < 10; i++) {
    const p = document.createElement("span");
    p.className = "sitSteam";
    const side = i % 2 ? 1 : -1;
    p.style.setProperty("--dx", side * (14 + Math.random() * 16) + "px");
    p.style.setProperty("--dy", -(18 + Math.random() * 22) + "px");
    p.style.left = 50 + side * 22 + "%";
    p.style.animationDelay = Math.floor(i / 2) * 160 + "ms";
    el.appendChild(p);
    setTimeout(() => p.remove(), 1000 + Math.floor(i / 2) * 160);
  }
}

// Korku: boştaki elindeki mısır kovası sarsılır, mısırlar etrafa fışkırır.
function sitBucket(el) {
  if (!el) return;
  const k = document.createElement("span");
  k.className = "sitBucket";
  if (!el.classList.contains("img")) k.textContent = "🍿"; // hazır çizimde kova zaten elinde
  const fr = el.classList.contains("img") && sitFrames(el.dataset.n);
  if (fr && fr.kova) { // çizimdeki kovanın yeri (aynalıysa ters)
    const x = el.classList.contains("self") ? 1 - fr.kova[0] : fr.kova[0];
    k.style.left = x * 100 + "%"; k.style.right = "auto"; k.style.top = fr.kova[1] * 100 + "%";
  }
  el.appendChild(k);
  setTimeout(() => k.remove(), 1900);
  const outer = el.classList.contains("self") ? 1 : -1; // boştaki el dış tarafta
  for (let i = 0; i < 16; i++) {
    const c = document.createElement("span");
    c.className = "sitKernel";
    const ang = (-90 + outer * 10 + (Math.random() * 2 - 1) * 70) * Math.PI / 180;
    const sp = 30 + Math.random() * 40;
    c.style.setProperty("--dx", Math.cos(ang) * sp + "px");
    c.style.setProperty("--dy", Math.sin(ang) * sp + "px");
    c.style.setProperty("--fall", 30 + Math.random() * 20 + "px");
    c.style.animationDelay = 120 + Math.random() * 120 + "ms";
    k.appendChild(c);
  }
}

// Abartı: ikisinin üstünden etrafa saçılan küçük şeyler (kalp, "HA", ünlem...).
function sitBurst(box, list, n, text) {
  const w = box.offsetWidth || 80;
  for (let i = 0; i < n; i++) {
    const k = document.createElement("span");
    k.className = "sitFx" + (text ? " txt" : "");
    k.textContent = list[i % list.length];
    k.style.left = w * (0.2 + Math.random() * 0.6) + "px";
    k.style.setProperty("--dx", (Math.random() * 2 - 1) * w * 0.7 + "px");
    k.style.setProperty("--dy", -(40 + Math.random() * 60) + "px");
    k.style.setProperty("--r", (Math.random() * 60 - 30) + "deg");
    k.style.animationDelay = i * 70 + "ms";
    box.appendChild(k);
    setTimeout(() => k.remove(), 1500 + i * 70);
  }
}

// Üzülenin başının üstünde yağmur bulutu.
function sitCloud(el) {
  const c = document.createElement("span");
  c.className = "sitCloud";
  c.innerHTML = "<b>☁️</b><i>💧</i><i>💧</i><i>💧</i>";
  el.appendChild(c);
  setTimeout(() => c.remove(), 2100);
}

// ---------- Aynı anda tek hareket ----------
// Köşede aynı anda tek hareket oynar. Öncelik: emoji tepkisi > çak > yaslan >
// el ele > sahne. Yüksek öncelikli hareket gelince süren düşük hareket kesilir;
// düşük olan, yüksek olan sürerken hiç başlamaz.
const SIT_ONCELIK = { sahne: 1, elele: 2, yasla: 3, cak: 4, emoji: 5 };
let sitBusy = { p: 0, until: 0, kind: "", emoji: "" };
let sitKnown = null;   // odada görülmüş kişiler (yeni gireni ayırmak için)
let sitOtherId = "";   // köşedeki karşı taraf
function sitHigher(p) {
  if (sitBusy.until > Date.now() && sitBusy.p > p) return true;
  if (typeof sitLeaners !== "undefined" && sitLeaners.size && SIT_ONCELIK.yasla > p) return true;
  if (sitEl.on && SIT_ONCELIK.elele > p) return true;
  return false;
}
function sitClaim(kind, ms, emoji) {
  const p = SIT_ONCELIK[kind];
  if (sitHigher(p) && kind !== "emoji") return false;
  sitBusy = { p, until: Date.now() + ms, kind, emoji: emoji || "" };
  // Daha düşük, süren hareketleri bırak.
  const box = document.getElementById("sitBox");
  if (box && p > SIT_ONCELIK.sahne && box.classList.contains("sokul")) { clearTimeout(box._sokT); sitSokulBitir(box); }
  return true;
}

// Karakterler ekranda mı? (Avatar kapalı, küçük pencere, film yok ya da oda
// görünmüyorsa false: o zaman bağlantı bildirimleri eskisi gibi yazıyla çıkar.)
function sitShown() {
  const box = document.getElementById("sitBox");
  return !!(sitOn && box && box.classList.contains("duo") && box.getClientRects().length &&
    !document.documentElement.classList.contains("pipMode"));
}

// Karakterlerin üstünde üç saniyelik tek satır (ör. "Yamur 8 sn geride, yükleniyor").
function sitSay(text, ms) {
  const box = document.getElementById("sitBox");
  if (!box) return;
  let el = box.querySelector(".sitSay");
  if (!el) { el = document.createElement("span"); el.className = "sitSay"; box.appendChild(el); }
  el.textContent = text;
  el.classList.remove("on"); void el.offsetWidth; el.classList.add("on");
  clearTimeout(box._sayT);
  box._sayT = setTimeout(() => el.classList.remove("on"), ms || 3000);
}

// İkisinin ortasında tek kalp.
function sitHeart(box, emoji) {
  const [a, b] = box.querySelectorAll(".sitAv");
  if (!a || !b) return;
  const k = document.createElement("span");
  k.className = "sitKalp";
  k.textContent = emoji || "❤️";
  k.style.left = (a.offsetLeft + a.offsetWidth + b.offsetLeft) / 2 + "px";
  box.appendChild(k);
  setTimeout(() => k.remove(), 1600);
}

// Odaya giren: yürüyerek gelir (sitYuru); olmazsa mutlu şeridiyle belirir.
function sitEnter(el) {
  if (!el.isConnected || el._girdi) return;
  // Şerit henüz inmediyse biraz bekle (en çok 1,5 sn), yoksa tek kareyle belirir.
  const fr = sitFrames(el.dataset.n), yur = sitYuruKip(el) && fr.seq.yurume;
  const sq = yur || (fr && fr.seq && fr.seq.mutlu);
  const pic = sq && sq.src && sitStrip(sq.src);
  if (pic && !pic.complete && !el._bekle) {
    el._bekle = true;
    pic.addEventListener("load", () => sitEnter(el), { once: true });
    setTimeout(() => sitEnter(el), 1500);
    return;
  }
  el._girdi = true;
  el.classList.remove("giris");
  if (yur && sitYuruHazir(el) && sitYuru(el, true, () => { const b = document.getElementById("sitBox"); if (b && sitShown() && !sitEl.on) sitHeart(b); })) return;
  if (!sitHigher(SIT_ONCELIK.elele)) sitAct(el, "giris", 1200);
}

// Kendi karakterin yeri değişince (biri geldi/gitti) eski yerinden kayarak gelir.
function sitKay(el, x0) {
  if (!el || !el.isConnected || !sitYuruKipGenel()) return;
  const dx = x0 - el.getBoundingClientRect().left;
  if (Math.abs(dx) > 2) el.animate([{ transform: `translateX(${Math.round(dx)}px)` }, { transform: "none" }], { duration: 450, easing: "cubic-bezier(.3,.7,.4,1)" });
}

// ---------- Yürüyerek gelme / gitme ----------
// Hazır çiziminde "yurume" şeridi (sağa bakan, yerinde adım) olan karşı taraf
// odaya girince köşenin dışından yürüyerek yerine gelir, çıkınca ters yöne
// yürüyüp kaybolur. Soldaki soldan, sağdaki (aynalı) sağdan gelir. Yürüme
// el ele önceliğindedir (sitClaim "elele"); az hareket, hafif kip, TV, şerit
// inmemişse yok, eskisi gibi belirir.
// Kayma: CSS transform (WAAPI), adım hızı karakterin boyuna göre (ayak kaymasın).
function sitYuruKipGenel() {
  const h = document.documentElement.classList;
  return !(!sitOn || h.contains("calm") || h.contains("lite") || h.contains("tv") || document.hidden ||
    matchMedia("(prefers-reduced-motion: reduce)").matches);
}
function sitYuruKip(el) {
  if (!sitYuruKipGenel() || !el.classList.contains("img")) return false;
  const fr = sitFrames(el.dataset.n);
  return !!(fr && fr.seq && fr.seq.yurume && fr.seq.yurume.src);
}
function sitYuruHazir(el) {
  if (!sitYuruKip(el) || !sitShown() || sitHigher(SIT_ONCELIK.elele)) return false;
  const box = document.getElementById("sitBox");
  if (box && box.classList.contains("kopuk") && !el.classList.contains("self")) return false; // kopan sessizce gider
  const pic = sitStrip(sitFrames(el.dataset.n).seq.yurume.src), im = el.querySelector(".sitImg");
  return !!(pic.complete && pic.naturalWidth && im && im.offsetWidth);
}
function sitYuruDur(el) {
  const y = el._yuru;
  el._cikis = false;
  if (!y) return;
  el._yuru = null;
  clearInterval(y.i);
  y.a.onfinish = null;
  y.a.cancel();
  y.seq.remove();
  el.classList.remove("seq");
}
function sitYuru(el, giris, done) {
  const sq = sitFrames(el.dataset.n).seq.yurume;
  const im = el.querySelector(".sitImg"), wrap = document.getElementById("videoWrap");
  if (!im || !wrap) return false;
  const W = im.offsetWidth, H = im.offsetHeight;
  const right = el.classList.contains("self");     // sağdaki: sağdan gelir, sağa gider
  const sgn = right ? 1 : -1;                        // dışarısı hangi yanda
  const r = el.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
  const edge = right ? wr.right - r.left : r.right - wr.left; // görünmez olacak kadar
  const speed = H * (sq.hiz || 0.85);                // px/sn
  const dur = Math.min(1600, Math.max(1200, (edge / speed) * 1000));
  const dist = speed * dur / 1000;
  if (!sitClaim("elele", dur + 400)) return false;
  sitYuruDur(el);
  sitYaslanDur(el, true);
  clearTimeout(el._sitT); clearInterval(el._seqI);
  el.dataset.mood = "";
  el.querySelectorAll(".sitSeq").forEach((x) => x.remove());
  const n = sq.n || 8, fps = sq.fps || 10;
  const order = Array.isArray(sq.order) && sq.order.length ? sq.order : [...Array(n).keys()];
  const [pt, ps] = Array.isArray(sq.pad) ? sq.pad : [0, 0];
  const seq = document.createElement("div");
  seq.className = "sitSeq";
  seq.style.width = W * (1 + 2 * ps) + "px";
  seq.style.height = H * (1 + pt) + "px";
  seq.style.left = -W * ps + "px";
  seq.style.top = -H * pt + "px";
  seq.style.backgroundImage = `url("avatarlar/${sq.src}")`;
  seq.style.backgroundSize = `${n * 100}% 100%`;
  // Şerit sağa bakar: sağa yürüyen düz, sola yürüyen aynalı.
  const toRight = giris ? !right : right;
  seq.style.transform = toRight ? "none" : "scaleX(-1)";
  let k = 0;
  const show = () => { seq.style.backgroundPosition = `${n > 1 ? (order[k % order.length] / (n - 1)) * 100 : 0}% 0`; };
  show();
  el.classList.add("seq");
  el.insertBefore(seq, im);
  const off = `translateX(${Math.round(sgn * dist)}px)`;
  const kf = giris
    ? [{ transform: off, opacity: 0 }, { opacity: 1, offset: 0.12 }, { transform: "none", opacity: 1 }]
    : [{ transform: "none", opacity: 1 }, { opacity: 1, offset: 0.88 }, { transform: off, opacity: 0 }];
  const a = el.animate(kf, { duration: dur, easing: "linear", fill: giris ? "none" : "forwards" });
  const y = { a, seq, i: setInterval(() => { k++; show(); }, 1000 / fps) };
  el._yuru = y;
  a.onfinish = () => {
    if (el._yuru !== y) return;
    el._yuru = null;
    clearInterval(y.i);
    if (giris) { seq.remove(); el.classList.remove("seq"); a.cancel(); }
    done && done();
  };
  return true;
}

// ---------- El ele ----------
// Karşı tarafın bağlantısı koptuysa (away) ya da videosu 4 sn kesintisiz
// takılıyorsa (pos.buffering, oda bekletmesi) eller ayrılır, karşı karakter
// soluklaşır ve boşta hareketi durur. 2 sn kesintisiz düzgün gidince eller
// yeniden birleşir, ortada tek kalp çıkar; kopukluk 10 sn'den uzunsa telefon
// kısaca titrer (az hareket kipinde titremez).
const SIT_KOPUK_MS = 4000, SIT_DONUS_MS = 2000, SIT_TITRE_MS = 10000;
const sitEl = { id: "", badSince: 0, goodSince: 0, on: false, onAt: 0 };
function sitKopuk() { return sitEl.on; }
function sitPeerBad(o) {
  if (o.away) return true;
  if (typeof hold !== "undefined" && hold && hold.id === o.id) return true;
  const p = typeof peerPos !== "undefined" && peerPos.get(o.id);
  return !!(p && p.buffering && serverNow() - p.at < 10000);
}
function sitApartReset(box) {
  sitEl.id = ""; sitEl.badSince = sitEl.goodSince = 0; sitEl.on = false;
  if (box) box.classList.remove("kopuk");
}
setInterval(() => {
  const box = document.getElementById("sitBox");
  if (!box || !sitOn || !box.classList.contains("duo")) { if (sitEl.on || sitEl.id) sitApartReset(box); return; }
  const o = members.find((m) => m.id === sitOtherId);
  if (!o) return;
  if (sitEl.id !== o.id) { sitApartReset(box); sitEl.id = o.id; }
  const now = Date.now();
  if (sitPeerBad(o)) {
    sitEl.goodSince = 0;
    if (!sitEl.badSince) sitEl.badSince = now;
    if (!sitEl.on && now - sitEl.badSince >= SIT_KOPUK_MS) {
      sitEl.on = true;
      sitEl.onAt = sitEl.badSince;
      box.classList.add("kopuk");
    }
  } else {
    sitEl.badSince = 0;
    if (!sitEl.on) return;
    if (!sitEl.goodSince) sitEl.goodSince = now;
    if (now - sitEl.goodSince < SIT_DONUS_MS) return;
    const long = sitEl.goodSince - sitEl.onAt > SIT_TITRE_MS;
    sitEl.on = false;
    sitEl.goodSince = 0;
    box.classList.remove("kopuk");
    if (!sitShown() || !sitClaim("elele", 1600)) return;
    sitHeart(box);
    if (long && !document.documentElement.classList.contains("calm")) { try { navigator.vibrate && navigator.vibrate(15); } catch {} }
  }
}, 500);

// Karaktere dokununca: karşı taraf ne durumda, tek satır.
function sitInfo(el) {
  const o = members.find((m) => m.id === sitOtherId);
  if (!o || !sitEl.on) return;
  if (o.away) { sitSay(`${o.name}: bağlantı koptu, bekleniyor`); return; }
  const p = typeof peerPos !== "undefined" && peerPos.get(o.id);
  const lag = p && typeof expectedPosition === "function" ? Math.round(expectedPosition() - p.t) : 0;
  sitSay(lag >= 1 ? `${o.name} ${lag} sn geride, yükleniyor` : `${o.name} yükleniyor`);
}

// Karakterlere dokunma: kutu tıklamaları geçirir (video kontrolleri üstte),
// bu yüzden dokunuş videonun kabında yakalanır, karakterin resmine denk
// geliyorsa video kontrollerine gitmez.
function sitHit(e) {
  if (!sitShown() || e.clientX == null) return null;
  // Eğilen karakterlerin kutuları üst üste binebilir: ortasına en yakın olan.
  let best = null, bd = Infinity;
  for (const el of document.querySelectorAll("#sitBox .sitAv")) {
    const pic = el.querySelector(".sitImg") || el;
    const r = pic.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
    const d = Math.abs(e.clientX - (r.left + r.right) / 2);
    if (d < bd) { bd = d; best = el; }
  }
  return best;
}
let sitPress = null, sitEatClick = 0;
(() => {
  const wrap = document.getElementById("videoWrap");
  if (!wrap) return;
  wrap.addEventListener("pointerdown", (e) => {
    const el = sitHit(e);
    if (!el) return;
    e.stopPropagation();
    if (sitPress) clearTimeout(sitPress.timer);
    sitPress = { el, id: e.pointerId, t0: Date.now(), long: false, timer: 0 };
    if (typeof sitPressStart === "function") sitPressStart(sitPress);
  }, true);
  const end = (e) => {
    const pr = sitPress;
    if (!pr || e.pointerId !== pr.id) return;
    sitPress = null;
    clearTimeout(pr.timer);
    e.stopPropagation();
    sitEatClick = Date.now();
    if (pr.long) { if (typeof sitPressEnd === "function") sitPressEnd(pr); }
    else if (e.type === "pointerup") sitInfo(pr.el);
  };
  addEventListener("pointerup", end, true);
  addEventListener("pointercancel", end, true);
  wrap.addEventListener("click", (e) => {
    if (Date.now() - sitEatClick < 500 || sitHit(e)) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  wrap.addEventListener("contextmenu", (e) => { if (sitHit(e)) e.preventDefault(); }, true);
})();

// ---------- Konuşan köşe ----------
// Sesli sohbette konuşanın başının üstünde üç çubuklu yeşil dalga (yalnız CSS).
// voice.js her 120 ms'de sitSpeak(id, konuşuyor mu) çağırır (karşı taraf için
// uzak sesin düzeyi, kendin için mikrofon). 300 ms'den kısa ses dalga çıkarmaz,
// susunca 400 ms'de söner. Ağ mesajı yok, karakter zıplamaz; az hareket kipinde de görünür.
const SIT_KONUS_MS = 300, SIT_SUS_MS = 400;
const sitTalk = new Map(); // id -> { start, shown, off, stale }
function sitSpeak(id, on) {
  if (!id) return;
  let st = sitTalk.get(id);
  if (!st) { st = { start: 0, shown: false, off: 0, stale: 0 }; sitTalk.set(id, st); }
  const now = Date.now();
  clearTimeout(st.stale);
  if (on) {
    if (!st.start) st.start = now;
    clearTimeout(st.off); st.off = 0;
    if (!st.shown && now - st.start >= SIT_KONUS_MS) { st.shown = true; sitTalkShow(id, true); }
    // Çağrılar kesilirse (sesli sohbetten çıktı) kendiliğinden sussun.
    st.stale = setTimeout(() => sitSpeak(id, false), 600);
  } else {
    st.start = 0;
    if (st.shown && !st.off) st.off = setTimeout(() => { st.off = 0; st.shown = false; sitTalkShow(id, false); }, SIT_SUS_MS);
  }
}
function sitTalkShow(id, on) {
  const el = document.querySelector(`#sitBox .sitAv[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  let w = el.querySelector(".sitTalk");
  if (on && !w) {
    w = document.createElement("span");
    w.className = "sitTalk";
    w.innerHTML = "<i></i><i></i><i></i>";
    el.appendChild(w);
  }
  el.classList.toggle("konus", on);
}

// ---------- Çak ----------
// İkiniz filmin aynı anına (3 sn içinde) aynı tepkiyi verince sunucu ikinize
// {type:"cak", emoji, t} yollar: iki karakter birlikte çizilmiş "cak" şeridiyle el çakar (inmediyse tek tek çak, o da yoksa mutlu), ortada emoji patlar,
// ilerleme çubuğunda o ana yeşil nokta konur (bu oturumda, bu dosyada).
// Çak, az önce başlayan aynı emojinin tepkisinin yerine geçer (onun büyümüş hali);
// başka bir emoji tepkisi sürerken yalnız nokta konur.
const sitCakDots = [];
function sitCak(m) {
  if (!m || !m.emoji) return;
  if (Number.isFinite(Number(m.t))) {
    sitCakDots.push({ t: Number(m.t), emoji: m.emoji, file: (myFile && myFile.name) || "" });
    sitCakDraw();
  }
  if (!sitOn) return;
  const b = document.getElementById("sitBox");
  if (!b || !b.classList.contains("duo") || (b._ciftY && b._ciftY.yuru)) return;
  const now = Date.now();
  if (sitBusy.kind === "emoji" && sitBusy.until > now && sitBusy.emoji !== m.emoji) return;
  sitBusy = { p: 0, until: 0, kind: "", emoji: "" };
  if (!sitClaim("cak", 2600, m.emoji)) return;
  const els = [...b.querySelectorAll(".sitAv")];
  for (const el of els) { clearTimeout(el._sitD); el.querySelectorAll(".sitPop").forEach((x) => x.remove()); }
  // Tepkinin ayırdığı eller birleşsin, kutu hareketleri dursun.
  clearTimeout(b._apT); b.classList.remove("apart");
  clearTimeout(b._fxT); if (b.dataset.fx) b.classList.remove("fx-" + b.dataset.fx);
  clearTimeout(b._leanT); b.classList.remove("lean");
  // Çak şeridinde ikisi aynı anda el kaldırır (vuruş karesi aynı ana denk gelsin);
  // şerit yoksa mutlu, biri ötekinden az sonra.
  const serit = els.every((el) => { const f = sitFrames(el.dataset.n); return f && f.seq && f.seq.cak; });
  // İkisi birden kalp attıysa çakmak yerine sarılırlar.
  const map = SIT_MOODS[m.emoji], sarilir = !!(map && map.saril === "hemen" && sitSarilSq(b));
  b._ciftSaril = 0;
  const patla = (hemen) => {
    const [a, c] = els;
    const k = document.createElement("span");
    k.className = "sitCak" + (serit || hemen ? " serit" : "") + (hemen ? " hemen" : "");
    k.textContent = m.emoji;
    k.style.left = (a.offsetLeft + a.offsetWidth + c.offsetLeft) / 2 + "px";
    b.appendChild(k);
    setTimeout(() => k.remove(), 2000);
    sitBurst(b, [m.emoji, "✨", m.emoji], 8, false);
  };
  b._vurus = null;
  if (sarilir) { sitSaril(b); patla(); }
  else if (sitSarilSq(b, "cak")) { sitBusy.until = now + 3600; b._vurus = () => patla(true); sitSaril(b, "cak"); } // birlikte çizim
  else { els.forEach((el, i) => setTimeout(() => sitAct(el, "cak", 2200), serit ? 0 : i * 90)); patla(); }
  try {
    if (localStorage.getItem("sw-cak-bilgi") !== "1") {
      localStorage.setItem("sw-cak-bilgi", "1");
      setTimeout(() => sitSay("Çak! İkiniz aynı anda aynı tepkiyi verdiniz", 4000), 600);
    }
  } catch {}
}
// İlerleme çubuğunda çak noktaları.
function sitCakDraw() {
  const track = document.querySelector("#seek .seekTrack");
  if (!track) return;
  track.querySelectorAll(".cakDot").forEach((x) => x.remove());
  const d = video.duration, file = (myFile && myFile.name) || "";
  if (!(d > 0) || !isFinite(d)) return;
  for (const p of sitCakDots) {
    if (p.file !== file || p.t > d) continue;
    const dot = document.createElement("span");
    dot.className = "cakDot";
    dot.style.left = (p.t / d) * 100 + "%";
    dot.title = "Çak " + p.emoji + " · " + (typeof fmtTime === "function" ? fmtTime(p.t) : Math.round(p.t) + " sn");
    track.insertBefore(dot, document.getElementById("seekThumb"));
  }
}
video.addEventListener("durationchange", sitCakDraw);
video.addEventListener("loadedmetadata", sitCakDraw);

// ---------- Omzuna yaslan ----------
// Köşedeki kendi karakterine 500 ms basılı tutunca {type:"lean", on:true},
// bırakınca on:false. Sunucu fromId ekleyip yayar, 20 sn sonra kendisi kapatır.
// Basanın karakteri karşıdakine yaslanır (yaslan şeridi, yoksa yasla sınıfıyla eğilir; bırakana kadar);
// karşıdaki utanma şeridini bir kez oynar. İkisinin birlikte yaslanma çizimi varsa
// (ciftler "yasla") tek tek şeritler yerine o oynar, eller kenetli kalır. İkisi birden basılıysa baş başa
// durur ve ortada tek kalp çıkar. Televizyonda yok.
const SIT_BASILI_MS = 500;
const sitLeaners = new Map(); // id -> kendiliğinden kapanma zamanlayıcısı
const sitIsTv = () => document.documentElement.classList.contains("tv");
function sitPressStart(pr) {
  const b = document.getElementById("sitBox");
  if (sitIsTv() || !pr.el.classList.contains("self") || !b || !b.classList.contains("duo")) return;
  pr.timer = setTimeout(() => {
    pr.long = true;
    send({ type: "lean", on: true });
  }, SIT_BASILI_MS);
}
function sitPressEnd() { send({ type: "lean", on: false }); }
function sitLean(m) {
  if (!m || !m.fromId || sitIsTv()) return;
  const was = sitLeaners.has(m.fromId);
  clearTimeout(sitLeaners.get(m.fromId));
  if (m.on) sitLeaners.set(m.fromId, setTimeout(() => { sitLeaners.delete(m.fromId); sitLeanApply(""); }, 21000));
  else sitLeaners.delete(m.fromId);
  sitLeanApply(m.on && !was ? m.fromId : "");
}
function sitLeanApply(newId) {
  const b = document.getElementById("sitBox");
  if (!b) return;
  const els = [...b.querySelectorAll(".sitAv")];
  const birlikte = !!sitCiftYaslar(b); // yaslanma çift çiziminde oynar (sitCiftHal)
  for (const el of els) {
    const on = !birlikte && sitLeaners.has(el.dataset.id);
    el.classList.toggle("yasla", on);
    // Şeridi olan yaslanma şeridini oynatır (CSS eğimi azalır); tepki oynarken
    // beklemez, tepki bitince sitAct kendisi döndürür.
    if (on && sitOn && b.classList.contains("duo")) { if (!el.dataset.mood) sitYaslan(el, true); }
    else if (el._yas && !el._yas.sokul) sitYaslan(el, false);
  }
  const both = els.length > 1 && els.every((el) => sitLeaners.has(el.dataset.id));
  const wasBoth = b._ikisi;
  b._ikisi = both;
  b.classList.toggle("basbasa", both && !birlikte);
  sitCiftBak();
  if (!newId || !sitOn || !b.classList.contains("duo") || !sitClaim("yasla", 1600)) return;
  if (both) { if (!wasBoth) sitHeart(b); return; }
  const other = els.find((el) => el.dataset.id !== newId);
  if (other && !birlikte) sitAct(other, "shy", 1500);
}

// ---------- Yaslanma şeridi ----------
// Hazır çiziminde "yaslan" şeridi olan karakter yaslanırken (omzuna yaslan,
// baş başa, sahnedeki sokulma) bu şeridi oynatır: "giris" kareleri bir kez (baş
// yavaşça yana eğilir, gözler kapanır), sonra "order" bırakılana kadar döner
// (huzurlu dinlenme + kalp), bırakınca "cikis" (yoksa girişin tersi) ve normal
// kare. Şerit resmin sağına eğilir; sağdaki aynalı olduğundan ikisi de birbirine
// doğru eğilir. Şeridi olmayan ya da şeridi inmemiş karakterde eski CSS eğimi kalır.
function sitYaslanSq(el) {
  if (!el || !el.classList.contains("img") || el._yuru) return null;
  const fr = sitFrames(el.dataset.n), sq = fr && fr.seq && fr.seq.yaslan;
  const pic = sq && sq.src && sitStrip(sq.src), im = el.querySelector(".sitImg");
  return pic && pic.complete && pic.naturalWidth && im && im.offsetWidth ? sq : null;
}
function sitYaslan(el, on, hemen) {
  if (!on) { sitYaslanDur(el, hemen); return false; }
  const y0 = el._yas;
  if (y0) {
    y0.sokul = false;
    // Çıkarken yeniden basıldıysa bulunduğu kareden yine eğilir.
    if (y0.faz === "cikis") { y0.giris = sitYaslanGiris(y0.sq); y0.faz = "giris"; y0.k = y0.giris.indexOf(y0.cur) + 1; }
    return true;
  }
  const sq = sitYaslanSq(el);
  if (!sq) return false;
  // Süren tek seferlik şerit (utanma, boşta) yerini yaslanmaya bırakır.
  clearTimeout(el._sitT); clearInterval(el._seqI);
  el.dataset.mood = "";
  el.querySelectorAll(".sitSeq").forEach((x) => x.remove());
  const im = el.querySelector(".sitImg");
  const n = sq.n || 8, fps = sq.fps || 5;
  const dongu = Array.isArray(sq.order) && sq.order.length ? sq.order : [...Array(n).keys()];
  const [pt, ps] = Array.isArray(sq.pad) ? sq.pad : [0, 0];
  const seq = document.createElement("div");
  seq.className = "sitSeq";
  seq.style.width = im.offsetWidth * (1 + 2 * ps) + "px";
  seq.style.height = im.offsetHeight * (1 + pt) + "px";
  seq.style.left = -im.offsetWidth * ps + "px";
  seq.style.top = -im.offsetHeight * pt + "px";
  seq.style.backgroundImage = `url("avatarlar/${sq.src}")`;
  seq.style.backgroundSize = `${n * 100}% 100%`;
  const y = { seq, faz: "giris", k: 0, cur: -1, i: 0, sokul: false, giris: hemen ? [] : sitYaslanGiris(sq), cikis: null, sq };
  const tick = () => {
    let L = y.faz === "giris" ? y.giris : y.faz === "cikis" ? y.cikis : dongu;
    if (y.k >= L.length) {
      if (y.faz === "cikis") { sitYaslanDur(el, true); return; }
      y.faz = "dongu"; y.k = 0; L = dongu;
    }
    y.cur = L[y.k++];
    seq.style.backgroundPosition = `${n > 1 ? (y.cur / (n - 1)) * 100 : 0}% 0`;
  };
  tick();
  y.i = setInterval(tick, 1000 / fps);
  el._yas = y;
  el.classList.add("seq", "yaslaSerit");
  el.insertBefore(seq, im);
  return true;
}
function sitYaslanGiris(sq) { return Array.isArray(sq.giris) ? sq.giris : []; }
// hemen: çıkış karesi oynamadan bırak (başka hareket başlıyor).
function sitYaslanDur(el, hemen) {
  const y = el && el._yas;
  if (!y) return;
  if (!hemen) {
    if (y.faz === "cikis") return;
    const g = sitYaslanGiris(y.sq), at = g.indexOf(y.cur);
    // Girişin ortasında bırakılırsa oradan geri döner.
    y.cikis = y.faz === "giris" && at >= 0 ? g.slice(0, at).reverse()
      : Array.isArray(y.sq.cikis) ? y.sq.cikis : [...g].reverse();
    y.faz = "cikis"; y.k = 0;
    if (y.cikis.length) return;
  }
  clearInterval(y.i);
  y.seq.remove();
  el._yas = null;
  el.classList.remove("yaslaSerit");
  if (!el.querySelector(".sitSeq")) el.classList.remove("seq");
}
function sitSokulBitir(b) {
  b.classList.remove("sokul");
  for (const el of b.querySelectorAll(".sitAv")) if (el._yas && el._yas.sokul) sitYaslanDur(el, false);
}

// ---------- Sahne (sahne.js) ----------
// En düşük öncelikli hareket: başka bir şey oynarken, yaslanırken ya da eller
// ayrıyken olmaz. "sokul": ikisi ms boyunca birbirine sokulur; "irkil": ikisi şaşırır.
function sitSahne(kind, ms) {
  const b = document.getElementById("sitBox");
  if (!sitShown() || !b || sitEl.on || sitHigher(SIT_ONCELIK.sahne)) return false;
  if (kind === "sokul") {
    ms = ms || 6000;
    if (!sitClaim("sahne", ms)) return false;
    b.classList.add("sokul");
    // Birlikte çizim varsa o oynar (sitCiftHal); yoksa şeridi olan karakter yaslanma şeridini oynatır.
    if (!sitCiftYaslar(b)) for (const el of b.querySelectorAll(".sitAv")) if (!el._yas && sitYaslan(el, true)) el._yas.sokul = true;
    clearTimeout(b._sokT);
    b._sokT = setTimeout(() => sitSokulBitir(b), ms);
    return true;
  }
  if (!sitClaim("sahne", 2000)) return false;
  [...b.querySelectorAll(".sitAv")].forEach((el, i) => setTimeout(() => sitAct(el, "startle", 1600), i * 140));
  return true;
}

// Aç/kapat: oynatıcının Görüntü menüsünde ve Ayarlar > Görüntü'de. Yalnız bu
// cihazda geçerli (karşı taraf kendi ekranında ayrı seçer), varsayılan açık.
var sitOn = (() => { try { return localStorage.getItem("sw-avatar") !== "0"; } catch { return true; } })();
(() => {
  const btn = document.getElementById("smAvatar");
  if (!btn) return;
  const show = () => btn.setAttribute("aria-checked", sitOn ? "true" : "false");
  show();
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    sitOn = !sitOn;
    try { localStorage.setItem("sw-avatar", sitOn ? "1" : "0"); } catch {}
    show();
    const box = document.getElementById("sitBox");
    if (!sitOn && box) box.innerHTML = "";
    sitRender();
  });
})();
