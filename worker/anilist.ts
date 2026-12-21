// Anime bilgileri (AniList). Anahtar gerekmez.
// TMDB'de anime yapımları için puan, sezon, bölüm sayısı ve yeni bölümün ne zaman
// çıkacağı zayıftır; AniList bunları iyi bilir. Burada iki iş yapılır:
//  - TMDB'deki bir anime yapımını AniList'teki karşılığıyla eşleyip özetini vermek
//    (afiş köşesindeki AniList puanı, film kartındaki sezonlar ve yeni bölüm).
//  - Anime sekmesinin başındaki "Bu sezon yayında" sırası (AniList'in sezon listesi,
//    TMDB'deki karşılıklarıyla).
// Kurallar (docs.anilist.co): ticari olmayan kullanım serbest, dakikada 90 istek
// (zaman zaman 30'a iner), aşılınca 429 ve bir dakika bekleme. Toplu veri biriktirmek
// yasak; yalnızca kullanıcının baktığı yapımlar R2'de birkaç gün saklanır
// (anilist/<movie|tv>-<TMDB kimliği>.json). workers.dev'de Cache API çalışmaz.

export type AniEnv = { ANILIST_BASE?: string; FILES?: R2Bucket };
type TmType = "movie" | "tv";
// Afiş ve listeler için kısa özet.
//  s: ortalama puan (0-100), e: bölüm sayısı, st: yayın durumu,
//  n: sıradaki bölüm { ep, at (unix sn) }, u: AniList sayfası
export type AniBrief = { id: number; s?: number; e?: number; st?: string; n?: { ep: number; at: number }; u: string };
export type AniSeason = AniBrief & { label: string; when: string; format: string };
export type AniFull = AniBrief & { studio?: string; seasons: AniSeason[] };
export type AniRef = { type: TmType; id: number; year: number | null; orig: string; title: string };

const API = "https://graphql.anilist.co";
const DAY = 86400_000;
const BATCH = 10;       // bir GraphQL isteğinde en fazla bu kadar arama (takma adlarla)
const PER_CALL = 30;    // bir istekte en fazla bu kadar yeni yapım sorulur, gerisi sonra

let blockedUntil = 0;
const mem = new Map<string, { a: AniBrief | null; t: number }>();

class Limit extends Error {}

async function gql(env: AniEnv, query: string, variables: Record<string, unknown> = {}): Promise<any> {
  if (Date.now() < blockedUntil) throw new Limit();
  const res = await fetch(env.ANILIST_BASE || API, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 429) {
    const wait = Number(res.headers.get("retry-after")) || 60;
    blockedUntil = Date.now() + Math.min(Math.max(wait, 30), 300) * 1000;
    throw new Limit();
  }
  let d: any = null;
  try { d = await res.json(); } catch {}
  if (!d?.data) throw new Error("anilist " + res.status);
  return d.data;
}

const FIELDS = `id siteUrl format status episodes averageScore season seasonYear
  nextAiringEpisode { episode airingAt }`;

const num = (v: unknown, max: number): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= max ? Math.round(n) : undefined;
};

function brief(m: any): AniBrief | null {
  const id = num(m?.id, 1e9);
  if (!id) return null;
  const a: AniBrief = { id, u: `https://anilist.co/anime/${id}` };
  const s = num(m.averageScore, 100); if (s) a.s = s;
  const e = num(m.episodes, 5000); if (e) a.e = e;
  if (typeof m.status === "string" && /^[A-Z_]{3,20}$/.test(m.status)) a.st = m.status;
  const ep = num(m.nextAiringEpisode?.episode, 5000), at = num(m.nextAiringEpisode?.airingAt, 4e9);
  if (ep && at) a.n = { ep, at };
  return a;
}

const SEASON_TR: Record<string, string> = { WINTER: "Kış", SPRING: "İlkbahar", SUMMER: "Yaz", FALL: "Sonbahar" };

// ---------- TMDB yapımı -> AniList ----------
const cacheKey = (r: { type: TmType; id: number }) => `anilist/${r.type}-${r.id}.json`;
function ttl(a: AniBrief | null): number {
  if (!a) return 7 * DAY;
  if (a.st === "RELEASING" || a.st === "NOT_YET_RELEASED") return DAY / 2; // puan ve sıradaki bölüm değişir
  return 14 * DAY;
}
async function load(env: AniEnv, r: AniRef) {
  const k = cacheKey(r);
  const m = mem.get(k);
  if (m && Date.now() - m.t < ttl(m.a)) return m;
  const o = await env.FILES?.get(k).catch(() => null);
  if (!o) return null;
  try {
    const s = (await o.json()) as { a: AniBrief | null; t: number };
    if (Date.now() - s.t >= ttl(s.a)) return null;
    mem.set(k, s);
    return s;
  } catch { return null; }
}
async function save(env: AniEnv, r: { type: TmType; id: number }, a: AniBrief | null) {
  const k = cacheKey(r);
  const s = { a, t: Date.now() };
  mem.set(k, s);
  if (mem.size > 3000) mem.delete(mem.keys().next().value!);
  await env.FILES?.put(k, JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
}

// AniList araması orijinal (Japonca), romaji ve İngilizce adları tanır. Dizide
// TMDB'nin ilk yayın yılı ilk sezonu bulur; filmde yıl bir oynayabilir.
function searchArgs(r: AniRef, i: number) {
  const fmt = r.type === "movie" ? "[MOVIE]" : "[TV, TV_SHORT, ONA]";
  const y = r.year || 0;
  const date = y ? `, startDate_greater: ${(y - 1) * 10000 + 1231}, startDate_lesser: ${(y + 1) * 10000 + 101}` : "";
  return `a${i}: Page(perPage: 2) { media(search: $q${i}, type: ANIME, isAdult: false, format_in: ${fmt}${date}) { ${FIELDS} startDate { year } } }`;
}
function pick(r: AniRef, list: any[]): AniBrief | null {
  for (const m of Array.isArray(list) ? list : []) {
    const y = Number(m?.startDate?.year) || 0;
    if (r.year && y && Math.abs(y - r.year) > 1) continue;
    const a = brief(m);
    if (a) return a;
  }
  return null;
}
// null: AniList'te yok; undefined: şu an sorulamadı (saklanmaz, sonra yeniden sorulur).
async function lookup(env: AniEnv, refs: AniRef[]): Promise<(AniBrief | null | undefined)[]> {
  const vars: Record<string, string> = {};
  const parts: string[] = [];
  refs.forEach((r, i) => { vars["q" + i] = (r.orig || r.title).slice(0, 120); parts.push(searchArgs(r, i)); });
  const q = `query(${refs.map((_, i) => `$q${i}: String`).join(", ")}) { ${parts.join("\n")} }`;
  let d = await gql(env, q, vars);
  // Orijinal adla bulunamayanlar bir kez de TMDB'deki adıyla aranır.
  const again = refs.map((r, i) => (!pick(r, d?.["a" + i]?.media) && r.orig && r.title && r.title !== r.orig ? i : -1)).filter((i) => i >= 0);
  const read = (r: AniRef, i: number) => (d?.["a" + i] ? pick(r, d["a" + i].media) : undefined);
  const out = refs.map(read);
  if (again.length) {
    const v2: Record<string, string> = {};
    const p2: string[] = [];
    for (const i of again) { v2["q" + i] = refs[i].title.slice(0, 120); p2.push(searchArgs(refs[i], i)); }
    d = await gql(env, `query(${again.map((i) => `$q${i}: String`).join(", ")}) { ${p2.join("\n")} }`, v2).catch(() => null);
    for (const i of again) out[i] = read(refs[i], i);
  }
  return out;
}

// Birçok yapımın AniList özeti (önbellekte olmayanlardan en fazla PER_CALL tanesi sorulur).
export async function aniFor(env: AniEnv, refs: AniRef[]): Promise<Map<string, AniBrief>> {
  const out = new Map<string, AniBrief>();
  const tag = (r: { type: string; id: number }) => r.type + ":" + r.id;
  const saved = await Promise.all(refs.map((r) => load(env, r)));
  const miss: AniRef[] = [];
  const seen = new Set<string>();
  refs.forEach((r, i) => {
    const s = saved[i];
    if (s) { if (s.a) out.set(tag(r), s.a); }
    else if (miss.length < PER_CALL && !seen.has(tag(r))) { seen.add(tag(r)); miss.push(r); }
  });
  if (!miss.length || Date.now() < blockedUntil) return out;
  const groups: AniRef[][] = [];
  for (let i = 0; i < miss.length; i += BATCH) groups.push(miss.slice(i, i + BATCH));
  await Promise.all(groups.map(async (g) => {
    try {
      const found = await lookup(env, g);
      await Promise.all(g.map((r, i) => { if (found[i]) out.set(tag(r), found[i]!); return found[i] === undefined ? undefined : save(env, r, found[i]!); }));
    } catch {} // hak doldu ya da AniList'e ulaşılamadı: bu sefer puansız
  }));
  return out;
}

// ---------- Film kartı: sezonlar ----------
// AniList'te her sezon ayrı kayıttır; ilk sezondan SEQUEL bağlarıyla ilerlenir.
const FULL = `${FIELDS} startDate { year } studios(isMain: true) { nodes { name } }
  relations { edges { relationType node { ${FIELDS} type } } }`;
const MAX_SEASONS = 12;
const fullMem = new Map<string, { f: AniFull | null; t: number }>();

function seasonOf(m: any, n: number): AniSeason | null {
  const a = brief(m);
  if (!a) return null;
  const when = SEASON_TR[m.season] && m.seasonYear ? `${SEASON_TR[m.season]} ${m.seasonYear}` : m.seasonYear ? String(m.seasonYear) : "";
  const format = String(m.format || "");
  return { ...a, label: format === "MOVIE" ? "Film" : `${n}. sezon`, when, format };
}

export async function aniFull(env: AniEnv, r: AniRef): Promise<AniFull | null> {
  const key = `anilist/full-${r.type}-${r.id}.json`;
  const m = fullMem.get(key);
  if (m && Date.now() - m.t < ttl(m.f)) return m.f;
  const o = await env.FILES?.get(key).catch(() => null);
  if (o) {
    try {
      const s = (await o.json()) as { f: AniFull | null; t: number };
      if (Date.now() - s.t < ttl(s.f)) { fullMem.set(key, s); return s.f; }
    } catch {}
  }
  const root = (await aniFor(env, [r])).get(r.type + ":" + r.id);
  if (!root) {
    // Eşleşme yoksa (ya da AniList şu an cevap vermiyorsa) kart AniList'siz açılır.
    return null;
  }
  const q = `query($id: Int) { Media(id: $id, type: ANIME) { ${FULL} } }`;
  let cur = (await gql(env, q, { id: root.id }).catch(() => null))?.Media;
  if (!cur) return null;
  const first = brief(cur)!;
  const studio = String(cur.studios?.nodes?.[0]?.name || "").slice(0, 60);
  const full: AniFull = { ...first, seasons: [], ...(studio ? { studio } : {}) };
  if (r.type === "tv") {
    const seen = new Set<number>();
    let n = 1;
    let cut = false;
    while (cur && full.seasons.length < MAX_SEASONS && !seen.has(cur.id)) {
      seen.add(cur.id);
      const s = seasonOf(cur, n);
      if (s) { full.seasons.push(s); n++; }
      // Sıradaki TV sezonu (film ve özel bölümler atlanır).
      const next = (cur.relations?.edges || []).find((e: any) =>
        e?.relationType === "SEQUEL" && e.node?.type === "ANIME" && ["TV", "TV_SHORT", "ONA"].includes(e.node?.format));
      if (!next) break;
      cur = (await gql(env, q, { id: next.node.id }).catch(() => { cut = true; return null; }))?.Media;
    }
    // Yayında olan sezonun sıradaki bölümü kartın başında gösterilir.
    const live = full.seasons.find((s) => s.n);
    if (live) full.n = live.n;
    const last = full.seasons[full.seasons.length - 1];
    if (last?.st) full.st = last.st;
    if (cut) return full; // zincir yarıda kaldı: eksik sezon listesi saklanmasın
  }
  const s = { f: full, t: Date.now() };
  fullMem.set(key, s);
  if (fullMem.size > 500) fullMem.delete(fullMem.keys().next().value!);
  await env.FILES?.put(key, JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
  return full;
}

// ---------- "Bu sezon yayında" ----------
export type SeasonPick = { title: string; romaji: string; english: string; year: number | null; a: AniBrief };
export function currentSeason(now = new Date()): { season: string; year: number } {
  const m = now.getUTCMonth(); // 0-11
  const season = m < 3 ? "WINTER" : m < 6 ? "SPRING" : m < 9 ? "SUMMER" : "FALL";
  return { season, year: now.getUTCFullYear() };
}
export async function seasonList(env: AniEnv): Promise<SeasonPick[]> {
  const { season, year } = currentSeason();
  const q = `query($season: MediaSeason, $year: Int) { Page(perPage: 30) {
    media(season: $season, seasonYear: $year, type: ANIME, isAdult: false, format_in: [TV, ONA], sort: POPULARITY_DESC) {
      ${FIELDS} title { romaji english native } startDate { year } } } }`;
  const d = await gql(env, q, { season, year });
  const out: SeasonPick[] = [];
  for (const m of d?.Page?.media || []) {
    const a = brief(m);
    if (!a) continue;
    const t = m.title || {};
    out.push({
      title: String(t.native || "").slice(0, 120), romaji: String(t.romaji || "").slice(0, 120),
      english: String(t.english || "").slice(0, 120), year: Number(m.startDate?.year) || null, a,
    });
  }
  return out;
}
// TMDB'de ikinci, üçüncü sezonlar ayrı yapım değildir: "2nd Season", "Part 2" gibi ekler atılır.
export function baseTitle(s: string): string {
  return s
    .replace(/\s*[:\-–]?\s*(season|part|cour)\s*\d+.*$/i, "")
    .replace(/\s*\d+(st|nd|rd|th)\s+season.*$/i, "")
    .replace(/\s+(ii|iii|iv)$/i, "")
    .replace(/\s*第\S+期.*$/, "")
    .trim();
}
export const seasonKey = () => { const c = currentSeason(); return `anilist/_season-${c.year}-${c.season}.json`; };
export { SEASON_TR, Limit as AniLimit };
