// Film kartındaki "Torrent seçenekleri" bölümü.
// TMDB'deki filmin IMDb kimliğiyle Torrentio'dan bulunan seçenekler listelenir.
// Torrentio yanıtı cihazdan doğrudan alınır (Worker'ın paylaşımlı IP'si sık sık
// 429 alıyor); seçeneklere çevirme/süzme sunucuda yapılır (/api/tmdb/torrents/parse).
// Bir seçenek odaya magnet linki olarak eklenir; indirme
// her cihazda kendi tarafında yapılır (bkz. torrent.js). Oda dışındayken
// tarayıcıda bağlantı torrent programında açılır, magnet kopyalanabilir.
// Uygulamada (Android/Windows) ana ekrandan seçilince yeni bir oda açılır;
// torrent odaya eklenir ve uygulamanın içinde inmeye başlar.
//
// catalog.js: $, catApi, catEl, catNote, tmKey, closeFilm. app.js: roomId,
// connected, send, toast, nativeApp, desktopApp, enterRoom, newRoomCode.
// transfer.js: fmtSize. torrent.js: roomTorrent, tNative, tJob, startTorrent.
"use strict";

let ftSeq = 0;
let ftEpsSeq = 0;
let ftState = null;

const FT_RES_ORDER = ["1080p", "720p", "2160p", "480p", "other"];
const FT_TORRENTIO = "https://torrentio.strem.fun";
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
  const tv = st.item.type === "tv";
  const query = `type=${encodeURIComponent(st.item.type)}&id=${encodeURIComponent(st.item.id)}`
    + (tv ? `&s=${st.season}&e=${st.episode}` : "");
  if (!st.imdb) {
    // Film bilgisi (IMDb kimliği) henüz gelmediyse bekle; bilgi hatası olduysa
    // eski sunucu ucunu tekrar denemek için aşağıdaki yola düşer.
    if (!st.metaChecked) { ftRender(); return; }
    st.loading = true;
    st.error = "";
    st.data = null;
    ftRender();
    const d = await catApi("/api/tmdb/torrents?" + query);
    if (seq !== ftSeq || ftState !== st || $("filmDlg").hidden) return;
    st.loading = false;
    if (d.error) { st.error = d.error; ftRender(); return; }
    st.data = d;
    st.filter = ftDefaultFilter(Array.isArray(d.items) ? d.items : [], st.filter);
    ftRender();
    return;
  }
  st.loading = true;
  st.error = "";
  st.data = null;
  ftRender();
  const sid = tv ? `${st.imdb}:${st.season}:${st.episode}` : st.imdb;
  const src = `${FT_TORRENTIO}/stream/${tv ? "series" : "movie"}/${encodeURIComponent(sid)}.json`;
  let streams = null;
  try {
    const r = await fetch(src);
    if (!r.ok) throw new Error(`Torrentio ${r.status}`);
    const j = await r.json();
    if (!j || !Array.isArray(j.streams)) throw new Error("Torrentio yanıtı okunamadı");
    streams = j.streams.slice(0, 1500).map((s) => {
      const x = s && typeof s === "object" ? s : {};
      return {
        name: x.name,
        title: x.title,
        infoHash: x.infoHash,
        behaviorHints: x.behaviorHints && typeof x.behaviorHints === "object" ? { filename: x.behaviorHints.filename } : undefined,
        sources: Array.isArray(x.sources) ? x.sources.slice(0, 12) : undefined,
      };
    });
  } catch {
    streams = null;
  }
  if (seq !== ftSeq || ftState !== st || $("filmDlg").hidden) return;
  let d;
  if (streams) {
    d = streams.length
      ? await catApi("/api/tmdb/torrents/parse?" + query, { streams })
      : { imdb: st.imdb, items: [] };
  } else {
    // Doğrudan istek olmadıysa sunucu ucunu dene (önbelleğe düşmüş olabilir).
    d = await catApi("/api/tmdb/torrents?" + query);
  }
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

// Sıradaki bölüm için Torrentio seçenekleri: film kartını açmadan, aynı doğrudan
// cihaz yolunu kullanarak kaynakları hazırlar. (devam.js ön indirme için çağırır.)
async function ftNextOptions(item, season, episode) {
  const query = `type=tv&id=${encodeURIComponent(item.id)}&s=${season}&e=${episode}`;
  let imdb = item.imdb ? String(item.imdb) : "";
  if (!imdb) {
    const info = await catGet(`/api/tmdb/info?type=tv&id=${encodeURIComponent(item.id)}`).catch(() => null);
    imdb = info && info.imdb ? String(info.imdb) : "";
  }
  let streams = null;
  if (imdb) {
    try {
      const r = await fetch(`${FT_TORRENTIO}/stream/series/${encodeURIComponent(`${imdb}:${season}:${episode}`)}.json`);
      if (!r.ok) throw new Error(`Torrentio ${r.status}`);
      const j = await r.json();
      if (!j || !Array.isArray(j.streams)) throw new Error("Torrentio yanıtı okunamadı");
      streams = j.streams.slice(0, 1500).map((s) => {
        const x = s && typeof s === "object" ? s : {};
        return {
          name: x.name,
          title: x.title,
          infoHash: x.infoHash,
          behaviorHints: x.behaviorHints && typeof x.behaviorHints === "object" ? { filename: x.behaviorHints.filename } : undefined,
          sources: Array.isArray(x.sources) ? x.sources.slice(0, 12) : undefined,
        };
      });
    } catch {
      streams = null;
    }
  }
  if (streams) {
    if (!streams.length) return { imdb, items: [] };
    return await catApi("/api/tmdb/torrents/parse?" + query, { streams });
  }
  // Doğrudan istek olmadıysa sunucu ucunu dene (önbelleğe düşmüş olabilir).
  return await catApi("/api/tmdb/torrents?" + query);
}

// Sezonun bölüm adlarını TMDB'den alır; seçim listesi bununla dolar.
async function ftLoadEpisodes(st, season) {
  if (!st || st.item.type !== "tv") return;
  const my = ++ftEpsSeq;
  st.episodes = null;
  st.epsLoading = true;
  st.epsError = "";
  ftRender();
  const d = await catApi(`/api/tmdb/season?id=${encodeURIComponent(st.item.id)}&s=${season}`);
  if (my !== ftEpsSeq || ftState !== st || st.season !== season) return;
  st.epsLoading = false;
  if (d.error) { st.epsError = d.error; ftRender(); return; }
  const eps = (Array.isArray(d.episodes) ? d.episodes : [])
    .filter((e) => e && Number.isInteger(e.n) && e.n > 0)
    .map((e) => ({ n: e.n, name: String(e.name || ""), date: String(e.date || "") }));
  st.episodes = eps;
  if (eps.length && !eps.some((e) => e.n === st.episode)) {
    st.episode = eps[0].n;
    ftReload();
    return;
  }
  ftRender();
}

function ftChangeSeason(st, season) {
  st.season = season;
  st.episode = 1;
  st.episodes = null;
  st.epsError = "";
  ftSeq++;
  void ftLoadEpisodes(st, season);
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
    seasonEl.addEventListener("change", () => ftChangeSeason(st, Number(seasonEl.value) || 1));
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
  if (Array.isArray(st.episodes) && st.episodes.length) {
    const sel = document.createElement("select");
    sel.className = "ftSel ftEpSel";
    sel.setAttribute("aria-label", "Bölüm");
    for (const e of st.episodes) {
      const o = document.createElement("option");
      o.value = String(e.n);
      o.textContent = `${e.n}. Bölüm${e.name ? " · " + e.name : ""}`;
      if (e.n === st.episode) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => { st.episode = Number(sel.value) || 1; ftReload(); });
    row.appendChild(withLabel("Bölüm", sel));
  } else if (st.epsLoading) {
    const wait = catEl("span", "ftEpMsg", "Bölümler yükleniyor…");
    wait.setAttribute("role", "status");
    row.appendChild(wait);
  } else {
    // Bölüm listesi alınamadıysa numarayı elle yazma imkânı kalır.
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
    if (st.epsError) {
      const msg = catEl("span", "ftEpMsg", "Bölüm listesi alınamadı; numarayı yaz.");
      msg.title = st.epsError;
      row.appendChild(msg);
    }
  }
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

// Uygulamada seçilen torrent: önce odaya eklenir, odadaki yankısı gelince
// cihazın içindeki indiriciyle başlar. Oda yoksa yeni oda açılır.
function ftInApp() { return nativeApp || desktopApp; }

function ftAutoStart(magnet, mode) {
  let n = 0;
  const tick = () => {
    if (tNative === false) return;
    if (roomTorrent && roomTorrent.url === magnet && tNative === true) {
      startTorrent(mode);
      return;
    }
    if (n++ < 100) setTimeout(tick, 200);
  };
  tick();
}

// Odaya bağlanmayı bekleyip torrenti gönderir; yankı gelince indirmeyi başlatır.
// Seçilen dosya adı da ipucu olarak verilir; çok bölümlü torrentte indirici
// doğru bölüm dosyasını kendiliğinden seçsin.
function ftQueueInRoom(opt, mode) {
  const magnet = opt.magnet;
  const hint = opt.file || "";
  let sent = false, n = 0;
  const tick = () => {
    if (roomId && connected) {
      if (!sent) {
        if (!(roomTorrent && roomTorrent.url === magnet)) {
          send({ type: "torrent", url: magnet });
          toast("Torrent odaya ekleniyor…");
        }
        sent = true;
      }
      if (sent && roomTorrent && roomTorrent.url === magnet) {
        if (hint) roomTorrent.hint = hint;
        ftAutoStart(magnet, mode === "download" ? "download" : "watch");
        return;
      }
    }
    if (n++ < 150) setTimeout(tick, 200);
    else if (!sent) toast("Bağlantı yok, eklenemedi");
    else toast("Torrent odaya eklenemedi, tekrar dene");
  };
  tick();
}

function ftStartInApp(opt, mode) {
  const magnet = opt.magnet;
  closeFilm();
  if (!roomId) {
    // Ana ekranda: odayı aç, bağlanınca torrenti ekle ve indirmeyi başlat.
    enterRoom(newRoomCode(), true);
    toast("Yeni oda açıldı; torrent hazırlanıyor…");
  }
  ftQueueInRoom(opt, mode === "download" ? "download" : "watch");
}

function ftOptionRow(opt) {
  const wrap = catEl("div", "ftOpt");
  const inRoom = !!roomId;
  const inApp = ftInApp();
  const canOpen = !inApp;
  const main = catEl("span", "ftMain");
  const showFile = !!(ftState && ftState.item.type === "tv" && opt.file);
  const name = catEl("span", "ftName", showFile ? opt.file : (opt.name || opt.file || "Torrent"));
  name.title = showFile ? (opt.name || opt.file) : (opt.file || opt.name || "");
  const meta = catEl("span", "ftMeta");
  meta.appendChild(catEl("span", "ftBadge", ftResLabel(opt.res)));
  const bits = [];
  if (opt.size > 0) bits.push(fmtSize(opt.size));
  if (opt.seeds > 0) bits.push(`${opt.seeds} seed`);
  if (opt.source) bits.push(opt.source);
  if (bits.length) meta.appendChild(catEl("span", "", bits.join(" · ")));
  main.append(name, meta);

  if (inApp) {
    // Uygulamada her kaynak için iki ayrı eylem: inerken izle ya da indir.
    const src = catEl("div", "ftSource");
    const acts = catEl("div", "ftActs");
    const watch = catEl("button", "ftAct ftActWatch", "İzle");
    watch.type = "button";
    watch.title = inRoom ? "Torrenti odaya ekle ve inerken izle" : "Yeni oda aç, torrenti indir ve inerken izle";
    watch.addEventListener("click", () => ftStartInApp(opt, "watch"));
    const download = catEl("button", "ftAct ftActDownload", "İndir");
    download.type = "button";
    download.title = "Torrenti odaya ekle ve bu cihaza indir";
    download.addEventListener("click", () => ftStartInApp(opt, "download"));
    acts.append(watch, download);
    src.append(main, acts);
    wrap.appendChild(src);
    return wrap;
  }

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
  const copy = catEl("button", "ftCopy");
  copy.type = "button";
  copy.title = "Magnet linkini kopyala";
  copy.setAttribute("aria-label", "Magnet linkini kopyala");
  copy.innerHTML = FT_COPY_SVG;
  copy.addEventListener("click", () => ftCopy(opt));
  wrap.appendChild(copy);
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
  if (st.filter === "all") shown = [...shown].sort((a, b) => ((Number(b.match) || 0) - (Number(a.match) || 0)) || b.seeds - a.seeds).slice(0, 12);
  const list = catEl("div", "ftList");
  for (const x of shown) list.appendChild(ftOptionRow(x));
  box.appendChild(list);
  const inApp = ftInApp();
  box.appendChild(catEl("p", "ftNote", inApp
    ? (roomId
      ? "İzle: torrent odaya eklenir, inerken açılır. İndir: odaya eklenir, bitince cihazına kaydedilir."
      : "Ana ekranda seçince yeni bir oda açılır. İzle inerken açar; İndir bitmesini bekleyip cihazına kaydeder.")
    : (roomId
      ? "Seçtiğin torrent odaya eklenir; indirmeyi herkes kendi cihazında başlatır."
      : "Bir odaya girince seçenekleri tek dokunuşla odaya ekleyebilirsin. Şimdilik torrent programında açabilir ya da magnet linkini kopyalayabilirsin.")));
}

function filmTorrentsOpen(item) {
  if (!$("filmTorrents")) return;
  ftSeq++;
  ftState = {
    key: tmKey(item), item, season: 1, episode: 1, seasons: 0,
    episodes: null, epsLoading: item.type === "tv", epsError: "",
    imdb: "", metaChecked: false,
    loading: true, error: "", data: null, filter: "",
  };
  if (item.type === "tv") void ftLoadEpisodes(ftState, 1);
  ftRender();
}

// TMDB'den ayrıntı gelince dizi için sezon sayısı ve IMDb kimliği bilinir;
// torrent araması ancak ondan sonra başlar.
function filmTorrentsInfo(item, d) {
  const st = ftState;
  if (!st || st.key !== tmKey(item)) return;
  if (st.item.type === "tv") {
    const seasons = Number(d && d.seasons) || 0;
    if (seasons > 0 && seasons !== st.seasons) st.seasons = Math.min(100, Math.floor(seasons));
  }
  st.metaChecked = true;
  if (d && d.error) {
    st.loading = false;
    st.error = d.error;
    ftRender();
    return;
  }
  st.imdb = d && typeof d.imdb === "string" && /^tt\d{5,10}$/.test(d.imdb) ? d.imdb : "";
  if (!st.imdb) {
    st.loading = false;
    st.error = "";
    st.data = { imdb: "", items: [] };
    ftRender();
    return;
  }
  ftSeq++;
  void ftLoad(ftSeq);
}

function filmTorrentsCancel() {
  ftSeq++;
  ftEpsSeq++;
  ftState = null;
  const box = $("filmTorrents");
  if (box) { box.hidden = true; box.textContent = ""; }
}
