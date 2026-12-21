// İkinci altyazı kaynağı: turkcealtyazi.org (Türkçe altyazı arşivi).
// Sitenin API'si yok; film sayfası IMDb numarasıyla açılır, altyazı satırları
// sayfadan okunur. İndirme: altyazı sayfasındaki form -> ZIP -> içinden .srt.
// Giriş ya da anahtar gerekmez. Site yanıt vermezse (ya da sunucudan gelen
// isteği engellerse) bu kaynak sessizce boş döner, arama diğer kaynakla sürer.

const TA = "https://turkcealtyazi.org";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_ZIP = 8 * 1024 * 1024;
const MAX_SRT = 3 * 1024 * 1024;
const TIMEOUT = 8000;

export type TaSub = {
  id: string;
  slug: string;
  lang: "tur" | "eng";
  release: string;       // "HDRINVASION", "WEB-DL / BluRay", "GENEL"
  rip: string;           // "DVDRip", "NETRip" (çevirmen sütununda yazıyorsa)
  fps: string;
  downloads: number;
  cd: number;            // film: CD sayısı
  season: number | null;
  episode: number | null; // null + season dolu = sezon paketi
  pack: boolean;
};

const strip = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

function cell(row: string, cls: string): string {
  const m = row.match(new RegExp(`<div class="${cls}"[^>]*>([\\s\\S]*?)</div>`));
  return m ? m[1] : "";
}

// Film/dizi sayfasındaki altyazı satırları.
export function parseTaList(html: string): TaSub[] {
  const out: TaSub[] = [];
  const seen = new Set<string>();
  const parts = html.split(/<div class="altsonsez[12][ "]/).slice(1);
  for (const row of parts) {
    const a = row.match(/href="\/sub\/(\d+)\/([^"\/]+?)\.html"/);
    if (!a || seen.has(a[1])) continue;
    const dil = cell(row, "aldil");
    const lang = /flagtr/.test(dil) ? "tur" : /flagen/.test(dil) ? "eng" : null;
    if (!lang) continue;
    seen.add(a[1]);
    const cd = strip(cell(row, "alcd"));
    const cev = strip(cell(row, "alcevirmen"));
    let season: number | null = null, episode: number | null = null, pack = false, cdn = 1;
    const se = cd.match(/^S\s*(\d+)(?:\s*\|\s*E\s*(.+))?/i);
    if (se) {
      season = +se[1];
      if (/paket/i.test(cd)) pack = true;
      else if (se[2] && /^\d+$/.test(se[2].trim())) episode = +se[2];
      else continue; // özel bölüm
    } else cdn = parseInt(cd, 10) || 1;
    out.push({
      id: a[1], slug: a[2], lang,
      release: strip(cell(row, "ripdiv")).slice(0, 400),
      rip: /rip|web|blu|hdtv|dvd/i.test(cev) && cev.length < 20 ? cev : "",
      fps: strip(cell(row, "alfps")).slice(0, 8),
      downloads: parseInt(strip(cell(row, "alindirme")).replace(/[^\d]/g, ""), 10) || 0,
      cd: cdn, season, episode, pack,
    });
  }
  return out;
}

async function taFetch(path: string, init: RequestInit = {}, cacheTtl = 0): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("user-agent", UA);
  headers.set("accept-language", "tr-TR,tr;q=0.9,en;q=0.6");
  if (!headers.has("accept")) headers.set("accept", "text/html,application/xhtml+xml,*/*;q=0.8");
  const opt: any = { ...init, headers, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT) };
  if (cacheTtl) opt.cf = { cacheTtl, cacheEverything: true };
  return fetch(TA + path, opt);
}

// IMDb numarasıyla (tt0133093) sitedeki sayfayı bulur ve altyazıları listeler.
export async function taSearch(imdb: string, lang: string, season: number | null, episode: number | null): Promise<TaSub[]> {
  if (lang !== "tur" && lang !== "eng") return [];
  const num = imdb.replace(/^tt/, "");
  const res = await taFetch(`/find.php?find=${encodeURIComponent(imdb)}&cat=sub`, {}, 1800);
  if (!res.ok) throw new Error(`ta ${res.status}`);
  // Arama doğru filme yönlenmiş olmalı: /mov/<imdb numarası>/...
  const at = new URL(res.url).pathname.match(/^\/mov\/(\d+)\//);
  if (!at || +at[1] !== +num) return [];
  const all = parseTaList(await res.text());
  return all.filter((s) => {
    if (s.lang !== lang) return false;
    if (season == null) return s.season == null && s.cd === 1;
    if (s.season !== season) return false;
    return s.pack || s.episode === episode;
  });
}

// Sonuç listesinde taşınan adres: ta://sub/<id>/<slug>[?s=1&e=3]
export function taUrl(s: TaSub, season: number | null, episode: number | null): string {
  return `ta://sub/${s.id}/${s.slug}` + (s.pack && season != null && episode != null ? `?s=${season}&e=${episode}` : "");
}

export function parseTaUrl(u: string): { id: string; slug: string; season: number | null; episode: number | null } | null {
  const m = u.match(/^ta:\/\/sub\/(\d{1,10})\/([A-Za-z0-9_-]{1,120})(?:\?s=(\d{1,3})&e=(\d{1,4}))?$/);
  return m ? { id: m[1], slug: m[2], season: m[3] ? +m[3] : null, episode: m[4] ? +m[4] : null } : null;
}

// Altyazıyı indirir: .srt (ya da benzeri) dosyanın ham baytları.
export async function taDownload(u: string): Promise<Uint8Array> {
  const p = parseTaUrl(u);
  if (!p) throw new Error("Geçersiz altyazı adresi");
  const path = `/sub/${p.id}/${p.slug}.html`;
  const page = await taFetch(path);
  if (!page.ok) throw new Error(`ta sayfa ${page.status}`);
  const html = await page.text();
  const form = html.match(/<form[^>]*action="\/ind"[^>]*>([\s\S]*?)<\/form>/);
  if (!form) throw new Error("ta indirme formu yok");
  const body = new URLSearchParams();
  for (const m of form[1].matchAll(/<input[^>]*>/g)) {
    const n = m[0].match(/name="([^"]+)"/), v = m[0].match(/value="([^"]*)"/);
    if (n && v) body.set(n[1], v[1]);
  }
  if (!body.get("altid") || !body.get("sidid")) throw new Error("ta indirme bilgisi yok");
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", referer: TA + path, origin: TA, accept: "*/*" };
  const cookie = (page.headers.get("set-cookie") || "").split(/,(?=[^;,]+=)/).map((c) => c.split(";")[0].trim()).filter(Boolean).join("; ");
  if (cookie) headers.cookie = cookie;
  const res = await taFetch("/ind", { method: "POST", headers, body: body.toString() });
  if (!res.ok) throw new Error(`ta indirme ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > MAX_ZIP) throw new Error("ta dosya çok büyük");
  // Çoğu zaman ZIP; seyrek olarak doğrudan .srt gelir.
  if (buf[0] === 0x50 && buf[1] === 0x4b) return pickFromZip(buf, p.season, p.episode);
  if (buf[0] === 0x52 && buf[1] === 0x61 && buf[2] === 0x72) throw new Error("Bu altyazı RAR arşivi, açılamıyor");
  if (buf[0] === 0x3c) throw new Error("ta dosya yerine sayfa döndü");
  return buf;
}

type ZipEntry = { name: string; method: number; csize: number; usize: number; offset: number };

export function zipEntries(b: Uint8Array): ZipEntry[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = b.length - 22;
  const stop = Math.max(0, b.length - 22 - 65535);
  while (e >= stop && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < stop) return [];
  const n = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const out: ZipEntry[] = [];
  for (let i = 0; i < n && p + 46 <= b.length && dv.getUint32(p, true) === 0x02014b50; i++) {
    const flags = dv.getUint16(p + 8, true);
    const fl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const raw = b.subarray(p + 46, p + 46 + fl);
    const name = new TextDecoder(flags & 0x800 ? "utf-8" : "windows-1254").decode(raw);
    out.push({ name, method: dv.getUint16(p + 10, true), csize: dv.getUint32(p + 20, true), usize: dv.getUint32(p + 24, true), offset: dv.getUint32(p + 42, true) });
    p += 46 + fl + xl + cl;
  }
  return out;
}

// Dosya adındaki bölüm: S03E05, 3x05, "5. Bölüm", E05.
function episodeOf(name: string): { s: number | null; e: number } | null {
  let m = name.match(/S(\d{1,2})[ ._-]?E(\d{1,3})/i) || name.match(/(?:^|[^\d])(\d{1,2})x(\d{2,3})(?!\d)/i);
  if (m) return { s: +m[1], e: +m[2] };
  m = name.match(/(?:^|[^a-z])E(?:p(?:isode)?)?[ ._-]?(\d{1,3})(?!\d)/i) || name.match(/(\d{1,3})\s*\.?\s*B[oö]l[uü]m/i);
  return m ? { s: null, e: +m[1] } : null;
}

export async function pickFromZip(b: Uint8Array, season: number | null, episode: number | null): Promise<Uint8Array> {
  let files = zipEntries(b).filter((f) => /\.(srt|vtt|ass|ssa)$/i.test(f.name) && !/(^|\/)(__MACOSX\/|\._)/.test(f.name) && (f.method === 0 || f.method === 8));
  if (!files.length) throw new Error("Arşivde .srt altyazı yok");
  if (episode != null) {
    const hit = files.filter((f) => {
      const x = episodeOf(f.name.split("/").pop()!);
      return x && x.e === episode && (x.s == null || season == null || x.s === season);
    });
    if (!hit.length) throw new Error("Pakette bu bölümün altyazısı yok");
    files = hit;
  }
  // "FORCED" (yalnızca yabancı dil satırları) ve küçük dosyalar yerine tam altyazı: en büyüğü.
  const full = files.filter((f) => !/forced/i.test(f.name));
  const f = (full.length ? full : files).sort((x, y) => y.usize - x.usize)[0];
  if (f.usize > MAX_SRT) throw new Error("Altyazı dosyası çok büyük");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (f.offset + 30 > b.length || dv.getUint32(f.offset, true) !== 0x04034b50) throw new Error("Arşiv bozuk");
  const start = f.offset + 30 + dv.getUint16(f.offset + 26, true) + dv.getUint16(f.offset + 28, true);
  const data = b.subarray(start, start + f.csize);
  if (f.method === 0) return data;
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (out.byteLength > MAX_SRT) throw new Error("Altyazı dosyası çok büyük");
  return out;
}
