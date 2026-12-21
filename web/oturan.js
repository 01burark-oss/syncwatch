// Ön sıradaki siz: oynatıcının sol alt köşesinde ikinizin küçük karakteri
// el ele durur (sağdaki aynalanır, uzanan kollar ortada buluşur). Biri tepki (emoji) attığında karakterler o tepkiye göre hareket eder.
// Yeni bir mesaj yok: odadaki mevcut "react" mesajını kullanır.
// Kullandıkları (app.js): $, members, myId, myName, avatarColor, AVATAR_COLORS, initials.
// Çağrılır: app.js renderPeople() -> sitRender(), player.js onReact() -> sitReact(m).
// Hafif tutuldu: yalnızca CSS transform/opacity animasyonu, tepki yokken hiçbir şey çalışmaz.

// ---------- Piksel sanat karakter ----------
// 24×28'lik bir ızgarada çizilir: saç, ten, gömlek (profil rengi), pantolon,
// ayakkabı; dış çizgi kendiliğinden eklenir. Yüz ifadeleri ayrı katmanlardır,
// CSS hangisinin görüneceğini seçer (data-mood). Saç biçimi, saç ve ten rengi
// isimden türetilir; her açılışta aynı çıkar. Bir kez çizilip saklanır.
const SIT_W = 24, SIT_H = 28;
const SIT_SKIN = [["#f6d2b4", "#e0b08e"], ["#e9b98f", "#cf966b"], ["#c98c5f", "#a96f45"], ["#8d5a3b", "#6f432a"]];
const SIT_HAIR = [["#2b1d16", "#4a3326"], ["#5a3a22", "#7d5433"], ["#c8923f", "#e2b261"], ["#1b1b22", "#3a3a48"], ["#8a2f2a", "#b0473d"]];
const SIT_OUT = "#121212", SIT_EYE = "#1d1a1f", SIT_PANTS = ["#2f3d5c", "#24304a"], SIT_SHOE = "#3b2b25";
const sitCache = new Map();

function sitHash(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h;
}

// Bir ızgarayı SVG dikdörtgenlerine çevirir (yan yana aynı renkler tek parça).
function sitRects(g, cls) {
  let out = "";
  for (let y = 0; y < SIT_H; y++) {
    let x = 0;
    while (x < SIT_W) {
      const c = g[y][x];
      if (!c) { x++; continue; }
      let e = x + 1;
      while (e < SIT_W && g[y][e] === c) e++;
      out += `<rect x="${x}" y="${y}" width="${e - x}" height="1" fill="${c}"/>`;
      x = e;
    }
  }
  return cls ? `<g class="${cls}">${out}</g>` : out;
}

function sitLayer(pts) {
  const g = Array.from({ length: SIT_H }, () => Array(SIT_W).fill(null));
  for (const [x, y, c] of pts) g[y][x] = c;
  return g;
}

function sitSprite(name) {
  if (sitCache.has(name)) return sitCache.get(name);
  const h = sitHash(name || "?");
  const [sk, skD] = SIT_SKIN[h % SIT_SKIN.length];
  const [hr, hrL] = SIT_HAIR[(h >>> 3) % SIT_HAIR.length];
  const style = (h >>> 7) % 3; // 0 kısa, 1 uzun, 2 topuz
  const g = Array.from({ length: SIT_H }, () => Array(SIT_W).fill(null));
  const put = (x, y, c) => { if (x >= 0 && x < SIT_W && y >= 0 && y < SIT_H) g[y][x] = c; };
  const box = (x0, y0, x1, y1, c) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(x, y, c); };
  const SH = "rgba(0,0,0,.28)", HL = "rgba(255,255,255,.18)";

  // Uzun saç gövdenin arkasında kalır, önce çizilir.
  if (style === 1) { box(5, 8, 18, 20, hr); box(6, 21, 17, 21, hr); }
  // Kollar, gövde
  box(5, 16, 18, 23, "T");
  box(4, 17, 4, 22, "T"); box(19, 17, 19, 19, "T");
  box(4, 23, 5, 23, sk);                                        // sol el yanda
  box(16, 16, 18, 23, "t"); box(19, 17, 19, 19, "t");          // gölge tarafı
  box(19, 20, 21, 21, "t"); box(22, 20, 22, 21, sk);           // sağ kol öbürünün eline uzanır
  box(10, 16, 13, 16, sk); put(11, 17, sk); put(12, 17, sk);   // yaka
  // Bacaklar (oturuyor: dizler öne), ayakkabılar
  box(6, 24, 17, 26, SIT_PANTS[0]); box(11, 25, 12, 26, SIT_PANTS[1]); box(15, 24, 17, 26, SIT_PANTS[1]);
  box(6, 27, 10, 27, SIT_SHOE); box(13, 27, 17, 27, SIT_SHOE);
  // Boyun ve baş
  box(10, 15, 13, 15, skD);
  box(6, 4, 17, 14, sk);
  box(5, 6, 5, 13, sk); box(18, 6, 18, 13, sk);
  box(16, 7, 18, 14, skD); put(5, 10, skD); put(18, 10, skD);  // kulak ve gölge
  box(7, 14, 16, 14, sk); put(6, 14, null); put(17, 14, null);
  // Saç üstü ve perçem
  box(6, 1, 17, 3, hr); box(5, 2, 18, 5, hr); box(4, 4, 4, 8, hr); box(19, 4, 19, 8, hr);
  box(6, 6, 8, 6, hr); box(12, 6, 15, 6, hr); put(9, 6, hr); put(6, 7, hr); put(15, 7, hr);
  box(8, 2, 12, 2, hrL); box(7, 3, 9, 3, hrL);
  if (style === 0) { put(4, 9, null); put(19, 9, null); }
  if (style === 1) { box(4, 4, 4, 18, hr); box(19, 4, 19, 18, hr); box(5, 14, 5, 19, hr); box(18, 14, 18, 19, hr); }
  if (style === 2) { box(9, 0, 14, 1, hr); box(10, 0, 13, 0, hrL); put(4, 8, null); put(19, 8, null); }
  // Gömlekte düğme izi
  put(11, 19, SH); put(11, 21, SH);

  // Renkler: T = profil rengi, t = onun gölgesi (CSS'ten gelir).
  const col = (c) => c === "T" ? "var(--c)" : c === "t" ? "var(--c)" : c;
  // Dış çizgi: dolu bir pikselin boş komşusu
  const line = Array.from({ length: SIT_H }, () => Array(SIT_W).fill(null));
  for (let y = 0; y < SIT_H; y++) for (let x = 0; x < SIT_W; x++) {
    if (g[y][x]) continue;
    const n = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => g[y + dy] && g[y + dy][x + dx]);
    if (n) line[y][x] = SIT_OUT;
  }
  const base = g.map((r) => r.map((c) => c && col(c)));
  const shade = g.map((r) => r.map((c) => c === "t" ? SH : null));
  const hi = sitLayer([[6, 8, HL], [7, 5, HL], [6, 17, HL], [6, 18, HL], [7, 17, HL]]);

  const E = SIT_EYE, W = "#ffffff", R = "#c0392b", P = "#ff8fa3", B = "#7cc7ff";
  const L = (pts, cls) => sitRects(sitLayer(pts), cls);
  const face =
    L([[8, 9, E], [9, 9, E], [8, 10, E], [9, 10, E], [14, 9, E], [15, 9, E], [14, 10, E], [15, 10, E], [8, 9, W], [14, 9, W]], "eyes") +
    L([[7, 10, E], [8, 9, E], [9, 9, E], [10, 10, E], [13, 10, E], [14, 9, E], [15, 9, E], [16, 10, E]], "eyesC") +
    L([[10, 12, E], [11, 13, E], [12, 13, E], [13, 12, E]], "m mSmile") +
    L([[9, 12, E], [10, 12, E], [11, 12, E], [12, 12, E], [13, 12, E], [14, 12, E], [10, 13, E], [11, 13, R], [12, 13, R], [13, 13, E], [11, 14, E], [12, 14, E]], "m mBig") +
    L([[11, 12, E], [12, 12, E], [10, 13, E], [13, 13, E], [11, 14, E], [12, 14, E], [11, 13, R], [12, 13, R]], "m mO") +
    L([[11, 12, E], [12, 12, E], [10, 13, E], [13, 13, E]], "m mSad") +
    L([[7, 7, E], [8, 7, E], [9, 8, E], [16, 7, E], [15, 7, E], [14, 8, E]], "brow") +
    L([[8, 11, B], [8, 12, B], [7, 13, B]], "tear") +
    L([[7, 11, P], [16, 11, P], [6, 11, P], [17, 11, P]], "blush");

  const svg = `<svg viewBox="0 0 ${SIT_W} ${SIT_H}" shape-rendering="crispEdges" aria-hidden="true">` +
    sitRects(line) + sitRects(base) + sitRects(shade) + sitRects(hi) + face + `</svg>`;
  sitCache.set(name, svg);
  return svg;
}

// Her tepkinin karakterlere etkisi: gönderen ne yapar, öbürü ne yapar.
// me: gönderenin hali, other: öbürünün ona tepkisi (biraz gecikmeyle, başının
// üstünde kendi küçük emojisi oPop ile), box: ikisinin birlikte hareketi.
const SIT_MOODS = {
  "❤️": { me: "love", other: "love", oPop: "☺️", both: "lean", box: "love", fx: ["❤️", "💕", "💖"], n: 9 },
  "😂": { me: "laugh", other: "laugh", oPop: "🤭", box: "laugh", fx: ["HA", "HA", "😂"], n: 7, text: true },
  "😮": { me: "shock", other: "shock", oPop: "😱", fx: ["!", "!", "?!"], n: 5, text: true, bucket: true },
  "😢": { me: "sad", other: "comfort", oPop: "🤗", box: "sad", cloud: true },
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
  }
  return box;
}

// Hazır çizilmiş karakterler (ör. fotoğraftan çizdirilen piksel sanat):
// web/avatarlar/liste.json  {"hesapadı": {"normal": "x.png", "gulme": "...", ...,
//   "seq": {"kizgin": {"src": "x-kizgin-anim.png", "n": 8, "fps": 10, "loop": 1}}}}
// seq: o tepki için kare kare animasyon (kareler tek şeritte yan yana, normal kareyle aynı boyda).
// "order": [0,1,2,3,4,3,4] gibi kare sırası (0 tabanlı); yoksa 0..n-1.
// Hesap adı küçük harfle anahtardır. Olmayan ifade için "normal" kullanılır.
// Listede olmayan hesaplara yukarıdaki üretilmiş karakter çizilir.
const SIT_FRAME = { love: "mutlu", comfort: "normal", laugh: "gulme", shock: "sasirma", sad: "uzgun", angry: "kizgin", nod: "mutlu", hype: "mutlu", catch: "mutlu", throw: "normal", startle: "sasirma", idle: "bos" };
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
    if (fr) {
      el.classList.add("img");
      const im = document.createElement("img");
      im.className = "sitImg";
      im.alt = "";
      im.src = "avatarlar/" + fr.normal;
      im.addEventListener("load", () => sitHands(), { once: true });
      el.appendChild(im);
    } else el.innerHTML = sitSprite(name || "?");
    const tag = document.createElement("span");
    tag.className = "sitTag";
    el.appendChild(tag);
  }
  el.style.setProperty("--c", avatarColor(name || "?"));
  el.querySelector(".sitTag").textContent = self ? "Sen" : initials(name || "?");
  el.title = self ? "Sen" : name;
  return el;
}

// Odada kim varsa: karşı taraf solda, sen sağda (yan yana oturuyorsunuz).
function sitRender() {
  if (typeof members === "undefined" || !$("videoWrap")) return;
  const box = sitBox();
  if (!sitOn) { box.classList.remove("on", "duo"); return; }
  const me = members.find((m) => m.id === myId);
  const other = members.find((m) => m.id !== myId && !m.away) || members.find((m) => m.id !== myId);
  const want = [];
  if (other) want.push(sitChar(box, other.id, other.name, false));
  if (me || myId) want.push(sitChar(box, myId, (me && me.name) || myName, true));
  for (const el of [...box.children]) if (!want.includes(el)) el.remove();
  want.forEach((el, i) => { if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null); });
  // İkiniz aynı renge düşerseniz senin karakterin bir sonraki rengi alsın.
  if (want.length > 1) {
    const oc = avatarColor(other.name || "?"), mc = avatarColor((me && me.name) || myName || "?");
    if (oc === mc) want[1].style.setProperty("--c", AVATAR_COLORS[(AVATAR_COLORS.indexOf(mc) + 1) % AVATAR_COLORS.length]);
  }
  box.classList.toggle("on", want.length > 0);
  box.classList.toggle("duo", want.length > 1);
  sitHands();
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
}
addEventListener("resize", () => sitHands());

function sitAct(el, mood, ms) {
  if (!el) return;
  clearTimeout(el._sitT);
  el.dataset.mood = "";
  void el.offsetWidth; // aynı tepki arka arkaya gelirse animasyon baştan başlasın
  el.dataset.mood = mood;
  const im = el.querySelector(".sitImg"), fr = im && sitFrames(el.dataset.n);
  const key = SIT_FRAME[mood];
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
  }, ms);
}

// Boşta: hazır çizimin "bos" animasyonu varsa (nefes alma, göz kırpma) birkaç
// saniyede bir bir kez oynar; tepki sırasında ya da video arkada değilken oynamaz.
function sitIdleLoop() {
  setTimeout(() => {
    const box = document.getElementById("sitBox");
    if (box && box.classList.contains("on") && !document.hidden && !box.classList.contains("apart")) {
      for (const el of box.querySelectorAll(".sitAv.img")) {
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
  if (sender) { sitAct(sender, map.me, 2000); sitPop(sender, m.emoji); }
  // Öbürü önce bir an ona bakar, sonra tepkisini verir.
  for (const o of others) {
    clearTimeout(o._sitD);
    o._sitD = setTimeout(() => {
      sitAct(o, map.other, 1700);
      if (map.oPop) sitPop(o, map.oPop);
    }, sender ? 380 : 0);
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
