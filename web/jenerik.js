// Kapanış jeneriği nerede başlıyor? (film sonu kartı, endask.js)
// Yanlış erken bulmak, hiç bulmamaktan kötüdür: emin olunamazsa null kalır ve kart dosya
// bitince çıkar. Güvenilirden zayıfa:
//   1. dosyanın bölüm işaretleri (MKV Chapters, MP4 chpl): adı "Credits", "Jenerik" ...
//      ise doğrudan; yalnız "The End" / "Son" ise (DVD'lerde son sahnenin adıdır) ipucu,
//   2. animede AniSkip bitiş jeneriği (intro.js introEd),
//   3. görüntü: koyu düz zemin üstünde satır satır yazı, üst üste örneklerde. Yazı yukarı
//      kayıyorsa kısa sürede, kart kart değişiyorsa daha uzun sürede karar verilir (filmin
//      sonundaki "yıllar sonra" yazıları jenerik sanılmasın),
//   4. altyazı: tek başına karar VERMEZ (konuşmasız son sahne olabilir). Son satır geçtiyse
//      görüntüden istenen süre kısalır; yakında satır varsa görüntü sayılmaz.
// Resim üstüne yazılan, renkli ya da açık zeminli jenerikler görüntüden bulunmaz.
//
// Kullandıkları: video, myFile, subCues, subOffset, mkvsub.js, intro.js introEd, yedek.js yedekKaynak.

const JEN_W = 256, JEN_H = 144;

// ---------- Bölüm işaretleri ----------
// { kesin: sn } | { ipucu: sn } | null
function jenBolum(list, dur) {
  if (!(dur > 0)) return null;
  let kesin = null, ipucu = null;
  for (const { t, name } of list || []) {
    if (!(t >= dur * 0.75) || dur - t < 5) continue;
    const n = String(name || "").toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    // "Post-credits scene", "Opening credits", "Jenerik sonrası sahne" jenerik değildir.
    if (/(?<!\p{L})(scenes?|post|after|mid|pre|before|opening|stinger|sonrasi|öncesi|açiliş|sahne(si)?)(?!\p{L})/u.test(n)) continue;
    if (/(?<!\p{L})(credits?|closing titles|jenerik|kapaniş jeneriği|kapaniş yazilari|abspann|crédits|créditos)(?!\p{L})/u.test(n)) kesin = kesin === null ? t : Math.min(kesin, t);
    // Anime bölümlerinde "Ending" / "ED" bitiş şarkısıdır; filmde son sahne olabilir.
    else if (dur < 35 * 60 && /^(ed|ending)( \d+)?$/.test(n)) kesin = kesin === null ? t : Math.min(kesin, t);
    else if (/^(\d+ )?(the )?(end|ending|ed|son|outro|closing|kapaniş)$/.test(n)) ipucu = t;
  }
  return kesin !== null ? { kesin } : ipucu !== null ? { ipucu } : null;
}

// MP4'te Nero bölümleri (moov/udta/chpl): yalnız kutu başlıkları okunur.
async function jenMp4Bolum(file) {
  const read = async (a, n) => new DataView(await file.slice(a, a + n).arrayBuffer());
  const find = async (want, pos, end) => {
    for (let i = 0; i < 64 && pos + 8 <= end; i++) {
      const v = await read(pos, 16);
      if (v.byteLength < 8) return null;
      let size = v.getUint32(0), hl = 8;
      if (size === 1 && v.byteLength >= 16) { size = v.getUint32(8) * 2 ** 32 + v.getUint32(12); hl = 16; }
      else if (size === 0) size = end - pos;
      if (size < hl) return null;
      if (v.getUint32(4) === want) return [pos + hl, Math.min(end, pos + size)];
      pos += size;
    }
    return null;
  };
  let box = [0, file.size];
  for (const want of [0x6d6f6f76, 0x75647461, 0x6368706c]) { // moov, udta, chpl
    box = await find(want, box[0], box[1]);
    if (!box) return [];
  }
  const v = await read(box[0], Math.min(box[1] - box[0], 1 << 17));
  const out = [];
  if (v.byteLength < 9) return out;
  let p = v.getUint8(0) ? 9 : 5;
  for (let n = v.getUint8(p - 1); n > 0 && p + 9 <= v.byteLength; n--) {
    const t = (v.getUint32(p) * 2 ** 32 + v.getUint32(p + 4)) / 1e7, len = v.getUint8(p + 8);
    if (p + 9 + len > v.byteLength) break;
    out.push({ t, name: new TextDecoder().decode(new Uint8Array(v.buffer, v.byteOffset + p + 9, len)) });
    p += 9 + len;
  }
  return out;
}

// ---------- Altyazı ----------
const JEN_IMZA = /çevir[ie]|altyaz[ıi]|subtitle|\bsubs?\b|synced|\bsync\b|senkron|translat|düzenleyen|encod|\bwww\.|https?:|\.(com|net|org|tv)\b|@|iyi seyirler/i;
// { son: konuşmanın bittiği an ya da null, yakin: şu an konuşma var / az önce vardı / az sonra var }
function jenAltyazi(cues, off, dur, t) {
  const out = { son: null, yakin: false };
  if (!cues || !cues.length || !(dur > 0)) return out;
  const imza = (c) => JEN_IMZA.test(c.text || "");
  let i = cues.length - 1;
  for (let n = 0; i >= 0 && n < 6 && imza(cues[i]); n++) i--;
  if (i < 0) return out;
  let son = 0;
  for (let k = i; k >= 0 && k > i - 8; k--) son = Math.max(son, cues[k].end + off);
  for (let k = i; k >= 0 && !out.yakin; k--) {
    const a = cues[k].start + off, b = cues[k].end + off;
    if (b < t - 120) break;
    if (a < t + 20 && b > t - 3) out.yakin = true;
  }
  // Yalnız "zorunlu" satırları olan ya da filme uymayan altyazının sonu bir şey anlatmaz.
  const kalan = dur - son;
  if (cues.length >= dur / 30 && kalan >= Math.min(60, dur * 0.06) && kalan <= dur * 0.15) out.son = son;
  return out;
}

// ---------- Görüntü ----------
// Bir kare: { tur: "yazi" | "siyah" | "diger", g (parlaklık), ink (yazı pikselleri), n }
function jenKare(px, W = JEN_W, H = JEN_H) {
  const N = W * H, g = new Uint8Array(N), hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < N; i++, p += 4) {
    const y = (px[p] * 77 + px[p + 1] * 150 + px[p + 2] * 29) >> 8;
    g[i] = y;
    hist[y]++;
  }
  let bg = 0;
  for (let i = 1; i < 256; i++) if (hist[i] > hist[bg]) bg = i;
  const r = { tur: "diger", g, ink: null, n: 0, bg };
  let duz = 0;
  for (let i = Math.max(0, bg - 6); i <= Math.min(255, bg + 6); i++) duz += hist[i];
  if (bg > 40 || duz < N * 0.72) return r;
  const ink = r.ink = new Uint8Array(N);
  const row = new Uint16Array(H);
  let n = 0, renk = 0;
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    if (g[i] <= bg + 36) continue;
    ink[i] = 1; n++; row[y]++;
    const p = i * 4, mx = Math.max(px[p], px[p + 1], px[p + 2]), mn = Math.min(px[p], px[p + 1], px[p + 2]);
    if (mx - mn > mx * 0.35) renk++;
  }
  r.n = n;
  if (n < N * 0.0012) { if (duz > N * 0.96) r.tur = "siyah"; return r; }
  if (n > N * 0.2 || renk > n * 0.3) return r;
  // Satırlar: arada boş sıra kalan, ince, içinde çok sayıda kısa çizgi olan bantlar.
  let satir = 0, iyi = 0, ust = H, alt = 0;
  for (let y = 0; y < H; y++) {
    if (row[y] < 2) continue;
    let e = y, top = 0;
    while (e < H && row[e] >= 2) top += row[e++];
    const h = e - y;
    if (h <= 14) {
      let parca = 0, x0 = W, x1 = 0, dolu = 0;
      for (let k = y; k < e; k++) {
        let c = 0;
        for (let x = 0, i = k * W; x < W; x++, i++) if (ink[i]) { if (!x || !ink[i - 1]) c++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
        parca = Math.max(parca, c);
      }
      // Yan yana sütunlar: harfler sık durur; yıldız, uzak ışık gibi noktalar seyrektir.
      let bos = 0, sut = 0;
      for (let x = x0; x <= x1; x++) {
        let v = 0;
        for (let k = y; k < e && !v; k++) v = ink[k * W + x];
        if (v) { sut++; bos = 0; } else if (++bos <= 3) dolu++;
      }
      const sik = sut / Math.max(1, sut + dolu);
      if (h >= 2 && parca >= 3 && sut >= 8 && sik >= 0.5) { satir++; iyi += top; ust = Math.min(ust, y); alt = Math.max(alt, e); }
    }
    y = e;
  }
  r.satir = satir;
  // Görüntüye gömülü altyazı: yalnız en altta bir iki satır.
  if (satir >= 1 && iyi >= n * 0.8 && !(ust > H * 0.68)) r.tur = "yazi";
  return r;
}

// İki kare arasında (yarım saniyeden az) yazı kaç sıra yukarı kaymış? 0: durgun, -1: başka bir şey.
// Yalnız yazı piksellerine bakılır (bütün kareyi 20 kaymada taramak zayıf cihazda ağır).
function jenKayma(a, b, W = JEN_W, H = JEN_H) {
  const nokta = (r) => { const o = []; for (let i = 8 * W; i < (H - 16) * W; i++) if (r.ink[i]) o.push(i); return o; };
  const na = nokta(a), nb = nokta(b), N = W * H;
  if (na.length + nb.length < 40) return -1;
  const fark = (d) => {
    const k = d * W;
    let s = 0;
    for (const i of na) if (i - k >= 0 && i - k < N) s += Math.abs(b.g[i - k] - a.g[i]);
    for (const i of nb) if (i + k >= 0 && i + k < N) s += Math.abs(b.g[i] - a.g[i + k]);
    return s / (na.length + nb.length);
  };
  const f0 = fark(0);
  if (f0 < 12) return 0;
  let best = 0, fb = f0;
  for (let d = -6; d <= 15; d++) { const f = d ? fark(d) : f0; if (f < fb) { fb = f; best = d; } }
  if (best > 0 && fb < f0 * 0.62) return best;
  // Yerinde beliren ya da sönen yazı da duruyor sayılır.
  let ort = 0;
  for (const i of na) if (b.ink[i]) ort++;
  return ort >= Math.min(na.length, nb.length) * 0.6 && Math.min(na.length, nb.length) >= 20 ? 0 : -1;
}
// Yazı değişti mi (başka bir kart)?
function jenBaska(a, b) {
  let ort = 0, bir = 0;
  for (let i = 0; i < a.ink.length; i++) { if (a.ink[i] & b.ink[i]) ort++; if (a.ink[i] | b.ink[i]) bir++; }
  return ort < bir * 0.4;
}

// Örnekleri biriktirir; ekle() jenerik başının saniyesini ya da null döner.
function jenSayac() {
  let s = null;
  return {
    sifir() { s = null; },
    // t: konum (sn), a ve b: ~0,4 sn arayla iki kare, yardim: konuşma bitmiş ya da bölüm adı öyle diyor
    // kisa: dizi bölümünde konuşma da bitmiş; bölüm jeneriği ~30 sn sürer, 25 sn beklemek geç kalırdı
    ekle(t, a, b, yardim, kisa) {
      if (s && (t < s.son || t - s.son > 8)) s = null;
      if (a.tur === "siyah" || b.tur === "siyah") {
        // Kartlar arası karartma sayılır, uzun siyah ekran sayılmaz.
        if (s && t - s.yazi > 6) s = null;
        if (s) s.son = t;
        return null;
      }
      if (a.tur !== "yazi" || b.tur !== "yazi") { s = null; return null; }
      if (!s) s = { bas: t, n: 0, kayan: 0, garip: 0, kart: 1, ilk: b };
      s.son = s.yazi = t;
      s.n++;
      const k = jenKayma(a, b);
      if (k > 0) s.kayan++; else if (k < 0) s.garip++;
      if (jenBaska(s.ilk, b)) { s.kart++; s.ilk = b; }
      const sn = t - s.bas;
      if (s.kayan >= 4 && s.kayan >= s.n * 0.6 && sn >= (yardim ? 7 : 14)) return s.bas;
      // Duran kartlar: aralarda tek tük geçiş karesi olur; sürekli kıpırdayan şey yazı değildir.
      if (s.garip <= s.n * 0.35 && s.kart >= (yardim ? 6 : 8) && sn >= (yardim ? 25 : 45)) return s.bas;
      if (kisa && s.garip <= s.n * 0.2 && s.kart >= 4 && sn >= 12) return s.bas;
      return null;
    },
  };
}

if (typeof document !== "undefined") {
let jen = null;        // { key, bas, neden, bolum, sayac, son }
let jenCtx = null;
let jenBusy = false;

const jenAnahtar = () => (myFile ? myFile.name + "|" + (myFile.size || 0) : "");

// Bölüm işaretlerinin okunacağı yer: cihazdaki dosya ya da inmekte olan torrent.
function jenKaynak() {
  if (myFileObj) return myFileObj;
  const st = typeof tStream !== "undefined" ? tStream : null;
  return st && st.opened && st.size > 0 && video.currentSrc ? { url: video.currentSrc, size: st.size } : null;
}

async function jenBolumOku(j, f) {
  try {
    const info = await mkvProbe(f);
    const list = info ? (info.chapPos ? await mkvChapters(f, info) : []) : f instanceof Blob && /\.(mp4|m4v|mov)$/i.test(f.name) ? await jenMp4Bolum(f) : [];
    if (jen === j) j.bolum = jenBolum(list, video.duration);
  } catch (err) { if (typeof diag === "function") diag("jenerik: bölümler okunamadı " + (err && err.message)); }
}

function jenCek() {
  if (!jenCtx) {
    const c = document.createElement("canvas");
    c.width = JEN_W; c.height = JEN_H;
    jenCtx = c.getContext("2d", { alpha: false, willReadFrequently: true });
    jenCtx.imageSmoothingQuality = "medium";
  }
  jenCtx.drawImage((window.yedekKaynak && window.yedekKaynak()) || video, 0, 0, JEN_W, JEN_H);
  return jenKare(jenCtx.getImageData(0, 0, JEN_W, JEN_H).data);
}

async function jenBakGoruntu(j) {
  if (jenBusy || j.kapali) return;
  jenBusy = true;
  try {
    const t = video.currentTime;
    const sub = jenAltyazi(typeof subCues !== "undefined" ? subCues : null, typeof subOffset === "number" ? subOffset : 0, video.duration, t);
    if (sub.yakin) { j.sayac.sifir(); return; }
    const a = jenCek();
    let b = a;
    if (a.tur === "yazi") {
      await new Promise((r) => setTimeout(r, 400));
      if (jen !== j || video.paused || video.seeking || Math.abs(video.currentTime - t - 0.4) > 0.6) return;
      b = jenCek();
    }
    const yardim = (sub.son !== null && t >= sub.son) || !!(j.bolum && t >= j.bolum.ipucu);
    const kisa = sub.son !== null && t >= sub.son && typeof nowTm !== "undefined" && !!nowTm && nowTm.type === "tv";
    const bas = j.sayac.ekle(t, a, b, yardim, kisa);
    if (bas !== null) jenBul(j, bas, "görüntü" + (yardim ? "+altyazı" : ""));
  } catch (err) {
    j.kapali = true; // başka siteden gelen akış: kareler okunamıyor
    if (typeof diag === "function") diag("jenerik: kare okunamadı " + (err && err.name));
  } finally { jenBusy = false; }
}

function jenBul(j, bas, neden) {
  j.bas = bas;
  j.neden = neden;
  if (typeof diag === "function") diag(`jenerik ${Math.round(bas)} sn (${neden})`);
}

// Açık filmin jeneriği kaçıncı saniyede başlıyor? Henüz bilinmiyorsa null.
// endask.js oynarken sık sık çağırır; iş ancak filmin sonlarında yapılır.
function jenBasi() {
  const key = jenAnahtar(), dur = video.duration, t = video.currentTime;
  if (!key || !fileLoaded || !(dur > 0) || !isFinite(dur)) return null;
  if (!jen || jen.key !== key) jen = { key, bas: null, neden: "", bolum: null, okundu: false, sayac: jenSayac(), son: 0, kapali: false };
  const j = jen;
  if (j.bas !== null) return j.bas;
  if (t < dur * 0.7) return null;
  if (!j.okundu) { j.okundu = true; const f = jenKaynak(); if (f) void jenBolumOku(j, f); }
  const ed = typeof introEd === "function" ? introEd() : null;
  if (j.bolum && j.bolum.kesin) jenBul(j, j.bolum.kesin, "bölüm işareti");
  else if (ed && ed.start >= dur * 0.6) jenBul(j, ed.start, "AniSkip");
  if (j.bas !== null) return j.bas;
  // Görüntü yalnız son kısımda: sürenin %15'i, en çok 15 dakika.
  if (dur - t > Math.min(dur * 0.15, 900) || video.paused || video.seeking || video.readyState < 2 || document.hidden) return null;
  const yavas = document.documentElement.classList.contains("tv") || document.documentElement.classList.contains("lite");
  if (Date.now() - j.son < (yavas ? 2500 : 1500)) return null;
  j.son = Date.now();
  void jenBakGoruntu(j);
  return j.bas;
}
window.jenBasi = jenBasi;
window.jenDurum = () => jen; // teşhis için
}
