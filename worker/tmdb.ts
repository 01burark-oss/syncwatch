// Film ve dizi kataloğu (TMDB) ile kişisel profil listeleri.
//  /api/tmdb/search?q=<ad>            -> film/dizi araması
//  /api/tmdb/info?type=movie|tv&id=   -> ayrıntı + Türkiye'de hangi platformlarda izlenir
//  /api/tmdb/match?name=<dosya adı>   -> dosya adından filmi bul
//  /api/tmdb/home                    -> ana sayfa sıraları (çok izlenenler, vizyondakiler...)
//  /api/tmdb/recs[?with=ad1,ad2]      -> beğenilenlere göre öneriler (odadakilerle ortak)
//  /api/profile[?user=<arkadaş>]      -> beğendiklerim / izlediklerim
//  POST /api/profile                  -> { item, liked?, seen? } ekle, güncelle, çıkar
// Anahtar Cloudflare panelinde TMDB_API_KEY adıyla gizli değişken olarak durur
// (v3 "API Key" ya da v4 "Read Access Token", ikisi de olur).
// Katalog yalnızca bilgi gösterir; dosya ya da torrent aramaz.
import { guessFromName } from "./subfind";

const API = "https://api.themoviedb.org/3";
const LANG = "tr-TR";
const REGION = "TR";
const MAX_PROFILE = 300;
const SEEDS_EACH = 8;   // öneri için kişi başına bakılan film sayısı
const MAX_RECS = 60;

export type TmType = "movie" | "tv";
export type TmRef = { id: number; type: TmType; year: number | null; poster: string; rating: number };
export type TmItem = TmRef & { title: string; overview?: string };
export type ProfItem = TmRef & { title: string; liked?: number; seen?: number; t: number };

export type TmEnv = { TMDB_API_KEY?: string; TMDB_BASE?: string };

const json = (data: unknown, status = 200, cache = "") =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...(cache ? { "cache-control": cache } : {}) },
  });

export class NoKey extends Error {}

export async function tm(env: TmEnv, path: string, params: Record<string, string | number> = {}, ttl = 3600): Promise<any> {
  const key = String(env.TMDB_API_KEY || "").trim();
  if (!key) throw new NoKey();
  const u = new URL((env.TMDB_BASE || API) + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  const headers: Record<string, string> = { accept: "application/json" };
  // v4 anahtarı (JWT) başlıkta, v3 anahtarı adreste gider.
  if (key.startsWith("eyJ")) headers.authorization = "Bearer " + key;
  else u.searchParams.set("api_key", key);
  const res = await fetch(u, { headers, cf: { cacheTtl: ttl, cacheEverything: true } } as RequestInit);
  if (res.status === 401) throw new NoKey();
  if (!res.ok) throw new Error(`tmdb ${res.status} ${path}`);
  return res.json();
}

const posterOk = (p: unknown): string => (typeof p === "string" && /^\/[\w.-]{4,80}\.(jpg|png|svg)$/.test(p) ? p : "");

export function norm(r: any, type?: TmType): TmItem | null {
  const t = type || r?.media_type;
  if (t !== "movie" && t !== "tv") return null;
  const title = String((t === "movie" ? r.title : r.name) || "").trim();
  const id = Number(r?.id);
  if (!title || !Number.isInteger(id) || id <= 0) return null;
  const y = parseInt(String((t === "movie" ? r.release_date : r.first_air_date) || "").slice(0, 4), 10);
  return {
    id, type: t, title: title.slice(0, 120),
    year: y > 1800 ? y : null,
    poster: posterOk(r.poster_path),
    rating: Math.round((Number(r.vote_average) || 0) * 10) / 10,
    overview: String(r.overview || "").slice(0, 1200),
  };
}

// İstemciden gelen film bilgisini temizle (odadaki liste ve profil için).
export function cleanTm(v: any): TmRef | null {
  const id = Number(v?.id);
  if (!Number.isInteger(id) || id <= 0 || id > 1e9) return null;
  if (v.type !== "movie" && v.type !== "tv") return null;
  const y = Number(v.year);
  const r = Number(v.rating);
  return {
    id, type: v.type,
    year: Number.isInteger(y) && y > 1800 && y < 2200 ? y : null,
    poster: posterOk(v.poster),
    rating: r > 0 && r <= 10 ? Math.round(r * 10) / 10 : 0,
  };
}

const keyOf = (x: { type: string; id: number }) => x.type + ":" + x.id;
const fold = (s: string) =>
  s.toLocaleLowerCase("tr").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").replace(/[^a-z0-9]+/g, " ").trim();

// ---------- Profil (Accounts nesnesinin deposunda, "prof:<kimlik>") ----------
export class Profiles {
  constructor(private st: DurableObjectStorage) {}

  async get(id: string): Promise<ProfItem[]> {
    const items = (await this.st.get<ProfItem[]>("prof:" + id)) ?? [];
    // Beğenilen film izlenmiş sayılır (eski kayıtlar için de).
    for (const x of items) if (x.liked && !x.seen) x.seen = x.liked;
    return items;
  }

  // liked/seen verilmişse o işaret değişir; ikisi de kalkan film listeden çıkar.
  async set(id: string, raw: any, liked: boolean | undefined, seen: boolean | undefined): Promise<ProfItem[] | null> {
    const ref = cleanTm(raw);
    const title = typeof raw?.title === "string" ? raw.title.trim().slice(0, 120) : "";
    if (!ref || !title) return null;
    let items = await this.get(id);
    const now = Date.now();
    let it = items.find((x) => keyOf(x) === keyOf(ref));
    if (!it) { it = { ...ref, title, t: now }; items.push(it); }
    else Object.assign(it, ref, { title });
    if (liked !== undefined) { if (liked) it.liked = it.liked || now; else delete it.liked; }
    if (seen !== undefined) { if (seen) it.seen = it.seen || now; else delete it.seen; }
    // Beğenmek izlemiş olmak demek; "izlemedim" denirse beğeni de kalkar.
    if (it.liked && !it.seen) { if (seen === false) delete it.liked; else it.seen = now; }
    items = items.filter((x) => x.liked || x.seen);
    while (items.length > MAX_PROFILE) items.shift();
    await this.st.put("prof:" + id, items);
    return items;
  }

  async isFriend(id: string, other: string): Promise<boolean> {
    const r = await this.st.get<{ friends: string[] }>("fr:" + id);
    return !!r?.friends?.includes(other);
  }

  async nameOf(id: string): Promise<string | null> {
    return (await this.st.get<{ name: string }>("u:" + id))?.name ?? null;
  }
}

// Accounts nesnesinin dışarı açtığı profil çağrıları (bkz. auth.ts).
export type ProfileStore = {
  profileGet(id: string): Promise<ProfItem[]>;
  profileSet(id: string, item: unknown, liked?: boolean, seen?: boolean): Promise<ProfItem[] | null>;
  profileFriend(id: string, other: string): Promise<string | null>;
};

// ---------- Arama, ayrıntı, eşleştirme ----------
async function search(env: TmEnv, q: string): Promise<TmItem[]> {
  const d = await tm(env, "/search/multi", { query: q, language: LANG, region: REGION, include_adult: "false" });
  const out: TmItem[] = [];
  for (const r of d?.results || []) { const x = norm(r); if (x) out.push(x); }
  return out.slice(0, 12);
}

function provList(v: any): { name: string; logo: string }[] {
  return (Array.isArray(v) ? v : [])
    .map((p: any) => ({ name: String(p?.provider_name || "").slice(0, 60), logo: posterOk(p?.logo_path) }))
    .filter((p) => p.name)
    .slice(0, 8);
}

async function info(env: TmEnv, type: TmType, id: number) {
  const d = await tm(env, `/${type}/${id}`, { language: LANG, append_to_response: "watch/providers,credits" }, 6 * 3600);
  const item = norm(d, type);
  if (!item) return null;
  if (!item.overview) {
    // Türkçe özet yoksa İngilizcesi gösterilir.
    const en = await tm(env, `/${type}/${id}`, { language: "en-US" }, 24 * 3600).catch(() => null);
    item.overview = String(en?.overview || "").slice(0, 1200);
  }
  const pr = d?.["watch/providers"]?.results?.[REGION] || null;
  const free = provList([...(pr?.free || []), ...(pr?.ads || [])]);
  const crew = Array.isArray(d?.credits?.crew) ? d.credits.crew : [];
  const by = type === "movie"
    ? crew.filter((c: any) => c?.job === "Director").map((c: any) => c.name)
    : (d?.created_by || []).map((c: any) => c?.name);
  return {
    ...item,
    original: String((type === "movie" ? d.original_title : d.original_name) || ""),
    tagline: String(d.tagline || ""),
    genres: (d.genres || []).map((g: any) => String(g?.name || "")).filter(Boolean).slice(0, 4),
    runtime: Number(type === "movie" ? d.runtime : d.episode_run_time?.[0]) || 0,
    seasons: type === "tv" ? Number(d.number_of_seasons) || 0 : 0,
    by: by.filter(Boolean).slice(0, 2),
    cast: (d?.credits?.cast || []).map((c: any) => String(c?.name || "")).filter(Boolean).slice(0, 5),
    providers: pr ? {
      link: typeof pr.link === "string" && pr.link.startsWith("https://www.themoviedb.org/") ? pr.link : "",
      stream: provList(pr.flatrate), free, rent: provList(pr.rent), buy: provList(pr.buy),
    } : null,
  };
}

// Telefon kaydı, ekran kaydı gibi adlar film sanılmasın.
const NOT_A_FILM = /^(img|vid|video|pxl|mov|mvi|dsc|dscn|gopr|screen\w*|ekran\w*|whatsapp|kay[ıi]t|record\w*|untitled|adsiz|yeni|new)\b[\s_-]*[\d(]/i;

async function match(env: TmEnv, name: string) {
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, "");
  if (NOT_A_FILM.test(base.trim())) return null;
  const g = guessFromName(name);
  const want = fold(g.title);
  if (want.length < 2 || /^\d+$/.test(want) && !g.year) return null;
  const isTv = g.season != null;
  const p: Record<string, string | number> = { query: g.title, language: LANG, include_adult: "false" };
  if (g.year && !isTv) p.year = g.year;
  let rows: any[] = (await tm(env, isTv ? "/search/tv" : "/search/movie", p))?.results || [];
  let type: TmType | undefined = isTv ? "tv" : "movie";
  if (!rows.length) {
    rows = (await tm(env, "/search/multi", { query: g.title, language: LANG, include_adult: "false" }))?.results || [];
    type = undefined;
  }
  const words = want.split(" ");
  for (const r of rows.slice(0, 5)) {
    const item = norm(r, type);
    if (!item) continue;
    const names = [item.title, r.original_title, r.original_name].filter(Boolean).map((s: string) => fold(String(s)));
    // Dosya adındaki başlık ile bulunan film gerçekten aynı ad mı?
    const same = names.some((n) => n === want || (words.length > 1 && (n.startsWith(want + " ") || want.startsWith(n + " "))));
    if (!same) continue;
    delete item.overview;
    return { item, season: g.season, episode: g.episode };
  }
  return null;
}

// ---------- Öneriler ----------
// Herkesin beğendiklerinden (yoksa izlediklerinden) yola çıkılır; birden fazla
// kişinin zevkine uyan filmler öne geçer. İzlenmiş ya da beğenilmiş olanlar çıkmaz.
async function recs(env: TmEnv, profiles: ProfItem[][]) {
  const known = new Set<string>();
  const seeds: { item: ProfItem; who: number }[] = [];
  profiles.forEach((items, who) => {
    for (const x of items) known.add(keyOf(x));
    const liked = items.filter((x) => x.liked).sort((a, b) => b.liked! - a.liked!);
    const pick = (liked.length ? liked : [...items].sort((a, b) => (b.seen || 0) - (a.seen || 0))).slice(0, SEEDS_EACH);
    for (const item of pick) if (!seeds.some((s) => keyOf(s.item) === keyOf(item))) seeds.push({ item, who });
  });

  const slim = (r: any, type?: TmType): TmItem | null => {
    const x = norm(r, type);
    if (!x || !x.poster || known.has(keyOf(x))) return null;
    delete x.overview;
    return x;
  };
  // Bu hafta çok izlenenler: beğeni yokken tek kaynak, öneri az kalınca dolgu.
  const trending = async (skip: Set<string>, max: number): Promise<TmItem[]> => {
    const pages = await Promise.all([1, 2, 3].map((page) =>
      tm(env, "/trending/all/week", { language: LANG, page }, 6 * 3600).catch(() => null)));
    const out: TmItem[] = [];
    for (const d of pages) for (const r of d?.results || []) {
      const x = slim(r);
      if (x && !skip.has(keyOf(x)) && out.length < max) { skip.add(keyOf(x)); out.push(x); }
    }
    return out;
  };

  if (!seeds.length) return { basis: "trend", items: await trending(new Set(), MAX_RECS) };

  type Cand = { item: TmItem; score: number; who: Set<number>; because: string; best: number };
  const cands = new Map<string, Cand>();
  // Az film beğenilmişse her birinden daha derin bakılır (ikinci sayfa ve benzerleri),
  // böylece liste kısa kalmaz. Toplam istek sayısı 32'yi geçmez.
  const few = seeds.length <= 6;
  const jobs: { s: (typeof seeds)[number]; path: string; page: number; weight: number }[] = [];
  for (const s of seeds) {
    const base = `/${s.item.type}/${s.item.id}`;
    jobs.push({ s, path: base + "/recommendations", page: 1, weight: 1 });
    if (seeds.length <= 10) jobs.push({ s, path: base + "/recommendations", page: 2, weight: 0.5 });
    if (few) jobs.push({ s, path: base + "/similar", page: 1, weight: 0.4 });
    if (seeds.length <= 3) jobs.push({ s, path: base + "/similar", page: 2, weight: 0.25 });
  }
  const lists = await Promise.all(jobs.map((j) =>
    tm(env, j.path, { language: LANG, page: j.page }, 24 * 3600).catch(() => null)));
  lists.forEach((d, i) => {
    const { s, weight } = jobs[i];
    (d?.results || []).slice(0, 20).forEach((r: any, rank: number) => {
      const item = slim(r, s.item.type);
      if (!item) return;
      const w = weight / (rank + 4);
      let c = cands.get(keyOf(item));
      if (!c) { c = { item, score: 0, who: new Set(), because: s.item.title, best: 0 }; cands.set(keyOf(item), c); }
      c.score += w;
      c.who.add(s.who);
      if (w > c.best) { c.best = w; c.because = s.item.title; }
    });
  });
  const items: (TmItem & { because?: string; both?: boolean })[] = [...cands.values()]
    .map((c) => ({ ...c.item, because: c.because, both: c.who.size > 1, score: c.score * (1 + 0.6 * (c.who.size - 1)) * (0.7 + c.item.rating / 20) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RECS)
    .map(({ score, ...x }) => x);
  if (items.length < 30) items.push(...await trending(new Set(items.map(keyOf)), 30 - items.length));
  return { basis: "likes", items };
}

// ---------- Ana sayfa sıraları ----------
const HOME_ROWS: { title: string; path: string; type?: TmType; params?: Record<string, string> }[] = [
  { title: "Bu hafta çok izlenenler", path: "/trending/all/week" },
  { title: "Vizyondakiler", path: "/movie/now_playing", type: "movie", params: { region: REGION } },
  { title: "Öne çıkan diziler", path: "/trending/tv/week", type: "tv" },
  { title: "En sevilen filmler", path: "/movie/top_rated", type: "movie" },
  { title: "Yakında", path: "/movie/upcoming", type: "movie", params: { region: REGION } },
];
async function homeRows(env: TmEnv) {
  const lists = await Promise.all(HOME_ROWS.map((r) =>
    tm(env, r.path, { language: LANG, ...(r.params || {}) }, 6 * 3600).catch((e) => { if (e instanceof NoKey) throw e; return null; })));
  return HOME_ROWS.map((r, i) => {
    const items: TmItem[] = [];
    for (const x of lists[i]?.results || []) {
      const it = norm(x, r.type);
      if (it && it.poster) { delete it.overview; items.push(it); }
    }
    return { title: r.title, items };
  }).filter((r) => r.items.length >= 4);
}

// ---------- HTTP ----------
export async function catalogApi(req: Request, url: URL, env: TmEnv, acc: ProfileStore, me: string): Promise<Response> {
  const p = url.pathname;
  const q = url.searchParams;
  try {
    if (p === "/api/profile") {
      if (req.method === "GET") {
        const other = (q.get("user") || "").trim().toLocaleLowerCase("tr");
        if (!other || other === me) return json({ mine: true, items: await acc.profileGet(me) });
        const name = await acc.profileFriend(me, other);
        if (!name) return json({ error: "Yalnızca arkadaşlarının profilini görebilirsin" }, 403);
        return json({ mine: false, name, items: await acc.profileGet(other) });
      }
      if (req.method === "POST") {
        let b: any;
        try { b = await req.json(); } catch { b = {}; }
        const flag = (v: unknown) => (typeof v === "boolean" ? v : undefined);
        const items = await acc.profileSet(me, b?.item, flag(b?.liked), flag(b?.seen));
        return items ? json({ ok: true, items }) : json({ error: "Film bilgisi eksik" }, 400);
      }
      return json({ error: "Bulunamadı" }, 404);
    }
    if (req.method !== "GET") return json({ error: "Bulunamadı" }, 404);

    if (p === "/api/tmdb/search") {
      const text = (q.get("q") || "").trim().slice(0, 100);
      if (text.length < 2) return json({ items: [] });
      return json({ items: await search(env, text) }, 200, "private, max-age=300");
    }
    if (p === "/api/tmdb/info") {
      const type = q.get("type");
      const id = Number(q.get("id"));
      if ((type !== "movie" && type !== "tv") || !Number.isInteger(id) || id <= 0) return json({ error: "Film bulunamadı" }, 400);
      const d = await info(env, type, id);
      return d ? json(d, 200, "private, max-age=600") : json({ error: "Film bulunamadı" }, 404);
    }
    if (p === "/api/tmdb/match") {
      const name = (q.get("name") || "").trim().slice(0, 300);
      const m = name ? await match(env, name) : null;
      return json(m || { item: null }, 200, "private, max-age=600");
    }
    if (p === "/api/tmdb/home") return json({ rows: await homeRows(env) }, 200, "private, max-age=900");
    if (p === "/api/tmdb/recs") {
      const ids = [me];
      for (const n of (q.get("with") || "").split(",").slice(0, 5)) {
        const id = n.trim().toLocaleLowerCase("tr");
        if (id && !ids.includes(id)) ids.push(id);
      }
      // Odadaki herkes aynı listeyi aynı sırayla görsün.
      ids.sort();
      const profiles = await Promise.all(ids.map((id) => acc.profileGet(id)));
      return json(await recs(env, profiles));
    }
    return json({ error: "Bulunamadı" }, 404);
  } catch (err) {
    if (err instanceof NoKey) return json({ error: "Film kataloğu henüz ayarlanmadı", nokey: true }, 503);
    console.error("tmdb", err);
    return json({ error: "Kataloğa şu an ulaşılamıyor" }, 502);
  }
}
