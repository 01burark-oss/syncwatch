// Film kartındaki "Torrent seçenekleri" bölümü.
// TMDB'deki filmin IMDb kimliğiyle (worker/tmdb.ts) Torrentio'dan bulunan
// seçenekler listelenir. Bir seçenek odaya magnet linki olarak eklenir; indirme
// her cihazda kendi tarafında yapılır (bkz. torrent.js). Oda dışındayken
// tarayıcıda bağlantı torrent programında açılır, magnet kopyalanabilir.
//
// catalog.js: $, catApi, catEl, catNote, tmKey, closeFilm. app.js: roomId,
// connected, send, toast, nativeApp. transfer.js: fmtSize. torrent.js: roomTorrent.
"use strict";

let ftSeq = 0;
let ftState = null;

const FT_RES_ORDER = ["1080p", "720p", "2160p", "480p", "other"];
const FT_COPY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v9A2.5 2.5 0 0 0 6.5 18H8"/></svg>';

function ftResKey(x) { return (x && x.res) || "other"; }
function ftResLabel(res) {
  return res === "2160p" ? "4K" : res === "1080p" ? "1080p" : res === "720p" ? "720p" : res === "480p" ? "480p" : "Diğer";
}

function ftDefaultFilter(items, current) {
  const has = (k) => items.some((x) => ftResKey(x) === k);
  if (current && (current === "all" || has(current))) return current;
  return has("1080p") ? "1080p" : "all";
}

async function ftLoad(seq) {
  const st = ftState;
  if (!st || seq !== ftSeq) return;
  st.loading = true;
  st.error = "";
  st.data = null;
  ftRender();
  const tv = st.item.type === "tv";
  const query = `type=${encodeURIComponent(st.item.type)}&id=${encodeURIComponent(st.item.id)}`
    + (tv ? `&s=${st.season}&e=${st.episode}` : "");
  const d = await catApi("/api/tmdb/torrents?" + query);
  if (seq !== ftSeq || ftState !== st || $("filmDlg").hidden) return;
  st.loading = false;
  if (d.error) { st.error = d.error; ftRender(); return; }
  st.data = d;
  st.filter = ftDefaultFilter(Array.isArray(d.items) ? d.items : [], st.filter);
  ftRender();
}

function ftReload() {
  if (!ftState) return;
  ftSeq++;
  void ftLoad(ftSeq);
}

function ftEpisodeRow(st) {
  const row = catEl("div", "ftEp");
  const withLabel = (text, el) => {
    const l = catEl("label", "", text);
    l.appendChild(el);
    return l;
  };
  let seasonEl;
  if (st.seasons > 0) {
    seasonEl = document.createElement("select");
    seasonEl.className = "ftSel";
    seasonEl.setAttribute("aria-label", "Sezon");
    for (let n = 1; n <= st.seasons; n++) {
      const o = document.createElement("option");
      o.value = String(n);
      o.textContent = `${n}. sezon`;
      if (n === st.season) o.selected = true;
      seasonEl.appendChild(o);
    }
    seasonEl.addEventListener("change", () => { st.season = Number(seasonEl.value) || 1; ftReload(); });
  } else {
    seasonEl = document.createElement("input");
    seasonEl.className = "ftNum";
    seasonEl.type = "number";
    seasonEl.min = "0";
    seasonEl.max = "100";
    seasonEl.inputMode = "numeric";
    seasonEl.value = String(st.season);
    seasonEl.setAttribute("aria-label", "Sezon");
    seasonEl.addEventListener("change", () => {
      const n = Number(seasonEl.value);
      if (Number.isInteger(n) && n >= 0 && n <= 100) { st.season = n; ftReload(); } else ftRender();
    });
  }
  row.appendChild(withLabel("Sezon", seasonEl));
  const ep = document.createElement("input");
  ep.className = "ftNum";
  ep.type = "number";
  ep.min = "1";
  ep.max = "2000";
  ep.inputMode = "numeric";
  ep.value = String(st.episode);
  ep.setAttribute("aria-label", "Bölüm");
  ep.addEventListener("change", () => {
    const n = Number(ep.value);
    if (Number.isInteger(n) && n >= 1 && n <= 2000) { st.episode = n; ftReload(); } else ftRender();
  });
  row.appendChild(withLabel("Bölüm", ep));
  return row;
}

async function ftCopy(opt) {
  try {
    await navigator.clipboard.writeText(opt.magnet);
    toast("Magnet linki kopyalandı");
  } catch {
    window.prompt("Magnet linki:", opt.magnet);
  }
}

function ftAddToRoom(opt) {
  if (!roomId || !connected) { toast("Bağlantı yok, eklenemedi"); return; }
  if (typeof roomTorrent !== "undefined" && roomTorrent && roomTorrent.url === opt.magnet) {
    toast("Bu torrent zaten odada");
    closeFilm();
    return;
  }
  send({ type: "torrent", url: opt.magnet });
  toast("Torrent odaya eklendi");
  closeFilm();
}

function ftOptionRow(opt) {
  const wrap = catEl("div", "ftOpt");
  const inRoom = !!roomId && connected;
  const canOpen = !nativeApp;
  const main = catEl("span", "ftMain");
  const name = catEl("span", "ftName", opt.name || opt.file || "Torrent");
  if (opt.file) name.title = opt.file;
  const meta = catEl("span", "ftMeta");
  meta.appendChild(catEl("span", "ftBadge", ftResLabel(opt.res)));
  const bits = [];
  if (opt.size > 0) bits.push(fmtSize(opt.size));
  if (opt.seeds > 0) bits.push(`${opt.seeds} seed`);
  if (opt.source) bits.push(opt.source);
  if (bits.length) meta.appendChild(catEl("span", "", bits.join(" · ")));
  main.append(name, meta);

  let pick;
  if (inRoom) {
    pick = catEl("button", "ftPick");
    pick.type = "button";
    pick.title = "Torrenti odaya ekle";
    pick.append(main, catEl("span", "ftGo", "Ekle"));
    pick.addEventListener("click", () => ftAddToRoom(opt));
  } else if (canOpen) {
    pick = catEl("a", "ftPick");
    pick.href = opt.magnet;
    pick.title = "Torrent programında aç";
    pick.append(main, catEl("span", "ftGo", "Aç"));
    pick.addEventListener("click", () => toast("Torrent programın açılıyor…"));
  } else {
    pick = catEl("button", "ftPick");
    pick.type = "button";
    pick.title = "Magnet linkini kopyala";
    pick.append(main, catEl("span", "ftGo", "Kopyala"));
    pick.addEventListener("click", () => ftCopy(opt));
  }
  wrap.appendChild(pick);
  if (inRoom || canOpen) {
    const copy = catEl("button", "ftCopy");
    copy.type = "button";
    copy.title = "Magnet linkini kopyala";
    copy.setAttribute("aria-label", "Magnet linkini kopyala");
    copy.innerHTML = FT_COPY_SVG;
    copy.addEventListener("click", () => ftCopy(opt));
    wrap.appendChild(copy);
  }
  return wrap;
}

function ftRender() {
  const box = $("filmTorrents");
  if (!box) return;
  const st = ftState;
  if (!st) { box.hidden = true; box.textContent = ""; return; }
  box.hidden = false;
  box.textContent = "";
  box.appendChild(catEl("p", "menuHead", "Torrent seçenekleri"));
  if (st.item.type === "tv") box.appendChild(ftEpisodeRow(st));
  if (st.loading) { box.appendChild(catNote("Torrent seçenekleri aranıyor…")); return; }
  if (st.error) {
    const msg = catEl("div", "ftMsg");
    msg.appendChild(catEl("span", "", st.error));
    const again = catEl("button", "ghost small", "Tekrar dene");
    again.type = "button";
    again.addEventListener("click", ftReload);
    msg.appendChild(again);
    box.appendChild(msg);
    return;
  }
  const data = st.data || {};
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) {
    box.appendChild(catNote(!data.imdb
      ? "Bu yapımın IMDb eşleşmesi yok; torrent seçenekleri aranamadı."
      : st.item.type === "tv" ? "Bu bölüm için torrent bulunamadı." : "Bu film için torrent bulunamadı."));
    return;
  }
  const present = [...new Set(items.map(ftResKey))]
    .sort((a, b) => FT_RES_ORDER.indexOf(a) - FT_RES_ORDER.indexOf(b));
  if (present.length > 1) {
    const chips = catEl("div", "ftChips");
    const chip = (key, label) => {
      const c = catEl("button", "ftChip" + (st.filter === key ? " on" : ""), label);
      c.type = "button";
      c.setAttribute("aria-pressed", String(st.filter === key));
      c.addEventListener("click", () => { st.filter = key; ftRender(); });
      chips.appendChild(c);
    };
    chip("all", "Tümü");
    for (const k of present) chip(k, ftResLabel(k));
    box.appendChild(chips);
  }
  let shown = items.filter((x) => st.filter === "all" || ftResKey(x) === st.filter);
  if (st.filter === "all") shown = [...shown].sort((a, b) => b.seeds - a.seeds).slice(0, 12);
  const list = catEl("div", "ftList");
  for (const x of shown) list.appendChild(ftOptionRow(x));
  box.appendChild(list);
  box.appendChild(catEl("p", "ftNote", roomId && connected
    ? "Seçtiğin torrent odaya eklenir; indirmeyi herkes kendi cihazında başlatır."
    : nativeApp
      ? "Bir odaya girince seçenekleri tek dokunuşla odaya ekleyebilirsin. Şimdilik dokununca magnet linkini kopyalar."
      : "Bir odaya girince seçenekleri tek dokunuşla odaya ekleyebilirsin. Şimdilik torrent programında açabilir ya da magnet linkini kopyalayabilirsin."));
}

function filmTorrentsOpen(item) {
  if (!$("filmTorrents")) return;
  ftSeq++;
  ftState = {
    key: tmKey(item), item, season: 1, episode: 1, seasons: 0,
    loading: true, error: "", data: null, filter: "",
  };
  void ftLoad(ftSeq);
}

// TMDB'den ayrıntı gelince dizi için sezon sayısı bilinir; sezon listesi tazelenir.
function filmTorrentsInfo(item, d) {
  const st = ftState;
  if (!st || st.key !== tmKey(item) || st.item.type !== "tv") return;
  const seasons = Number(d && d.seasons) || 0;
  if (seasons > 0 && seasons !== st.seasons) {
    st.seasons = Math.min(100, Math.floor(seasons));
    ftRender();
  }
}

function filmTorrentsCancel() {
  ftSeq++;
  ftState = null;
  const box = $("filmTorrents");
  if (box) { box.hidden = true; box.textContent = ""; }
}
