// Türkçe altyazı kaynağı: AltyazıDB (altyazidb.com, ~290 bin Türkçe altyazı).
// Sitenin herkese açık Stremio eklentisi kullanılır; anahtar gerekmez. Eklenti
// IMDb numarasıyla arar, ZIP/RAR arşivlerini ve sezon paketlerini kendi
// sunucusunda açıp düz .srt verir.

const ADB = "https://altyazidb.online";
const TIMEOUT = 8000;

export type AdbSub = { url: string; label: string; rank: number };

export async function adbSearch(imdb: string, lang: string, season: number | null, episode: number | null): Promise<AdbSub[]> {
  if (lang !== "tur") return []; // yalnızca Türkçe arşiv
  const id = season != null ? `series/${imdb}:${season}:${episode ?? 1}` : `movie/${imdb}`;
  const res = await fetch(`${ADB}/subtitles/${id}.json`, {
    headers: { "user-agent": "SyncWatch/1.0", accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT),
    cf: { cacheTtl: 1800, cacheEverything: true },
  } as RequestInit);
  if (!res.ok) throw new Error(`altyazidb ${res.status}`);
  const data: any = await res.json();
  const out: AdbSub[] = [];
  for (const s of data?.subtitles || []) {
    if (!s || (s.lang && s.lang !== "tur") || typeof s.url !== "string" || !isAdbUrl(s.url)) continue;
    out.push({ url: s.url, label: String(s.label || s.title || "").replace(/…$/, "").trim().slice(0, 160), rank: out.length });
    if (out.length >= 40) break;
  }
  return out;
}

export function isAdbUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === "https:" && x.hostname === "altyazidb.online" && /^\/subtitle\/[\w.-]{10,3000}$/.test(x.pathname) && !x.search;
  } catch { return false; }
}
