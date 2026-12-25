// Trakt: "bunu sevenler bunu da sevdi" (related) ve o an çok izlenenler (trending).
// Yalnızca okunur, kimse Trakt hesabıyla giriş yapmaz; Client ID yeter.
// Anahtar Cloudflare panelinde TRAKT_CLIENT_ID adıyla gizli değişken olarak durur.
// Anahtar yoksa hiçbir şey yapılmaz, öneriler eskisi gibi yalnızca TMDB'den gelir.
// Trakt sonuçları TMDB kimliğiyle döner; afiş ve ad TMDB'den gelir (tmdb.ts).
// Sonuçlar R2'de saklanır (workers.dev'de caches.default çalışmaz):
//   trakt/rel-<movie|tv>-<TMDB kimliği>.json  (3 gün)
//   trakt/trend.json                          (6 saat)
// Hak dolarsa (429) Retry-After kadar, anahtar geçersizse bir saat hiç sorulmaz.

import type { Budget } from "./budget";

export type TraktEnv = { TRAKT_CLIENT_ID?: string; TRAKT_BASE?: string; FILES?: R2Bucket };
export type TraktRef = { type: "movie" | "tv"; id: number; title: string; year: number | null };

const API = "https://api.trakt.tv";
const HOUR = 3600_000;
const REL_TTL = 72 * HOUR;
const TREND_TTL = 6 * HOUR;
const LIMIT_KEY = "trakt/_limit";

let blockedUntil = 0;
const mem = new Map<string, { v: TraktRef[]; t: number }>();

export const traktOn = (env: TraktEnv) => !!String(env.TRAKT_CLIENT_ID || "").trim();

class Limit extends Error {}

async function limited(env: TraktEnv): Promise<boolean> {
  if (Date.now() < blockedUntil) return true;
  const o = await env.FILES?.get(LIMIT_KEY).catch(() => null);
  const until = o ? Number(await o.text()) || 0 : 0;
  if (until > Date.now()) { blockedUntil = until; return true; }
  return false;
}

async function block(env: TraktEnv, ms: number) {
  blockedUntil = Date.now() + ms;
  await env.FILES?.put(LIMIT_KEY, String(blockedUntil)).catch(() => {});
}

async function get(env: TraktEnv, path: string, params: Record<string, string | number> = {}): Promise<any> {
  const u = new URL((env.TRAKT_BASE || API) + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  const res = await fetch(u, {
    headers: {
      "content-type": "application/json",
      "trakt-api-version": "2",
      "trakt-api-key": String(env.TRAKT_CLIENT_ID).trim(),
      // Trakt, tarayıcı adı olmayan istekleri geri çevirebiliyor.
      "user-agent": "SyncWatch/1.0",
    },
    signal: AbortSignal.timeout(6000),
  });
  if (res.status === 429) {
    const s = Number(res.headers.get("retry-after")) || 60;
    await block(env, Math.min(Math.max(s, 30), 3600) * 1000);
    throw new Limit();
  }
  if (res.status === 401 || res.status === 403) { await block(env, HOUR); throw new Limit(); }
  if (res.status === 404) return [];
  if (!res.ok) throw new Error("trakt " + res.status);
  return res.json();
}

// Trakt kaydından (film ya da dizi nesnesi) TMDB kimlikli kısa bilgi.
function ref(o: any, type: "movie" | "tv"): TraktRef | null {
  const id = Number(o?.ids?.tmdb);
  const title = typeof o?.title === "string" ? o.title.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  if (!Number.isInteger(id) || id <= 0 || !title) return null;
  const y = Number(o?.year);
  return { type, id, title, year: Number.isInteger(y) && y > 1800 && y < 2200 ? y : null };
}

async function load(env: TraktEnv, k: string, ttl: number): Promise<TraktRef[] | null> {
  const m = mem.get(k);
  if (m && Date.now() - m.t < ttl) return m.v;
  const o = await env.FILES?.get(k).catch(() => null);
  if (!o) return null;
  try {
    const s = (await o.json()) as { v: TraktRef[]; t: number };
    if (!Array.isArray(s?.v) || Date.now() - s.t >= ttl) return null;
    mem.set(k, s);
    return s.v;
  } catch { return null; }
}

async function save(env: TraktEnv, k: string, v: TraktRef[]) {
  const s = { v, t: Date.now() };
  mem.set(k, s);
  if (mem.size > 500) mem.delete(mem.keys().next().value!);
  await env.FILES?.put(k, JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
}

// Önbellekteki benzerler; Trakt'a sorulmaz. Yoksa null.
export async function relatedCached(env: TraktEnv, r: { type: "movie" | "tv"; id: number }): Promise<TraktRef[] | null> {
  if (!traktOn(env)) return null;
  return load(env, `trakt/rel-${r.type}-${r.id}.json`, REL_TTL);
}

// Bir yapımı sevenlerin sevdikleri (Trakt "related"), en benzer olan başta.
// imdbOf yalnızca önbellekte yoksa çağrılır (Trakt IMDb kimliğini doğrudan kabul eder).
// b verilirse iki istek (kimlik + liste) o haktan düşülür; yetmezse boş döner (b.short).
export async function related(
  env: TraktEnv, r: { type: "movie" | "tv"; id: number }, imdbOf: () => Promise<string>,
  b?: Budget, keep = 0,
): Promise<TraktRef[]> {
  if (!traktOn(env)) return [];
  const k = `trakt/rel-${r.type}-${r.id}.json`;
  const c = await load(env, k, REL_TTL);
  if (c) return c;
  if (await limited(env)) return [];
  if (b && !b.take(2, keep)) return [];
  try {
    const imdb = await imdbOf();
    if (!imdb) { if (b) b.left++; return []; }
    const rows = await get(env, `/${r.type === "tv" ? "shows" : "movies"}/${imdb}/related`, { limit: 20 });
    const out = (Array.isArray(rows) ? rows : []).map((o: any) => ref(o, r.type)).filter((x): x is TraktRef => !!x);
    await save(env, k, out);
    return out;
  } catch {
    return [];
  }
}

// Trakt'ta şu an en çok izlenen filmler ve diziler (izleyen sayısına göre, karışık).
export async function trending(env: TraktEnv, b?: Budget, keep = 0): Promise<TraktRef[]> {
  if (!traktOn(env)) return [];
  const k = "trakt/trend.json";
  const c = await load(env, k, TREND_TTL);
  if (c) return c;
  if (await limited(env)) return [];
  if (b && !b.take(2, keep)) return [];
  try {
    const [mv, tv] = await Promise.all([
      get(env, "/movies/trending", { limit: 30 }),
      get(env, "/shows/trending", { limit: 30 }),
    ]);
    const rows: { r: TraktRef; w: number }[] = [];
    for (const x of Array.isArray(mv) ? mv : []) { const r = ref(x?.movie, "movie"); if (r) rows.push({ r, w: Number(x?.watchers) || 0 }); }
    for (const x of Array.isArray(tv) ? tv : []) { const r = ref(x?.show, "tv"); if (r) rows.push({ r, w: Number(x?.watchers) || 0 }); }
    const out = rows.sort((a, b) => b.w - a.w).map((x) => x.r);
    await save(env, k, out);
    return out;
  } catch {
    return [];
  }
}
