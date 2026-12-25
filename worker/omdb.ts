// IMDb, Rotten Tomatoes ve Metacritic puanları (OMDb).
// Anahtar Cloudflare panelinde OMDB_API_KEY adıyla gizli değişken olarak durur.
// Anahtar yoksa hiçbir şey yapılmaz, puanlar yalnızca görünmez.
// Ücretsiz anahtar günde ~1000 sorgu verir; bu yüzden her yapımın puanı R2'de
// (omdb/<movie|tv>-<TMDB kimliği>.json) birkaç gün saklanır. workers.dev'de Cache API
// çalışmadığı için önbellek R2'dedir. Sorgu hakkı dolarsa bir saat hiç sorulmaz.

import type { Budget } from "./budget";

export type Scores = { imdb?: number; votes?: number; rt?: number; mc?: number };
export type OmdbEnv = { OMDB_API_KEY?: string; OMDB_BASE?: string; FILES?: R2Bucket };
type Ref = { type: "movie" | "tv"; id: number; year?: number | null };
type Saved = { imdb: string; s: Scores | null; t: number };

const API = "https://www.omdbapi.com/";
const DAY = 86400_000;
const LIMIT_KEY = "omdb/_limit";
const PER_CALL = 40;   // bir istekte en fazla bu kadar yapım OMDb'ye sorulur (gerisi önbellekten)

let blockedUntil = 0;
const mem = new Map<string, Saved>();

const keyOf = (r: Ref) => `omdb/${r.type}-${r.id}.json`;
const hasKey = (env: OmdbEnv) => !!String(env.OMDB_API_KEY || "").trim();

// Yeni yapımların puanı hızla değişir, eskilerinki değişmez.
function ttl(r: Ref, s: Saved): number {
  if (!s.imdb || !s.s) return 7 * DAY;
  const y = r.year || 0;
  return y >= new Date().getUTCFullYear() - 1 ? 2 * DAY : 14 * DAY;
}

function num(v: unknown): number | undefined {
  const n = parseFloat(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function parseOmdb(d: any): Scores | null {
  if (!d || d.Response !== "True") return null;
  const s: Scores = {};
  const imdb = num(d.imdbRating);
  if (imdb && imdb <= 10) s.imdb = Math.round(imdb * 10) / 10;
  const votes = num(d.imdbVotes);
  if (votes) s.votes = Math.round(votes);
  for (const r of Array.isArray(d.Ratings) ? d.Ratings : []) {
    const v = String(r?.Value || "");
    if (r?.Source === "Rotten Tomatoes" && /^\d{1,3}%$/.test(v)) s.rt = parseInt(v, 10);
    if (r?.Source === "Metacritic" && /^\d{1,3}\/100$/.test(v)) s.mc = parseInt(v, 10);
  }
  if (s.mc === undefined) { const mc = num(d.Metascore); if (mc && mc <= 100) s.mc = Math.round(mc); }
  return Object.keys(s).length ? s : null;
}

async function limited(env: OmdbEnv): Promise<boolean> {
  if (Date.now() < blockedUntil) return true;
  const o = await env.FILES?.get(LIMIT_KEY).catch(() => null);
  const until = o ? Number(await o.text()) || 0 : 0;
  if (until > Date.now()) { blockedUntil = until; return true; }
  return false;
}

async function block(env: OmdbEnv) {
  blockedUntil = Date.now() + 3600_000;
  await env.FILES?.put(LIMIT_KEY, String(blockedUntil)).catch(() => {});
}

class Limit extends Error {}

async function ask(env: OmdbEnv, imdb: string): Promise<Scores | null> {
  const u = new URL(env.OMDB_BASE || API);
  u.searchParams.set("i", imdb);
  u.searchParams.set("apikey", String(env.OMDB_API_KEY).trim());
  const res = await fetch(u, { signal: AbortSignal.timeout(6000) });
  let d: any = null;
  try { d = await res.json(); } catch {}
  const err = String(d?.Error || "");
  // Hak dolunca ya da anahtar geçersizse bir süre hiç sorma.
  if (/limit/i.test(err) || /invalid api key|no api key/i.test(err) || res.status === 401) throw new Limit();
  // Yalnızca "böyle bir yapım yok" yanıtı puansız sayılır; geçici hata günlerce saklanmasın.
  if (d?.Response !== "True" && !/not found|incorrect imdb id/i.test(err)) throw new Error(`omdb ${res.status} ${err}`);
  return parseOmdb(d);
}

async function load(env: OmdbEnv, r: Ref): Promise<Saved | null> {
  const k = keyOf(r);
  const m = mem.get(k);
  if (m && Date.now() - m.t < ttl(r, m)) return m;
  const o = await env.FILES?.get(k).catch(() => null);
  if (!o) return null;
  try {
    const s = (await o.json()) as Saved;
    if (Date.now() - s.t >= ttl(r, s)) return null;
    mem.set(k, s);
    return s;
  } catch { return null; }
}

async function save(env: OmdbEnv, r: Ref, s: Saved) {
  const k = keyOf(r);
  mem.set(k, s);
  if (mem.size > 2000) mem.delete(mem.keys().next().value!);
  await env.FILES?.put(k, JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
}

// Birçok yapımın puanı. imdbOf: TMDB kimliğinden IMDb kimliğini bulur (yalnızca önbellekte yoksa çağrılır).
// Anahtar yoksa ya da hak dolmuşsa yalnızca önbellektekiler döner.
// b verilirse dış istekler listedeki sırayla o haktan düşülür (IMDb kimliği biliniyorsa 1,
// bilinmiyorsa 2), `keep` kadarına dokunulmaz; yetmeyenler sonraki isteğe kalır (b.short).
export async function scoresFor(
  env: OmdbEnv, refs: Ref[], imdbOf: (r: Ref) => Promise<string>, known: Map<string, string> = new Map(),
  b?: Budget, keep = 0,
): Promise<Map<string, Scores>> {
  const out = new Map<string, Scores>();
  if (!hasKey(env) || !refs.length) return out;
  const tag = (r: Ref) => r.type + ":" + r.id;
  const saved = await Promise.all(refs.map((r) => load(env, r)));
  const miss: Ref[] = [];
  let over = false;
  refs.forEach((r, i) => {
    const s = saved[i];
    if (s) { if (s.s) out.set(tag(r), s.s); } else if (miss.length < PER_CALL) miss.push(r); else over = true;
  });
  if (!miss.length || await limited(env)) return out;
  if (b && over) b.short = true;
  let stop = false;
  // Aynı anda en fazla 8 sorgu.
  const queue = [...miss];
  const worker = async () => {
    for (let r = queue.shift(); r && !stop; r = queue.shift()) {
      if (b && !b.take(known.get(tag(r)) ? 1 : 2, keep)) { stop = true; break; }
      try {
        const imdb = known.get(tag(r)) || await imdbOf(r);
        if (b && !imdb) b.left++;   // OMDb'ye sorulmadı
        const s = imdb ? await ask(env, imdb) : null;
        await save(env, r, { imdb, s, t: Date.now() });
        if (s) out.set(tag(r), s);
      } catch (e) {
        if (e instanceof Limit) { stop = true; await block(env); }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, miss.length) }, worker));
  return out;
}

// Tek yapım (film kartı).
export async function scoresOne(env: OmdbEnv, r: Ref, imdb: string): Promise<Scores | null> {
  if (!imdb) return null;
  const m = await scoresFor(env, [r], async () => imdb, new Map([[r.type + ":" + r.id, imdb]]));
  return m.get(r.type + ":" + r.id) || null;
}

// Öneri sırası için: IMDb puanı güvenilir mi (yeterince oy var mı)?
export const sureImdb = (s?: Scores): number | null => (s?.imdb && (s.votes || 0) >= 1000 ? s.imdb : null);
