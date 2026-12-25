// MKV'nin içindeki altyazılar (anime dosyalarında sık: .ass izleri ve yazı tipleri).
// Tarayıcı MKV'deki altyazı izlerini hiç göstermez; burada dosyanın kendisi
// okunur:
// - mkvProbe: baştaki bilgiler (izler, ekli yazı tipleri, dizin). Hızlıdır.
// - mkvScan: seçilen izin satırlarını verir. Cihazdaki dosyada önce dizindeki
//   altyazı kayıtlarından yalnızca o satırlar okunur (bkz. fromIndex); dizinin tam
//   olduğu kanıtlanamazsa kümeler (Cluster) baştan sona okunur. İnerken izlenen akışta (torrent,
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
  WritingApp: 0x5741, TrackUID: 0x73C5, CRC32: 0xBF, CueTrack: 0xF7, CueRelativePosition: 0xF0,
  EditionEntry: 0x45B9, EditionFlagOrdered: 0x45DD, ChapterAtom: 0xB6, ChapterTimeStart: 0x91, ChapterDisplay: 0x80, ChapString: 0x85,
  Tag: 0x7373, Targets: 0x63C0, TagTrackUID: 0x63C5, SimpleTag: 0x67C8, TagName: 0x45A3, TagString: 0x4487,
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
    const info = { tracks: [], fonts: [], scale: 1e6, seg, firstCluster: 0, cuesPos: 0, tagsPos: 0, chapPos: 0, app: "", whole: s.size >= 0 && seg + s.size <= rd.size, size: rd.size };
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
        for (const c of mkvKids(b, 0, b.length)) {
          if (c.id === MKV.TimestampScale) info.scale = mkvUint(b, c.at, c.size) || 1e6;
          else if (c.id === MKV.WritingApp) info.app = mkvStr(b, c.at, c.size);
        }
      } else if (h.id === MKV.Tracks && h.size < 8e6) {
        done.add(h.id);
        info.tracks = await mkvTracks(await readEl(pos, h));
      } else if (h.id === MKV.Attachments) {
        done.add(h.id);
        info.fonts = await mkvFonts(rd, pos + h.hl, h.size);
      } else if (h.id === MKV.Cues) {
        done.add(h.id);
        info.cuesPos = pos;
      } else if (h.id === MKV.Tags) {
        info.tagsPos = pos;
      } else if (h.id === MKV.Chapters) {
        info.chapPos = pos;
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
    // Etiketlerin yalnızca yeri: içeriği dizin sınanırken okunur (akışta hiç istenmez).
    if (!info.tagsPos && seek[MKV.Tags] < rd.size) info.tagsPos = seek[MKV.Tags];
    if (!info.chapPos && seek[MKV.Chapters] < rd.size) info.chapPos = seek[MKV.Chapters];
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
      else if (c.id === MKV.TrackUID) tr.uid = mkvHex(b, c.at, c.size);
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

// Bölüm işaretleri: [{ t (sn), name }] sıralı; yoksa boş (jenerik.js kullanır).
async function mkvChapters(src, info) {
  const rd = mkvReader(src);
  try {
    const b = await mkvTop(rd, info.chapPos, MKV.Chapters);
    const out = [];
    for (const ed of b ? mkvKids(b, 0, b.length) : []) {
      if (ed.id !== MKV.EditionEntry) continue;
      const kids = [...mkvKids(b, ed.at, ed.at + ed.size)];
      // Sıralı sürümde (parçalı dosya) zamanlar bu dosyanın zamanı değildir.
      if (kids.some((k) => k.id === MKV.EditionFlagOrdered && mkvUint(b, k.at, k.size))) continue;
      for (const a of kids) {
        if (a.id !== MKV.ChapterAtom) continue;
        let t = -1, name = "";
        for (const c of mkvKids(b, a.at, a.at + a.size)) {
          if (c.id === MKV.ChapterTimeStart) t = mkvUint(b, c.at, c.size) / 1e9;
          else if (c.id === MKV.ChapterDisplay && !name) {
            for (const d of mkvKids(b, c.at, c.at + c.size)) if (d.id === MKV.ChapString) name = mkvStr(b, d.at, d.size);
          }
        }
        if (t >= 0) out.push({ t, name });
      }
      if (out.length) break;
    }
    return out.sort((x, y) => x.t - y.t);
  } finally {
    if (rd.abort) rd.abort();
  }
}

// ---------- Dizindeki altyazı kayıtları ----------
function mkvHex(b, i, n) { let s = ""; for (let k = 0; k < n; k++) s += b[i + k].toString(16).padStart(2, "0"); return s.replace(/^0+/, ""); }
// Çocukların tümü; öğe sonuna kadar düzgün okunamıyorsa null.
function mkvAll(b, i, end) {
  const out = [...mkvKids(b, i, end)];
  const last = out[out.length - 1];
  return (last ? last.at + last.size : i) === end ? out : null;
}
function mkvCrc(b, i, end) {
  let c = -1;
  for (; i < end; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
  return ~c >>> 0;
}
async function mkvTop(rd, pos, id) {
  if (!pos || pos >= rd.size) return null;
  const h = mkvHead(await rd.read(pos, 16), 0);
  if (!h || h.id !== id || h.size < 0 || h.size > 8e6 || pos + h.hl + h.size > rd.size) return null;
  return rd.read(pos + h.hl, h.size);
}
// Seçilen izin kayıtları: { pts: [{ t (ham), cl, rel }] dosya sırasıyla, clusters, crc }.
// Dizin yok, bozuk ya da bir kaydın küme içi yeri yazılmamışsa null.
async function mkvTrackCues(rd, info, num) {
  const b = await mkvTop(rd, info.cuesPos, MKV.Cues);
  const top = b && mkvAll(b, 0, b.length);
  if (!top) return null;
  const pts = [], clusters = new Set();
  let crc = false;
  for (const cp of top) {
    if (cp.id === MKV.CRC32 && cp.size === 4 && cp.at + 4 <= b.length) {
      const want = (b[cp.at] | b[cp.at + 1] << 8 | b[cp.at + 2] << 16 | b[cp.at + 3] << 24) >>> 0;
      if (cp !== top[0] || want !== mkvCrc(b, cp.at + 4, b.length)) return null;
      crc = true;
    }
    if (cp.id !== MKV.CuePoint) continue;
    const kids = mkvAll(b, cp.at, cp.at + cp.size);
    if (!kids) return null;
    const time = kids.find((c) => c.id === MKV.CueTime);
    for (const c of kids) {
      if (c.id !== MKV.CueTrackPositions) continue;
      let n = 0, cl = -1, rel = -1;
      for (const d of mkvAll(b, c.at, c.at + c.size) || []) {
        if (d.id === MKV.CueTrack) n = mkvUint(b, d.at, d.size);
        else if (d.id === MKV.CueClusterPosition) cl = info.seg + mkvUint(b, d.at, d.size);
        else if (d.id === MKV.CueRelativePosition) rel = mkvUint(b, d.at, d.size);
      }
      if (!n || cl < 0) return null;
      clusters.add(cl);
      if (n !== num) continue;
      if (!time || rel < 0) return null;
      pts.push({ t: mkvUint(b, time.at, time.size), cl, rel });
    }
  }
  pts.sort((x, y) => x.cl - y.cl || x.rel - y.rel);
  return { pts, clusters: [...clusters].sort((x, y) => x - y), crc };
}
// Dosyayı yazan programın iz için bıraktığı sayılar: { frames, end (ms) }, yoksa -1.
async function mkvTrackStats(rd, info, uid) {
  const out = { frames: -1, end: -1 };
  const b = uid ? await mkvTop(rd, info.tagsPos, MKV.Tags) : null;
  if (!b) return out;
  const put = (k, v) => { out[k] = out[k] === -1 || out[k] === v ? v : NaN; }; // çelişki: hiçbir şeye eşit değil
  for (const tag of mkvKids(b, 0, b.length)) {
    if (tag.id !== MKV.Tag) continue;
    const kids = [...mkvKids(b, tag.at, tag.at + tag.size)];
    const ours = kids.some((t) => t.id === MKV.Targets && [...mkvKids(b, t.at, t.at + t.size)].some((u) => u.id === MKV.TagTrackUID && mkvHex(b, u.at, u.size) === uid));
    if (!ours) continue;
    for (const st of kids) {
      if (st.id !== MKV.SimpleTag) continue;
      let name = "", val = "";
      for (const c of mkvKids(b, st.at, st.at + st.size)) {
        if (c.id === MKV.TagName) name = mkvStr(b, c.at, c.size);
        else if (c.id === MKV.TagString) val = mkvStr(b, c.at, c.size);
      }
      if (name === "NUMBER_OF_FRAMES") put("frames", Number(val));
      else if (name === "DURATION") {
        const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(val);
        put("end", m ? (m[1] * 3600 + m[2] * 60 + +m[3]) * 1000 : NaN);
      }
    }
  }
  return out;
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
  const SCAN_WIN = isUrl ? 1024 * 1024 : 4 * 1024 * 1024;
  let win = SCAN_WIN;
  const LEAD = opts.lead || 75;
  const seen = new Set();
  const given = new Set(); // dizinden okunup verilmiş satırlar
  const evKey = (e) => `${e.startMs}|${e.order}|${e.data.length}`;
  const ranges = []; // taranmış [a, b) bayt aralıkları
  let buf = new Uint8Array(0), bufPos = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function ensure(pos, len) {
    if (pos >= bufPos && pos + len <= bufPos + buf.length) return;
    const want = Math.max(len, win);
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
    const ev = { start: startMs / 1000, end: (startMs + durMs) / 1000, startMs, durMs, data: text, order };
    const key = evKey(ev);
    if (seen.has(key)) return null;
    seen.add(key);
    return ev;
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

  // Dizindeki kayıtlardan yalnızca bu izin satırlarını okur. Dizinin TAM olduğu
  // kanıtlanamazsa null döner ve baştan sona taranır (eksik altyazı göstermektense yavaş):
  // - Dosyayı yazan program izdeki satır sayısını etikete yazmışsa (mkvmerge): sayı tutmalı.
  // - ffmpeg sayı yazmaz ama her altyazı satırını dizine koyar (matroskaenc.c, 3.0-8.0) ve
  //   dizini CRC ile imzalar. Yine de her satırın ardındaki bloklara bakılır, son satırın
  //   bitişi izin süresiyle, ASS'te satır numaraları 0..n-1 ile karşılaştırılır, en uzun
  //   boşluklardan birkaç küme de tümüyle denetlenir.
  // - Başka programlar: tarama.
  async function fromIndex() {
    const idx = await mkvTrackCues(rd, info, tr.num);
    if (!idx || !idx.pts.length) return null;
    const { pts } = idx;
    const st = await mkvTrackStats(rd, info, tr.uid);
    const lavf = /^Lavf/.test(info.app);
    if (st.frames !== pts.length && !(lavf && st.frames === -1)) return null;
    if (lavf && !(idx.crc && info.whole && st.end >= 0)) return null;
    // Çok sık satır (karaoke efektleri): tek küçük okuma ~64 KB taramak kadar sürer, atlamak kazandırmaz.
    if (pts.length * 65536 > rd.size || (lavf && pts.length > 4000)) return null;
    const known = new Set(pts.map((p) => p.cl + ":" + p.rel));
    if (known.size !== pts.length) return null;
    const heads = new Map();
    const elem = async (pos) => {
      if (pos + 2 > rd.size) return null;
      await ensure(pos, Math.min(16, rd.size - pos));
      return mkvHead(buf, at(pos));
    };
    const head = async (pos) => {
      if (heads.has(pos)) return heads.get(pos);
      const h = await elem(pos);
      if (!h || h.id !== MKV.Cluster || h.size < 0 || pos + h.hl + h.size > rd.size) return null;
      const r = { body: pos + h.hl, end: pos + h.hl + h.size, ts: -1 };
      for (let p = r.body, k = 0; p < r.end && k < 4 && r.ts < 0; k++) {
        const c = await elem(p);
        if (!c || c.size < 0) return null;
        if (c.id === MKV.Timestamp) { await ensure(p + c.hl, c.size); r.ts = mkvUint(buf, at(p + c.hl), c.size); }
        p += c.hl + c.size;
      }
      if (r.ts < 0) return null;
      heads.set(pos, r);
      return r;
    };
    // Öğe bir bloksa { at, size, num, dur, next }; değilse num 0. Okunamıyorsa null.
    const blockAt = async (pos, end) => {
      const c = await elem(pos);
      if (!c || c.size < 0 || pos + c.hl + c.size > end) return null;
      const r = { at: pos + c.hl, size: c.size, num: 0, dur: -1, next: pos + c.hl + c.size };
      if (c.id === MKV.BlockGroup) {
        let found = false;
        for (let q = r.at; q < r.next;) {
          const d = await elem(q);
          if (!d || d.size < 0) return null;
          if (d.id === MKV.Block) { r.at = q + d.hl; r.size = d.size; found = true; }
          else if (d.id === MKV.BlockDuration) { await ensure(q + d.hl, d.size); r.dur = mkvUint(buf, at(q + d.hl), d.size); }
          q += d.hl + d.size;
        }
        if (!found) return null;
      } else if (c.id !== MKV.SimpleBlock) return r;
      await ensure(r.at, Math.min(r.size, 12));
      const tn = mkvVint(buf, at(r.at), false);
      if (!tn) return null;
      r.num = tn.v;
      r.rel = (buf[at(r.at) + tn.n] << 24 >> 16) | buf[at(r.at) + tn.n + 1];
      r.laced = !!(buf[at(r.at) + tn.n + 2] & 6);
      return r;
    };
    const missing = (cl, h, pos, b) => b.num === tr.num && !known.has(cl + ":" + (pos - h.body));

    win = 4096;
    // Önce oynatılan yerin satırları, sonra baştakiler (aynı anda başlayanlar ayrılmaz).
    const now = opts.getTime ? (opts.getTime() - 15) * 1e9 / info.scale : 0;
    const from = Math.max(0, pts.findIndex((p, i) => p.t >= now && (!i || pts[i - 1].t !== p.t)));
    const list = [...pts.slice(from), ...pts.slice(0, from)];
    // Küçük okumalar yan yana istenir; tek tek beklemek telefonda saniyeler sürer.
    const GRUP = 32;
    const ahead = new Map();
    const fetchAll = async (at, len) => {
      ahead.clear();
      const got = await Promise.all(at.map((x) => (x < rd.size ? rd.read(x, Math.min(len, rd.size - x)) : null)));
      at.forEach((x, k) => { if (got[k]) ahead.set(x, got[k]); });
    };
    const use = (pos) => { const w = ahead.get(pos); if (w) { buf = w; bufPos = pos; } };
    const events = [];
    let sent = 0;
    const give = () => { const l = events.slice(sent); sent = events.length; for (const e of l) given.add(evKey(e)); if (l.length) opts.onEvents(l); };
    for (let i = 0; i < list.length; i++) {
      if (stopped) return null;
      const p = list[i];
      if (i % GRUP === 0) {
        // Buraya kadarkiler doğrulanmış satırlardır; bir sınama sonradan tutmazsa tarama yalnızca eksikleri ekler.
        give();
        const part = list.slice(i, i + GRUP);
        const cls = [...new Set(part.map((x) => x.cl))].filter((c) => !heads.has(c));
        await fetchAll(cls, 64);
        for (const c of cls) { use(c); if (!await head(c)) return null; }
        await fetchAll(part.map((x) => heads.get(x.cl).body + x.rel), 4096);
      }
      use(heads.get(p.cl).body + p.rel);
      const h = await head(p.cl);
      const b = h && await blockAt(h.body + p.rel, h.end);
      if (!b || b.num !== tr.num || b.laced || Math.abs(h.ts + b.rel - p.t) > 1) return null;
      const ev = await block(b.at, b.size, h.ts, b.dur);
      if (ev) events.push(ev);
      if (!lavf) continue;
      // Hemen ardında dizine yazılmamış satır var mı (küme sınırını geçebilir)?
      let cl = p.cl, ch = h, q = b.next;
      for (let k = 0; k < 3; k++) {
        if (q >= ch.end) {
          const nh = await head(ch.end);
          if (!nh) break; // son küme
          cl = ch.end; ch = nh; q = nh.body;
        }
        const nb = await blockAt(q, ch.end);
        if (!nb || missing(cl, ch, q, nb)) return null;
        q = nb.next;
      }
    }
    if (lavf) {
      const end = events.reduce((m, e) => Math.max(m, e.startMs + e.durMs), 0);
      if (Math.abs(end - st.end) > 2) return null;
      if (tr.kind === "ass") {
        const nums = new Set(events.map((e) => e.order));
        for (let i = 0; i < pts.length; i++) if (!nums.has(i)) return null;
      }
      // Baştaki ve sondaki küme ile altyazısız en uzun boşlukların ortasındakiler.
      const used = [info.firstCluster, ...new Set(pts.map((p) => p.cl)), info.size];
      const gaps = used.slice(1).map((e, i) => ({ mid: (used[i] + e) / 2, len: e - used[i] })).sort((a, b) => b.len - a.len).slice(0, 4);
      const near = (x) => idx.clusters.reduce((m, c) => (Math.abs(c - x) < Math.abs(m - x) ? c : m));
      win = 1024 * 1024;
      for (const cl of new Set([info.firstCluster, idx.clusters[idx.clusters.length - 1], ...gaps.map((g) => near(g.mid))])) {
        const h = await head(cl);
        if (!h) return null;
        for (let q = h.body; q < h.end;) {
          if (stopped) return null;
          const b = await blockAt(q, h.end);
          if (!b || missing(cl, h, q, b)) return null;
          q = b.next;
        }
      }
    }
    give();
    return true;
  }

  const done = (async () => {
    if (!isUrl) {
      if (await fromIndex().catch(() => null) || stopped) return;
      // Kuşkulu dizin: tümünü tara (verilmiş satırlar `seen` ile yinelenmez).
      seen.clear();
      for (const k of given) seen.add(k);
      win = SCAN_WIN;
      buf = new Uint8Array(0); bufPos = 0;
    }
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
