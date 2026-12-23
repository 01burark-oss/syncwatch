// Animelerde intro (OP) ve bitiş jeneriği (ED) saniyeleri: AniSkip'in herkese açık,
// anahtarsız API'si (https://api.aniskip.com, topluluğun girdiği zamanlar).
// AniSkip MyAnimeList kimliği ve o kaydın bölüm numarasıyla çalışır. TMDB dizi +
// sezon + bölüm, Fribb/anime-lists'ten üretilen anime-map.json ile çevrilir
// (yenilemek için: node scripts/anime-map.mjs). Katalogla eşleşmemiş
// "[Grup] Ad - 05" adlı dosyalar için ad AniList'te aranır (anahtarsız).
// Yanıtlar R2'de aniskip/ altında saklanır; AniSkip'e aynı soru tekrar gitmez.
import MAP from "./anime-map.json";

type Seg = { start: number; end: number };
type Out = { found: boolean; mal?: number; ep?: number; op?: Seg; ed?: Seg };

const ANISKIP = "https://api.aniskip.com/v2/skip-times";
const ANILIST = "https://graphql.anilist.co";
const UA = "SyncWatch/1.0 (+https://syncwatch.01burark.workers.dev)";
const DAY = 24 * 3600e3;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "private, max-age=600" } });

const int = (v: string | null, min: number, max: number) => {
  if (v === null || !/^\d{1,7}$/.test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
};

// TMDB sezon + bölümünü MAL kaydı + o kayıttaki bölüme çevirir.
// Aynı TMDB sezonu birden çok MAL kaydına bölünmüş olabilir (kayma ile).
export function malOf(tv: number, s: number, e: number): { mal: number; ep: number } | null {
  const rows = (MAP as unknown as Record<string, [number, number, number][]>)[String(tv)];
  if (!rows) return null;
  let best: [number, number, number] | null = null;
  for (const r of rows) if (r[0] === s && r[1] < e && (!best || r[1] > best[1])) best = r;
  return best ? { mal: best[2], ep: e - best[1] } : null;
}

async function cached<T>(bucket: R2Bucket, key: string, ttl: (v: T) => number, make: () => Promise<T>): Promise<T> {
  const obj = await bucket.get(key).catch(() => null);
  if (obj) {
    try {
      const v = (await obj.json()) as { at: number; v: T };
      if (Date.now() - v.at < ttl(v.v)) return v.v;
    } catch {}
  }
  const v = await make();
  await bucket.put(key, JSON.stringify({ at: Date.now(), v })).catch(() => {});
  return v;
}

// "[Grup] Ad - 05" dosyasının adından MAL kimliği (AniList araması).
async function malByTitle(bucket: R2Bucket, q: string): Promise<number> {
  const slug = q.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  if (!slug) return 0;
  return cached<number>(bucket, `aniskip/q/${slug}.json`, (v) => (v ? 30 : 3) * DAY, async () => {
    const res = await fetch(ANILIST, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "user-agent": UA },
      body: JSON.stringify({
        query: "query($q:String){Page(perPage:5){media(search:$q,type:ANIME){idMal format title{romaji english}}}}",
        variables: { q },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`anilist ${res.status}`);
    const d: any = await res.json();
    const fold = (s: unknown) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const want = fold(q);
    const rows: any[] = d?.data?.Page?.media || [];
    // Yalnızca adı gerçekten tutan dizi kaydı alınır; yanlış animenin zamanları gösterilmesin.
    const hit = rows.find((m) => m?.idMal && ["TV", "TV_SHORT", "ONA", "OVA"].includes(m.format) &&
      [m.title?.romaji, m.title?.english].some((t) => fold(t) === want));
    return hit ? Number(hit.idMal) : 0;
  });
}

async function skipTimes(bucket: R2Bucket, mal: number, ep: number, len: number): Promise<Out> {
  return cached<Out>(bucket, `aniskip/t/${mal}-${ep}-${len}.json`, (v) => (v.found ? 14 : 1) * DAY, async () => {
    const q = new URLSearchParams();
    for (const t of ["op", "ed", "mixed-op", "mixed-ed"]) q.append("types[]", t);
    q.set("episodeLength", String(len));
    const res = await fetch(`${ANISKIP}/${mal}/${ep}?${q}`, { headers: { accept: "application/json", "user-agent": UA }, signal: AbortSignal.timeout(8000) });
    if (res.status === 404) return { found: false, mal, ep };
    if (!res.ok) throw new Error(`aniskip ${res.status}`);
    const d: any = await res.json();
    const out: Out = { found: false, mal, ep };
    const pick = (types: string[]): Seg | undefined => {
      for (const t of types) {
        const r = (d?.results || []).find((x: any) => x?.skipType === t);
        const s = Number(r?.interval?.startTime), e = Number(r?.interval?.endTime), l = Number(r?.episodeLength);
        // Gönderilen sürüm bizimkinden çok farklı uzunluktaysa zamanlar tutmaz.
        if (!(s >= 0 && e > s + 5 && e - s < 400) || (l > 0 && Math.abs(l - len) > 30)) continue;
        return { start: Math.round(s * 10) / 10, end: Math.round(e * 10) / 10 };
      }
      return undefined;
    };
    out.op = pick(["op", "mixed-op"]);
    out.ed = pick(["ed", "mixed-ed"]);
    out.found = !!(out.op || out.ed);
    return out;
  });
}

// GET /api/aniskip?tv=<TMDB>&s=<sezon>&e=<bölüm>&len=<sn>   ya da   ?q=<ad>&e=<bölüm>&len=<sn>
export async function aniskipApi(url: URL, bucket: R2Bucket): Promise<Response> {
  const e = int(url.searchParams.get("e"), 1, 3000);
  const len = int(url.searchParams.get("len"), 60, 4 * 3600);
  if (e === null || len === null) return json({ error: "Bölüm geçersiz" }, 400);
  let target: { mal: number; ep: number } | null = null;
  const tv = int(url.searchParams.get("tv"), 1, 1e7);
  if (tv !== null) {
    const s = int(url.searchParams.get("s"), 1, 200);
    if (s === null) return json({ error: "Sezon geçersiz" }, 400);
    target = malOf(tv, s, e);
  } else {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
    if (q.length < 2) return json({ error: "Ad geçersiz" }, 400);
    const mal = await malByTitle(bucket, q);
    if (mal) target = { mal, ep: e };
  }
  if (!target) return json({ found: false });
  return json(await skipTimes(bucket, target.mal, target.ep, len));
}
