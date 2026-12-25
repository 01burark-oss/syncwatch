// Film ve dizi kataloğu (TMDB) ile kişisel profil listeleri.
//  /api/tmdb/search?q=<ad>            -> film/dizi araması
//  /api/tmdb/info?type=movie|tv&id=   -> ayrıntı + Türkiye'de hangi platformlarda izlenir
//  /api/tmdb/match?name=<dosya adı>   -> dosya adından filmi bul
//  /api/tmdb/art?type=movie|tv&id=    -> açılış ekranı için arka plan ve başlık logosu (önce fanart.tv)
//  /api/tmdb/home[?type=movie|tv|doc|anim|anime] -> ana sayfa sıraları
//  /api/tmdb/genres                  -> film ve dizi kategorileri (sabit liste)
//  /api/tmdb/hero[?type=...]         -> ana sayfanın üstündeki büyük tanıtım alanı
//  /api/tmdb/discover?type=&genre=&sort=pop|top|new&page=[&lang=ja] -> bir kategorideki yapımlar
//  /api/tmdb/recs[?with=ad1,ad2]      -> beğenilenlere göre öneriler (odadakilerle ortak);
//                                        TRAKT_CLIENT_ID varsa Trakt'ın "bunu sevenler" listeleri de katılır
//  /api/tmdb/torrents?type=&id=[&s=&e=] -> Torrentio'dan torrent seçenekleri
//  /api/tmdb/season?id=&s=              -> dizinin bir sezonundaki bölümler
//  /api/profile[?user=<arkadaş>]      -> beğendiklerim / izlediklerim
//  POST /api/profile                  -> { item, liked?, seen? } ekle, güncelle, çıkar
//  /api/continue                      -> yarım kalanlar ("İzlemeye devam et")
//  POST /api/continue                 -> { item, season?, episode?, pos, dur } kaldığın yeri yaz;
//                                        { ..., done: true } bitti (dizide sıradaki bölüme geçer);
//                                        { item, remove: true } listeden çıkar
// Anahtar Cloudflare panelinde TMDB_API_KEY adıyla gizli değişken olarak durur
// (v3 "API Key" ya da v4 "Read Access Token", ikisi de olur).
// Katalog bilgi gösterir; torrent seçenekleri yalnızca film kartında istenince
// Torrentio'dan getirilir (bkz. torrentOptions).
import { guessFromName } from "./subfind";
import { Budget, RECS_BUDGET } from "./budget";
import { scoresFor, scoresOne, sureImdb, type OmdbEnv, type Scores } from "./omdb";
import { aniFor, aniFull, baseTitle, seasonKey, seasonList, type AniBrief, type AniEnv, type AniRef } from "./anilist";
import { fanartArt, FANART_LOGO_RATIO, type FanartEnv } from "./fanart";
import { related as traktRelated, trending as traktTrending, traktOn, type TraktEnv, type TraktRef } from "./trakt";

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
// Yarım kalan film ya da dizi. Dizide yapım başına tek kayıt tutulur: en son izlenen bölüm.
// up: bölüm bitti, sıradaki bölüm henüz başlamadı (pos 0).
// src: en son hangi kaynaktan izlendiği ("Devam et" düğmesi aynı kaynağı açar).
export type ContSrc = { k: "torrent"; url: string; file?: string } | { k: "link"; url: string } | { k: "file"; name: string; size: number };
// air: sıradaki bölüm henüz yayınlanmadı, yayın günü (YYYY-AA-GG, TMDB).
export type ContItem = TmRef & { title: string; season?: number; episode?: number; epName?: string; pos: number; dur: number; up?: boolean; air?: string; src?: ContSrc; t: number };
// Takip edilen dizi. off: kullanıcı takibi bıraktı (bölüm izleyince yeniden eklenmesin).
export type FolItem = { id: number; title: string; poster: string; off?: boolean; t: number };
const MAX_FOL = 100;

function cleanSrc(v: any): ContSrc | undefined {
  const str = (x: unknown, max: number) => (typeof x === "string" && x.trim() && x.length <= max ? x.trim() : "");
  if (v?.k === "torrent") {
    const url = str(v.url, 4096); // odadaki torrent linki sınırıyla aynı
    if (!/^magnet:\?/i.test(url) && !/^https?:\/\/\S+\.torrent(\?\S*)?$/i.test(url)) return undefined;
    const file = str(v.file, 300);
    return file ? { k: "torrent", url, file } : { k: "torrent", url };
  }
  if (v?.k === "link") {
    const url = str(v.url, 2000);
    return /^https?:\/\/\S+$/i.test(url) ? { k: "link", url } : undefined;
  }
  if (v?.k === "file") {
    const name = str(v.name, 300), size = Number(v.size);
    return name && Number.isSafeInteger(size) && size > 0 ? { k: "file", name, size } : undefined;
  }
  return undefined;
}
const MAX_CONT = 30;

export type TmEnv = { TMDB_API_KEY?: string; TMDB_BASE?: string; TORRENTIO_BASE?: string } & OmdbEnv & FanartEnv & AniEnv & TraktEnv;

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
  // Takılan bir TMDB yanıtı bütün sayfayı bekletmesin.
  const res = await fetch(u, { headers, signal: AbortSignal.timeout(10000), cf: { cacheTtl: ttl, cacheEverything: true } } as RequestInit);
  if (res.status === 401) throw new NoKey();
  if (!res.ok) throw new Error(`tmdb ${res.status} ${path}`);
  return res.json();
}

const posterOk = (p: unknown): string => (typeof p === "string" && /^\/[\w.-]{4,80}\.(jpg|png|svg)$/.test(p) ? p : "");
const cleanImdb = (v: unknown): string => (typeof v === "string" && /^tt\d{5,10}$/.test(v) ? v : "");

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

  // ---------- Yarım kalanlar ("cont:<kimlik>") ----------
  async contGet(id: string): Promise<ContItem[]> {
    return (await this.st.get<ContItem[]>("cont:" + id)) ?? [];
  }

  // entry null ise kayıt silinir. En son dokunulan başa gelir.
  async contPut(id: string, raw: any, entry: Omit<ContItem, keyof TmRef | "title" | "t"> | null): Promise<ContItem[] | null> {
    const ref = cleanTm(raw);
    const title = typeof raw?.title === "string" ? raw.title.trim().slice(0, 120) : "";
    if (!ref || (!title && entry)) return null;
    const all = await this.contGet(id);
    const old = all.find((x) => keyOf(x) === keyOf(ref));
    let items = all.filter((x) => keyOf(x) !== keyOf(ref));
    // Kaynağı bilinmeyen bir kayıt, aynı film/bölümün bilinen son kaynağını silmesin.
    if (entry && !entry.src && old?.src && !entry.up && old.season === entry.season && old.episode === entry.episode) entry = { ...entry, src: old.src };
    if (entry) items.unshift({ ...ref, title, ...entry, t: Date.now() });
    items = items.slice(0, MAX_CONT);
    await this.st.put("cont:" + id, items);
    // Bölümü izlenen dizi kendiliğinden takibe girer (yeni bölüm bildirimi için).
    if (entry && ref.type === "tv" && !entry.up) await this.folAuto(id, ref, title);
    return items;
  }

  // ---------- Takip edilen diziler ("fol:<kimlik>") ----------
  async folGet(id: string): Promise<FolItem[]> {
    return (await this.st.get<FolItem[]>("fol:" + id)) ?? [];
  }
  private async folAuto(id: string, ref: TmRef, title: string) {
    const items = await this.folGet(id);
    if (items.some((x) => x.id === ref.id)) return;
    items.unshift({ id: ref.id, title, poster: ref.poster, t: Date.now() });
    await this.st.put("fol:" + id, items.slice(0, MAX_FOL));
  }
  async folSet(id: string, raw: any, on: boolean): Promise<FolItem[] | null> {
    const ref = cleanTm(raw);
    const title = typeof raw?.title === "string" ? raw.title.trim().slice(0, 120) : "";
    if (!ref || ref.type !== "tv" || !title) return null;
    let items = (await this.folGet(id)).filter((x) => x.id !== ref.id);
    const it: FolItem = { id: ref.id, title, poster: ref.poster, t: Date.now() };
    if (!on) it.off = true;
    items.unshift(it);
    items = items.slice(0, MAX_FOL);
    await this.st.put("fol:" + id, items);
    return items;
  }
  // Saatlik görev için: takip edilen her dizi, takip edenler ve en son bildirilen bölüm.
  async followShows() {
    const shows = new Map<number, { id: number; title: string; poster: string; users: string[]; note: string; checked: number }>();
    const all = await this.st.list<FolItem[]>({ prefix: "fol:" });
    for (const [k, items] of all) {
      const user = k.slice(4);
      for (const x of items || []) {
        if (x.off) continue;
        let s = shows.get(x.id);
        if (!s) { s = { id: x.id, title: x.title, poster: x.poster, users: [], note: "", checked: 0 }; shows.set(x.id, s); }
        s.users.push(user);
      }
    }
    for (const s of shows.values()) {
      const a = await this.st.get<{ note?: string; checked?: number }>("airn:" + s.id);
      s.note = a?.note || "";
      s.checked = a?.checked || 0;
    }
    return [...shows.values()];
  }
  async airMark(show: number, note?: string) {
    const a = (await this.st.get<{ note?: string; checked?: number }>("airn:" + show)) ?? {};
    a.checked = Date.now();
    if (note) a.note = note;
    await this.st.put("airn:" + show, a);
  }
  // Yeni bölüm çıktı: "İzlemeye devam et"te bekleyen kayıt yoksa o bölüm eklenir,
  // aynı bölümü bekleyen kayıt varsa yayın günü kalkar.
  // false: bu bölümü zaten izliyor (ya da geçmiş), bildirim gereksiz.
  async contAired(id: string, show: { id: number; title: string; poster: string }, s: number, e: number, name: string): Promise<boolean> {
    const all = await this.contGet(id);
    const old = all.find((x) => x.type === "tv" && x.id === show.id);
    if (old) {
      if (old.season === s && (old.episode! > e || (old.episode === e && !old.up))) return false;
      if (!old.up) return true; // yarım bir bölüm var, ona dokunma
      if (old.air && old.season === s && old.episode === e) { delete old.air; await this.st.put("cont:" + id, all); }
      return true;
    }
    const ref = { id: show.id, type: "tv", year: null, poster: show.poster, rating: 0, title: show.title };
    await this.contPut(id, ref, { season: s, episode: e, epName: name, pos: 0, dur: 0, up: true });
    return true;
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
  contGet(id: string): Promise<ContItem[]>;
  contPut(id: string, item: unknown, entry: Omit<ContItem, keyof TmRef | "title" | "t"> | null): Promise<ContItem[] | null>;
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
  const d = await tm(env, `/${type}/${id}`, { language: LANG, append_to_response: "watch/providers,credits,external_ids" }, 6 * 3600);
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
  const imdb = cleanImdb(d?.external_ids?.imdb_id || d?.imdb_id);
  const original = String((type === "movie" ? d.original_title : d.original_name) || "");
  const [scores, anime] = await Promise.all([
    scoresOne(env, { type, id, year: item.year }, imdb).catch(() => null),
    isAnime(d) ? aniFull(env, { type, id, year: item.year, orig: original, title: item.title }).catch(() => null) : null,
  ]);
  return {
    ...item,
    ...(scores ? { scores } : {}),
    ...(anime ? { anime } : {}),
    original,
    tagline: String(d.tagline || ""),
    genres: (d.genres || []).map((g: any) => String(g?.name || "")).filter(Boolean).slice(0, 4),
    runtime: Number(type === "movie" ? d.runtime : d.episode_run_time?.[0]) || 0,
    seasons: type === "tv" ? Number(d.number_of_seasons) || 0 : 0,
    imdb,
    by: by.filter(Boolean).slice(0, 2),
    cast: (d?.credits?.cast || []).map((c: any) => String(c?.name || "")).filter(Boolean).slice(0, 5),
    providers: pr ? {
      link: typeof pr.link === "string" && pr.link.startsWith("https://www.themoviedb.org/") ? pr.link : "",
      stream: provList(pr.flatrate), free, rent: provList(pr.rent), buy: provList(pr.buy),
    } : null,
  };
}

// ---------- Torrent seçenekleri ----------
// Film kartındaki "Torrent seçenekleri": TMDB'deki IMDb kimliğiyle Torrentio
// (Stremio eklentisi) sorgulanır; dönen torrentler uygulamadaki mevcut torrent
// kaynağı akışına uygun magnet linklerine çevrilir. İndirmeyi yine her cihaz
// kendi tarafında yapar; sunucu yalnızca seçenekleri listeler.
const TORRENTIO = "https://torrentio.strem.fun";
const TORRENTIO_TIMEOUT = 12_000;
const TORRENT_PER_RES = 12;
const TORRENT_MAX = 40;
const TORRENT_RES: [RegExp, string][] = [
  [/2160p|\b4k\b|\buhd\b/i, "2160p"],
  [/1080p/i, "1080p"],
  [/720p/i, "720p"],
  [/480p|576p/i, "480p"],
];
const TORRENT_SIZE_UNIT: Record<string, number> = { KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
const PUBLIC_TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
  "udp://explodie.org:6969/announce",
];

type TorrentOption = {
  name: string; file: string; quality: string; res: string;
  size: number; seeds: number; source: string; magnet: string; match: number;
};

function torrentNum(raw: string): number {
  const m = String(raw || "").trim().replace(",", ".").match(/^([\d.]+)\s*([km])?$/i);
  if (!m) return 0;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return 0;
  if (m[2]) n *= m[2].toLowerCase() === "k" ? 1e3 : 1e6;
  return Math.round(n);
}

function torrentRes(quality: string, title: string): string {
  // Önce Torrentio'nun kalite etiketi (ör. "4k DV | HDR"), sonra sürüm adı.
  for (const src of [quality, title]) {
    for (const [re, res] of TORRENT_RES) if (re.test(src)) return res;
  }
  return "";
}

function torrentMagnet(hash: string, dn: string, sources: unknown): string {
  let out = "magnet:?xt=urn:btih:" + hash;
  const name = String(dn || "").replace(/\s+/g, " ").trim().slice(0, 90);
  if (name) out += "&dn=" + encodeURIComponent(name);
  const trackers: string[] = [];
  if (Array.isArray(sources)) {
    for (const raw of sources) {
      if (trackers.length >= 6) break;
      if (typeof raw !== "string" || !raw.startsWith("tracker:")) continue;
      const tr = raw.slice(8).trim();
      if (!/^(udp|https?|wss?):\/\/[^\s]{1,280}$/i.test(tr) || trackers.includes(tr)) continue;
      trackers.push(tr);
    }
  }
  for (const tr of PUBLIC_TRACKERS) {
    if (trackers.length >= 8) break;
    if (!trackers.includes(tr)) trackers.push(tr);
  }
  for (const tr of trackers) out += "&tr=" + encodeURIComponent(tr);
  return out;
}

type TorrentCandidate = {
  hash: string; opt: TorrentOption; score: number;
  level: number; titleOk: boolean; yearHit: boolean;
};

// S01E01, 1x01, "1. sezon 2. bölüm", "01.sez.01.ser", "Season 1 Episode 1",
// "EZEL 01 (1 season)" gibi yaygın bölüm etiketlerini çıkarır.
function torrentEpisodeFlags(text: string): { pairs: { season: number; episodes: number[] }[]; episodes: number[] } {
  const t = String(text || "");
  const pairs: { season: number; episodes: number[] }[] = [];
  let m: RegExpExecArray | null;
  const reSE = /\bS(\d{1,2})[\s._-]*E(?:P(?:ISODE)?)?[\s._-]*(\d{1,4})\b/gi;
  while ((m = reSE.exec(t))) {
    const season = Number(m[1]);
    const ep = Number(m[2]);
    const eps = new Set<number>([ep]);
    const cont = t.slice(reSE.lastIndex).match(/^\s*(?:[-–]\s*(?:E|EP)?|[\s._-]*E)\s*(\d{1,4})\b/i);
    if (cont) {
      const e2 = Number(cont[1]);
      if (e2 > ep && e2 - ep <= 10) for (let k = ep; k <= e2; k++) eps.add(k);
    }
    pairs.push({ season, episodes: [...eps] });
  }
  const reX = /(?<![a-z0-9])(\d{1,2})\s*[x×]\s*(\d{1,4})(?![a-z0-9])/gi;
  while ((m = reX.exec(t))) pairs.push({ season: Number(m[1]), episodes: [Number(m[2])] });
  const reTR = /(?:\b(\d{1,2})\s*[.)]?\s*sezon\b[^\d]{0,12}?(\d{1,4})\s*[.)]?\s*b[oö]l[uü]m\b)|(?:\bsezon\b[^\d]{0,6}?(\d{1,2})[^\d]{0,12}?\bb[oö]l[uü]m\b[^\d]{0,6}?(\d{1,4}))/gi;
  while ((m = reTR.exec(t))) {
    const season = Number.isFinite(Number(m[1])) ? Number(m[1]) : Number(m[3]);
    const ep = Number.isFinite(Number(m[2])) ? Number(m[2]) : Number(m[4]);
    pairs.push({ season, episodes: [ep] });
  }
  const reRU = /(?:\b(\d{1,2})\s*[._-]?\s*sez(?:on)?\b[^\d]{0,6}?(\d{1,4})\s*[._-]?\s*ser(?:i(?:ya)?)?\b)|(?:\bsez(?:on)?\b[^\d]{0,6}?(\d{1,2})[^\d]{0,10}?\bser(?:i(?:ya)?)?\b[^\d]{0,6}?(\d{1,4}))/gi;
  while ((m = reRU.exec(t))) {
    const season = Number.isFinite(Number(m[1])) ? Number(m[1]) : Number(m[3]);
    const ep = Number.isFinite(Number(m[2])) ? Number(m[2]) : Number(m[4]);
    pairs.push({ season, episodes: [ep] });
  }
  // "01.ser.01.sez" (bölüm önce, sezon sonra)
  const reRU2 = /\b0*(\d{1,4})\s*[._-]?\s*ser(?:i(?:ya)?)?\b[^\d]{0,6}?0*(\d{1,2})\s*[._-]?\s*sez(?:on)?\b/gi;
  while ((m = reRU2.exec(t))) pairs.push({ season: Number(m[2]), episodes: [Number(m[1])] });
  // "EZEL 01 (1 season)" — bölüm önce, sezon parantez içinde
  const reEpSeason = /\b0*(\d{1,4})\s*\(?\s*0*(\d{1,2})\s*(?:season|sezon)\b/gi;
  while ((m = reEpSeason.exec(t))) pairs.push({ season: Number(m[2]), episodes: [Number(m[1])] });
  const reEng = /\bseason[\s._-]*(\d{1,2})\b[^\n]{0,30}?\b(?:episode|ep)[\s._-]*(\d{1,4})\b/gi;
  while ((m = reEng.exec(t))) pairs.push({ season: Number(m[1]), episodes: [Number(m[2])] });
  const reEng2 = /\b(?:episode|ep)[\s._-]*(\d{1,4})\b[^\n]{0,20}?\bseason[\s._-]*(\d{1,2})\b/gi;
  while ((m = reEng2.exec(t))) pairs.push({ season: Number(m[2]), episodes: [Number(m[1])] });
  const lead = t.match(/^\s*(?:\[[^\]]*\]\s*)?0*(\d{1,2})[\s._-]+0*(\d{1,4})(?=[\s._-]|$)/);
  if (lead && Number(lead[1]) > 0) pairs.push({ season: Number(lead[1]), episodes: [Number(lead[2])] });
  if (pairs.length) return { pairs, episodes: [] };

  const eps: number[] = [];
  const reEpTr = /\b(?:b[oö]l[uü]m|bolum|b[oö]l|episode|ep)[\s.:_-]*0*(\d{1,4})\b/gi;
  while ((m = reEpTr.exec(t))) eps.push(Number(m[1]));
  const reEpTr2 = /\b0*(\d{1,4})[\s.)_-]*(?:b[oö]l[uü]m|bolum|episode)\b/gi;
  while ((m = reEpTr2.exec(t))) eps.push(Number(m[1]));
  const reEpRu = /\b0*(\d{1,4})[\s._-]*ser(?:i(?:ya)?)?\b/gi;
  while ((m = reEpRu.exec(t))) eps.push(Number(m[1]));
  const leadEp = t.match(/^\s*(?:\[[^\]]*\]\s*)?0*(\d{1,4})[\s._-]+(?=[^\d\s])/);
  if (leadEp) eps.push(Number(leadEp[1]));
  const reTrail = /[\s._-]+[-–]\s*0*(\d{1,4})(?:v\d+)?(?=$|[\s._-])/gi;
  while ((m = reTrail.exec(t))) eps.push(Number(m[1]));
  const reE = /(?<![a-z0-9])E0*(\d{1,4})(?![a-z0-9])/gi;
  while ((m = reE.exec(t))) eps.push(Number(m[1]));
  return { pairs: [], episodes: [...new Set(eps.filter((n) => n > 0))] };
}

// 2: sezon+bölüm açıkça eşleşiyor, 1: yalnızca bölüm numarası eşleşiyor,
// 0: etiket yok, -1: etiket var ama seçilen bölüm değil.
function torrentEpisodeLevel(text: string, season: number, episode: number): number {
  const f = torrentEpisodeFlags(text);
  if (f.pairs.length) return f.pairs.some((p) => p.season === season && p.episodes.includes(episode)) ? 2 : -1;
  if (f.episodes.length) return f.episodes.includes(episode) ? 1 : -1;
  return 0;
}

function torrentFromStream(raw: any, title: string, year: number, season = 0, episode = 0, aliases: string[] = []): TorrentCandidate | null {
  if (!raw || typeof raw !== "object") return null;
  const hash = String(raw.infoHash || "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hash)) return null;
  const text = String(raw.title || "").replace(/\r/g, "").trim();
  if (!text) return null;
  const lines = text.split("\n").map((x: string) => x.trim()).filter(Boolean);
  const stats = lines.find((x: string) => x.includes("👤") || x.includes("💾")) || "";
  const seedM = stats.match(/👤\s*([\d.,]+[km]?)/i);
  const sizeM = stats.match(/💾\s*([\d.,]+)\s*(TB|GB|MB|KB)\b/i);
  const srcM = stats.match(/⚙️\s*([^\n]+)/);
  let size = 0;
  if (sizeM) {
    const n = Number(sizeM[1].replace(",", "."));
    const unit = TORRENT_SIZE_UNIT[sizeM[2].toUpperCase()] || 0;
    if (Number.isFinite(n) && unit) size = Math.round(n * unit);
  }
  const quality = String(raw.name || "").replace(/^Torrentio\s*/i, "").split("\n")[0].trim().slice(0, 24);
  const file = String(raw.behaviorHints?.filename || (lines.length > 1 && lines[1] !== stats ? lines[1] : "")).trim().slice(0, 200);
  const res = torrentRes(quality, lines[0]);
  const magnet = torrentMagnet(hash, file || lines[0], raw.sources);
  if (magnet.length > 4000) return null;
  const opt: TorrentOption = {
    name: lines[0].slice(0, 180),
    file: file.slice(0, 180),
    quality,
    res,
    size,
    seeds: seedM ? torrentNum(seedM[1]) : 0,
    source: srcM ? srcM[1].trim().slice(0, 24) : "",
    magnet,
    match: 0,
  };
  if (season > 0) {
    // Dizi: seçilen sezon/bölümle açıkça çelişen sonuçları at. Aynı torrentin
    // sezon paketi içindeki birden çok dosyadan doğru bölümü seç.
    const titleText = lines.filter((x) => x !== stats).join(" ");
    let level = file ? torrentEpisodeLevel(file, season, episode) : 0;
    if (level === 0) level = torrentEpisodeLevel(titleText, season, episode);
    if (level < 0) return null;
    const hay = fold(`${file} ${titleText} ${quality}`);
    const yearHit = !!year && hay.includes(String(year));
    // Başlık eşleşmesi dosya adının / başlık satırındaki ad parçalarının başında
    // aranır: "Persona (2018)..." tutar, "Crimen en primera persona" tutmaz.
    // Adın hemen ardından yıl, kalite, bölüm ya da "US" gibi bir ek gelmeli;
    // aynı ön eki paylaşan başka yapım ("Muhteşem Yüzyıl: Kösem") elenir.
    const titleNext = /^(?:(?:19|20)\d{2}|2160p|1080p|720p|480p|576p|4k|uhd|hdr\d*|sdr|bluray|blu ray|bdrip|brrip|bdremux|remux|web|webrip|web dl|webdl|hdtv|dvdrip|hdrip|x264|x265|h 264|h 265|hevc|avc|av1|10bit|8bit|aac|ac3|dts|ddp|atmos|complete|season|sezon|series?|s\d{1,2}e\d{1,4}|s\d{1,2}|e\d{1,4}|episode|ep|b[oö]l[uü]m|bolum|turkish|t[uü]rk[cç]e|dublaj|dubbed|dual|multi|film|movie|mkv|mp4|avi|mov|webm|m4v|hd|full|unrated|extended|proper|repack|cam|turkseed|us|uk|au|ca|tr|\d{1,4})(?:\s|$)/;
    const heads = [file, ...titleText.split(/[\/|·•]/)].map((x) => fold(x)).filter(Boolean);
    const aliasHit = aliases.length === 0 || aliases.some((a) => heads.some((h) => {
      const s = h.replace(/^[^a-z0-9]+/, "").replace(/^(?:\d{1,4}[\s._-]+)+/, "");
      if (!s.startsWith(a)) return false;
      const rest = s.slice(a.length).trim();
      return !rest || titleNext.test(rest);
    }));
    // Yıl tek başına yetmez: aynı yıl çıkmış başka bir yapımın dosyası da
    // yılı içerebilir. Gerçek ad eşleşmesi aranır; yıl yalnızca sıralamada öne alır.
    const titleOk = aliasHit;
    opt.match = level;
    return { hash, opt, score: level * 4 + (titleOk ? 2 : 0) + (yearHit ? 1 : 0), level, titleOk, yearHit };
  }
  // Aynı torrentin (çok filmli paketlerde) filmimize ait dosyasını öne çıkar.
  const hay = fold(`${file} ${lines[0]} ${quality}`);
  let score = 0;
  if (year && hay.includes(String(year))) score += 2;
  const wanted = fold(title);
  if (wanted.length >= 3 && hay.includes(wanted)) score += 1;
  return { hash, opt, score, level: 0, titleOk: true, yearHit: false };
}

function parseTorrentStreams(streams: unknown, title: string, year: number, season = 0, episode = 0, aliases: string[] = []): TorrentOption[] {
  const cands: TorrentCandidate[] = [];
  for (const raw of Array.isArray(streams) ? streams : []) {
    const cur = torrentFromStream(raw, title, year, season, episode, aliases);
    if (cur) cands.push(cur);
  }
  // Dizide sırasıyla: bölümü kesin eşleşen + başlığı tutan, bölümü eşleşen,
  // başlığı tutan, en son çare olarak işaretsiz kalan sonuçlar.
  let pool = cands;
  if (season > 0) {
    const exact = cands.filter((c) => c.level > 0 && c.titleOk);
    const byEpisode = cands.filter((c) => c.level > 0);
    const byTitle = cands.filter((c) => c.titleOk);
    pool = exact.length ? exact : byEpisode.length ? byEpisode : byTitle.length ? byTitle : cands;
  }
  const rank = (c: TorrentCandidate) => c.level * 4 + (c.titleOk ? 2 : 0) + (c.yearHit ? 1 : 0);
  const best = new Map<string, TorrentCandidate>();
  for (const c of pool) {
    const prev = best.get(c.hash);
    if (!prev || rank(c) > rank(prev) || (rank(c) === rank(prev) && c.opt.seeds > prev.opt.seeds)) best.set(c.hash, c);
  }
  // Her çözünürlükten en çok tohumu olanlar alınır; 4K sonuçlar 1080p'yi boğmasın.
  const groups = new Map<string, TorrentOption[]>();
  for (const { opt } of best.values()) {
    const k = opt.res || "other";
    const g = groups.get(k) || [];
    g.push(opt);
    groups.set(k, g);
  }
  const out: TorrentOption[] = [];
  for (const k of ["1080p", "2160p", "720p", "480p", "other"]) {
    const list = (groups.get(k) || []).sort((a, b) => season > 0
      ? ((b.match - a.match) || b.seeds - a.seeds || a.size - b.size)
      : (b.seeds - a.seeds || a.size - b.size));
    out.push(...list.slice(0, k === "other" ? 6 : TORRENT_PER_RES));
  }
  return out.slice(0, TORRENT_MAX);
}

async function torrentMeta(env: TmEnv, type: TmType, id: number) {
  const append = type === "tv" ? "external_ids,alternative_titles,translations" : "external_ids";
  const d = await tm(env, `/${type}/${id}`, { language: LANG, append_to_response: append }, 24 * 3600);
  const ext = d?.external_ids || {};
  const rawImdb = typeof ext.imdb_id === "string" && ext.imdb_id ? ext.imdb_id : d?.imdb_id;
  const imdb = cleanImdb(rawImdb);
  const title = String(type === "movie" ? d?.title || d?.original_title || "" : d?.name || d?.original_name || "").slice(0, 120);
  const year = parseInt(String(type === "movie" ? d?.release_date || "" : d?.first_air_date || "").slice(0, 4), 10) || 0;
  const raw: unknown[] = [];
  if (type === "tv") {
    raw.push(d?.name, d?.original_name, d?.original_title);
    for (const x of (d?.alternative_titles?.results || []) as any[]) raw.push(x?.title, x?.name);
    for (const x of (d?.translations?.translations || []) as any[]) raw.push(x?.data?.name, x?.data?.title);
  } else {
    raw.push(d?.title, d?.original_title);
  }
  const aliases = [...new Set(raw.filter((s): s is string => typeof s === "string").map((s) => fold(s)).filter((s) => s.length >= 4))];
  return { imdb, title, year, aliases };
}

async function torrentOptions(env: TmEnv, type: TmType, id: number, season: number, episode: number) {
  const meta = await torrentMeta(env, type, id);
  if (!meta.imdb) return { imdb: "", items: [] as TorrentOption[] };
  const imdb = meta.imdb;
  const sid = type === "tv" ? `${imdb}:${season}:${episode}` : imdb;
  const base = String(env.TORRENTIO_BASE || TORRENTIO).replace(/\/+$/, "");
  const r = await fetch(`${base}/stream/${type === "tv" ? "series" : "movie"}/${encodeURIComponent(sid)}.json`, {
    headers: { accept: "application/json, */*" },
    redirect: "follow",
    signal: AbortSignal.timeout(TORRENTIO_TIMEOUT),
  } as RequestInit);
  if (!r.ok) throw new Error(`torrentio ${r.status}`);
  const data: any = await r.json().catch(() => null);
  if (!data || !Array.isArray(data.streams)) throw new Error("torrentio biçimi beklenmedik");
  return {
    imdb,
    items: parseTorrentStreams(data.streams, meta.title, meta.year, type === "tv" ? season : 0, type === "tv" ? episode : 0, meta.aliases),
  };
}

type TorrentTarget = { type: TmType; id: number; season: number; episode: number };

function readTorrentTarget(q: URLSearchParams): TorrentTarget | { error: string } {
  const type = q.get("type");
  const id = Number(q.get("id"));
  if ((type !== "movie" && type !== "tv") || !Number.isInteger(id) || id <= 0 || id > 1e9) {
    return { error: "Film bulunamadı" };
  }
  let season = 1, episode = 1;
  if (type === "tv") {
    const sText = q.get("s") ?? "1", eText = q.get("e") ?? "1";
    season = /^\d{1,3}$/.test(sText) ? Number(sText) : NaN;
    episode = /^\d{1,4}$/.test(eText) ? Number(eText) : NaN;
    if (!Number.isInteger(season) || season < 0 || season > 100) return { error: "Sezon numarası geçersiz" };
    if (!Number.isInteger(episode) || episode < 1 || episode > 2000) return { error: "Bölüm numarası geçersiz" };
  }
  return { type, id, season, episode };
}

// İstemci Torrentio'yu doğrudan (kendi IP'siyle) çeker; ham akış listesi burada
// TMDB başlık/yıl/bölüm bilgisiyle süzülüp magnet linklerine çevrilir. Worker'ın
// Torrentio istekleri paylaşımlı çıkış IP'sinden sık sık 429 aldığı için asıl yol budur.
async function parsePostedTorrents(req: Request, env: TmEnv, t: TorrentTarget): Promise<Response> {
  const text = await req.text();
  if (text.length > 4_000_000) return json({ error: "Torrent listesi çok büyük" }, 413);
  let body: any;
  try { body = JSON.parse(text); } catch { return json({ error: "Torrent listesi okunamadı" }, 400); }
  const streams = Array.isArray(body?.streams) ? body.streams.slice(0, 3000) : null;
  if (!streams) return json({ error: "Torrent listesi okunamadı" }, 400);
  const meta = await torrentMeta(env, t.type, t.id);
  if (!meta.imdb) return json({ imdb: "", items: [] as TorrentOption[] });
  return json({
    imdb: meta.imdb,
    items: parseTorrentStreams(streams, meta.title, meta.year, t.type === "tv" ? t.season : 0, t.type === "tv" ? t.episode : 0, meta.aliases),
  }, 200, "private, max-age=600");
}

// Dizi bölüm seçimi: sezonun bölüm numaraları ve adları (film kartındaki açılır liste).
async function seasonEpisodes(env: TmEnv, id: number, season: number) {
  const d = await tm(env, `/tv/${id}/season/${season}`, { language: LANG }, 24 * 3600);
  const list = Array.isArray(d?.episodes) ? d.episodes : [];
  const episodes = list.map((e: any) => ({
    n: Number(e?.episode_number),
    name: String(e?.name || "").slice(0, 160),
    date: typeof e?.air_date === "string" ? e.air_date.slice(0, 10) : "",
  })).filter((e: { n: number }) => Number.isInteger(e.n) && e.n > 0 && e.n <= 2000);
  return { episodes };
}

// Bir bölümden sonra gelen bölüm: aynı sezonda sıradaki, yoksa sonraki sezonun ilki.
// Henüz yayınlanmamışsa yayın günüyle (air) döner. Yoksa (dizi bitti ya da yeni bölüm
// duyurulmadı) null.
async function nextEpisode(env: TmEnv, id: number, season: number, episode: number): Promise<{ season: number; episode: number; name: string; air?: string } | null> {
  const today = new Date().toISOString().slice(0, 10);
  const pick = (s: number, e: { n: number; name: string; date: string }) =>
    !e.date || e.date <= today ? { season: s, episode: e.n, name: e.name } : { season: s, episode: e.n, name: e.name, air: e.date };
  const cur = await seasonEpisodes(env, id, season).catch((err) => { if (err instanceof NoKey) throw err; return null; });
  const a = cur?.episodes.filter((e: any) => e.n > episode).sort((x: any, y: any) => x.n - y.n)[0];
  if (a) return pick(season, a);
  // Bölüm listesi alınamadıysa sıradaki numara varsayılır.
  if (!cur) return { season, episode: episode + 1, name: "" };
  if (!cur.episodes.some((e: any) => e.n === episode)) return null;
  // Sonraki sezon yoksa TMDB 404 verir; başka hatada dizi bitti sayılıp listeden silinmesin.
  const nx = await seasonEpisodes(env, id, season + 1)
    .catch((err) => { if (/^tmdb 404/.test(String(err?.message))) return null; throw err; });
  const b = nx?.episodes.sort((x: any, y: any) => x.n - y.n)[0];
  // Tarihi bile belli olmayan gelecek sezon sayılmaz.
  if (!b || (!b.date && !nx!.episodes.some((e: any) => e.date && e.date <= today))) return null;
  return pick(season + 1, b);
}

async function continueApi(req: Request, env: TmEnv, acc: ProfileStore, me: string): Promise<Response> {
  if (req.method === "GET") return json({ items: await acc.contGet(me) });
  if (req.method !== "POST") return json({ error: "Bulunamadı" }, 404);
  let b: any;
  try { b = await req.json(); } catch { b = {}; }
  const ref = cleanTm(b?.item);
  if (!ref) return json({ error: "Film bilgisi eksik" }, 400);
  if (b.remove === true) return json({ ok: true, items: (await acc.contPut(me, b.item, null)) ?? [] });
  const int = (v: unknown, min: number, max: number) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : null);
  const season = ref.type === "tv" ? int(b.season, 0, 100) : null;
  const episode = ref.type === "tv" ? int(b.episode, 1, 2000) : null;
  const dur = Number(b.dur), pos = Number(b.pos);
  if (!(dur > 0 && dur <= 24 * 3600) || !(pos >= 0 && pos <= dur)) return json({ error: "Süre bilgisi eksik" }, 400);
  if (b.done === true) {
    // Film bitti: listeden çıkar. Dizi bölümü bitti: sıradaki bölüm bekler.
    let next: Awaited<ReturnType<typeof nextEpisode>> = null;
    if (season != null && episode != null) next = await nextEpisode(env, ref.id, season, episode);
    const items = await acc.contPut(me, b.item, next ? { season: next.season, episode: next.episode, epName: next.name, pos: 0, dur: 0, up: true, ...(next.air ? { air: next.air } : {}) } : null);
    return json({ ok: true, next, items: items ?? [] });
  }
  const entry: Omit<ContItem, keyof TmRef | "title" | "t"> = { pos: Math.floor(pos), dur: Math.floor(dur) };
  if (season != null && episode != null) { entry.season = season; entry.episode = episode; }
  const src = cleanSrc(b.src);
  if (src) entry.src = src;
  const items = await acc.contPut(me, b.item, entry);
  return items ? json({ ok: true, items }) : json({ error: "Film bilgisi eksik" }, 400);
}

// ---------- Açılış ekranı görselleri ----------
// Film açılırken arkada filmin geniş görseli, ortada kendi yazı biçimindeki
// başlığı (şeffaf logo) durur. Logo önce Türkçe, sonra İngilizce, sonra dilsiz
// seçilir; arka planda üstünde yazı olmayan (dilsiz) görseller öne geçer.
// Asıl kaynak fanart.tv'dir (anahtar varsa); orada olmayan görsel TMDB'den gelir.
// fanart.tv'den gelen görsel tam adres (https://assets.fanart.tv/...), TMDB'den
// gelen yalnızca yol (/abc.jpg) olur; istemci ikisini de tanır.
const tvdbOf = (env: TmEnv, type: TmType, id: number): Promise<number> =>
  type === "movie" ? Promise.resolve(id)
    : tm(env, `/tv/${id}/external_ids`, {}, 7 * 24 * 3600).then((x) => Number(x?.tvdb_id) || 0).catch(() => 0);

async function art(env: TmEnv, type: TmType, id: number) {
  const [d, fa] = await Promise.all([
    tm(env, `/${type}/${id}/images`, { include_image_language: "tr,en,null" }, 24 * 3600),
    env.FANART_API_KEY ? tvdbOf(env, type, id).then((fid) => fanartArt(env, type, fid)) : Promise.resolve(null),
  ]);
  const best = (list: any[], langs: (string | null)[]) => {
    for (const l of langs) {
      const pick = (Array.isArray(list) ? list : [])
        .filter((x) => (x?.iso_639_1 ?? null) === l && posterOk(x?.file_path))
        .sort((a, b) => (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0) || (Number(b.width) || 0) - (Number(a.width) || 0))[0];
      if (pick) return { path: posterOk(pick.file_path), ratio: Number(pick.aspect_ratio) || 0 };
    }
    return null;
  };
  const logo = best(d?.logos, ["tr", "en", null]);
  const back = best(d?.backdrops, [null, "en", "tr"]);
  if (fa?.logo || fa?.backdrop) {
    return {
      backdrop: fa.backdrop || (back ? back.path : ""),
      logo: fa.logo || (logo ? logo.path : ""),
      logoRatio: fa.logo ? FANART_LOGO_RATIO : logo ? Math.round(logo.ratio * 100) / 100 : 0,
    };
  }
  return {
    backdrop: back ? back.path : "",
    logo: logo ? logo.path : "",
    logoRatio: logo ? Math.round(logo.ratio * 100) / 100 : 0,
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

// ---------- IMDb puanları (OMDb) ----------
// Listedeki yapımlara IMDb puanı ekler (anahtar yoksa ya da önbellekte yoksa eklenmez).
async function imdbOf(env: TmEnv, r: { type: TmType; id: number }): Promise<string> {
  // Geçici hata "IMDb kimliği yok" sanılıp puansız saklanmasın: yalnızca 404 boş sayılır.
  const d = await tm(env, `/${r.type}/${r.id}/external_ids`, {}, 7 * 24 * 3600)
    .catch((e) => { if (/^tmdb 404/.test(String(e?.message))) return null; throw e; });
  return cleanImdb(d?.imdb_id);
}
async function withScores<T extends TmItem>(env: TmEnv, items: T[], known: Map<string, string>, b: Budget, keep = 0): Promise<Map<string, Scores>> {
  return scoresFor(env, items, (r) => imdbOf(env, r as { type: TmType; id: number }), known, b, keep).catch(() => new Map());
}

// ---------- Öneriler ----------
// Önerilerin TMDB listeleri R2'de saklanır (tmdb/…): sonraki açılış aynı listelere hak
// harcamaz, kalan hak eksik puanlara gider. İstenenler sırayla haktan düşülür (en önemlisi
// başta); hak yetmezse ya da TMDB hata verirse varsa eski kayıt, yoksa null döner ve
// yanıt eksik sayılır (b.short).
type Kept<T> = { v: T; t: number };
const keptMem = new Map<string, Kept<any>>();
async function keptLoad(env: TmEnv, k: string): Promise<Kept<any> | null> {
  const m = keptMem.get(k);
  if (m) return m;
  const o = await env.FILES?.get(k).catch(() => null);
  if (!o) return null;
  try {
    const s = (await o.json()) as Kept<any>;
    if (!s || typeof s.t !== "number") return null;
    keptMem.set(k, s);
    return s;
  } catch { return null; }
}
async function tmKept<T>(
  env: TmEnv, b: Budget, reqs: { key: string; path: string; params: Record<string, string | number> }[],
  ttl: number, make: (d: any, i: number) => T, none: T, keep = 0,
): Promise<(T | null)[]> {
  const old = await Promise.all(reqs.map((r) => keptLoad(env, r.key)));
  return Promise.all(reqs.map(async (r, i): Promise<T | null> => {
    const o = old[i];
    if (o && Date.now() - o.t < ttl) return o.v;
    if (!b.take(1, keep)) return o ? o.v : null;
    let v: T;
    try {
      v = make(await tm(env, r.path, r.params, ttl / 1000), i);
    } catch (e) {
      if (!/^tmdb 404/.test(String((e as Error)?.message))) { b.short = true; b.bad = e; return o ? o.v : null; }
      v = none; // TMDB'de yok: her açılışta yeniden sorulmasın
    }
    const s = { v, t: Date.now() };
    keptMem.set(r.key, s);
    if (keptMem.size > 500) keptMem.delete(keptMem.keys().next().value!);
    await env.FILES?.put(r.key, JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
    return v;
  }));
}
const RECS_TTL = 24 * 3600_000;
const TREND_KEEP = 3; // haftalık liste (dolgu) için ayrılan hak

// Herkesin beğendiklerinden (yoksa izlediklerinden) yola çıkılır; birden fazla
// kişinin zevkine uyan filmler öne geçer. İzlenmiş ya da beğenilmiş olanlar çıkmaz.
async function recs(env: TmEnv, profiles: ProfItem[][]) {
  // Önce liste, kalan hak puanlara. Liste TMDB hatası yüzünden boş kaldıysa (b.bad) "öneri yok" yerine hata döner.
  const b = new Budget(RECS_BUDGET);
  const imdbs = new Map<string, string>(); // yapım bilgisiyle birlikte gelen IMDb kimlikleri
  const known = new Set<string>();
  const seeds: { item: ProfItem; who: number }[] = [];
  profiles.forEach((items, who) => {
    for (const x of items) known.add(keyOf(x));
    const liked = items.filter((x) => x.liked).sort((a, b) => b.liked! - a.liked!);
    const pick = (liked.length ? liked : [...items].sort((a, b) => (b.seen || 0) - (a.seen || 0))).slice(0, SEEDS_EACH);
    for (const item of pick) if (!seeds.some((s) => keyOf(s.item) === keyOf(item))) seeds.push({ item, who });
  });

  const brief = (r: any, type?: TmType): TmItem | null => {
    const x = norm(r, type);
    if (x) delete x.overview;
    return x;
  };
  const slim = (x: TmItem | null | undefined): TmItem | null => (x && x.poster && !known.has(keyOf(x)) ? { ...x } : null);
  // Bir TMDB liste sayfası; sıra numarası korunur (geçersiz satır null kalır).
  const rowsOf = (d: any, type?: TmType): (TmItem | null)[] => (d?.results || []).slice(0, 20).map((r: any) => brief(r, type));
  // Trakt'tan gelen yapımın afişi ve Türkçe adı TMDB'den (yalnızca ilk `cap` tanesi sorulur).
  const hydrate = async (refs: TraktRef[], cap: number, keep = 0): Promise<(TmItem | null)[]> => {
    const ask = refs.filter((r) => !known.has(keyOf(r))).slice(0, cap);
    const got = await tmKept(env, b, ask.map((r) => ({
      key: `tmdb/item-${r.type}-${r.id}.json`, path: `/${r.type}/${r.id}`,
      params: { language: LANG, append_to_response: "external_ids" },
    })), RECS_TTL, (d, i) => ({ x: brief(d, ask[i].type), imdb: cleanImdb(d?.external_ids?.imdb_id || d?.imdb_id) }), { x: null, imdb: "" }, keep);
    const by = new Map<string, TmItem | null>();
    ask.forEach((r, i) => {
      by.set(keyOf(r), slim(got[i]?.x));
      if (got[i]?.imdb) imdbs.set(keyOf(r), got[i]!.imdb);
    });
    return refs.map((r) => by.get(keyOf(r)) || null);
  };
  // Bu hafta çok izlenenler: beğeni yokken tek kaynak, öneri az kalınca dolgu.
  // Trakt anahtarı varsa Trakt'ın o an çok izlenenleri TMDB'ninkilerle sırayla karışır.
  const trending = async (skip: Set<string>, max: number): Promise<TmItem[]> => {
    const [pages, tk] = await Promise.all([
      tmKept(env, b, [1, 2, 3].map((page) => ({ key: `tmdb/week-${page}.json`, path: "/trending/all/week", params: { language: LANG, page } })),
        6 * 3600_000, (d) => rowsOf(d), []),
      traktTrending(env, b, TREND_KEEP).then((refs) => hydrate(refs.filter((r) => !skip.has(keyOf(r))).slice(0, 12), 12)),
    ]);
    const a = pages.flatMap((rows) => (rows || []).map(slim));
    const out: TmItem[] = [];
    for (let i = 0; out.length < max && (i < a.length || i < tk.length); i++) {
      for (const x of [tk[i], a[i]]) {
        if (x && !skip.has(keyOf(x)) && out.length < max) { skip.add(keyOf(x)); out.push(x); }
      }
    }
    return out;
  };

  if (!seeds.length) {
    const items: (TmItem & { imdb?: number })[] = await trending(new Set(), MAX_RECS);
    if (!items.length && b.bad) throw b.bad;
    const sc = await withScores(env, items, imdbs, b);
    for (const x of items) { const s = sc.get(keyOf(x)); if (s?.imdb) x.imdb = s.imdb; }
    return { basis: "trend", items, ...(b.short ? { partial: true } : {}) };
  }

  type Cand = { item: TmItem; score: number; who: Set<number>; because: string; best: number };
  const cands = new Map<string, Cand>();
  // Az film beğenilmişse her birinden daha derin bakılır (ikinci sayfa ve benzerleri),
  // böylece liste kısa kalmaz. Kişi başına 8 film olduğundan
  // kalabalık odada 48'e çıkabilir; hak yetmezse her kişinin en yeni beğenileri önce sorulur.
  const few = seeds.length <= 6;
  const jobs: { s: (typeof seeds)[number]; path: string; page: number; weight: number }[] = [];
  for (const s of seeds) {
    const base = `/${s.item.type}/${s.item.id}`;
    jobs.push({ s, path: base + "/recommendations", page: 1, weight: 1 });
    if (seeds.length <= 10) jobs.push({ s, path: base + "/recommendations", page: 2, weight: 0.5 });
    if (few) jobs.push({ s, path: base + "/similar", page: 1, weight: 0.4 });
    if (seeds.length <= 3) jobs.push({ s, path: base + "/similar", page: 2, weight: 0.25 });
  }
  // Trakt "bunu sevenler bunu da sevdi": kişi başına sırayla en fazla 6 film (anahtar yoksa boş).
  const tSeeds: (typeof seeds)[number][] = [];
  if (traktOn(env)) {
    const byWho = profiles.map((_, who) => seeds.filter((s) => s.who === who));
    for (let i = 0; tSeeds.length < 6 && byWho.some((l) => i < l.length); i++) {
      for (const l of byWho) if (l[i] && tSeeds.length < 6) tSeeds.push(l[i]);
    }
  }
  // Sorma sırası (hak yetmezse sondakiler kalır); listeler yine `jobs` sırasıyla işlenir.
  const nth = (s: (typeof seeds)[number]) => seeds.filter((x) => x.who === s.who).indexOf(s);
  const order = jobs.map((_, i) => i).sort((x, y) => jobs[y].weight - jobs[x].weight || nth(jobs[x].s) - nth(jobs[y].s));
  const [got, tLists] = await Promise.all([
    tmKept(env, b, order.map((i) => {
      const { path, page } = jobs[i];
      return { key: `tmdb${path}-${page}.json`, path, params: { language: LANG, page } };
    }), RECS_TTL, (d, n) => rowsOf(d, jobs[order[n]].s.item.type), [], TREND_KEEP),
    Promise.all(tSeeds.map((s) => traktRelated(env, s.item, () => imdbOf(env, s.item), b, TREND_KEEP).catch(() => []))),
  ]);
  const lists: (typeof got)[number][] = [];
  order.forEach((i, n) => { lists[i] = got[n]; });
  lists.forEach((d, i) => {
    const { s, weight } = jobs[i];
    (d || []).forEach((r, rank) => {
      const item = slim(r);
      if (!item) return;
      const w = weight / (rank + 4);
      let c = cands.get(keyOf(item));
      if (!c) { c = { item, score: 0, who: new Set(), because: s.item.title, best: 0 }; cands.set(keyOf(item), c); }
      c.score += w;
      c.who.add(s.who);
      if (w > c.best) { c.best = w; c.because = s.item.title; }
    });
  });
  // Trakt listesi TMDB önerisi kadar ağır sayılır; iki kaynak aynı yapımda buluşursa o öne geçer.
  // TMDB'de çıkmamış olanların afişi sonra (yalnızca listeye girecek kadar iyiyse) TMDB'den alınır.
  tLists.forEach((refs, i) => {
    const s = tSeeds[i];
    refs.slice(0, 20).forEach((r, rank) => {
      if (known.has(keyOf(r))) return;
      const w = 1 / (rank + 4);
      let c = cands.get(keyOf(r));
      if (!c) {
        c = { item: { id: r.id, type: r.type, title: r.title, year: r.year, poster: "", rating: 0 }, score: 0, who: new Set(), because: s.item.title, best: 0 };
        cands.set(keyOf(r), c);
      }
      c.score += w;
      c.who.add(s.who);
      if (w > c.best) { c.best = w; c.because = s.item.title; }
    });
  });
  // Önce kabaca sırala, en iyi adaylara IMDb puanı ekle: puanı düşük olanlar
  // (yeterince oy almışsa 6'nın altı) atılır, sıralamada TMDB yerine IMDb puanı kullanılır.
  const ranked = [...cands.values()]
    .map((c) => ({ c, base: c.score * (1 + 0.6 * (c.who.size - 1)) }))
    .sort((a, b) => b.base * (0.7 + (b.c.item.rating || 7) / 20) - a.base * (0.7 + (a.c.item.rating || 7) / 20))
    .slice(0, MAX_RECS + 20);
  // Yalnızca Trakt'tan gelenler (afişsiz) TMDB'den tamamlanır; en fazla 14 istek, gerisi atılır.
  const bare = ranked.filter((x) => !x.c.item.poster);
  if (bare.length) {
    const full = await hydrate(bare.map((x) => x.c.item as TraktRef), 14, TREND_KEEP);
    bare.forEach((x, i) => { if (full[i]) x.c.item = full[i]!; });
    for (let i = ranked.length - 1; i >= 0; i--) if (!ranked[i].c.item.poster) ranked.splice(i, 1);
  }
  // Dolgu gerekeceği şimdiden belliyse puanlardan önce alınır: liste puandan önce gelir.
  // Yoksa düşük puanlılar atılınca liste kısalırsa diye haftalık listenin hakkı ayrılır.
  const pre = ranked.length < 30 ? await trending(new Set(ranked.map((x) => keyOf(x.c.item))), 30) : null;
  const sc = await withScores(env, ranked.map((x) => x.c.item), imdbs, b, pre ? 0 : TREND_KEEP);
  const lowKeys = new Set<string>();
  const items: (TmItem & { because?: string; both?: boolean; imdb?: number })[] = ranked
    .map(({ c, base }) => {
      const s = sc.get(keyOf(c.item));
      const sure = sureImdb(s);
      const r = sure ?? c.item.rating;
      return { item: { ...c.item, because: c.because, both: c.who.size > 1, ...(s?.imdb ? { imdb: s.imdb } : {}) }, score: base * (0.7 + r / 20), low: sure !== null && sure < 6 };
    })
    .filter((x) => { if (x.low) lowKeys.add(keyOf(x.item)); return !x.low; })
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RECS)
    .map((x) => x.item);
  if (items.length < 30) {
    const fill: (TmItem & { imdb?: number })[] = pre
      ? pre.slice(0, 30 - items.length)
      : await trending(new Set([...items.map(keyOf), ...lowKeys]), 30 - items.length);
    for (const x of fill) { const s = sc.get(keyOf(x)); if (s?.imdb) x.imdb = s.imdb; }
    items.push(...fill);
  }
  if (!items.length && b.bad) throw b.bad;
  // partial: hak yetmediği için eksik (puan ya da liste); istemci kısa süre sonraki açılışta yeniden ister.
  return { basis: "likes", items, ...(b.short ? { partial: true } : {}) };
}

// ---------- Kategoriler ----------
// TMDB tür numaraları sabittir; adları ve sırası burada (en çok aranan başta).
type Genre = { id: number; name: string };
const GENRES: Record<TmType, Genre[]> = {
  movie: [
    { id: 10749, name: "Romantik" }, { id: 35, name: "Komedi" }, { id: 28, name: "Aksiyon" },
    { id: 18, name: "Dram" }, { id: 53, name: "Gerilim" }, { id: 27, name: "Korku" },
    { id: 878, name: "Bilim Kurgu" }, { id: 14, name: "Fantastik" }, { id: 16, name: "Animasyon" },
    { id: 12, name: "Macera" }, { id: 80, name: "Suç" }, { id: 9648, name: "Gizem" },
    { id: 10751, name: "Aile" }, { id: 36, name: "Tarih" }, { id: 10752, name: "Savaş" },
    { id: 10402, name: "Müzik" }, { id: 99, name: "Belgesel" }, { id: 37, name: "Vahşi Batı" },
  ],
  tv: [
    { id: 35, name: "Komedi" }, { id: 18, name: "Dram" }, { id: 80, name: "Suç" },
    { id: 10759, name: "Aksiyon ve Macera" }, { id: 10765, name: "Bilim Kurgu ve Fantastik" },
    { id: 9648, name: "Gizem" }, { id: 16, name: "Animasyon" }, { id: 10751, name: "Aile" },
    { id: 99, name: "Belgesel" }, { id: 10764, name: "Gerçeklik" }, { id: 10768, name: "Savaş ve Politika" },
    { id: 10762, name: "Çocuk" }, { id: 37, name: "Vahşi Batı" },
  ],
};
const DISCOVER_PAGES = 99; // TMDB 500 sayfaya kadar verir; sonsuz kaydırma için bol
type Sort = "pop" | "top" | "new";
// Kategori sorgusu. lang: "ja" yalnızca Japon yapımları (anime).
type Disc = { type: TmType; genre: number; lang?: "ja"; sort?: Sort };
function discoverParams(d: Disc): Record<string, string | number> {
  const date = d.type === "movie" ? "primary_release_date" : "first_air_date";
  const params: Record<string, string | number> = {
    language: LANG, include_adult: "false", include_video: "false",
  };
  if (d.genre) params.with_genres = d.genre; // 0: tür seçilmemiş (Filmler sekmesinin sonundaki "Tüm filmler")
  if (d.lang) params.with_original_language = d.lang;
  const few = d.lang || d.genre === 99; // anime ve belgeselde oy sayısı az olur
  if (d.sort === "top") {
    params.sort_by = "vote_average.desc";
    params["vote_count.gte"] = few ? 60 : d.type === "movie" ? 400 : 150;
  } else if (d.sort === "new") {
    params.sort_by = date + ".desc";
    params[date + ".lte"] = new Date().toISOString().slice(0, 10);
    params["vote_count.gte"] = few ? 5 : d.type === "movie" ? 25 : 10;
  } else {
    params.sort_by = "popularity.desc";
    params["vote_count.gte"] = few ? 5 : 20;
  }
  return params;
}
function itemsOf(d: any, type?: TmType): TmItem[] {
  const items: TmItem[] = [];
  for (const x of d?.results || []) {
    const it = norm(x, type);
    if (it && it.poster) { delete it.overview; items.push(it); }
  }
  return items;
}
async function discover(env: TmEnv, d: Disc, page: number) {
  const r = await tm(env, "/discover/" + d.type, { ...discoverParams(d), page }, 6 * 3600);
  const last = Math.min(Number(r?.total_pages) || 1, DISCOVER_PAGES);
  const items = itemsOf(r, d.type);
  if (d.lang === "ja" && d.genre === 16) await addAni(env, [{ raw: r, type: d.type, items }]);
  return { items, page, more: page < last };
}

// ---------- Anime (AniList) ----------
// Japon yapımı animasyon: AniList'te karşılığı aranır.
function isAnime(d: any): boolean {
  const ids = Array.isArray(d?.genres) ? d.genres.map((g: any) => g?.id) : d?.genre_ids || [];
  return d?.original_language === "ja" && ids.includes(16);
}
type WithAni<T> = T & { ani?: AniBrief };
// Sıradaki afişlere AniList puanı, bölüm sayısı ve yeni bölüm bilgisi eklenir.
async function addAni(env: TmEnv, lists: { raw: any; type?: TmType; items: WithAni<TmItem>[] }[]) {
  const refs: AniRef[] = [];
  const byKey = new Map<string, WithAni<TmItem>[]>();
  for (const l of lists) {
    const orig = new Map<number, string>();
    for (const x of l.raw?.results || []) orig.set(Number(x?.id), String(x?.original_name || x?.original_title || ""));
    for (const it of l.items) {
      const k = keyOf(it);
      if (!byKey.has(k)) { byKey.set(k, []); refs.push({ type: it.type, id: it.id, year: it.year, orig: orig.get(it.id) || "", title: it.title }); }
      byKey.get(k)!.push(it);
    }
  }
  const found = await aniFor(env, refs).catch(() => new Map<string, AniBrief>());
  for (const [k, a] of found) for (const it of byKey.get(k) || []) it.ani = a;
}

// Anime sekmesinin başı: AniList'e göre bu sezon en çok izlenen yayındaki animeler,
// TMDB'deki karşılıklarıyla. Sonuç R2'de 12 saat saklanır.
// Her AniList yapımı TMDB'de adlarıyla aranır. Soğuk açılışta bu 30 yapım x 4 ada
// kadar (120+) dış istek ediyordu; Workers'ın istek başına alt istek sınırını aşıp
// sıranın hiç gelmemesine yol açabiliyordu. Şimdi:
//  - süresi geçmiş kayıttaki eşleşmeler (AniList kimliğiyle) yeniden kullanılır,
//    TMDB'de bulunamayanlar (miss) aynı sezonda yeniden aranmaz;
//  - yeni yapımlar için arama sayısı SEASON_SEARCH ile sınırlı; ilk turda her yapım
//    tek adla, kalan hak ikinci, üçüncü adlara gider. Hak yetmediyse sıra eksik
//    saklanır ve kısa süre sonra kalanlar aranır.
//  - AniList'e ulaşılamazsa eski kayıt gösterilir.
const SEASON_TTL = 12 * 3600_000;
const SEASON_RETRY = 15 * 60_000;
const SEASON_SEARCH = 24;
// tried: henüz bulunamamış yapımların kaç adının denendiği (sonraki turda kalınan yerden).
type SeasonSaved = { t: number; items: WithAni<TmItem>[]; miss?: number[]; tried?: Record<string, number> };
let seasonMem: ({ k: string } & SeasonSaved) | null = null;
async function seasonRow(env: TmEnv): Promise<WithAni<TmItem>[]> {
  const k = seasonKey();
  let prev: SeasonSaved | null = seasonMem && seasonMem.k === k ? seasonMem : null;
  if (prev && Date.now() - prev.t < SEASON_TTL) return prev.items;
  if (!prev) {
    const o = await env.FILES?.get(k).catch(() => null);
    if (o) {
      try {
        const s = (await o.json()) as SeasonSaved;
        if (Array.isArray(s?.items)) {
          prev = s;
          if (Date.now() - s.t < SEASON_TTL) { seasonMem = { k, ...s }; return s.items; }
        }
      } catch {}
    }
  }
  let list: Awaited<ReturnType<typeof seasonList>>;
  try {
    list = await seasonList(env);
  } catch (err) {
    if (prev?.items.length) return prev.items; // AniList şu an yok: eski sıra
    throw err;
  }
  const known = new Map<number, WithAni<TmItem>>();
  for (const it of prev?.items || []) if (it?.ani?.id) known.set(it.ani.id, it);
  const missed = new Set(prev?.miss || []);
  const hits = new Map<number, WithAni<TmItem>>();
  const want: { p: (typeof list)[number]; names: string[]; tried: number }[] = [];
  for (const p of list) {
    const old = known.get(p.a.id);
    if (old) { hits.set(p.a.id, { ...old, ani: p.a }); continue; } // puan ve sıradaki bölüm tazelenir
    if (missed.has(p.a.id)) continue;
    const names = [baseTitle(p.romaji), baseTitle(p.english), baseTitle(p.title), p.romaji, p.english];
    const tried = Number(prev?.tried?.[p.a.id]) || 0;
    want.push({ p, names: [...new Set(names.filter((x) => x.length >= 2))].slice(0, 4), tried });
  }
  let budget = SEASON_SEARCH;
  let bad = false;
  for (let round = 0; round < 4 && budget > 0; round++) {
    // Her turda bulunamamış her yapımın sıradaki tek adı: önce az denenmiş olanlar.
    const step = want.filter((w) => !hits.has(w.p.a.id) && w.tried <= round && w.tried < w.names.length).slice(0, budget);
    if (!step.length) break;
    budget -= step.length;
    await Promise.all(step.map(async (w) => {
      const q = w.names[w.tried];
      const d = await tm(env, "/search/tv", { query: q, language: LANG }, 24 * 3600).catch(() => { bad = true; return null; });
      if (!d) return; // hata: bu yapım bu sefer sorulmamış sayılır
      w.tried++;
      const hit = (d.results || []).find((x: any) => isAnime(x) && posterOk(x?.poster_path));
      const it = hit ? norm(hit, "tv") : null;
      if (it) { delete it.overview; hits.set(w.p.a.id, { ...it, ani: w.p.a }); }
    }));
  }
  // Bütün adları denenip bulunamayanlar bu sezon yeniden aranmaz.
  const miss = [...missed, ...want.filter((w) => !hits.has(w.p.a.id) && w.tried >= w.names.length).map((w) => w.p.a.id)];
  const partial = bad || want.some((w) => !hits.has(w.p.a.id) && w.tried < w.names.length);
  const seen = new Set<string>();
  const items: WithAni<TmItem>[] = [];
  for (const p of list) {
    const it = hits.get(p.a.id);
    if (it && !seen.has(keyOf(it))) { seen.add(keyOf(it)); items.push(it); }
  }
  // Eksik sıra yarım gün kalmasın: birkaç dakika sonra kalanlar aranır.
  const tried: Record<string, number> = {};
  for (const w of want) if (!hits.has(w.p.a.id) && w.tried > 0 && w.tried < w.names.length) tried[w.p.a.id] = w.tried;
  const s: SeasonSaved = { t: Date.now() - (partial ? SEASON_TTL - SEASON_RETRY : 0), items, miss: [...new Set(miss)].slice(-200), tried };
  seasonMem = { k, ...s };
  if (items.length || s.miss!.length) await env.FILES?.put(k, JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
  return items;
}

// ---------- Ana sayfa sıraları ----------
// Ana sayfanın üstünde Tümü / Filmler / Diziler / Belgeseller / Animasyon / Anime seçimi var;
// her biri kendi sıralarını alır. Kategori sırasında "Tümünü gör" o kategorinin sayfasını açar.
type Kind = "all" | TmType | "doc" | "anim" | "anime";
const KINDS: Kind[] = ["all", "movie", "tv", "doc", "anim", "anime"];
type HomeRow = { title: string; path?: string; type?: TmType; params?: Record<string, string | number>; disc?: Disc };
const HOME_ROWS: Record<Kind, HomeRow[]> = {
  all: [
    { title: "Bu hafta çok izlenenler", path: "/trending/all/week" },
    { title: "Vizyondakiler", path: "/movie/now_playing", type: "movie", params: { region: REGION } },
    { title: "Öne çıkan diziler", path: "/trending/tv/week", type: "tv" },
    { title: "En sevilen filmler", path: "/movie/top_rated", type: "movie" },
    { title: "Yakında", path: "/movie/upcoming", type: "movie", params: { region: REGION } },
  ],
  movie: [
    { title: "Bu hafta çok izlenen filmler", path: "/trending/movie/week", type: "movie" },
    { title: "Vizyondakiler", path: "/movie/now_playing", type: "movie", params: { region: REGION } },
    { title: "En sevilen filmler", path: "/movie/top_rated", type: "movie" },
    { title: "Yakında", path: "/movie/upcoming", type: "movie", params: { region: REGION } },
    ...GENRES.movie.slice(0, 5).map((g) => ({ title: g.name, disc: { type: "movie" as TmType, genre: g.id } })),
  ],
  tv: [
    { title: "Bu hafta çok izlenen diziler", path: "/trending/tv/week", type: "tv" },
    { title: "Şu an yayında", path: "/tv/on_the_air", type: "tv" },
    { title: "Popüler diziler", path: "/tv/popular", type: "tv" },
    { title: "En sevilen diziler", path: "/tv/top_rated", type: "tv" },
    ...GENRES.tv.slice(0, 5).map((g) => ({ title: g.name, disc: { type: "tv" as TmType, genre: g.id } })),
  ],
  doc: [
    { title: "Popüler belgeseller", disc: { type: "movie", genre: 99 } },
    { title: "Belgesel diziler", disc: { type: "tv", genre: 99 } },
    { title: "En sevilen belgeseller", disc: { type: "movie", genre: 99, sort: "top" } },
    { title: "En sevilen belgesel diziler", disc: { type: "tv", genre: 99, sort: "top" } },
    { title: "Yeni belgeseller", disc: { type: "movie", genre: 99, sort: "new" } },
  ],
  anim: [
    { title: "Popüler animasyon filmleri", disc: { type: "movie", genre: 16 } },
    { title: "Animasyon diziler", disc: { type: "tv", genre: 16 } },
    { title: "En sevilen animasyon filmleri", disc: { type: "movie", genre: 16, sort: "top" } },
    { title: "En sevilen animasyon diziler", disc: { type: "tv", genre: 16, sort: "top" } },
    { title: "Yeni animasyonlar", disc: { type: "movie", genre: 16, sort: "new" } },
  ],
  anime: [
    { title: "Popüler anime dizileri", disc: { type: "tv", genre: 16, lang: "ja" } },
    { title: "Anime filmleri", disc: { type: "movie", genre: 16, lang: "ja" } },
    { title: "En sevilen anime dizileri", disc: { type: "tv", genre: 16, lang: "ja", sort: "top" } },
    { title: "En sevilen anime filmleri", disc: { type: "movie", genre: 16, lang: "ja", sort: "top" } },
    { title: "Yeni anime dizileri", disc: { type: "tv", genre: 16, lang: "ja", sort: "new" } },
  ],
};
async function homeRows(env: TmEnv, kind: Kind) {
  const rows = HOME_ROWS[kind];
  let bad: unknown = null;
  const lists = await Promise.all(rows.map((r) => {
    const call = r.disc
      ? tm(env, "/discover/" + r.disc.type, discoverParams(r.disc), 6 * 3600)
      : tm(env, r.path!, { language: LANG, ...(r.params || {}) }, 6 * 3600);
    return call.catch((e) => { if (e instanceof NoKey) throw e; bad = e; return null; });
  }));
  // TMDB'ye hiç ulaşılamadıysa boş sayfa değil hata dönsün ("Tekrar dene" çıkar).
  if (bad && lists.every((l) => !l)) throw bad;
  const out: { title: string; items: WithAni<TmItem>[]; disc?: any; ani?: boolean }[] = rows.map((r, i) => {
    const items = itemsOf(lists[i], r.disc ? r.disc.type : r.type);
    return r.disc ? { title: r.title, items, disc: { sort: "pop", ...r.disc } } : { title: r.title, items };
  });
  if (kind === "anime") {
    const [season] = await Promise.all([
      seasonRow(env).catch(() => []),
      addAni(env, out.map((r, i) => ({ raw: lists[i], type: rows[i].disc?.type, items: r.items }))),
    ]);
    if (season.length >= 4) out.unshift({ title: "Bu sezon yayında", items: season, ani: true });
  }
  return { rows: out.filter((r) => r.items.length >= 4), whole: !bad };
}

// ---------- Ana sayfanın üstündeki büyük tanıtım alanı ----------
// Türün ilk sırasından (çok izlenenler / popüler) geniş görseli olan birkaç yapım:
// arka plan görseli, varsa Türkçe ya da İngilizce yazı logosu, türler, kısa özet.
const HERO_MAX = 6;
async function heroItems(env: TmEnv, kind: Kind) {
  const r = HOME_ROWS[kind][0];
  const type = r.disc ? r.disc.type : r.type;
  const list = await (r.disc
    ? tm(env, "/discover/" + r.disc.type, discoverParams(r.disc), 6 * 3600)
    : tm(env, r.path!, { language: LANG, ...(r.params || {}) }, 6 * 3600));
  const picks: { t: TmType; id: number }[] = [];
  for (const x of list?.results || []) {
    const t = (type || x?.media_type) as TmType;
    if ((t !== "movie" && t !== "tv") || !posterOk(x?.backdrop_path) || !posterOk(x?.poster_path)) continue;
    if (x?.adult) continue;
    picks.push({ t, id: Number(x.id) });
    if (picks.length >= HERO_MAX + 2) break;
  }
  let bad: unknown = null;
  const full = await Promise.all(picks.map((p) =>
    tm(env, `/${p.t}/${p.id}`, { language: LANG, append_to_response: "images,external_ids", include_image_language: "tr,en,null" }, 24 * 3600)
      .then(async (d) => {
        // Logo ve arka plan önce fanart.tv'den (dizide TheTVDB kimliğiyle), yoksa TMDB'den.
        const fid = p.t === "movie" ? p.id : Number(d?.external_ids?.tvdb_id) || 0;
        const fa = env.FANART_API_KEY ? await fanartArt(env, p.t, fid) : null;
        return { p, d, fa };
      }).catch((e) => { bad = e; return null; })));
  if (bad && full.every((f) => !f)) throw bad;
  const out = [];
  for (const f of full) {
    if (!f) continue;
    const { p, d, fa } = f;
    const item = norm(d, p.t);
    const backdrop = fa?.backdrop || posterOk(d?.backdrop_path);
    if (!item || !item.poster || !backdrop) continue;
    if (!item.overview) continue; // Türkçe özeti olmayan tanıtımda boş görünür
    const logos = Array.isArray(d?.images?.logos) ? d.images.logos : [];
    const logo = logos.find((l: any) => l?.iso_639_1 === "tr") || logos.find((l: any) => l?.iso_639_1 === "en");
    const ratio = Number(logo?.aspect_ratio) || 0;
    // Dik telefonda geniş görsel ekranı doldurmak için çok büyütülüp hem bulanıklaşıyor hem
    // kenarlardan kırpılıyor; orada dik afiş kullanılır. Sıra: TMDB'de yazısız (dilsiz) afiş,
    // fanart.tv'de yazısız afiş, sonra yazılı afiş (Türkçe, İngilizce, en son TMDB'nin ana afişi). En beğenilen, eşitse en büyük.
    const posters = (Array.isArray(d?.images?.posters) ? d.images.posters : [])
      .filter((x: any) => posterOk(x?.file_path) && Number(x?.width) >= 700)
      .sort((a: any, b: any) => (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0) || Number(b.width) - Number(a.width));
    const tmPoster = (lang: string | null) => posters.find((x: any) => (x.iso_639_1 || null) === lang)?.file_path || "";
    const tall = tmPoster(null) || fa?.tall || tmPoster("tr") || fa?.tallText || tmPoster("en") || posterOk(d?.poster_path);
    out.push({
      ...item,
      overview: item.overview.slice(0, 400),
      backdrop,
      tall,
      logo: fa?.logo || (logo && ratio >= 1 && ratio <= 12 ? posterOk(logo.file_path) : ""),
      tagline: String(d.tagline || "").slice(0, 140),
      genres: (d.genres || []).map((g: any) => String(g?.name || "")).filter(Boolean).slice(0, 3),
      runtime: Number(p.t === "movie" ? d.runtime : d.episode_run_time?.[0]) || 0,
      seasons: p.t === "tv" ? Number(d.number_of_seasons) || 0 : 0,
    });
    if (out.length >= HERO_MAX) break;
  }
  return { items: out, whole: !bad };
}

// ---------- HTTP ----------
export async function catalogApi(req: Request, url: URL, env: TmEnv, acc: ProfileStore, me: string): Promise<Response> {
  const p = url.pathname;
  const q = url.searchParams;
  try {
    if (p === "/api/continue") return await continueApi(req, env, acc, me);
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
    if (p === "/api/tmdb/torrents/parse") {
      if (req.method !== "POST") return json({ error: "Bulunamadı" }, 404);
      const t = readTorrentTarget(q);
      if ("error" in t) return json({ error: t.error }, 400);
      try {
        return await parsePostedTorrents(req, env, t);
      } catch (err) {
        if (err instanceof NoKey) throw err;
        console.error("torrent parse", err);
        return json({ error: "Torrent seçenekleri şu an alınamadı; biraz sonra tekrar dene." }, 502);
      }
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
    if (p === "/api/tmdb/torrents") {
      const t = readTorrentTarget(q);
      if ("error" in t) return json({ error: t.error }, 400);
      try {
        return json(await torrentOptions(env, t.type, t.id, t.season, t.episode), 200, "private, max-age=600");
      } catch (err) {
        if (err instanceof NoKey) throw err;
        console.error("torrentio", err);
        const detail = err instanceof Error ? err.message.slice(0, 200) : "";
        return json({ error: "Torrent seçenekleri şu an alınamadı; biraz sonra tekrar dene.", detail }, 502);
      }
    }
    if (p === "/api/tmdb/season") {
      const id = Number(q.get("id"));
      const sText = q.get("s") ?? "1";
      if (!Number.isInteger(id) || id <= 0 || id > 1e9) return json({ error: "Dizi bulunamadı" }, 400);
      const season = /^\d{1,3}$/.test(sText) ? Number(sText) : NaN;
      if (!Number.isInteger(season) || season < 0 || season > 100) return json({ error: "Sezon numarası geçersiz" }, 400);
      return json(await seasonEpisodes(env, id, season), 200, "private, max-age=3600");
    }
    if (p === "/api/tmdb/match") {
      const name = (q.get("name") || "").trim().slice(0, 300);
      const m = name ? await match(env, name) : null;
      return json(m || { item: null }, 200, "private, max-age=600");
    }
    if (p === "/api/tmdb/art") {
      const type = q.get("type");
      const id = Number(q.get("id"));
      if ((type !== "movie" && type !== "tv") || !Number.isInteger(id) || id <= 0 || id > 1e9) return json({ error: "Film bulunamadı" }, 400);
      return json(await art(env, type, id), 200, "private, max-age=86400");
    }
    if (p === "/api/tmdb/home") {
      const t = q.get("type") as Kind;
      const kind: Kind = KINDS.includes(t) ? t : "all";
      const h = await homeRows(env, kind);
      return json({ rows: h.rows }, 200, h.whole ? "private, max-age=900" : "no-store"); // eksik sayfa saklanmasın
    }
    if (p === "/api/tmdb/hero") {
      const t = q.get("type") as Kind;
      const kind: Kind = KINDS.includes(t) ? t : "all";
      const h = await heroItems(env, kind);
      return json({ items: h.items }, 200, h.whole ? "private, max-age=900" : "no-store");
    }
    if (p === "/api/tmdb/genres") return json(GENRES, 200, "private, max-age=86400");
    if (p === "/api/tmdb/discover") {
      const type = q.get("type");
      if (type !== "movie" && type !== "tv") return json({ error: "Kategori bulunamadı" }, 400);
      const genre = Number(q.get("genre"));
      if (genre !== 0 && !GENRES[type].some((g) => g.id === genre)) return json({ error: "Kategori bulunamadı" }, 400);
      const sort = (q.get("sort") || "pop") as Sort;
      if (!["pop", "top", "new"].includes(sort)) return json({ error: "Sıralama geçersiz" }, 400);
      const lang = q.get("lang");
      if (lang && lang !== "ja") return json({ error: "Dil geçersiz" }, 400);
      const pText = q.get("page") || "1";
      const page = /^\d{1,2}$/.test(pText) ? Number(pText) : 0;
      if (page < 1 || page > DISCOVER_PAGES) return json({ error: "Sayfa geçersiz" }, 400);
      return json(await discover(env, { type, genre, sort, lang: lang ? "ja" : undefined }, page), 200, "private, max-age=1800");
    }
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
