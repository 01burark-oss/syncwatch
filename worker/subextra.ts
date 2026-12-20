// Ek altyazı kaynakları: SubDL ve SubSource.
// İkisinin de resmi API'si var ve ücretsiz bir anahtar ister (hesap panelinden
// alınır, Cloudflare'de gizli değişken olarak eklenir: SUBDL_API_KEY,
// SUBSOURCE_API_KEY). Anahtar yoksa kaynak sessizce atlanır, arama diğer
// kaynaklarla sürer. İndirilen dosya ZIP gelir; içinden doğru .srt seçilir
// (dizi paketlerinde bölüm adına bakılır, bkz. subta.ts pickFromZip).

import { pickFromZip } from "./subta";

const TIMEOUT = 8000;
const MAX_ZIP = 8 * 1024 * 1024;
const UA = "SyncWatch/1.0";

export type ExtraKeys = { subdl?: string; subsource?: string };

export type ExtraSub = {
  source: "subdl" | "subsource";
  url: string;        // sdl://... ya da ss://...
  release: string;    // sürüm adı (dosya adına benzer)
  downloads: number;
  hi: boolean;        // işitme engelliler için (ses efektleri yazılı)
  pack: boolean;      // sezon paketi
};

const se = (s: number | null, e: number | null) => (s != null && e != null ? `?s=${s}&e=${e}` : "");

async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/json", ...headers },
    signal: AbortSignal.timeout(TIMEOUT),
    cf: { cacheTtl: 1800, cacheEverything: true },
  } as RequestInit);
  if (!res.ok) throw new Error(`${res.status} ${new URL(url).hostname}`);
  return res.json();
}

// Sürüm adında bölüm: S01E03 / 1x03. Yoksa null (paket ya da belirsiz).
function relEpisode(rel: string): { s: number; e: number } | null {
  const m = rel.match(/S(\d{1,2})[ ._-]?E(\d{1,3})(?!\d)/i) || rel.match(/(?:^|[^\d])(\d{1,2})x(\d{2,3})(?!\d)/);
  return m ? { s: +m[1], e: +m[2] } : null;
}

// ---------- SubDL ----------
export async function subdlSearch(key: string, imdb: string, lang: string, season: number | null, episode: number | null): Promise<ExtraSub[]> {
  const code = lang === "tur" ? "TR" : lang === "eng" ? "EN" : "";
  if (!key || !code) return [];
  const p = new URLSearchParams({ api_key: key, imdb_id: imdb, languages: code, subs_per_page: "30", type: season != null ? "tv" : "movie" });
  if (season != null) { p.set("season_number", String(season)); p.set("episode_number", String(episode ?? 1)); }
  const data = await getJson(`https://api.subdl.com/api/v1/subtitles?${p}`);
  if (!data?.status) return [];
  const out: ExtraSub[] = [];
  for (const s of data.subtitles || []) {
    if (typeof s?.url !== "string" || !/^\/subtitle\/[\w.-]{1,80}\.zip$/.test(s.url)) continue;
    if (s.language && String(s.language).toUpperCase() !== code) continue;
    const release = String(s.release_name || s.name || "").slice(0, 160);
    let pack = false;
    if (season != null) {
      if (s.season != null && +s.season && +s.season !== season) continue;
      const ep = relEpisode(release);
      if (s.full_season || (!ep && s.episode == null)) pack = true;
      else if (ep ? ep.e !== episode : s.episode != null && +s.episode !== episode) continue;
    }
    out.push({ source: "subdl", url: `sdl:/${s.url}` + se(season, episode), release: release || "Altyazı", downloads: 0, hi: !!s.hi, pack });
  }
  return out;
}

// ---------- SubSource ----------
const SS = "https://api.subsource.net/api/v1";
export async function subsourceSearch(key: string, imdb: string, lang: string, season: number | null, episode: number | null): Promise<ExtraSub[]> {
  const name = lang === "tur" ? "turkish" : lang === "eng" ? "english" : "";
  if (!key || !name) return [];
  const h = { "x-api-key": key };
  const q = new URLSearchParams({ searchType: "imdb", imdb });
  if (season != null) q.set("season", String(season));
  const found = await getJson(`${SS}/movies/search?${q}`, h);
  const list: any[] = found?.data || [];
  // Dizide her sezon ayrı kayıt: doğru sezonu seç.
  const movie = list.find((m) => (season == null ? true : +m?.season === season) && (!m?.imdbId || m.imdbId === imdb)) || (season == null ? list[0] : null);
  if (!movie?.movieId) return [];
  const subs = await getJson(`${SS}/subtitles?${new URLSearchParams({ movieId: String(movie.movieId), language: name, limit: "50" })}`, h);
  const out: ExtraSub[] = [];
  for (const s of subs?.data || []) {
    if (!/^\d{1,12}$/.test(String(s?.subtitleId ?? ""))) continue;
    if (s.language && String(s.language).toLowerCase() !== name) continue;
    const rels: string[] = Array.isArray(s.releaseInfo) ? s.releaseInfo.map(String) : [String(s.releaseInfo || "")];
    let release = rels[0] || "";
    let pack = false;
    if (season != null) {
      const eps = rels.map(relEpisode);
      const hit = rels.findIndex((_, i) => eps[i] && eps[i]!.e === episode && eps[i]!.s === season);
      if (hit >= 0) release = rels[hit];
      else if (eps.some(Boolean)) continue; // başka bölüm
      else pack = true;
    }
    out.push({
      source: "subsource", url: `ss://${s.subtitleId}` + se(season, episode),
      release: release.slice(0, 160) || "Altyazı", downloads: +s.downloads || 0, hi: !!s.hearingImpaired, pack,
    });
  }
  return out;
}

// ---------- İndirme ----------
export function isExtraUrl(u: string): boolean {
  return /^(sdl:\/\/subtitle\/[\w.-]{1,80}\.zip|ss:\/\/\d{1,12})(\?s=\d{1,3}&e=\d{1,4})?$/.test(u);
}

export async function extraDownload(u: string, keys: ExtraKeys): Promise<Uint8Array> {
  if (!isExtraUrl(u)) throw new Error("Geçersiz altyazı adresi");
  const m = u.match(/\?s=(\d+)&e=(\d+)$/);
  const season = m ? +m[1] : null, episode = m ? +m[2] : null;
  const path = u.replace(/\?.*$/, "");
  let res: Response;
  if (path.startsWith("sdl://")) {
    res = await fetch(`https://dl.subdl.com/${path.slice(6)}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(TIMEOUT) } as RequestInit);
  } else {
    if (!keys.subsource) throw new Error("Altyazı kaynağı kapalı");
    res = await fetch(`${SS}/subtitles/${path.slice(5)}/download`, { headers: { "user-agent": UA, "x-api-key": keys.subsource }, signal: AbortSignal.timeout(TIMEOUT) } as RequestInit);
  }
  if (!res.ok) throw new Error(`indirme ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (!buf.byteLength || buf.byteLength > MAX_ZIP) throw new Error("Altyazı dosyası geçersiz");
  if (buf[0] === 0x50 && buf[1] === 0x4b) return pickFromZip(buf, season, episode);
  if (buf[0] === 0x52 && buf[1] === 0x61 && buf[2] === 0x72) throw new Error("Bu altyazı RAR arşivi, açılamıyor");
  if (buf[0] === 0x3c || buf[0] === 0x7b) throw new Error("Altyazı indirilemedi");
  return buf;
}
