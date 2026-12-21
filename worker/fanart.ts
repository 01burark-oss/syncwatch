// Başlık logoları ve geniş arka plan görselleri için fanart.tv (asıl kaynak).
// Anahtar Cloudflare panelinde FANART_API_KEY adıyla gizli değişken olarak durur.
// Anahtar yoksa hiçbir şey yapılmaz; görseller TMDB'den gelir.
// Filmler TMDB kimliğiyle, diziler TheTVDB kimliğiyle sorulur. Sonuç R2'de
// (fanart/<movie|tv>-<kimlik>.json) bir hafta saklanır; anahtarlı ücretsiz
// hesapta yeni görseller zaten yaklaşık bir hafta gecikmeli gelir.
// Anahtar geçersizse ya da hak dolarsa bir saat hiç sorulmaz.

export type FanartEnv = { FANART_API_KEY?: string; FANART_BASE?: string; FILES?: R2Bucket };
// poster: dik afiş, yazısız olanı (tall) ya da yazılısı (tallText); ana sayfa tanıtımı dik telefonda kullanır.
export type FanartArt = { logo: string; backdrop: string; tall?: string; tallText?: string };

const API = "https://webservice.fanart.tv/v3/";
const DAY = 86400_000;
const TTL = 7 * DAY;
const MISS_TTL = 3 * DAY;
// fanart.tv logoları sabit tuvalde gelir: HD 800x310, eski 400x155.
export const FANART_LOGO_RATIO = 2.58;

type Saved = { a: FanartArt | null; t: number };
const mem = new Map<string, Saved>();
let blockedUntil = 0;

const hasKey = (env: FanartEnv) => !!String(env.FANART_API_KEY || "").trim();

// Yalnızca fanart.tv'nin kendi görsel sunucusundaki tam adresler kabul edilir.
export function fanartUrl(u: unknown): string {
  if (typeof u !== "string") return "";
  const s = u.trim().replace(/^http:\/\//, "https://");
  return /^https:\/\/assets\.fanart\.tv\/fanart\/[\w/.%-]{4,200}\.(png|jpe?g)$/i.test(s) ? s : "";
}

// Dil sırası: Türkçe, İngilizce, dilsiz. Aynı dilde en çok beğenilen; HD liste önce.
function pick(lists: unknown[], langs: string[]): string {
  for (const l of langs) {
    for (const list of lists) {
      const best = (Array.isArray(list) ? list : [])
        .filter((x: any) => String(x?.lang ?? "").trim() === l && fanartUrl(x?.url))
        .sort((a: any, b: any) => (parseInt(b?.likes, 10) || 0) - (parseInt(a?.likes, 10) || 0))[0];
      if (best) return fanartUrl((best as any).url);
    }
  }
  return "";
}

export function parseFanart(d: any, type: "movie" | "tv"): FanartArt | null {
  if (!d || typeof d !== "object") return null;
  const logo = type === "movie"
    ? pick([d.hdmovielogo, d.movielogo], ["tr", "en", "00", ""])
    : pick([d.hdtvlogo, d.clearlogo], ["tr", "en", "00", ""]);
  // Arka planlarda yazı olmaması iyi: dilsizler önce.
  const backdrop = pick([type === "movie" ? d.moviebackground : d.showbackground], ["00", "", "en", "tr"]);
  const posters = [type === "movie" ? d.movieposter : d.tvposter];
  const tall = pick(posters, ["00", ""]);
  const tallText = tall ? "" : pick(posters, ["tr", "en"]);
  return logo || backdrop || tall || tallText ? { logo, backdrop, tall, tallText } : null;
}

async function load(env: FanartEnv, k: string): Promise<Saved | null> {
  const ok = (s: Saved) => Date.now() - s.t < (s.a ? TTL : MISS_TTL);
  const m = mem.get(k);
  if (m && ok(m)) return m;
  const o = await env.FILES?.get(k).catch(() => null);
  if (!o) return null;
  try {
    const s = (await o.json()) as Saved;
    if (!ok(s)) return null;
    mem.set(k, s);
    return s;
  } catch { return null; }
}

async function save(env: FanartEnv, k: string, s: Saved) {
  mem.set(k, s);
  if (mem.size > 2000) mem.delete(mem.keys().next().value!);
  await env.FILES?.put(k, JSON.stringify(s), { httpMetadata: { contentType: "application/json" } }).catch(() => {});
}

// type "movie": id = TMDB kimliği. type "tv": id = TheTVDB kimliği.
// Hiçbir durumda hata fırlatmaz; bulamazsa ya da anahtar yoksa null döner.
export async function fanartArt(env: FanartEnv, type: "movie" | "tv", id: number | null | undefined): Promise<FanartArt | null> {
  if (!hasKey(env) || !id || !Number.isInteger(id) || id <= 0) return null;
  // v2: dik afişler eklendi; eski kayıtlarda yoktu.
  const k = `fanart/v2/${type}-${id}.json`;
  const s = await load(env, k);
  if (s) return s.a;
  if (Date.now() < blockedUntil) return null;
  try {
    const u = new URL((env.FANART_BASE || API) + (type === "movie" ? "movies/" : "tv/") + id);
    u.searchParams.set("api_key", String(env.FANART_API_KEY).trim());
    const res = await fetch(u, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      blockedUntil = Date.now() + 3600_000;
      return null;
    }
    if (res.status === 404) { await save(env, k, { a: null, t: Date.now() }); return null; }
    if (!res.ok) return null;
    const a = parseFanart(await res.json().catch(() => null), type);
    await save(env, k, { a, t: Date.now() });
    return a;
  } catch {
    return null;
  }
}
