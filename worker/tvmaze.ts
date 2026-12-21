// Dizilerin yeni bölüm tarihleri (TVmaze) ve "yeni bölüm çıktı" bildirimi.
//
//  /api/tv/air?ids=1,2,3   -> TMDB kimliği verilen dizilerin sıradaki ve son yayınlanan bölümü
//  /api/follow             -> takip ettiğin diziler
//  POST /api/follow        -> { item, on } takip et / bırak
//
// TVmaze'in herkese açık API'si anahtar istemez (anahtar yalnızca üyelik API'si
// içindir). Sınır IP başına 10 sn'de 20 istek; veriler CC BY-SA 4.0, kaynak
// olarak TVmaze gösterilmeli (film kartında "Bölüm tarihleri: TVmaze").
// TMDB dizisi TVmaze'deki karşılığına TheTVDB, yoksa IMDb kimliğiyle bağlanır.
// Her dizinin bilgisi R2'de (tvmaze/<TMDB kimliği>.json) birkaç saat saklanır;
// sıradaki bölümün yayın saati geçince hemen yenilenir.
//
// Takip: bir dizinin bölümü izlenince dizi kendiliğinden takibe girer (film
// kartından bırakılabilir). Saatlik zamanlanmış görev takip edilen dizilere
// bakar; son 2 gün içinde yeni bölüm yayınlandıysa takip edenlere bir kez
// bildirim gider ve "İzlemeye devam et"te o bölüm bekler.
import { NoKey, tm, type TmEnv } from "./tmdb";

export type AirEp = { s: number; e: number; name: string; at: number };
export type AirInfo = { maze: number; status: string; next: AirEp | null; prev: AirEp | null };
type Saved = { maze: number; info: AirInfo | null; t: number; until: number };
export type TvEnv = TmEnv & { TVMAZE_BASE?: string; SITE_URL?: string };

const API = "https://api.tvmaze.com";
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const MAX_IDS = 24;          // bir istekte en fazla bu kadar dizi
const NEW_FOR = 2 * DAY;     // bu kadar yeni bölüm "yeni çıktı" sayılır, bildirilir
const CRON_MAX = 25;         // saatlik görevde bakılan en fazla dizi (TVmaze sınırı için)
const mem = new Map<number, Saved>();

const keyOf = (id: number) => `tvmaze/${id}.json`;

// Ne zamana kadar geçerli: sıradaki bölüm yayınlanınca hemen, yoksa birkaç saat.
function until(info: AirInfo | null, now: number): number {
  if (!info) return now + 7 * DAY;              // TVmaze'de yok
  let u = now + 6 * HOUR;
  if (info.next) u = Math.min(u, info.next.at + 10 * 60_000);
  return Math.max(u, now + HOUR);               // TVmaze de bir saat önbellekte tutar
}

async function maze(env: TvEnv, path: string): Promise<any> {
  const res = await fetch((env.TVMAZE_BASE || API) + path, {
    headers: { accept: "application/json", "user-agent": "SyncWatch (+https://syncwatch.01burark.workers.dev)" },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`tvmaze ${res.status} ${path}`);
  return res.json();
}

function ep(v: any): AirEp | null {
  const s = Number(v?.season), e = Number(v?.number), at = Date.parse(String(v?.airstamp || ""));
  if (!Number.isInteger(s) || s < 0 || !Number.isInteger(e) || e <= 0 || !Number.isFinite(at)) return null;
  return { s, e, name: String(v?.name || "").slice(0, 160), at };
}

export function parseShow(d: any): AirInfo | null {
  const id = Number(d?.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  return {
    maze: id,
    status: String(d?.status || "").slice(0, 40),
    next: ep(d?._embedded?.nextepisode),
    prev: ep(d?._embedded?.previousepisode),
  };
}

// TMDB dizisinin TVmaze'deki kimliği (0: bulunamadı).
async function findMaze(env: TvEnv, id: number): Promise<number> {
  const x = await tm(env, `/tv/${id}/external_ids`, {}, 7 * 24 * 3600);
  const tvdb = Number(x?.tvdb_id);
  const imdb = typeof x?.imdb_id === "string" && /^tt\d{5,10}$/.test(x.imdb_id) ? x.imdb_id : "";
  if (Number.isInteger(tvdb) && tvdb > 0) {
    const d = await maze(env, `/lookup/shows?thetvdb=${tvdb}`);
    if (d?.id) return Number(d.id);
  }
  if (imdb) {
    const d = await maze(env, `/lookup/shows?imdb=${imdb}`);
    if (d?.id) return Number(d.id);
  }
  return 0;
}

async function load(env: TvEnv, id: number): Promise<Saved | null> {
  const m = mem.get(id);
  if (m) return m;
  const o = await env.FILES?.get(keyOf(id)).catch(() => null);
  if (!o) return null;
  try {
    const s = (await o.json()) as Saved;
    mem.set(id, s);
    return s;
  } catch { return null; }
}

async function save(env: TvEnv, id: number, s: Saved) {
  mem.set(id, s);
  if (mem.size > 1000) mem.delete(mem.keys().next().value!);
  await env.FILES?.put(keyOf(id), JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
}

// Bir dizinin bölüm bilgisi. fresh: false ise yalnızca önbellekteki (süresi geçmiş olsa da).
export async function airInfo(env: TvEnv, id: number, fresh = true): Promise<AirInfo | null> {
  const now = Date.now();
  const old = await load(env, id);
  if (old && (now < old.until || !fresh)) return old.info;
  if (!fresh) return null;
  try {
    // TVmaze kimliği değişmez; bulunamadıysa haftada bir yeniden denenir.
    let mz = old?.maze || 0;
    if (!mz) mz = await findMaze(env, id);
    const info = mz ? parseShow(await maze(env, `/shows/${mz}?embed[]=nextepisode&embed[]=previousepisode`)) : null;
    await save(env, id, { maze: info?.maze || mz, info, t: now, until: until(info, now) });
    return info;
  } catch (err) {
    // TMDB'de böyle bir dizi yok: bir hafta sorulmaz.
    if (err instanceof Error && /^tmdb 404/.test(err.message)) {
      await save(env, id, { maze: 0, info: null, t: now, until: until(null, now) });
      return null;
    }
    if (err instanceof NoKey) throw err;
    console.error("tvmaze", id, err);
    return old?.info ?? null;   // TVmaze'e ulaşılamazsa eldeki eski bilgi
  }
}

// ---------- HTTP ----------
// Takip listesi Accounts nesnesindedir (bkz. tmdb.ts Profiles).
export type FollowStore = {
  folGet(id: string): Promise<{ id: number; title: string; poster: string; off?: boolean; t: number }[]>;
  folSet(id: string, item: unknown, on: boolean): Promise<unknown[] | null>;
};

const json = (data: unknown, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": cache } });

export async function tvApi(req: Request, url: URL, env: TvEnv, acc: FollowStore, me: string): Promise<Response> {
  try {
    if (url.pathname === "/api/follow") {
      if (req.method === "GET") return json({ items: (await acc.folGet(me)).filter((x) => !x.off) });
      if (req.method !== "POST") return json({ error: "Bulunamadı" }, 404);
      let b: any;
      try { b = await req.json(); } catch { b = {}; }
      const items = await acc.folSet(me, b?.item, b?.on === true);
      return items ? json({ ok: true, items: (items as { off?: boolean }[]).filter((x) => !x.off) }) : json({ error: "Dizi bilgisi eksik" }, 400);
    }
    if (url.pathname === "/api/tv/air" && req.method === "GET") {
      const ids = [...new Set((url.searchParams.get("ids") || "").split(",").map(Number))]
        .filter((n) => Number.isInteger(n) && n > 0 && n < 1e9).slice(0, MAX_IDS);
      const out: Record<string, AirInfo | null> = {};
      // TVmaze sınırını aşmamak için dörder dörder.
      for (let i = 0; i < ids.length; i += 4) {
        const part = ids.slice(i, i + 4);
        const got = await Promise.all(part.map((id) => airInfo(env, id).catch(() => null)));
        part.forEach((id, j) => { out[id] = got[j]; });
      }
      return json({ items: out }, 200, "private, max-age=600");
    }
    return json({ error: "Bulunamadı" }, 404);
  } catch (err) {
    if (err instanceof NoKey) return json({ error: "Film kataloğu henüz ayarlanmadı", nokey: true }, 503);
    console.error("tv", err);
    return json({ error: "Bölüm bilgisine şu an ulaşılamıyor" }, 502);
  }
}

// ---------- Saatlik görev: yeni bölüm bildirimi ----------
export type AiredStore = {
  followShows(): Promise<{ id: number; title: string; poster: string; users: string[]; note: string; checked: number }[]>;
  showChecked(id: number): Promise<void>;
  episodeAired(show: { id: number; title: string; poster: string }, ep: AirEp, users: string[], origin: string): Promise<void>;
};

export const epKey = (e: AirEp) => `${e.s}x${e.e}@${e.at}`;

export async function episodeCron(env: TvEnv, acc: AiredStore): Promise<void> {
  const now = Date.now();
  const shows = (await acc.followShows()).sort((a, b) => a.checked - b.checked).slice(0, CRON_MAX);
  const origin = String(env.SITE_URL || "https://syncwatch.01burark.workers.dev").replace(/\/+$/, "");
  for (const s of shows) {
    const info = await airInfo(env, s.id).catch(() => null);
    await acc.showChecked(s.id);
    const p = info?.prev;
    if (!p || p.at > now || now - p.at > NEW_FOR) continue;
    // Yalnızca bölüm numarasına bakılır: TVmaze yayın saatini sonradan düzeltince yeniden bildirilmesin.
    if (s.note.split("@")[0] === epKey(p).split("@")[0]) continue;
    await acc.episodeAired(s, p, s.users, origin);
  }
}
