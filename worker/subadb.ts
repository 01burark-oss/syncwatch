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
    out.push({ url: s.url, label: adbLabel(String(s.label || s.title || "")), rank: out.length });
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

// Eklenti bazen sürüm bilgisini ham JSON olarak (çoğu zaman yarıda kesilmiş) verir:
// `[{"grup":"KyoGo","dosya":"",…}] • 23.976`. İçindeki okunur değerler alınır.
export function adbLabel(raw: string): string {
  let s = raw.replace(/…$/, "").trim();
  const at = s.search(/[\[{]\s*[{"]/);
  if (at >= 0) {
    const tail = s.slice(at);
    const end = tail.search(/\s+[•|]\s+(?=[^"\]}]*$)/); // JSON'dan sonra gelen "• 23.976" gibi kısım
    const blob = end >= 0 ? tail.slice(0, end) : tail;
    const rest = end >= 0 ? tail.slice(end) : "";
    const vals: string[] = [];
    for (const m of blob.matchAll(/"([a-zA-ZçğıöşüÇĞİÖŞÜ_]+)"\s*:\s*"([^"]{1,80})"/g)) {
      const key = m[1].toLowerCase(), v = m[2].trim();
      if (!v || /^(dosya|file|url|link|id|lang|dil|tarih|date)$/.test(key) || /[\\/]|\.(srt|zip|rar)$/i.test(v)) continue;
      if (!vals.includes(v)) vals.push(v);
    }
    s = [s.slice(0, at).replace(/[\s•|]+$/, ""), vals.slice(0, 4).join(" / "), rest.replace(/^[\s•|]+/, "")].filter(Boolean).join(" • ");
  }
  return s.replace(/\s+/g, " ").trim().slice(0, 160);
}
