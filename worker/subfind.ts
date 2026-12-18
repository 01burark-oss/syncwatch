// Otomatik altyazı bulma.
//  /api/subs/search?name=<dosya adı>&lang=tur[&q=<elle başlık>][&hash=&size=]
//      -> dosya adından film/dizi bulunur (Cinemeta), sonra OpenSubtitles
//         kataloğundaki altyazılar listelenir (Stremio'nun herkese açık
//         OpenSubtitles eklentisi; hesap ya da anahtar gerekmez).
//  /api/subs/get?u=<altyazı adresi>
//      -> seçilen altyazı dosyası getirilir (yalnızca izinli sunuculardan).
// Altyazıyı odaya paylaşma işi tarayıcıda, mevcut altyazı akışıyla yapılır.

const CINEMETA = "https://v3-cinemeta.strem.io";
const SUBS = "https://opensubtitles-v3.strem.io";
const SUB_HOST = /^subs\d*\.strem\.io$/;
const MAX_SUB_FILE = 3 * 1024 * 1024;
const UA = "SyncWatch/1.0";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

export type Guess = { title: string; year: number | null; season: number | null; episode: number | null };

// "The.Matrix.1999.1080p.BluRay.x264-GRP.mkv" -> { title: "The Matrix", year: 1999 }
// "Dark.S01E03.720p.WEB.mkv"                  -> { title: "Dark", season: 1, episode: 3 }
export function guessFromName(name: string): Guess {
  let s = String(name || "").replace(/\.(mp4|mkv|webm|mov|m4v|avi|ts|srt|vtt)$/i, "");
  s = s.replace(/\[[^\]]*\]|\([^)]*(?:rip|1080|720|2160|x26[45]|web|blu)[^)]*\)/gi, " ");
  s = s.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
  let season: number | null = null, episode: number | null = null, year: number | null = null;
  let cut = s.length;

  const ep = s.match(/\bS(\d{1,2})[ -]?E(\d{1,3})\b/i) || s.match(/\b(\d{1,2})x(\d{2,3})\b/) ||
    s.match(/\b(\d{1,2})\s*\.?\s*Sezon\s*(\d{1,3})\s*\.?\s*B[oö]l[uü]m\b/i);
  if (ep) { season = +ep[1]; episode = +ep[2]; cut = Math.min(cut, ep.index!); }

  // Yıl: başlığın kendisi yıl olabilir ("2012", "1917"), bu yüzden baştaki yıl sayılmaz.
  const years = [...s.matchAll(/\b(19[2-9]\d|20[0-2]\d)\b/g)].filter((m) => m.index! > 0);
  if (years.length) {
    const y = years[years.length - 1];
    if (y.index! <= cut) { year = +y[1]; cut = Math.min(cut, y.index!); }
  }

  const junk = s.search(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|bluray|blu-ray|brrip|bdrip|web-?dl|web-?rip|webrip|hdtv|dvdrip|hdrip|x264|x265|h264|h265|hevc|aac|ac3|dts|remux|proper|repack|extended|unrated|dublaj|altyaz\S*|tr-en|turkce|türkçe)\b/i);
  if (junk > 0) cut = Math.min(cut, junk);

  let title = s.slice(0, cut).replace(/[\s\-–(]+$/g, "").trim();
  if (!title) title = s;
  return { title, year, season, episode };
}

type Meta = { id: string; name: string; year: string; type: "movie" | "series" };

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" }, cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function findMeta(type: "movie" | "series", q: string): Promise<Meta[]> {
  const data = await getJson(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(q)}.json`);
  return (data?.metas || [])
    .filter((m: any) => /^tt\d+$/.test(m?.id || m?.imdb_id || ""))
    .slice(0, 8)
    .map((m: any) => ({ id: m.id || m.imdb_id, name: String(m.name || ""), year: String(m.releaseInfo || "").slice(0, 4), type }));
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

function pickMeta(list: Meta[], g: Guess): Meta | null {
  if (!list.length) return null;
  const want = norm(g.title);
  let best = list[0], bestScore = -1;
  list.forEach((m, i) => {
    let score = 8 - i; // servis sırası (popülerlik)
    const n = norm(m.name);
    if (n === want) score += 20; else if (n.startsWith(want) || want.startsWith(n)) score += 6;
    if (g.year && m.year) { const d = Math.abs(+m.year - g.year); score += d === 0 ? 15 : d === 1 ? 6 : -6; }
    if (score > bestScore) { bestScore = score; best = m; }
  });
  return best;
}

export async function subsApi(req: Request, url: URL): Promise<Response> {
  if (url.pathname === "/api/subs/search") return search(url);
  if (url.pathname === "/api/subs/get") return getFile(url);
  return json({ error: "Bulunamadı" }, 404);
}

async function search(url: URL): Promise<Response> {
  const name = (url.searchParams.get("name") || "").slice(0, 300);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
  const lang = /^[a-z]{3}$/.test(url.searchParams.get("lang") || "") ? url.searchParams.get("lang")! : "tur";
  const hash = /^[0-9a-f]{16}$/.test(url.searchParams.get("hash") || "") ? url.searchParams.get("hash")! : "";
  const size = /^\d{1,15}$/.test(url.searchParams.get("size") || "") ? url.searchParams.get("size")! : "";

  const g = guessFromName(name);
  if (q) {
    // Elle yazılan başlık: "Dark S01E03" ya da "Matrix 1999" da olur.
    const gq = guessFromName(q);
    g.title = gq.title;
    if (gq.year) g.year = gq.year; else g.year = null;
    if (gq.season != null) { g.season = gq.season; g.episode = gq.episode; }
  }
  if (!g.title) return json({ error: "Film adı gerekli" }, 400);

  const type: "movie" | "series" = g.season != null ? "series" : "movie";
  let metas: Meta[];
  try {
    metas = await findMeta(type, g.title);
    // Film sanıp bulamadıysak dizi olabilir (ve tersi); bölüm bilgisi yoksa dizi aranmaz.
    if (!metas.length && type === "series") metas = await findMeta("movie", g.title);
  } catch (err) {
    console.error("cinemeta", err);
    return json({ error: "Film arama servisine ulaşılamadı" }, 502);
  }
  const meta = pickMeta(metas, g);
  if (!meta) return json({ guess: g, match: null, results: [] });

  const id = meta.type === "series" ? `${meta.id}:${g.season ?? 1}:${g.episode ?? 1}` : meta.id;
  const extra = hash && size ? `/videoHash=${hash}&videoSize=${size}` : "";
  let subs: any[];
  try {
    const base = `${SUBS}/subtitles/${meta.type}/${encodeURIComponent(id)}`;
    // Dosya özetiyle sorgu sonuç vermezse (ya da hata verirse) özetsiz dene.
    const data = extra ? await getJson(`${base}${extra}.json`).catch(() => null) : null;
    subs = data?.subtitles?.length ? data.subtitles : (await getJson(`${base}.json`))?.subtitles || [];
  } catch (err) {
    console.error("opensubtitles", err);
    return json({ error: "Altyazı servisine ulaşılamadı" }, 502);
  }

  const nameNorm = norm(name.replace(/\.[a-z0-9]{2,4}$/i, ""));
  const results = subs
    .filter((s) => s && s.lang === lang && typeof s.url === "string" && okSubUrl(s.url))
    .map((s) => {
      const release = String(s.movieReleaseName || s.subtitleFileName || "").slice(0, 160);
      // Aynı sürüm (dosya adı = sürüm adı) ya da dosya özeti eşleşmesi öne gelir.
      const rel = norm(release);
      let score = 0;
      if (s.m === "h") score += 100;
      if (rel && nameNorm && (rel === nameNorm || nameNorm.includes(rel) || rel.includes(nameNorm))) score += 50;
      else if (rel && nameNorm) score += overlap(rel, nameNorm) * 30;
      return { url: s.url as string, release: release || "Altyazı", hashMatch: s.m === "h", score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 25)
    .map(({ score, ...r }) => r);

  return json({
    guess: g,
    match: { imdb: meta.id, name: meta.name, year: meta.year, type: meta.type, season: g.season, episode: g.episode },
    others: metas.filter((m) => m.id !== meta.id).slice(0, 4).map((m) => ({ name: m.name, year: m.year })),
    lang,
    results,
  });
}

// Sürüm adlarındaki ortak kelime oranı (1080p, bluray, grup adı gibi).
function overlap(a: string, b: string): number {
  const A = new Set(a.split(" ")), B = new Set(b.split(" "));
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.max(1, Math.min(A.size, B.size));
}

function okSubUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === "https:" && SUB_HOST.test(x.hostname);
  } catch { return false; }
}

async function getFile(url: URL): Promise<Response> {
  const u = url.searchParams.get("u") || "";
  if (!okSubUrl(u)) return json({ error: "Geçersiz altyazı adresi" }, 400);
  let res: Response;
  try {
    res = await fetch(u, { headers: { "user-agent": UA }, redirect: "follow" });
  } catch (err) {
    console.error("subfile", err);
    return json({ error: "Altyazı indirilemedi" }, 502);
  }
  if (!res.ok) return json({ error: "Altyazı indirilemedi" }, 502);
  const buf = await res.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > MAX_SUB_FILE) return json({ error: "Altyazı dosyası geçersiz" }, 502);
  return new Response(buf, { headers: { "content-type": "application/octet-stream", "cache-control": "private, max-age=3600" } });
}
