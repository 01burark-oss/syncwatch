// İzleme listesi: odada saklanır, ikiniz de aynı listeyi görür.
// "Sıradakiler" elle eklenir; sonuna kadar izlenen film kendiliğinden
// "İzlediklerimiz"e geçer (player.js "watched" gönderir).
//
// app.js'teki genel değişken/fonksiyonları kullanır: $, send, toast, myName
"use strict";

let listItems = [];
let listSeen = false; // ilk liste geldi mi (ilk gelişte bildirim çıkmasın)

function onListMessage(m) {
  const before = new Map(listItems.map((x) => [x.id, x]));
  listItems = Array.isArray(m.items) ? m.items : [];
  if (listSeen) {
    for (const x of listItems) {
      const old = before.get(x.id);
      if (!old && !x.done && x.by && x.by !== myName) toast(`${x.by} listeye ekledi · ${x.title}`);
      if (x.done && (!old || !old.done)) toast(`İzlediklerinize eklendi · ${x.title}`);
    }
  }
  listSeen = true;
  renderList();
}

function listRow(x) {
  const row = document.createElement("div");
  row.className = "listRow" + (x.done ? " done" : "");
  const info = document.createElement("span");
  info.className = "listInfo";
  const title = document.createElement("strong");
  title.textContent = x.title;
  title.title = x.title;
  const sub = document.createElement("small");
  const d = new Date(x.done || x.t);
  const date = d.toLocaleDateString("tr-TR", { day: "numeric", month: "long" });
  sub.textContent = x.done ? `${date} · izlendi` : (x.by ? `${x.by} ekledi · ${date}` : date);
  info.append(title, sub);
  // Katalogdan eklenenler afişiyle görünür; dokununca film kartı açılır.
  let lead = info;
  if (x.tm && typeof openFilm === "function") {
    if (x.tm.year && !x.done) sub.textContent = `${x.tm.year} · ${sub.textContent}`;
    lead = document.createElement("button");
    lead.type = "button";
    lead.className = "catOpen";
    lead.append(posterEl({ ...x.tm, title: x.title }, "thumb", "w92"), info);
    lead.addEventListener("click", () => openFilm({ ...x.tm, title: x.title }));
    row.classList.add("catRow");
  }

  const mk = (label, path, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "iconBtn";
    b.title = label;
    b.setAttribute("aria-label", `${label}: ${x.title}`); // ekran okuyucu hangi satır olduğunu da söylesin
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
    b.addEventListener("click", fn);
    return b;
  };
  row.append(
    lead,
    x.done
      ? mk("Sıradakilere geri al", "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3", () => send({ type: "listDone", id: x.id, done: false }))
      : mk("İzledik", "M5 12.5l4.5 4.5L19 7.5", () => send({ type: "listDone", id: x.id, done: true })),
    mk("Listeden sil", "M6 6l12 12M18 6 6 18", () => send({ type: "listDel", id: x.id })),
  );
  return row;
}

function renderList() {
  const todo = listItems.filter((x) => !x.done).sort((a, b) => a.t - b.t);
  const done = listItems.filter((x) => x.done).sort((a, b) => b.done - a.done);
  $("listBadge").hidden = !todo.length;
  $("listBadge").textContent = todo.length > 9 ? "9+" : String(todo.length);
  const body = $("listBody");
  body.textContent = "";
  const head = (t) => { const p = document.createElement("p"); p.className = "menuHead"; p.textContent = t; return p; };
  if (!listItems.length) {
    const p = document.createElement("p");
    p.className = "listEmpty";
    p.textContent = "Birlikte izlemek istediklerinizi buraya ekleyin. Sonuna kadar izledikleriniz kendiliğinden aşağıda birikir.";
    body.appendChild(p);
    return;
  }
  if (todo.length) { body.appendChild(head("Sıradakiler")); for (const x of todo) body.appendChild(listRow(x)); }
  if (done.length) { body.appendChild(head("İzlediklerimiz")); for (const x of done) body.appendChild(listRow(x)); }
}

function openList() { renderList(); $("listDlg").hidden = false; }
function closeList() { $("listDlg").hidden = true; }
$("listBtn").addEventListener("click", (e) => { e.stopPropagation(); openList(); });
$("listClose").addEventListener("click", closeList);
$("listDlg").addEventListener("click", (e) => { if (e.target === $("listDlg")) closeList(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("listDlg").hidden) closeList(); });
$("listForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("listInput").value.trim();
  if (!title) return;
  if (!connected) { toast("Bağlantı yok, eklenemedi"); return; }
  send({ type: "listAdd", title });
  $("listInput").value = "";
});
