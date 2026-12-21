// MKV'nin içindeki altyazılar (anime dosyalarında sık: .ass izleri ve yazı tipleri).
// Tarayıcı MKV'deki altyazı izlerini hiç göstermez; burada dosyanın kendisi
// okunur:
// - mkvProbe: baştaki bilgiler (izler, ekli yazı tipleri, dizin). Hızlıdır.
// - mkvScan: kümeleri (Cluster) sırayla okuyup seçilen izin satırlarını verir.
//   Cihazdaki dosyada baştan sona hızla gider. İnerken izlenen akışta (torrent,
//   odadan indirme) oynatılan yerin en fazla ~1 dk ilerisine kadar okur, böylece
//   indirmenin sırasını bozmaz; ileri sarılınca dizinle oraya atlar.
// Kaynak: File/Blob ya da { url, size }.
"use strict";

const MKV = {
  EBML: 0x1A45DFA3, Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
  Info: 0x1549A966, TimestampScale: 0x2AD7B1, Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackType: 0x83,
  CodecID: 0x86, CodecPrivate: 0x63A2, Language: 0x22B59C, LanguageBCP47: 0x22B59D, Name: 0x536E,
  FlagDefault: 0x88, FlagForced: 0x55AA, ContentEncodings: 0x6D80, ContentEncoding: 0x6240, ContentEncodingScope: 0x5032,
  ContentCompression: 0x5034, ContentCompAlgo: 0x4254, ContentCompSettings: 0x4255,
  Attachments: 0x1941A469, AttachedFile: 0x61A7, FileName: 0x466E, FileMimeType: 0x4660, FileData: 0x465C,
  Cluster: 0x1F43B675, Timestamp: 0xE7, SimpleBlock: 0xA3, BlockGroup: 0xA0, Block: 0xA1, BlockDuration: 0x9B,
  Cues: 0x1C53BB6B, CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7, CueClusterPosition: 0xF1,
  Tags: 0x1254C367, Chapters: 0x1043A770,
};
// Segment'in doğrudan altındaki öğeler: boyutu bilinmeyen bir küme bunlardan biri gelince biter.
const MKV_TOP = new Set([MKV.SeekHead, MKV.Info, MKV.Tracks, MKV.Attachments, MKV.Cluster, MKV.Cues, MKV.Tags, MKV.Chapters]);
const MKV_FONT_MAX = 40 * 1024 * 1024;   // ekli yazı tipleri en fazla (toplam)

// ---------- Okuyucu ----------
function mkvReader(src) {
  if (typeof Blob !== "undefined" && src instanceof Blob) {
    return { size: src.size, read: async (pos, len) => new Uint8Array(await src.slice(pos, Math.min(src.size, pos + len)).arrayBuffer()) };
  }
  const ctrl = new AbortController();
  // Yan okuma: uygulama oynatılan yeri buna göre kaydırmasın (TV önbelleği, bkz. sescoz.js).
  try { const u = new URL(src.url, location.href); u.searchParams.set("aux", "1"); src = { ...src, url: u.href }; } catch {}
  return {
    size: src.size,
    url: true,
    abort: () => ctrl.abort(),
    // Akış en fazla 1 MB'lık parçalar verebilir; eksik gelirse devamı istenir.
    // Henüz inmemiş kısım için biraz bekleyip yeniden denenir.
    read: async (pos, len) => {
      const end = Math.min(src.size, pos + len);
      const out = new Uint8Array(Math.max(0, end - pos));
      let got = 0, fails = 0;
      while (got < out.length) {
        let chunk = null;
        try {
          const r = await fetch(src.url, { headers: { Range: `bytes=${pos + got}-${end - 1}` }, cache: "no-store", signal: ctrl.signal });
          if (r.status === 206 || (r.status === 200 && pos + got === 0)) chunk = new Uint8Array(await r.arrayBuffer());
        } catch (e) { if (ctrl.signal.aborted) throw e; }
        if (!chunk || !chunk.length) {
          if (++fails > 60) throw new Error("akış okunamadı");
          await new Promise((r) => setTimeout(r, 1500));
          if (ctrl.signal.aborted) throw new Error("iptal");
          continue;
        }
        fails = 0;
        const n = Math.min(chunk.length, out.length - got);
        out.set(chunk.subarray(0, n), got);
        got += n;
      }
      return out;
    },
  };
}

// ---------- EBML ----------
// Değişken uzunluklu sayı. raw: kimlik (işaret biti kalır). Boyut "bilinmiyor" ise -1.
function mkvVint(b, i, raw) {
  const x = b[i];
  if (x === undefined || x === 0) return null;
  let n = 1, mask = 0x80;
  while (!(x & mask)) { n++; mask >>= 1; }
  if (i + n > b.length) return null;
  let v = raw ? x : x & (mask - 1);
  let ones = v === mask - 1;
  for (let k = 1; k < n; k++) { v = v * 256 + b[i + k]; if (b[i + k] !== 255) ones = false; }
  return { v: !raw && ones ? -1 : v, n };
}
function mkvHead(b, i) {
  const id = mkvVint(b, i, true);
  if (!id || id.n > 4) return null;
  const sz = mkvVint(b, i + id.n, false);
  if (!sz) return null;
  return { id: id.v, size: sz.v, hl: id.n + sz.n };
}
function mkvUint(b, i, n) { let v = 0; for (let k = 0; k < n; k++) v = v * 256 + b[i + k]; return v; }
const mkvDec = new TextDecoder("utf-8");
function mkvStr(b, i, n) { return mkvDec.decode(b.subarray(i, i + n)).replace(/\0+$/, ""); }
// Bir öğenin çocukları (tümü bellekte).
function* mkvKids(b, i, end) {
  while (i < end) {
    const h = mkvHead(b, i);
    if (!h || h.size < 0 || i + h.hl + h.size > end) return;
    yield { id: h.id, at: i + h.hl, size: h.size };
    i += h.hl + h.size;
  }
}

async function mkvInflate(data) {
  const ds = new DecompressionStream("deflate");
  const out = new Response(new Blob([data]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

// ---------- Baştaki bilgiler ----------
// { tracks: [{ num, kind: "ass"|"srt", codec, lang, name, def, forced, header, comp }],
//   fonts: [{ name, pos, size }], scale, seg, firstCluster, cuesPos }
async function mkvProbe(src) {
  const rd = mkvReader(src);
  try {
    const head = await rd.read(0, 64);
    const e = mkvHead(head, 0);
    if (!e || e.id !== MKV.EBML) return null;
    const s = mkvHead(head, e.hl + e.size);
    if (!s || s.id !== MKV.Segment) return null;
    const seg = e.hl + e.size + s.hl;
    const segEnd = s.size < 0 ? rd.size : Math.min(rd.size, seg + s.size);
    const info = { tracks: [], fonts: [], scale: 1e6, seg, firstCluster: 0, cuesPos: 0, size: rd.size };
    const seek = {};
    const done = new Set();
    const readEl = async (pos, h) => rd.read(pos + h.hl, h.size);
    const handle = async (pos, h) => {
      if (done.has(h.id)) return;
      if (h.id === MKV.SeekHead && h.size < 1e6) {
        const b = await readEl(pos, h);
        for (const k of mkvKids(b, 0, b.length)) {
          if (k.id !== MKV.Seek) continue;
          let id = 0, p = -1;
          for (const c of mkvKids(b, k.at, k.at + k.size)) {
            if (c.id === MKV.SeekID) id = mkvUint(b, c.at, c.size);
            else if (c.id === MKV.SeekPosition) p = mkvUint(b, c.at, c.size);
          }
          if (id && p >= 0 && !(id in seek)) seek[id] = seg + p;
        }
      } else if (h.id === MKV.Info && h.size < 1e6) {
        done.add(h.id);
        const b = await readEl(pos, h);
        for (const c of mkvKids(b, 0, b.length)) if (c.id === MKV.TimestampScale) info.scale = mkvUint(b, c.at, c.size) || 1e6;
      } else if (h.id === MKV.Tracks && h.size < 8e6) {
        done.add(h.id);
        info.tracks = await mkvTracks(await readEl(pos, h));
      } else if (h.id === MKV.Attachments) {
        done.add(h.id);
        info.fonts = await mkvFonts(rd, pos + h.hl, h.size);
      } else if (h.id === MKV.Cues) {
        done.add(h.id);
        info.cuesPos = pos;
      }
    };
    let pos = seg;
    for (let guard = 0; pos < segEnd && guard < 64; guard++) {
      const h = mkvHead(await rd.read(pos, 16), 0);
      if (!h) break;
      if (h.id === MKV.Cluster) { info.firstCluster = pos; break; }
      if (h.size < 0) break;
      await handle(pos, h);
      pos += h.hl + h.size;
    }
    // Sonda duranlar (dizin, bazen ekler ve izler) için arama tablosu.
    for (const id of [MKV.Info, MKV.Tracks, MKV.Attachments, MKV.Cues]) {
      if (done.has(id) || !(id in seek) || seek[id] >= rd.size) continue;
      const h = mkvHead(await rd.read(seek[id], 16), 0);
      if (h && h.id === id && h.size >= 0) await handle(seek[id], h);
    }
    if (!info.firstCluster) return info.tracks.length ? info : null;
    return info;
  } finally {
    if (rd.abort) rd.abort();
  }
}

async function mkvTracks(b) {
  const out = [];
  for (const t of mkvKids(b, 0, b.length)) {
    if (t.id !== MKV.TrackEntry) continue;
    const tr = { num: 0, type: 0, codec: "", lang: "eng", name: "", def: true, forced: false, header: "", comp: null };
    let priv = null, enc = null;
    for (const c of mkvKids(b, t.at, t.at + t.size)) {
      if (c.id === MKV.TrackNumber) tr.num = mkvUint(b, c.at, c.size);
      else if (c.id === MKV.TrackType) tr.type = mkvUint(b, c.at, c.size);
      else if (c.id === MKV.CodecID) tr.codec = mkvStr(b, c.at, c.size);
      else if (c.id === MKV.CodecPrivate) priv = b.slice(c.at, c.at + c.size);
      else if (c.id === MKV.Language) tr.lang = mkvStr(b, c.at, c.size) || tr.lang;
      else if (c.id === MKV.LanguageBCP47) tr.bcp = mkvStr(b, c.at, c.size);
      else if (c.id === MKV.Name) tr.name = mkvStr(b, c.at, c.size);
      else if (c.id === MKV.FlagDefault) tr.def = !!mkvUint(b, c.at, c.size);
      else if (c.id === MKV.FlagForced) tr.forced = !!mkvUint(b, c.at, c.size);
      else if (c.id === MKV.ContentEncodings) enc = mkvEncoding(b, c.at, c.at + c.size);
    }
    const codec = tr.codec;
    tr.kind = /^S_TEXT\/(ASS|SSA)$/.test(codec) || /^S_(ASS|SSA)$/.test(codec) ? "ass" : codec === "S_TEXT/UTF8" ? "srt" : "";
    if (tr.type !== 0x11 && tr.type !== 0) continue;
    if (!tr.kind || !tr.num) continue;
    tr.comp = enc;
    if (priv && enc && enc.scope & 2) priv = await mkvDecode(priv, enc);
    if (priv) tr.header = mkvDec.decode(priv);
    if (tr.bcp) tr.lang = tr.bcp.split("-")[0];
    out.push(tr);
  }
  return out;
}

function mkvEncoding(b, i, end) {
  for (const e of mkvKids(b, i, end)) {
    if (e.id !== MKV.ContentEncoding) continue;
    const r = { scope: 1, algo: -1, settings: null };
    for (const c of mkvKids(b, e.at, e.at + e.size)) {
      if (c.id === MKV.ContentEncodingScope) r.scope = mkvUint(b, c.at, c.size);
      else if (c.id === MKV.ContentCompression) {
        r.algo = 0;
        for (const d of mkvKids(b, c.at, c.at + c.size)) {
          if (d.id === MKV.ContentCompAlgo) r.algo = mkvUint(b, d.at, d.size);
          else if (d.id === MKV.ContentCompSettings) r.settings = b.slice(d.at, d.at + d.size);
        }
      }
    }
    if (r.algo === 0 || r.algo === 3) return r;
  }
  return null;
}
async function mkvDecode(data, enc) {
  if (!enc) return data;
  if (enc.algo === 0) return mkvInflate(data);
  if (enc.algo === 3 && enc.settings) {
    const out = new Uint8Array(enc.settings.length + data.length);
    out.set(enc.settings); out.set(data, enc.settings.length);
    return out;
  }
  return data;
}

// Ekler: yalnızca yazı tiplerinin yeri ve boyutu (içerik gerektiğinde okunur).
async function mkvFonts(rd, at, size) {
  const out = [];
  // Ekler bölümünde yalnızca başlıklar okunur, dosya içerikleri atlanır.
  let pos = at;
  const end = at + size;
  while (pos < end && out.length < 200) {
    const b = await rd.read(pos, 16);
    const h = mkvHead(b, 0);
    if (!h || h.size < 0) break;
    if (h.id === MKV.AttachedFile) {
      let p = pos + h.hl;
      const fend = p + h.size;
      const f = { name: "", mime: "", pos: 0, size: 0 };
      while (p < fend) {
        const cb = await rd.read(p, 16);
        const c = mkvHead(cb, 0);
        if (!c || c.size < 0) break;
        if (c.id === MKV.FileData) { f.pos = p + c.hl; f.size = c.size; }
        else if ((c.id === MKV.FileName || c.id === MKV.FileMimeType) && c.size < 1024) {
          const v = mkvStr(await rd.read(p + c.hl, c.size), 0, c.size);
          if (c.id === MKV.FileName) f.name = v; else f.mime = v;
        }
        p += c.hl + c.size;
      }
      if (f.size && (/font|truetype|opentype|sfnt/i.test(f.mime) || /\.(ttf|otf|ttc|woff2?)$/i.test(f.name))) out.push(f);
    }
    pos += h.hl + h.size;
  }
  return out;
}

// Yazı tiplerinin içeriği (toplam en fazla MKV_FONT_MAX; zayıf cihazda daha az).
async function mkvFontData(src, info) {
  const rd = mkvReader(src);
  const max = (navigator.deviceMemory || 8) <= 2 ? 12 * 1024 * 1024 : MKV_FONT_MAX;
  const out = [];
  let total = 0;
  try {
    for (const f of [...info.fonts].sort((a, b) => a.size - b.size)) {
      if (total + f.size > max) continue;
      out.push(await rd.read(f.pos, f.size));
      total += f.size;
    }
  } finally {
    if (rd.abort) rd.abort();
  }
  return out;
}

// Dizin: [{ t (sn), pos }] sıralı.
async function mkvCues(rd, info) {
  if (!info.cuesPos) return [];
  const h = mkvHead(await rd.read(info.cuesPos, 16), 0);
  if (!h || h.id !== MKV.Cues || h.size < 0 || h.size > 8e6) return [];
  const b = await rd.read(info.cuesPos + h.hl, h.size);
  const out = [];
  for (const cp of mkvKids(b, 0, b.length)) {
    if (cp.id !== MKV.CuePoint) continue;
    let t = -1, p = -1;
    for (const c of mkvKids(b, cp.at, cp.at + cp.size)) {
      if (c.id === MKV.CueTime) t = mkvUint(b, c.at, c.size);
      else if (c.id === MKV.CueTrackPositions) {
        for (const d of mkvKids(b, c.at, c.at + c.size)) if (d.id === MKV.CueClusterPosition && p < 0) p = mkvUint(b, d.at, d.size);
      }
    }
    if (t >= 0 && p >= 0) out.push({ t: t * info.scale / 1e9, pos: info.seg + p });
  }
  out.sort((a, b) => a.pos - b.pos);
  // Aynı kümeyi gösteren noktaların ilki yeter.
  return out.filter((x, i) => !i || x.pos !== out[i - 1].pos);
}

// ---------- Kümeleri tarama ----------
// opts: { track, onEvents(list), getTime() (akışta: oynatılan sn), lead (sn) }
// Olay: { start, end (sn), data (ham blok metni), order }
// Dönüş: { stop() , done: Promise }
function mkvScan(src, info, opts) {
  const rd = mkvReader(src);
  let stopped = false;
  const tr = opts.track;
  const isUrl = !!rd.url;
  const WIN = isUrl ? 1024 * 1024 : 4 * 1024 * 1024;
  const LEAD = opts.lead || 75;
  const seen = new Set();
  const ranges = []; // taranmış [a, b) bayt aralıkları
  let buf = new Uint8Array(0), bufPos = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function ensure(pos, len) {
    if (pos >= bufPos && pos + len <= bufPos + buf.length) return;
    const want = Math.max(len, WIN);
    buf = await rd.read(pos, Math.min(want, rd.size - pos));
    bufPos = pos;
  }
  const at = (pos) => pos - bufPos;

  function inRange(p) { for (const r of ranges) if (p >= r[0] && p < r[1]) return r; return null; }
  function addRange(a, b) {
    ranges.push([a, b]);
    ranges.sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < ranges.length; i++) {
      if (ranges[i][0] <= ranges[i - 1][1]) { ranges[i - 1][1] = Math.max(ranges[i - 1][1], ranges[i][1]); ranges.splice(i--, 1); }
    }
  }

  async function block(pos, size, clusterTs, durTicks) {
    // Blok: iz numarası, göreli zaman (int16), bayraklar, veri.
    await ensure(pos, Math.min(size, 16));
    const b = buf, i = at(pos);
    const tn = mkvVint(b, i, false);
    if (!tn || tn.v !== tr.num) return null;
    await ensure(pos, size);
    const j = at(pos) + tn.n;
    const rel = (buf[j] << 24 >> 16) | buf[j + 1];
    let data = buf.slice(j + 3, at(pos) + size);
    if (tr.comp && tr.comp.scope & 1) data = await mkvDecode(data, tr.comp);
    const startMs = Math.round((clusterTs + rel) * info.scale / 1e6);
    const durMs = durTicks >= 0 ? Math.round(durTicks * info.scale / 1e6) : 4000;
    const text = mkvDec.decode(data);
    const order = tr.kind === "ass" ? parseInt(text, 10) : startMs;
    const key = `${startMs}|${order}|${text.length}`;
    if (seen.has(key)) return null;
    seen.add(key);
    return { start: startMs / 1000, end: (startMs + durMs) / 1000, startMs, durMs, data: text, order };
  }

  // Bir kümeyi okur; dönüş: kümenin sonu (bayt) ve bulunan olaylar.
  async function cluster(pos) {
    await ensure(pos, 16);
    const h = mkvHead(buf, at(pos));
    if (!h || h.id !== MKV.Cluster) return { next: -1, events: [] };
    const end = h.size < 0 ? rd.size : pos + h.hl + h.size;
    let p = pos + h.hl, ts = 0;
    const events = [];
    while (p < end && !stopped) {
      await ensure(p, 16);
      const c = mkvHead(buf, at(p));
      if (!c) return { next: -1, events };
      if (h.size < 0 && MKV_TOP.has(c.id)) return { next: p, events };
      if (c.size < 0) return { next: -1, events };
      const body = p + c.hl;
      if (c.id === MKV.Timestamp) {
        await ensure(body, c.size);
        ts = mkvUint(buf, at(body), c.size);
        if (opts.getTime && isUrl && !events.length) {
          // Oynatılan yerin çok ilerisine gitme (indirme sırasını bozmasın).
          const t = ts * info.scale / 1e9;
          while (!stopped && t > opts.getTime() + LEAD) await sleep(1500);
        }
      } else if (c.id === MKV.SimpleBlock) {
        const ev = await block(body, c.size, ts, -1);
        if (ev) events.push(ev);
      } else if (c.id === MKV.BlockGroup) {
        let bp = -1, bs = 0, dur = -1, q = body;
        const gend = body + c.size;
        await ensure(body, Math.min(c.size, 64));
        // Önce süre (blok genelde önce gelir; küçük olduğundan grup tümüyle okunur
        // ama yalnızca altyazı izi ise).
        while (q < gend) {
          await ensure(q, 16);
          const d = mkvHead(buf, at(q));
          if (!d || d.size < 0) break;
          if (d.id === MKV.Block) { bp = q + d.hl; bs = d.size; }
          else if (d.id === MKV.BlockDuration) { await ensure(q + d.hl, d.size); dur = mkvUint(buf, at(q + d.hl), d.size); }
          q += d.hl + d.size;
        }
        if (bp >= 0) { const ev = await block(bp, bs, ts, dur); if (ev) events.push(ev); }
      }
      p = body + c.size;
    }
    return { next: end < rd.size ? end : -1, events };
  }

  const done = (async () => {
    let pos = info.firstCluster;
    const cues = isUrl ? await mkvCues(rd, info).catch(() => []) : [];
    const cueBefore = (t) => { let r = null; for (const c of cues) { if (c.t <= t) { if (!r || c.t > r.t) r = c; } } return r; };
    while (!stopped && pos > 0 && pos < rd.size) {
      if (isUrl && cues.length && opts.getTime) {
        // İleri ya da taranmamış bir yere sarıldıysa dizinle oraya atla.
        const want = cueBefore(Math.max(0, opts.getTime() - 10));
        if (want && !inRange(want.pos) && Math.abs(want.pos - pos) > 8 * 1024 * 1024) pos = want.pos;
      }
      const r = inRange(pos);
      if (r) { pos = r[1]; if (pos >= rd.size) break; continue; }
      const start = pos;
      const { next, events } = await cluster(pos);
      if (stopped) break;
      if (events.length) opts.onEvents(events);
      if (next <= start) break;
      addRange(start, next);
      pos = next;
      if (!isUrl) await sleep(0); // sayfa donmasın
    }
    if (isUrl && cues.length && opts.getTime && !stopped) {
      // Sona gelindi; sonradan geri sarılıp atlanmış bir yere gelinirse taramaya dön.
      while (!stopped) {
        await sleep(3000);
        const want = cueBefore(Math.max(0, opts.getTime() - 10));
        if (!want || inRange(want.pos)) continue;
        let p = want.pos;
        while (!stopped && p > 0 && !inRange(p)) {
          const { next, events } = await cluster(p);
          if (events.length) opts.onEvents(events);
          if (next <= p) break;
          addRange(p, next);
          p = next;
        }
      }
    }
  })().catch((err) => { if (!stopped) console.warn("mkv altyazı tarama", err); });

  return { stop() { stopped = true; if (rd.abort) rd.abort(); }, done };
}
