// Ön sıradaki siz: oynatıcının sol alt köşesinde ikinizin küçük karakteri
// oturur. Biri tepki (emoji) attığında karakterler o tepkiye göre hareket eder.
// Yeni bir mesaj yok: odadaki mevcut "react" mesajını kullanır.
// Kullandıkları (app.js): $, members, myId, myName, avatarColor, AVATAR_COLORS, initials.
// Çağrılır: app.js renderPeople() -> sitRender(), player.js onReact() -> sitReact(m).
// Hafif tutuldu: yalnızca CSS transform/opacity animasyonu, tepki yokken hiçbir şey çalışmaz.

const SIT_FACE = `
<svg viewBox="0 0 60 64" aria-hidden="true">
  <path class="sb" d="M8 64 C8 44 16 36 30 36 C44 36 52 44 52 64Z"/>
  <circle class="sh" cx="30" cy="22" r="17"/>
  <g class="eyes"><circle cx="24" cy="21" r="2.6"/><circle cx="36" cy="21" r="2.6"/></g>
  <g class="eyesC"><path d="M21 21q3-3 6 0M33 21q3-3 6 0"/></g>
  <path class="m mSmile" d="M25 28q5 4 10 0"/>
  <path class="m mBig" d="M24 27q6 7 12 0Z"/>
  <ellipse class="m mO" cx="30" cy="29" rx="3" ry="3.6"/>
  <path class="m mSad" d="M25 30q5-4 10 0"/>
  <path class="brow" d="M21 15l6 3M39 15l-6 3"/>
  <path class="tear" d="M23 25q-2 4 0 5q2-1 0-5Z"/>
  <g class="blush"><circle cx="20" cy="27" r="3"/><circle cx="40" cy="27" r="3"/></g>
</svg>`;

// Her tepkinin karakterlere etkisi: gönderen ne yapar, öbürü ne yapar.
const SIT_MOODS = {
  "❤️": { me: "love", other: "love", both: "lean" },
  "😂": { me: "laugh", other: "laugh" },
  "😮": { me: "shock", other: "shock" },
  "😢": { me: "sad", other: "comfort" },
  "😡": { me: "angry", other: "shock" },
  "👍": { me: "nod", other: "nod" },
  "🔥": { me: "hype", other: "hype" },
  "🍿": { me: "throw", other: "catch" },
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

function sitChar(box, id, name, self) {
  let el = box.querySelector(`.sitAv[data-id="${CSS.escape(id)}"]`);
  if (!el) {
    el = document.createElement("div");
    el.className = "sitAv" + (self ? " self" : "");
    el.dataset.id = id;
    el.innerHTML = SIT_FACE;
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
}

function sitAct(el, mood, ms) {
  if (!el) return;
  clearTimeout(el._sitT);
  el.dataset.mood = "";
  void el.offsetWidth; // aynı tepki arka arkaya gelirse animasyon baştan başlasın
  el.dataset.mood = mood;
  el._sitT = setTimeout(() => { el.dataset.mood = ""; }, ms);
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
  for (let i = 0; i < 4; i++) {
    const k = document.createElement("span");
    k.className = "sitCorn";
    k.textContent = "🍿";
    k.style.left = from.offsetLeft + from.offsetWidth / 2 + "px";
    k.style.setProperty("--dx", dir * (dist * (0.7 + i * 0.12)) + "px");
    k.style.animationDelay = i * 90 + "ms";
    box.appendChild(k);
    setTimeout(() => k.remove(), 1300 + i * 90);
  }
}

function sitReact(m) {
  if (!m || !m.emoji) return;
  const box = $("sitBox");
  if (!box || !box.classList.contains("on")) sitRender();
  const b = $("sitBox");
  if (!b) return;
  const sender = b.querySelector(`.sitAv[data-id="${CSS.escape(m.fromId || "")}"]`);
  const others = [...b.querySelectorAll(".sitAv")].filter((x) => x !== sender);
  const map = SIT_MOODS[m.emoji] || { me: "nod", other: "nod" };
  if (sender) { sitAct(sender, map.me, 1600); sitPop(sender, m.emoji); }
  for (const o of others) sitAct(o, map.other, 1600);
  if (map.both === "lean") {
    b.classList.remove("lean"); void b.offsetWidth; b.classList.add("lean");
    clearTimeout(b._leanT);
    b._leanT = setTimeout(() => b.classList.remove("lean"), 2200);
  }
  if (m.emoji === "🍿") sitPopcorn(sender, others[0]);
}
