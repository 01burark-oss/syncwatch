// "İntroyu atla": dizi bölümlerinde jeneriği bulur, basınca bütün oda birlikte atlar.
// Yöntem (Intro Skipper'dakine benzer fikir, kod bağımsız yazıldı): bölümün ilk
// dakikalarının sesinden kısa bir ses parmak izi çıkarılır ve aynı dizinin başka
// bir bölümünün parmak iziyle karşılaştırılır. İki bölümde de aynı kalan uzun
// parça (15 sn - 2,5 dk) introdur. Parmak izleri sunucuda (R2) dizi + bölüm
// adıyla durur; böylece bir bölüm bir kez izlenince sonraki bölümlerde intro
// hemen bulunur, iki dosyanın aynı anda elde olması gerekmez.
// Atlama normal bir sarma olarak gider (video.currentTime), oda zaten bunu eşitler.
// Animelerde önce AniSkip'in hazır verisine bakılır (sunucuda /api/aniskip): orada
// intro varsa ses incelenmez ve ilk bölümde de çalışır; bitiş jeneriği de gelir
// ("Jeneriği atla").

const IN_SR = 5512;          // parmak izi için ses örnekleme hızı (Hz)
const IN_WIN = 2048;         // çerçeve (≈0,37 sn)
const IN_HOP_S = 0.1;        // çerçeveler arası (sn) → saniyede 10 değer
const IN_BANDS = 33;         // 300-2000 Hz arası logaritmik bantlar → 32 bit
const IN_MAX_S = 600;        // bölümün en fazla ilk 10 dakikası incelenir
const IN_PART = 0.4;         // ... ya da ilk %40'ı (hangisi kısaysa)
const IN_MIN_DUR = 8 * 60;   // bundan kısa videolar bölüm sayılmaz
const IN_BITS = 10;          // iki çerçeve en fazla bu kadar bit farklıysa "aynı"
const IN_GAP = 20;           // eşleşmeler arası en fazla 2 sn boşluk
const IN_MIN_LEN = 150;      // intro en az 15 sn
const IN_MAX_LEN = 1500;     // intro en fazla 2,5 dk
const IN_DENSITY = 0.35;     // parçadaki çerçevelerin en az bu kadarı eşleşmeli

function inPopcnt(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// Yerinde, 2'nin kuvveti uzunlukta karmaşık FFT.
function inFft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// Mono 5512 Hz sesten her 0,1 sn için 32 bitlik değer. Sessiz çerçeveler 0 olur
// (karşılaştırmada hiçbir şeyle eşleşmez; dijital sessizlik her yerde aynıdır).
function inFingerprint(pcm) {
  const hop = Math.round(IN_SR * IN_HOP_S);
  const frames = pcm.length < IN_WIN ? 0 : Math.floor((pcm.length - IN_WIN) / hop) + 1;
  const out = new Uint32Array(frames);
  const win = new Float32Array(IN_WIN);
  for (let i = 0; i < IN_WIN; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (IN_WIN - 1));
  const edges = [];
  for (let b = 0; b <= IN_BANDS; b++) edges.push(Math.round(300 * Math.pow(2000 / 300, b / IN_BANDS) * IN_WIN / IN_SR));
  const re = new Float64Array(IN_WIN), im = new Float64Array(IN_WIN);
  let prev = null;
  const cur = new Float64Array(IN_BANDS);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    let pow = 0;
    for (let i = 0; i < IN_WIN; i++) { const v = pcm[o + i]; pow += v * v; re[i] = v * win[i]; im[i] = 0; }
    inFft(re, im);
    for (let b = 0; b < IN_BANDS; b++) {
      let e = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k];
      cur[b] = e;
    }
    let h = 0;
    if (prev && pow / IN_WIN > 1e-7) {
      for (let b = 0; b < 32; b++) {
        const d = (cur[b] - cur[b + 1]) - (prev[b] - prev[b + 1]);
        if (d > 0) h |= 1 << b;
      }
      h = h >>> 0;
      if (h === 0) h = 1;
    }
    out[f] = pow / IN_WIN > 1e-7 ? h : 0;
    prev = prev || new Float64Array(IN_BANDS);
    prev.set(cur);
  }
  return out;
}

// a ile b arasında, bir kaymada uzun süre birbirini tutan en uzun parçayı bulur.
// Döner: { a0, a1, b0, b1 } (çerçeve sırası) ya da null.
async function inCompare(a, b) {
  let best = null, bestLen = 0;
  const na = a.length, nb = b.length;
  for (let d = -(nb - 1), n = 0; d < na; d++, n++) {
    if (n % 400 === 399) await new Promise((r) => setTimeout(r, 0)); // sayfayı kilitleme
    const i0 = Math.max(0, d), i1 = Math.min(na, nb + d);
    if (i1 - i0 < IN_MIN_LEN) continue;
    // Hızlı ön eleme: her 4. çerçeveye bak; 100 çerçevelik (10 sn) bir blokta
    // en az 6 eşleşme yoksa bu kaymada intro olamaz (rastgele eşleşme ≈ %2,5).
    let cand = false;
    for (let blk = i0; blk + 100 <= i1 && !cand; blk += 50) {
      let c = 0;
      for (let i = blk; i < blk + 100; i += 4) {
        const x = a[i], y = b[i - d];
        if (x !== 0 && y !== 0 && inPopcnt(x ^ y) <= IN_BITS) c++;
      }
      cand = c >= 6;
    }
    if (!cand) continue;
    let start = -1, last = -1, cnt = 0;
    const close = () => {
      const len = last - start + 1;
      if (len >= IN_MIN_LEN && len <= IN_MAX_LEN && cnt / len >= IN_DENSITY && len > bestLen) {
        bestLen = len;
        best = { a0: start, a1: last, b0: start - d, b1: last - d };
      }
      start = -1;
    };
    for (let i = i0; i < i1; i++) {
      const x = a[i], y = b[i - d];
      const ok = x !== 0 && y !== 0 && inPopcnt(x ^ y) <= IN_BITS;
      if (start >= 0 && i - last > IN_GAP) close();
      if (!ok) continue;
      if (start < 0) { start = i; cnt = 0; }
      last = i;
      cnt++;
    }
    if (start >= 0) close();
  }
  if (!best) return null;
  // Kenarlardaki rastgele eşleşmeleri at: uç, ardından gelen 1 sn'de en az 3
  // eşleşme olan bir yere gelene kadar içeri çekilir.
  const d = best.a0 - best.b0;
  const m = (i) => { const x = a[i], y = b[i - d]; return x !== 0 && y !== 0 && inPopcnt(x ^ y) <= IN_BITS ? 1 : 0; };
  const dense = (i, dir) => { let c = 0; for (let k = 0; k < 10; k++) c += m(i + dir * k); return c >= 3; };
  let s0 = best.a0, s1 = best.a1;
  while (s1 - s0 > IN_MIN_LEN && !(m(s0) && dense(s0, 1))) s0++;
  while (s1 - s0 > IN_MIN_LEN && !(m(s1) && dense(s1, -1))) s1--;
  if (s1 - s0 < IN_MIN_LEN) return null;
  return { a0: s0, a1: s1, b0: s0 - d, b1: s1 - d };
}

// Parmak izi çerçevesinden (sırası) saniyeye.
const inTime = (t0, f) => t0 + f * IN_HOP_S;

if (typeof document !== "undefined") {
// ---------- Arayüz ----------
const INTRO_CACHE = "sw-intro:";
let intro = null;          // { key, op: {start, end} | null, ed: {start, end} | null } şu anki bölüm
let inBusy = "";           // incelenen kaynağın anahtarı
let inTried = "";          // bu oturumda denenmiş kaynak
let inTimer = 0;

const inBtn = document.createElement("button");
inBtn.id = "introSkip";
inBtn.className = "introSkip";
inBtn.type = "button";
inBtn.hidden = true;
inBtn.innerHTML = '<span class="introSkipTx">İntroyu atla</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5v13l9.5-6.5zM16 5.5h3v13h-3z" class="fill"/></svg>';
$("videoWrap").appendChild(inBtn);

function inDiag(t) { try { if (typeof diag === "function") diag("intro: " + t); } catch {} }

// Şu an açık kaynağın anahtarı (dosya adı + boyut) ve hangi bölüm olduğu.
function inSrcKey() {
  if (!fileLoaded || !myFile || !myFile.name) return "";
  return myFile.name + "|" + (myFile.size || (typeof tStream !== "undefined" && tStream && tStream.size) || (typeof dls !== "undefined" && dls && dls.size) || 0);
}
// Anime yayın adı: "[Grup] Ad - 05 (1080p) [ABCD1234].mkv", "Ad S2 - 05v2.mkv".
function inAnimeName(name) {
  const base = String(name || "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/_/g, " ").replace(/\s+/g, " ").trim();
  const m = /^(.+?) - (\d{1,4})(?:v\d)?(?: |$)/.exec(base);
  if (!m) return null;
  let title = m[1].trim(), s = 1;
  const sm = / S(\d{1,2})$/i.exec(title);
  if (sm) { s = Number(sm[1]); title = title.slice(0, sm.index).trim(); }
  return title.length >= 2 ? { title, s, e: Number(m[2]) } : null;
}
function inSlug(t) { return t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50); }
function inEpisode() {
  if (typeof nowTm !== "undefined" && nowTm && nowTm.type === "tv" && nowEp) {
    return { show: "tv" + nowTm.id, tv: nowTm.id, s: nowEp.season, e: nowEp.episode };
  }
  // Film olarak eşleştiyse bölüm değildir.
  if (typeof nowTm !== "undefined" && nowTm && nowTm.type === "movie") return null;
  // Katalogla eşleşmediyse dosya adından: "Dizi.Adi.S01E02..."
  const name = myFile ? myFile.name : "";
  const m = /^(.*?)[\s._-]*\bS(\d{1,2})[\s._-]?E(\d{1,3})\b/i.exec(name);
  if (m) {
    const slug = inSlug(m[1]);
    return slug ? { show: "n-" + slug, s: Number(m[2]), e: Number(m[3]) } : null;
  }
  const a = inAnimeName(name);
  const slug = a && inSlug(a.title);
  return slug ? { show: "n-" + slug, s: a.s, e: a.e, anime: a.title } : null;
}

// AniSkip'te bu bölümün intro / bitiş jeneriği zamanları (yoksa null).
async function inAniskip(ep, dur) {
  const q = { e: ep.e, len: Math.round(dur) };
  if (ep.tv) { q.tv = ep.tv; q.s = ep.s; }
  else if (ep.anime && ep.s === 1) q.q = ep.anime;
  else return null;
  const r = await fetch("/api/aniskip?" + new URLSearchParams(q).toString()).catch(() => null);
  const d = r && r.ok ? await r.json().catch(() => null) : null;
  if (!d || !d.found) return null;
  const ok = (x) => x && x.end > x.start && x.end <= dur + 2 ? { start: x.start < 3 ? 0 : x.start, end: Math.min(x.end, dur) } : null;
  const op = ok(d.op), ed = ok(d.ed);
  return op || ed ? { op, ed } : null;
}

function inCacheGet(key) {
  try {
    const v = JSON.parse(localStorage.getItem(INTRO_CACHE + key) || "null");
    if (!v) return null;
    // Bulunamadı kaydı: kaç başka bölümle karşılaştırıldığı (n) biliniyorsa, sunucuda yeni
    // bölüm izi oldukça yeniden bakılır (introCheck). Eski kayıtlar 6 saat sonra silinir.
    if (v.none && typeof v.n !== "number" && Date.now() - v.at > 6 * 3600e3) return null;
    return v;
  } catch { return null; }
}
function inCacheSet(key, v) {
  try {
    localStorage.setItem(INTRO_CACHE + key, JSON.stringify({ ...v, at: Date.now() }));
    // Eski kayıtlar birikmesin: en fazla 200 tane.
    const ks = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(INTRO_CACHE)) ks.push(k); }
    if (ks.length > 200) {
      ks.map((k) => [k, (JSON.parse(localStorage.getItem(k) || "{}").at) || 0]).sort((x, y) => x[1] - y[1])
        .slice(0, ks.length - 200).forEach(([k]) => localStorage.removeItem(k));
    }
  } catch {}
}

// Videonun ses izini okuyacak kaynak: seçilen dosya ya da akış adresi.
function inSource() {
  if (myFileObj) return new Mediabunny.BlobSource(myFileObj);
  const st = (typeof tStream !== "undefined" && tStream) || (typeof dls !== "undefined" && dls) || null;
  const cur = video.currentSrc || video.src || "";
  if (!cur || cur.startsWith("blob:")) return null;
  let url;
  try { const u = new URL(cur, location.href); u.searchParams.set("n", `i${Date.now()}`); url = u.href; } catch { return null; }
  if (st && st.size && typeof scUrlSource === "function") return scUrlSource(url, st.size);
  if (typeof linkMode !== "undefined" && linkMode === "stream" && /^https?:/.test(url)) return new Mediabunny.UrlSource(url);
  return null;
}

// Baştan `len` saniyelik sesi okuyup 5512 Hz mono parmak izine çevirir.
async function inReadPrint(len, still) {
  if (typeof sesCozHazirla !== "function") throw new Error("çözücü yok");
  await sesCozHazirla();
  const source = inSource();
  if (!source) throw new Error("kaynak yok");
  const input = new Mediabunny.Input({ source, formats: Mediabunny.ALL_FORMATS });
  try {
    const tracks = await input.getAudioTracks();
    let track = null;
    for (const t of tracks) if (await t.canDecode().catch(() => false)) { track = t; break; }
    if (!track) throw new Error("ses izi çözülemiyor (" + (tracks.map((t) => t.codec).join(", ") || "yok") + ")");
    const sink = new Mediabunny.AudioBufferSink(track);
    const pcm = new Float32Array(Math.ceil(len * IN_SR) + IN_WIN);
    let n = 0, t0 = null, acc = 0, accN = 0, pos = 0, step = 0;
    for await (const w of sink.buffers(0, len)) {
      if (!still()) throw new Error("kaynak değişti");
      const buf = w.buffer;
      if (t0 === null) { t0 = w.timestamp; step = buf.sampleRate / IN_SR; pos = 0; }
      const chs = buf.numberOfChannels, data = [];
      for (let c = 0; c < Math.min(chs, 2); c++) data.push(buf.getChannelData(c));
      const L = buf.length;
      for (let i = 0; i < L; i++) {
        acc += data.length > 1 ? (data[0][i] + data[1][i]) * 0.5 : data[0][i];
        accN++;
        pos++;
        if (pos >= step) {
          pos -= step;
          if (n < pcm.length) pcm[n++] = acc / accN;
          acc = 0; accN = 0;
        }
      }
      if (n >= pcm.length) break;
    }
    if (t0 === null || n < IN_SR * 60) throw new Error("yeterli ses okunamadı");
    return { t0, print: inFingerprint(pcm.subarray(0, n)) };
  } finally {
    try { input.dispose(); } catch {}
  }
}

const inApi = (q) => "/api/intro?" + new URLSearchParams(q).toString();
// Sunucudaki izli bölümler ([sezon, bölüm] listesi); ulaşılamazsa null.
const inList = (show) => fetch(inApi({ show, list: "1" })).then((r) => r.ok ? r.json() : null).then((d) => d && Array.isArray(d.eps) ? d.eps : null).catch(() => null);

// Odadakiyle paylaşma: aynı dosyayı (ad + boyut) izleyen herkes bulunan intro'yu kullanır.
// TV sesi kendisi incelemez (zayıf işlemcide açılışta görüntüyü takıltıyordu); odadaki
// bilgisayar ya da telefon bulunca TV'ye de gelir.
const inShared = new Map();   // kaynak anahtarı -> { op, ed }
const inIsTv = () => document.documentElement.classList.contains("tv");
function inShare(key, op, ed) {
  if (!key || (!op && !ed) || typeof send !== "function") return;
  const i = key.lastIndexOf("|");
  send({ type: "intro", name: key.slice(0, i), size: Number(key.slice(i + 1)) || 0, op, ed });
}
function onIntroMessage(m) {
  if (!m || (typeof myId !== "undefined" && m.fromId === myId) || !m.name) return;
  const key = m.name + "|" + (m.size || 0);
  const v = { op: m.op || null, ed: m.ed || null };
  inShared.set(key, v);
  if (inShared.size > 20) inShared.delete(inShared.keys().next().value);
  if (key !== inSrcKey() || (intro && intro.key === key && intro.op)) return;
  intro = { key, op: v.op, ed: v.ed || (intro && intro.key === key ? intro.ed : null) };
  inTried = key;
  inCacheSet(key, { op: intro.op, ed: intro.ed });
  inRender();
}

async function introCheck() {
  const key = inSrcKey();
  if (!key || inBusy === key || inTried === key) return;
  const ep = inEpisode();
  if (!ep) return;
  let cached = inCacheGet(key);
  let listP = null;
  if (cached && cached.none && typeof cached.n === "number" && !inIsTv()) {
    // Daha önce bulunamadı: o zamandan beri başka bölümlerin izi eklendiyse yeniden incele.
    inBusy = key;
    listP = inList(ep.show);
    const eps = await listP;
    if (inBusy === key) inBusy = "";
    if (inSrcKey() !== key || inTried === key) return;
    if (eps && eps.filter(([s, e]) => s !== ep.s || e !== ep.e).length > cached.n) { inDiag("yeni bölüm izleri var, yeniden bakılıyor"); cached = null; }
    else listP = null;
  }
  if (cached) {
    inTried = key;
    // Eski kayıtlar { start, end } biçiminde.
    const op = cached.op || (cached.end > 0 ? { start: cached.start, end: cached.end } : null);
    if (op || cached.ed) { intro = { key, op, ed: cached.ed || null }; inShare(key, op, cached.ed || null); }
    inRender();
    return;
  }
  const got = inShared.get(key);
  if (got) {
    inTried = key;
    intro = { key, op: got.op, ed: got.ed };
    inCacheSet(key, got);
    inRender();
    return;
  }
  const dur = video.duration;
  if (!(dur > IN_MIN_DUR) || !isFinite(dur)) return;
  const len = Math.min(IN_MAX_S, dur * IN_PART);
  inBusy = key;
  inTried = key;
  const still = () => inSrcKey() === key;
  let ed = null;
  try {
    // Anime: AniSkip'in hazır verisi. Intro oradaysa ses incelenmez.
    const ani = await inAniskip(ep, dur).catch(() => null);
    if (!still()) return;
    if (ani) {
      inDiag(`AniSkip: ${ani.op ? "intro" : "-"} ${ani.ed ? "jenerik" : "-"}`);
      ed = ani.ed;
      if (ani.op) {
        intro = { key, op: ani.op, ed };
        inCacheSet(key, { op: ani.op, ed });
        inShare(key, ani.op, ed);
        inRender();
        return;
      }
      intro = { key, op: null, ed };
      inRender();
    }
    // Kaldığın yerden açıldıysa ve intro çoktan geçtiyse uğraşma.
    if (video.currentTime > len) { if (!ani) inTried = ""; return; }
    // TV: 10 dakikalık sesi çözmek zayıf işlemcide oynatmayı takıltıyor; odadan gelmesini bekle.
    if (inIsTv()) { inDiag("TV: ses incelenmiyor, odadan beklenir"); return; }
    if (!listP) listP = inList(ep.show);
    const mine = await inReadPrint(len, still);
    const listed = await listP;
    const eps = listed || [];
    if (!still()) return;
    const others = eps.filter(([s, e]) => s !== ep.s || e !== ep.e);
    // Kendi bölümümüzün izi yoksa sonraki bölümler için bırak.
    if (!eps.some(([s, e]) => s === ep.s && e === ep.e)) {
      fetch(inApi({ show: ep.show, s: ep.s, e: ep.e }), { method: "PUT", body: mine.print.buffer }).catch(() => {});
    }
    // Aynı sezondan en yakın bölümler önce, sonra diğer sezonlar.
    others.sort((x, y) => ((x[0] !== ep.s) - (y[0] !== ep.s)) || (Math.abs(x[0] - ep.s) - Math.abs(y[0] - ep.s)) || (Math.abs(x[1] - ep.e) - Math.abs(y[1] - ep.e)));
    let found = null, missed = false;
    for (const [s, e] of others.slice(0, 3)) {
      const r = await fetch(inApi({ show: ep.show, s, e })).catch(() => null);
      if (!still()) return;
      if (!r || !r.ok) { missed = true; continue; }
      const other = new Uint32Array(await r.arrayBuffer());
      const m = await inCompare(mine.print, other);
      if (!still()) return;
      if (m) { found = m; inDiag(`${s}x${e} ile eşleşti`); break; }
    }
    // n: kaç bölümle denendi (bir iz alınamadıysa yazılmaz, 6 saat sonra yeniden denenir).
    const none = listed && !missed ? { none: true, ed, n: others.length } : { none: true, ed };
    if (!others.length) { inDiag("karşılaştıracak başka bölüm yok"); inCacheSet(key, none); return; }
    if (!found) { inDiag("ortak parça bulunamadı"); inCacheSet(key, none); return; }
    const start = Math.max(0, inTime(mine.t0, found.a0));
    const end = inTime(mine.t0, found.a1) + 0.3;
    const op = { start: start < 3 ? 0 : start, end };
    intro = { key, op, ed };
    inCacheSet(key, { op, ed });
    inShare(key, op, ed);
    inRender();
  } catch (err) {
    inDiag(String(err && err.message || err).slice(0, 80));
  } finally {
    if (inBusy === key) inBusy = "";
  }
}

// Şu an içinde olunan atlanabilir parça: "op" (intro), "ed" (bitiş jeneriği) ya da null.
function inSeg() {
  if (!intro || !fileLoaded) return null;
  const t = video.currentTime;
  const inside = (x) => x && t >= x.start - 0.5 && t < x.end - 2;
  return inside(intro.op) ? "op" : inside(intro.ed) ? "ed" : null;
}
const inTx = inBtn.querySelector(".introSkipTx");
function inRender() {
  const key = inSrcKey();
  if (intro && intro.key !== key) intro = null;
  const seg = inSeg();
  const show = !!seg;
  if (seg) {
    const tx = seg === "ed" ? "Jeneriği atla" : "İntroyu atla";
    if (inTx.textContent !== tx) inTx.textContent = tx;
  }
  if (show === !inBtn.hidden) return;
  inBtn.hidden = !show;
  // TV'de kumandanın Tamam tuşu doğrudan atlasın (aşağıdaki keydown).
  if (!show && document.activeElement === inBtn) inBtn.blur();
}

function introSkip() {
  if (!intro || intro.key !== inSrcKey()) return;
  const seg = inSeg();
  if (!seg) return;
  video.currentTime = Math.min(intro[seg].end, (video.duration || Infinity) - 1);
  inBtn.hidden = true;
  if (typeof toast === "function") toast(seg === "ed" ? "Jenerik atlandı" : "İntro atlandı");
}

inBtn.addEventListener("click", (e) => { e.stopPropagation(); introSkip(); });
video.addEventListener("timeupdate", inRender);
video.addEventListener("emptied", () => { intro = null; inRender(); });
// Oynatma başlayınca biraz bekleyip arkada incele (açılışla yarışmasın).
video.addEventListener("playing", () => {
  clearTimeout(inTimer);
  inTimer = setTimeout(introCheck, 4000);
});
// Katalog eşleşmesi oynatmadan sonra gelirse.
function introMatched() {
  if (!video.paused) { clearTimeout(inTimer); inTimer = setTimeout(introCheck, 2000); }
}

// Televizyonda: düğme görünürken ve odak boştayken Tamam atlar.
window.addEventListener("keydown", (e) => {
  if (inBtn.hidden || !document.documentElement.classList.contains("tv")) return;
  const k = (e.key === "Unidentified" || !e.key) && (e.keyCode === 23 || e.keyCode === 13) ? "Enter" : e.key;
  if (k !== "Enter") return;
  const act = document.activeElement;
  if (act && act !== document.body && act !== video && act !== inBtn) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  introSkip();
}, true);

window.introMatched = introMatched;
// Bitiş jeneriği: { start, end } ya da null (jenerik.js).
window.introEd = () => (intro && intro.key === inSrcKey() && intro.ed) || null;
window.onIntroMessage = onIntroMessage;
}
