// Yapay zekâ ile film önerisi: ne izlemek istediğini yazarsın, beğendiklerinize
// bakıp birkaç film önerir. Önerilen her film TMDB'de doğrulanmış olarak gelir.
// Yalnızca öneri yapar; dosyayı ya da linki yine siz eklersiniz.
//
// catalog.js'teki yardımcıları kullanır: catApi, catEl, catNote, posterEl, tmLine,
// openFilm, addToList, inRoomList. app.js'ten: $, roomId, members, myId, myName.
"use strict";

const AI_IDEAS = [
  ["Bize sürpriz yap", ""],
  ["Hafif ve komik", "Kafa yormayan, hafif ve komik bir film"],
  ["Ters köşeli gerilim", "Sonu ters köşe yapan, sürükleyici bir gerilim"],
  ["Sıcacık romantik", "İçimizi ısıtacak romantik bir film"],
  ["Az bilinen bir cevher", "Çok kişinin bilmediği ama çok iyi bir film"],
  ["Kısa bir dizi", "Birlikte bitirebileceğimiz, az bölümlü iyi bir dizi"],
];
const AI_SPARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.7 2.1 2.1.7-2.1.7L19 20.6l-.7-2.1-2.1-.7 2.1-.7z"/></svg>';

let aiDlg = null;
let aiSeq = 0;
let aiShown = [];      // bu istek için şimdiye dek önerilenler ("Başka öner" bunları atlar)
let aiLastQ = "";

function aiOthers() {
  if (!roomId) return [];
  return [...new Set(members.filter((m) => m.id !== myId && m.name !== myName).map((m) => m.name))];
}

function aiRow(item) {
  const row = catEl("div", "aiRow");
  const open = catEl("button", "aiOpen");
  open.type = "button";
  const info = catEl("span", "aiInfo");
  info.append(catEl("strong", "", item.title), catEl("small", "", tmLine(item)));
  if (item.why) info.appendChild(catEl("span", "aiWhy", item.why));
  open.append(posterEl(item, "aiPoster", "w154"), info);
  open.addEventListener("click", () => openFilm(item));
  row.appendChild(open);
  if (roomId && !inRoomList(item)) {
    const add = catEl("button", "iconBtn");
    add.type = "button";
    add.title = "Listeye ekle";
    add.setAttribute("aria-label", "Listeye ekle");
    add.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    add.addEventListener("click", () => { if (addToList(item)) add.remove(); });
    row.appendChild(add);
  }
  return row;
}

async function aiAsk(q, more) {
  const box = $("aiBody");
  const my = ++aiSeq;
  if (!more) { aiShown = []; aiLastQ = q; box.textContent = ""; }
  const old = box.querySelector(".aiMore, .aiWait");
  if (old) old.remove();
  // Yazı ve gelecek önerilerin yerini tutan soluk satırlar.
  const wait = catEl("div", "aiWait");
  wait.appendChild(catEl("p", "listEmpty", more ? "Başka filmler aranıyor…" : "Düşünüyorum…"));
  for (let i = 0; i < 3; i++) {
    const ph = catEl("div", "aiRow aiPh");
    ph.setAttribute("aria-hidden", "true");
    const info = catEl("span", "aiInfo");
    info.append(catEl("span", "skel skelLine"), catEl("span", "skel skelLine short"));
    ph.append(catEl("span", "poster aiPoster skel"), info);
    wait.appendChild(ph);
  }
  box.appendChild(wait);
  if (more) wait.scrollIntoView({ block: "nearest", behavior: "smooth" });
  $("aiIdeas").hidden = true;
  $("aiSend").disabled = true;
  const d = await catApi("/api/ai/recs", { q, with: aiOthers(), not: aiShown.map((x) => x.title) });
  if (my !== aiSeq) return;
  $("aiSend").disabled = false;
  wait.remove();
  if (d.error) {
    const note = catNote(d.nokey ? "Film kataloğu henüz ayarlanmadı." : d.error);
    note.classList.add("aiErr");
    box.appendChild(note);
    if (!aiShown.length) $("aiIdeas").hidden = false;
    else box.appendChild(aiAgain()); // "Başka öner" hatadan sonra yeniden denenebilsin
    return;
  }
  const items = (d.items || []).filter((x) => !aiShown.some((y) => y.type === x.type && y.id === x.id));
  if (!items.length) {
    box.appendChild(catNote(aiShown.length ? "Şimdilik başka öneri çıkmadı." : "Buna uygun bir şey bulamadım. Biraz farklı anlatmayı dene."));
    if (!aiShown.length) $("aiIdeas").hidden = false;
    return;
  }
  if (!aiShown.length) {
    const who = aiOthers();
    box.appendChild(catNote(who.length ? `Sen ve ${who.join(", ")} için seçtim.` : "Senin için seçtim."));
  }
  aiShown.push(...items);
  for (const x of items) box.appendChild(aiRow(x));
  if (aiShown.length < 36) box.appendChild(aiAgain());
}
function aiAgain() {
  const again = catEl("button", "ghost small aiMore", "Başka öner");
  again.type = "button";
  again.addEventListener("click", () => {
    const err = $("aiBody").querySelector(".aiErr");
    if (err) err.remove();
    aiAsk(aiLastQ, true);
  });
  return again;
}

function aiBuild() {
  const dlg = catEl("div", "linkDlg catDlg");
  dlg.id = "aiDlg";
  dlg.hidden = true;
  dlg.innerHTML = `
    <div class="linkDlgCard listCard aiCard" role="dialog" aria-labelledby="aiTitle">
      <div class="listHead">
        <strong id="aiTitle" class="aiTitle">${AI_SPARK}<span>Ne izlesek?</span></strong>
        <button id="aiClose" class="iconBtn" type="button" aria-label="Kapat">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <form id="aiForm" class="linkRow" autocomplete="off">
        <input id="aiInput" maxlength="300" placeholder="Canın ne çekiyor?" aria-label="Ne izlemek istiyorsun">
        <button id="aiSend" class="primary" type="submit">Öner</button>
      </form>
      <div id="aiIdeas" class="aiIdeas"></div>
      <div id="aiBody" class="listBody aiBody"></div>
      <p class="catCredit">Öneriler yapay zekâdan gelir, yanılabilir. Film bilgileri TMDB'den alınır.</p>
    </div>`;
  document.body.appendChild(dlg);
  for (const [label, q] of AI_IDEAS) {
    const b = catEl("button", "aiIdea", label);
    b.type = "button";
    b.addEventListener("click", () => { $("aiInput").value = q; aiAsk(q, false); });
    $("aiIdeas").appendChild(b);
  }
  $("aiForm").addEventListener("submit", (e) => { e.preventDefault(); aiAsk($("aiInput").value.trim(), false); });
  $("aiClose").addEventListener("click", closeAi);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) closeAi(); });
  return dlg;
}

function openAi() {
  if (!aiDlg) aiDlg = aiBuild();
  aiDlg.hidden = false;
  if (!aiShown.length) $("aiIdeas").hidden = false;
  if (matchMedia("(hover: hover)").matches) $("aiInput").focus();
}
function closeAi() { if (aiDlg) aiDlg.hidden = true; }

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !aiDlg || aiDlg.hidden) return;
  if (!$("filmDlg").hidden) return;          // önce üstteki film kartı kapanır
  closeAi();
  e.stopImmediatePropagation();
}, true);

// ---------- Giriş noktaları ----------
function aiPill(text) {
  const b = catEl("button", "aiPill");
  b.type = "button";
  b.innerHTML = AI_SPARK;
  b.appendChild(catEl("span", "", text));
  b.addEventListener("click", openAi);
  return b;
}

(function aiMount() {
  // Ana sayfa: afiş sıralarının üstündeki kutu (varsa), yoksa selamlama satırı.
  const box = $("aiBox");
  if (box) {
    box.appendChild(aiPill("Ne izlesek? Yapay zekâya sor"));
    box.hidden = false;
  } else if ($("profBtn")) {
    const link = catEl("button", "linkBtn", "Ne izlesek?");
    link.type = "button";
    link.addEventListener("click", openAi);
    $("profBtn").after(" · ", link);
  }
  // Oda: izleme listesi penceresinde, sekmelerin altında.
  const tabs = $("listTabs");
  if (tabs) {
    const pill = aiPill("Ne izlesek? Yapay zekâya sor");
    pill.classList.add("inList");
    tabs.after(pill);
    // Arama sonuçları açıkken sekmelerle birlikte gizlensin.
    new MutationObserver(() => { pill.hidden = tabs.hidden; }).observe(tabs, { attributes: true, attributeFilter: ["hidden"] });
  }
})();
