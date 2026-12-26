// SyncWatch sunucusu (Cloudflare Workers).
//
//  /api/auth/*               -> giriş, kayıt, çıkış (bkz. auth.ts)
//  /ws?room=..[&create=1]     -> odanın Durable Object'ine WebSocket (oda yoksa create=1 ile açılır)
//  /api/room?code=..          -> oda var mı
//  /api/upload/*              -> R2'ye parça parça (multipart) yükleme
//  /api/files/<key>           -> R2'den indirme (Range destekli, kaldığı yerden devam)
//  /api/torrentfile?url=..    -> odaya eklenen .torrent linkinin içeriği (uygulama için)
//  /api/friends*, /api/push/* -> arkadaşlar, oda davetleri, bildirim abonelikleri
//  /api/ai/recs              -> yazıyla tarif edilen isteğe göre film önerisi (bkz. ai.ts)
//  /api/tmdb/*, /api/profile  -> film kataloğu, öneriler, beğenilenler (bkz. tmdb.ts)
//  /api/olcum[?u=ad]         -> bağlantı ölçümü: kaydet / kendinin ya da arkadaşının son kayıtları (bkz. olcum.ts)
//  /api/subsync?room=..       -> altyazı eşitleme: kısa ses parçasını Workers AI
//                                (Whisper) ile çözümler, konuşma zamanlarını döndürür
//  diğer her şey              -> web/ klasöründeki arayüz dosyaları
import { subsApi } from "./subfind";
import { aiRecs } from "./ai";
import { introApi } from "./intro";
import { aniskipApi } from "./aniskip";
import { catalogApi, cleanTm, type ProfileStore, type TmRef } from "./tmdb";
import { olcumApi, type OlcumStore } from "./olcum";
import { episodeCron, tvApi, type AiredStore, type FollowStore } from "./tvmaze";
import { DurableObject } from "cloudflare:workers";
import { SOON_MS } from "./friends";
import { Accounts, AuthUser, COOKIE, cleanPairCode, cleanRecoveryCode, cleanUsername, readToken, sessionCookie, sha256 } from "./auth";
export { Accounts };

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  ACCOUNTS: DurableObjectNamespace<Accounts>;
  // İsteğe bağlı: tanımlanırsa yeni hesap açmak için bu kod istenir.
  SIGNUP_CODE?: string;
  FILES?: R2Bucket;
  // Cloudflare Realtime TURN (isteğe bağlı). Panelden "secret" olarak eklenir.
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  // Workers AI (altyazı eşitleme). Ücretsiz günlük kota içinde kullanılır.
  AI?: Ai;
  // Android uygulamasına bildirim için Firebase hizmet hesabı (JSON, panelden "secret").
  FCM_SERVICE_ACCOUNT?: string;
  // Film kataloğu (TMDB) anahtarı; panelden gizli değişken olarak eklenir.
  TMDB_API_KEY?: string;
  // Ek altyazı kaynakları (ücretsiz hesap anahtarı); yoksa o kaynak atlanır.
  SUBDL_API_KEY?: string;
  SUBSOURCE_API_KEY?: string;
  TMDB_BASE?: string;
  // IMDb / Rotten Tomatoes / Metacritic puanları (OMDb, ücretsiz anahtar); yoksa puanlar görünmez.
  OMDB_API_KEY?: string;
  FANART_API_KEY?: string;
  // Trakt Client ID (yalnızca okuma, "bunu sevenler" ve çok izlenenler); yoksa öneriler yalnızca TMDB'den.
  TRAKT_CLIENT_ID?: string;
  // Trakt adresi; yalnızca yerel testte sahte sunucuya yönlendirmek için.
  TRAKT_BASE?: string;
  OMDB_BASE?: string;
  // AniList adresi; yalnızca yerel testte sahte sunucuya yönlendirmek için.
  ANILIST_BASE?: string;
  // Torrentio adresi; varsayılanı dış servis, yalnızca yerel testte değiştirilir.
  TORRENTIO_BASE?: string;
  // Dizi bölüm tarihleri (TVmaze, anahtarsız). Yalnızca yerel testte sahte sunucuya yönlendirilir.
  TVMAZE_BASE?: string;
  // Zamanlanmış görevin bildirimlerde kullandığı site adresi (varsayılan workers.dev adresi).
  SITE_URL?: string;
}

const MAX_NAME = 32;
const MAX_ROOM = 64;
const MAX_CHAT = 1000;
const MAX_MSG = 64 * 1024;
const MAX_SUB = 900 * 1024;          // altyazı (JSON) en fazla ~900 KB
const MAX_SYNC_AUDIO = 4 * 1024 * 1024; // eşitleme için ses parçası
const SYNC_PER_DAY = 120;            // oda başına günlük yapay zekâ eşitleme hakkı (her ses parçası bir hak; bir eşitleme 3-4 parça)
const REACTIONS = ["❤️", "😂", "😮", "😢", "😡", "👍", "🔥", "🍿"];
// Çak: aynı tepki filmin en çok 3 sn farklı anına, en çok 20 sn arayla; aynı emoji 30 sn'de bir.
const CAK_T = 3, CAK_MS = 20_000, CAK_WAIT = 30_000;
const LEAN_MS = 20_000; // omzuna yaslanma en çok bu kadar sürer
const MAX_FILE = 5 * 1024 ** 3; // 5 GB
const PART_SIZE = 5 * 1024 * 1024; // 5 MB (R2 alt sınırı); son parça hariç hepsi bu boyutta
const GRACE_MS = 15_000;     // bağlantısı kopan bu kadar beklenir; dönerse film hiç durmaz
const FIRST_MS = 180_000; // ilk başlangıçta "Hazırım" bu kadar sonra eskir (web/birlikte.js ILK_MS ile aynı)
const RESUME_LEAD_MS = 1500; // takılma bitince herkes aynı anda başlasın diye kısa pay
const MAX_HISTORY = 200;     // saklanan son sohbet mesajı sayısı
const MAX_HISTORY_CHARS = 60_000;
const MAX_LIST = 100;        // izleme listesi + geçmiş
const MAX_TITLE = 120;

function cleanText(s: unknown, max: number): string {
  if (typeof s !== "string") return "";
  return [...s.trim()].slice(0, max).join("");
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "x-content-type-options": "nosniff" } });

export default {
  // Saatlik: takip edilen dizilerde yeni bölüm çıktı mı? (wrangler.jsonc "triggers")
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(episodeCron(env, accounts(env) as unknown as AiredStore).catch((err) => console.error("bolum", err)));
  },

  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/healthz") return new Response("ok");

    if (url.pathname.startsWith("/api/auth/")) {
      let res: Response;
      try {
        res = await authApi(req, url, env);
      } catch (err) {
        console.error("auth", err);
        res = json({ error: "Sunucu hatası" }, 500);
      }
      // Oturum anahtarı ya da kurtarma kodu taşıyan yanıtlar hiçbir yerde saklanmasın.
      res.headers.set("cache-control", "no-store");
      res.headers.set("x-content-type-options", "nosniff");
      return res;
    }

    // Davet bildirimindeki "10 dakikaya": uygulama kapalıyken gelir, oturum yerine davete
    // özel tek kullanımlık anahtar taşır (friends.ts inviteReply).
    if (url.pathname === "/api/davet/cevap" && req.method === "POST") {
      try {
        return await davetCevap(req, url, env, ctx);
      } catch (err) {
        console.error("davet", err);
        return json({ error: "Sunucu hatası" }, 500);
      }
    }

    // Bundan sonrası (oda bağlantısı, dosyalar, ses, altyazı) giriş ister.
    const isApi = url.pathname === "/ws" || url.pathname.startsWith("/api/");
    const who = isApi ? await currentUser(req, url, env) : null;
    if (isApi && !who) return json({ error: "Giriş yapman gerekiyor", auth: false }, 401);

    if (url.pathname === "/ws") {
      const room = cleanText(url.searchParams.get("room"), MAX_ROOM);
      const name = cleanText(who!.name, MAX_NAME);
      if (!room || !name) return new Response("room ve name gerekli", { status: 400 });
      if (req.headers.get("Upgrade") !== "websocket") return new Response("WebSocket bekleniyor", { status: 426 });
      const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
      const fwd = new URL(req.url);
      fwd.searchParams.set("room", room);
      fwd.searchParams.set("name", name);
      fwd.searchParams.set("uid", who!.user);
      fwd.searchParams.set("origin", url.origin);
      fwd.searchParams.delete("token");
      return stub.fetch(new Request(fwd, req));
    }

    if (url.pathname === "/api/ice") return iceServers(env);

    // Oda var mı? Yanlış yazılan kodla yeni oda açılmasın diye katılmadan önce sorulur.
    if (url.pathname === "/api/room") {
      const room = cleanText(url.searchParams.get("code"), MAX_ROOM);
      if (!room) return json({ error: "Oda kodu gerekli" }, 400);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
      return json({ exists: await stub.exists() });
    }

    // Hata ayıklama: odada son aktarım hatalarının kısa kaydı (kişisel veri yok).
    if (url.pathname === "/api/diag") {
      const room = cleanText(url.searchParams.get("room"), MAX_ROOM);
      if (!room) return json({ error: "room gerekli" }, 400);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(room)) as any;
      return json({ diag: await stub.getDiag() });
    }

    if (url.pathname === "/api/friends" || url.pathname.startsWith("/api/friends/") || url.pathname.startsWith("/api/push/")) {
      try {
        return await socialApi(req, url, env, who!);
      } catch (err) {
        console.error("friends", err);
        return json({ error: "Sunucu hatası" }, 500);
      }
    }

    if (url.pathname === "/api/olcum") {
      try {
        return await olcumApi(req, url, accounts(env) as unknown as OlcumStore, who!);
      } catch (err) {
        console.error("olcum", err);
        return json({ error: "Sunucu hatası" }, 500);
      }
    }

    if (url.pathname === "/api/subsync" && req.method === "POST") {
      try {
        return await subSync(req, url, env);
      } catch (err) {
        console.error("subsync", err);
        return json({ error: "Eşitleme şu an yapılamadı" }, 500);
      }
    }

    if (url.pathname === "/api/ai/recs" && req.method === "POST") {
      return aiRecs(req, env, accounts(env) as unknown as ProfileStore, who!.user);
    }

    if (url.pathname.startsWith("/api/tv/") || url.pathname === "/api/follow") {
      return tvApi(req, url, env, accounts(env) as unknown as FollowStore, who!.user);
    }

    if (url.pathname.startsWith("/api/tmdb/") || url.pathname === "/api/profile" || url.pathname === "/api/continue") {
      return catalogApi(req, url, env, accounts(env) as unknown as ProfileStore, who!.user);
    }

    if (url.pathname === "/api/torrentfile") return torrentFile(url);
    if (url.pathname.startsWith("/api/subs/") && req.method === "GET") {
      try {
        return await subsApi(req, url, { subdl: env.SUBDL_API_KEY, subsource: env.SUBSOURCE_API_KEY });
      } catch (err) {
        console.error("subs", err);
        return json({ error: "Altyazı araması şu an yapılamadı" }, 500);
      }
    }

    if (url.pathname === "/api/aniskip" && req.method === "GET") {
      if (!env.FILES) return json({ error: "Depolama ayarlı değil" }, 503);
      try {
        return await aniskipApi(url, env.FILES);
      } catch (err) {
        console.error("aniskip", err);
        return json({ found: false, error: "Şu an sorulamadı" }, 502);
      }
    }

    if (url.pathname === "/api/intro") {
      if (!env.FILES) return json({ error: "Depolama ayarlı değil" }, 503);
      try {
        return await introApi(req, url, env.FILES);
      } catch (err) {
        console.error("intro", err);
        return json({ error: "Sunucu hatası" }, 500);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      if (!env.FILES) return json({ error: "Depolama ayarlı değil" }, 503);
      try {
        return await api(req, url, env, env.FILES, who!.name);
      } catch (err) {
        console.error(err);
        return json({ error: "Sunucu hatası" }, 500);
      }
    }

    return new Response("Bulunamadı", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

// ---------- Giriş ----------
const accounts = (env: Env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName("all"));

// Her istekte hesap nesnesine gitmemek için oturumları kısa süre bellekte tut.
const authCache = new Map<string, { u: AuthUser; until: number }>();
async function currentUser(req: Request, url: URL, env: Env): Promise<AuthUser | null> {
  const token = readToken(req, url);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const h = await sha256(token);
  const c = authCache.get(h);
  if (c && c.until > Date.now()) return c.u;
  const u = await accounts(env).check(h);
  if (u) {
    if (authCache.size > 500) authCache.clear();
    authCache.set(h, { u, until: Date.now() + 60_000 });
  }
  return u;
}

async function authApi(req: Request, url: URL, env: Env): Promise<Response> {
  const p = url.pathname;
  const signupCode = !!env.SIGNUP_CODE;

  if (p === "/api/auth/me") {
    const u = await currentUser(req, url, env);
    if (!u) return json({ ok: false, signupCode }, 401);
    // Uygulama her açılışta sorar: çerezin ömrü de baştan başlasın (sunucudaki oturum
    // kullanıldıkça uzuyor, çerez bir yıl dolunca silinmesin).
    const token = readToken(req, url);
    const fromCookie = (req.headers.get("Cookie") || "").includes(`${COOKIE}=${token}`);
    const res = json({ ok: true, name: u.name });
    if (fromCookie) res.headers.set("set-cookie", sessionCookie(token, url));
    return res;
  }

  if (p === "/api/auth/logout" && req.method === "POST") {
    const token = readToken(req, url);
    if (/^[a-f0-9]{64}$/.test(token)) {
      const h = await sha256(token);
      authCache.delete(h);
      await accounts(env).logout(h);
    }
    return new Response(JSON.stringify({ ok: true }), {
      headers: { "content-type": "application/json", "set-cookie": sessionCookie("", url) },
    });
  }

  if ((p === "/api/auth/login" || p === "/api/auth/register") && req.method === "POST") {
    let body: { name?: unknown; password?: unknown; code?: unknown };
    try { body = await req.json(); } catch { return json({ error: "Eksik bilgi" }, 400); }
    const name = cleanUsername(body.name);
    const password = typeof body.password === "string" ? body.password : "";
    const register = p === "/api/auth/register";
    if (!name) return json({ error: register ? "Kullanıcı adı 3-24 karakter olmalı (harf, rakam, . _ -)" : "Kullanıcı adı ya da şifre yanlış" }, 400);
    if (password.length < (register ? 6 : 1) || password.length > 200) {
      return json({ error: register ? "Şifre en az 6 karakter olmalı" : "Şifreni yaz" }, 400);
    }
    if (register && env.SIGNUP_CODE && String(body.code ?? "").trim() !== env.SIGNUP_CODE) {
      return json({ error: "Kayıt kodu yanlış" }, 403);
    }
    const r = register ? await accounts(env).register(name, password) : await accounts(env).login(name, password);
    if (!r.ok) return json({ error: r.error }, r.status);
    return new Response(JSON.stringify({ ok: true, name: r.name, token: r.token, recovery: "recovery" in r ? r.recovery : undefined }), {
      headers: { "content-type": "application/json", "set-cookie": sessionCookie(r.token, url) },
    });
  }

  // Şifremi unuttum: kullanıcı adı + kurtarma kodu + yeni şifre.
  if (p === "/api/auth/reset" && req.method === "POST") {
    let body: { name?: unknown; password?: unknown; code?: unknown };
    try { body = await req.json(); } catch { return json({ error: "Eksik bilgi" }, 400); }
    const name = cleanUsername(body.name);
    const code = cleanRecoveryCode(body.code);
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 6 || password.length > 200) return json({ error: "Yeni şifre en az 6 karakter olmalı" }, 400);
    if (!name || !code) return json({ error: "Kullanıcı adı ya da kurtarma kodu yanlış" }, 400);
    const r = await accounts(env).reset(name, code, password);
    if (!r.ok) return json({ error: r.error }, r.status);
    for (const h of r.dropped) authCache.delete(h);
    return new Response(JSON.stringify({ ok: true, name: r.name, token: r.token, recovery: r.recovery }), {
      headers: { "content-type": "application/json", "set-cookie": sessionCookie(r.token, url) },
    });
  }

  // TV'ye telefonla giriş: TV kod alır ve bekler, telefon onaylar.
  if (p === "/api/auth/tv/start" && req.method === "POST") {
    const r = await accounts(env).pairStart();
    return r ? json({ ok: true, ...r }) : json({ error: "Şu an kod verilemiyor, biraz sonra dene." }, 503);
  }
  if (p === "/api/auth/tv/poll" && req.method === "POST") {
    let body: { code?: unknown; secret?: unknown };
    try { body = await req.json(); } catch { return json({ error: "Eksik bilgi" }, 400); }
    const code = cleanPairCode(body.code);
    const secret = typeof body.secret === "string" && /^[a-f0-9]{48}$/.test(body.secret) ? body.secret : "";
    if (!code || !secret) return json({ ok: false, state: "gone" }, 400);
    const r = await accounts(env).pairPoll(code, secret);
    if (r.state !== "ok") return json({ ok: false, state: r.state }, r.state === "gone" ? 410 : 200);
    return new Response(JSON.stringify({ ok: true, name: r.name, token: r.token }), {
      headers: { "content-type": "application/json", "set-cookie": sessionCookie(r.token, url) },
    });
  }
  if (p === "/api/auth/tv/approve" && req.method === "POST") {
    const u = await currentUser(req, url, env);
    if (!u) return json({ error: "Önce bu cihazda giriş yap.", auth: false }, 401);
    let body: { code?: unknown };
    try { body = await req.json(); } catch { return json({ error: "Eksik bilgi" }, 400); }
    const code = cleanPairCode(body.code);
    if (!code) return json({ error: "Kod 6 karakter olmalı." }, 400);
    const ok = await accounts(env).pairApprove(code, u.user);
    return ok ? json({ ok: true }) : json({ error: "Kod bulunamadı ya da süresi doldu. TV'deki kodu kontrol et." }, 404);
  }

  // Oturumu açık cihazdan yeni kurtarma kodu al (eskisi geçersiz olur).
  if (p === "/api/auth/recovery" && req.method === "POST") {
    const u = await currentUser(req, url, env);
    if (!u) return json({ error: "Giriş yapman gerekiyor", auth: false }, 401);
    const recovery = await accounts(env).recoveryNew(u.user);
    return recovery ? json({ ok: true, recovery }) : json({ error: "Hesap bulunamadı" }, 404);
  }

  return json({ error: "Bulunamadı" }, 404);
}

// ---------- Torrent ----------
// Odaya eklenen torrent kaynağı: magnet linki ya da .torrent dosyasının adresi.
// Sunucu yalnızca linki saklar; indirmeyi herkes kendi cihazında yapar.
const MAX_TORRENT_LINK = 4096;
const MAX_TORRENT_FILE = 3 * 1024 * 1024;

function cleanTorrentLink(v: unknown): string {
  const raw = typeof v === "string" ? v.trim() : "";
  if (!raw || raw.length > MAX_TORRENT_LINK) return "";
  if (/^magnet:\?/i.test(raw)) {
    return /[?&]xt=urn:bt(ih:([a-f0-9]{40}|[a-z2-7]{32})|mh:[a-f0-9]{68})(&|$)/i.test(raw) ? raw : "";
  }
  let u: URL;
  try { u = new URL(raw); } catch { return ""; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "";
  return u.href;
}

// Android uygulaması .torrent dosyasını buradan alır (uygulamadaki indirici
// https konuşmuyor, sayfa da başka siteden dosya okuyamıyor). Yalnızca gerçek
// bir .torrent dosyası (küçük, bencode sözlüğü) geri verilir.
async function torrentFile(url: URL): Promise<Response> {
  const link = cleanTorrentLink(url.searchParams.get("url"));
  if (!link || /^magnet:/i.test(link)) return json({ error: "Geçersiz link" }, 400);
  let res: Response;
  try {
    res = await fetch(link, { redirect: "follow", headers: { accept: "application/x-bittorrent, */*" } });
  } catch {
    return json({ error: "Torrent dosyasına ulaşılamadı" }, 502);
  }
  if (!res.ok || !res.body) return json({ error: "Torrent dosyasına ulaşılamadı" }, 502);
  if (Number(res.headers.get("content-length") || 0) > MAX_TORRENT_FILE) return json({ error: "Bu bir torrent dosyası değil" }, 415);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_TORRENT_FILE) {
      await reader.cancel().catch(() => {});
      return json({ error: "Bu bir torrent dosyası değil" }, 415);
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { buf.set(c, at); at += c.byteLength; }
  // bencode sözlüğü "d" ile başlar, "e" ile biter ve içinde "4:info" geçer.
  const head = new TextDecoder("latin1").decode(buf.subarray(0, Math.min(size, 65536)));
  if (size < 50 || buf[0] !== 0x64 || buf[size - 1] !== 0x65 || !(head.includes("4:info") || size > 65536)) {
    return json({ error: "Bu bir torrent dosyası değil" }, 415);
  }
  return new Response(buf, { headers: { "content-type": "application/x-bittorrent", "cache-control": "private, max-age=300" } });
}

// ---------- Arkadaşlar ve bildirimler ----------
async function davetCevap(req: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { k?: unknown } | null;
  const k = typeof body?.k === "string" ? body.k : "";
  if (!/^[a-f0-9]{48}$/.test(k)) return json({ error: "Eksik bilgi" }, 400);
  const acc = accounts(env);
  const r = (await acc.inviteReply(k)) as { ok: boolean; error?: string; status?: number; again?: boolean; id: string; name: string; from: string; room: string };
  if (!r.ok) return json({ error: r.error }, r.status || 400);
  if (!r.again) {
    // Bildirim düğmesinin yanıtı bekletilmesin: haber arkada gider.
    ctx.waitUntil(Promise.allSettled([
      env.ROOMS.get(env.ROOMS.idFromName(r.room)).comingSoon(r.id, r.name),
      acc.replyNotify(r.from, r.id, r.name, r.room, url.origin),
    ]));
  }
  return json({ ok: true });
}

async function socialApi(req: Request, url: URL, env: Env, who: AuthUser): Promise<Response> {
  const p = url.pathname;
  const acc = accounts(env);
  const id = who.user;
  const out = (r: { ok: boolean; error?: string; status?: number }) =>
    r.ok ? json(r) : json({ error: r.error }, r.status || 400);

  if (p === "/api/friends" && req.method === "GET") {
    const r = (await acc.friendsList(id)) as any;
    // "Şu an odada" bilgisini odanın kendisine doğrulat: oda uykuya geçtiyse
    // ya da bağlantı sessizce koptuysa eski kayıt görünmesin.
    await Promise.all((r.friends as { name: string; room: string }[]).map(async (f) => {
      if (!f.room) return;
      const fid = f.name.toLocaleLowerCase("tr");
      const here = await env.ROOMS.get(env.ROOMS.idFromName(f.room)).hasUser(fid).catch(() => false);
      if (!here) { await acc.setWhere(fid, "", f.room); f.room = ""; }
    }));
    // Android uygulaması bildirimleri sunucuda ayarlı mı?
    r.fcm = !!env.FCM_SERVICE_ACCOUNT;
    return json(r);
  }
  if (p === "/api/push/key" && req.method === "GET") return out(await acc.pushKey());
  if (req.method !== "POST") return json({ error: "Bulunamadı" }, 404);

  let body: any;
  try { body = await req.json(); } catch { body = {}; }
  const name = cleanUsername(body?.name);
  const room = cleanText(body?.room, MAX_ROOM);

  switch (p) {
    case "/api/friends/add":
      if (!name) return json({ error: "Kullanıcı adını yaz" }, 400);
      return out(await acc.friendAdd(id, name, url.origin));
    case "/api/friends/answer":
      if (!name) return json({ error: "Eksik bilgi" }, 400);
      return out(await acc.friendAnswer(id, name, !!body.accept, url.origin));
    case "/api/friends/remove":
      if (!name) return json({ error: "Eksik bilgi" }, 400);
      return out(await acc.friendRemove(id, name));
    case "/api/friends/invite": {
      if (!name || !room) return json({ error: "Eksik bilgi" }, 400);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
      if (!(await stub.exists())) return json({ error: "Oda bulunamadı" }, 404);
      return out(await acc.friendInvite(id, name, room, url.origin));
    }
    case "/api/friends/dismiss":
      if (!room) return json({ error: "Eksik bilgi" }, 400);
      return out(await acc.inviteDismiss(id, room));
    case "/api/push/subscribe":
      return out(await acc.pushSubscribe(id, body));
    case "/api/push/unsubscribe":
      return out(await acc.pushUnsubscribe(id, String(body?.endpoint || "")));
    case "/api/push/fcm":
      return out(await acc.fcmRegister(id, String(body?.token || "")));
    case "/api/push/fcm-off":
      return out(await acc.fcmUnregister(id, String(body?.token || "")));
    case "/api/push/test":
      return out(await acc.pushTest(id, url.origin));
  }
  return json({ error: "Bulunamadı" }, 404);
}

// ---------- ICE / TURN ----------
// Telefon şebekeleri gibi doğrudan bağlantıya izin vermeyen ağlarda ses ve
// dosya aktarımı TURN sunucusu üzerinden geçer. Anahtar tanımlı değilse
// yalnızca STUN döner.
const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];

async function iceServers(env: Env): Promise<Response> {
  if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) {
    try {
      const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ ttl: 86400 }),
      });
      if (res.ok) {
        const data = (await res.json()) as { iceServers: unknown };
        const list = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
        return json({ iceServers: list, turn: true });
      }
      console.error("TURN", res.status, await res.text());
    } catch (err) {
      console.error("TURN", err);
    }
  }
  return json({ iceServers: STUN, turn: false });
}

// ---------- Altyazı eşitleme (Workers AI) ----------
// Tarayıcı videodan ~45 sn'lik ses parçası (16 kHz mono WAV) gönderir; Whisper
// konuşmanın zamanlarını çıkarır. Hizalamayı tarayıcı yapar. Video sunucuya
// gelmez, ses parçası saklanmaz.
type Span = { start: number; end: number };

async function subSync(req: Request, url: URL, env: Env): Promise<Response> {
  if (!env.AI) return json({ error: "Yapay zekâ ayarlı değil" }, 503);
  const room = cleanText(url.searchParams.get("room"), MAX_ROOM);
  if (!room) return json({ error: "Oda gerekli" }, 400);
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_SYNC_AUDIO) return json({ error: "Ses parçası çok büyük" }, 413);
  const buf = await req.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > MAX_SYNC_AUDIO) return json({ error: "Ses parçası geçersiz" }, 400);

  const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
  if (!(await stub.takeSyncToken())) return json({ error: "Bugünlük otomatik eşitleme hakkı doldu", limit: true }, 429);

  const bytes = new Uint8Array(buf);
  let words: Span[] = [];
  let segments: Span[] = [];
  try {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const out: any = await env.AI.run("@cf/openai/whisper-large-v3-turbo" as any, { audio: btoa(bin), vad_filter: true } as any);
    for (const seg of out?.segments || []) {
      segments.push({ start: Number(seg.start), end: Number(seg.end) });
      for (const w of seg.words || []) words.push({ start: Number(w.start), end: Number(w.end) });
    }
  } catch (err) {
    console.error("whisper-turbo", err);
    try {
      const out: any = await env.AI.run("@cf/openai/whisper" as any, { audio: [...bytes] } as any);
      for (const w of out?.words || []) words.push({ start: Number(w.start), end: Number(w.end) });
    } catch (err2) {
      console.error("whisper", err2);
      const msg = String(err2);
      const quota = /quota|limit|exceed|429|neuron/i.test(msg);
      return json({ error: quota ? "Yapay zekâ günlük kotası doldu" : "Yapay zekâ şu an yanıt vermiyor", limit: quota }, quota ? 429 : 502);
    }
  }
  const ok = (x: Span) => Number.isFinite(x.start) && Number.isFinite(x.end) && x.end >= x.start;
  return json({ words: words.filter(ok), segments: segments.filter(ok) });
}

// ---------- R2 ----------
async function api(req: Request, url: URL, env: Env, bucket: R2Bucket, by: string): Promise<Response> {
  const p = url.pathname;

  // Yeni yükleme başlat
  if (p === "/api/upload/start" && req.method === "POST") {
    const body = (await req.json()) as { room?: string; name?: string; size?: number };
    const room = cleanText(body.room, MAX_ROOM);
    const name = cleanText(body.name, 200).replace(/[\/\\]/g, "_");
    const size = Number(body.size);
    if (!room || !name || !(size > 0)) return json({ error: "Eksik bilgi" }, 400);
    if (size > MAX_FILE) return json({ error: "Dosya 5 GB'tan büyük olamaz" }, 413);
    const key = `${encodeURIComponent(room)}/${crypto.randomUUID()}/${name}`;
    const up = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: guessType(name) } });
    return json({ key, uploadId: up.uploadId, partSize: PART_SIZE });
  }

  // Bir parçayı yükle
  if (p === "/api/upload/part" && req.method === "PUT") {
    const key = url.searchParams.get("key") || "";
    const uploadId = url.searchParams.get("uploadId") || "";
    const n = Number(url.searchParams.get("n"));
    if (!key || !uploadId || !(n >= 1 && n <= 10000) || !req.body) return json({ error: "Eksik bilgi" }, 400);
    const up = bucket.resumeMultipartUpload(key, uploadId);
    try {
      const part = await up.uploadPart(n, req.body);
      return json({ partNumber: part.partNumber, etag: part.etag });
    } catch (err) {
      // Yarım kalan yüklemenin süresi dolmuş: istemci baştan başlasın (404).
      if (/does not exist|NoSuchUpload|10024/i.test(String(err))) return json({ error: "Yükleme bulunamadı" }, 404);
      throw err;
    }
  }

  // Yüklemeyi bitir ve odaya duyur
  if (p === "/api/upload/complete" && req.method === "POST") {
    const body = (await req.json()) as {
      room?: string; key?: string; uploadId?: string; by?: string;
      parts?: { partNumber: number; etag: string }[];
    };
    const room = cleanText(body.room, MAX_ROOM);
    const key = body.key || "";
    if (!room || !key.startsWith(encodeURIComponent(room) + "/") || !body.uploadId || !Array.isArray(body.parts)) {
      return json({ error: "Eksik bilgi" }, 400);
    }
    const parts = [...body.parts].sort((a, b) => a.partNumber - b.partNumber);
    let obj: R2Object;
    try {
      obj = await bucket.resumeMultipartUpload(key, body.uploadId).complete(parts);
    } catch (err) {
      if (!/does not exist|NoSuchUpload|10024/i.test(String(err))) throw err;
      // Önceki istek yüklemeyi bitirmiş ama yanıtı istemciye ulaşmamış olabilir.
      const done = await bucket.head(key);
      if (!done) return json({ error: "Yükleme bulunamadı" }, 404);
      obj = done;
    }
    const name = key.split("/").slice(2).join("/");
    const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
    const old = await stub.setShared({ key, name, size: obj.size, by: cleanText(by, MAX_NAME) });
    if (old && old !== key) await bucket.delete(old).catch(() => {});
    return json({ ok: true, size: obj.size });
  }

  if (p === "/api/upload/abort" && req.method === "POST") {
    const body = (await req.json()) as { key?: string; uploadId?: string };
    if (body.key && body.uploadId) await bucket.resumeMultipartUpload(body.key, body.uploadId).abort().catch(() => {});
    return json({ ok: true });
  }

  // Dosyayı indir (Range destekli)
  if (p.startsWith("/api/files/") && (req.method === "GET" || req.method === "HEAD")) {
    let key: string;
    try { key = decodeURIComponent(p.slice("/api/files/".length)); } catch { return new Response("Dosya bulunamadı", { status: 404 }); }
    let obj: R2Object | R2ObjectBody | null;
    try {
      obj = await bucket.get(key, { range: req.headers });
    } catch (err) {
      // Dosyanın dışında kalan aralık (ör. boyuttan büyük başlangıç): 500 yerine 416.
      if (!/range/i.test(String(err))) throw err;
      const head = await bucket.head(key);
      if (!head) return new Response("Dosya bulunamadı", { status: 404 });
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${head.size}` } });
    }
    if (!obj) return new Response("Dosya bulunamadı", { status: 404 });
    const askedStart = /^bytes=(\d+)-/.exec(req.headers.get("range") || "");
    if (askedStart && Number(askedStart[1]) >= obj.size) {
      if ("body" in obj) obj.body.cancel().catch(() => {});
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${obj.size}` } });
    }
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set("etag", obj.httpEtag);
    headers.set("accept-ranges", "bytes");
    headers.set("cache-control", "private, max-age=0");
    let status = 200;
    const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined;
    // "bytes=-N" (son N bayt) R2'de suffix olarak gelir; eskiden 200 + tam boy
    // yazılıp yalnızca son kısım gönderiliyordu (bozuk yanıt).
    const offset = r && r.offset !== undefined ? r.offset : r && r.suffix !== undefined ? Math.max(0, obj.size - r.suffix) : undefined;
    if (req.headers.has("range") && r && offset !== undefined) {
      const len = Math.min(r.length ?? obj.size - offset, obj.size - offset);
      headers.set("content-range", `bytes ${offset}-${offset + len - 1}/${obj.size}`);
      headers.set("content-length", String(len));
      status = 206;
    } else {
      headers.set("content-length", String(obj.size));
    }
    return new Response(req.method === "HEAD" ? null : (obj as R2ObjectBody).body, { status, headers });
  }

  return json({ error: "Bulunamadı" }, 404);
}

function guessType(name: string): string {
  const ext = (name.split(".").pop() || "").toLowerCase();
  return (
    { mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", mov: "video/quicktime", srt: "text/plain", vtt: "text/vtt" } as Record<string, string>
  )[ext] || "application/octet-stream";
}

async function netTag(req: Request, salt: string): Promise<string> {
  const ip = req.headers.get("CF-Connecting-IP");
  if (!ip) return "";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + "|" + ip));
  return [...new Uint8Array(buf).slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- Oda ----------
// next: birlikte seçilmiş sıradaki bölüm (web/siradaki.js); yalnızca adı ve boyu, isteğe bağlı.
type FileInfo = { name: string; size: number; duration: number; next?: { name: string; size: number } };
type Shared = { key: string; name: string; size: number; by: string };
// net: aynı ağdan bağlananları (ör. aynı odada iki cihaz) fark etmek için IP'nin
// odaya özel kısa özeti. IP'nin kendisi saklanmaz ve paylaşılmaz.
// uid: hesabın kimliği (küçük harfli kullanıcı adı); arkadaşlara "odada" bilgisi ve
// sohbet bildirimi için. origin: bildirimlerde kullanılacak site adresi.
// cid: sekmenin kalıcı kimliği. Bağlantı kısa süreliğine kopup geri gelince aynı
// kişi olduğu buradan anlaşılır (oda kimliği, dosyası ve sesli sohbeti korunur).
type Attachment = { id: string; name: string; file: FileInfo | null; voice?: boolean; cam?: boolean; net?: string; cid?: string; uid?: string; origin?: string };
// Bağlantısı kopmuş ama henüz "ayrıldı" sayılmayan kişi.
type Ghost = { att: Attachment; until: number; leftAt: number; pos: number };
// k: istemcinin ürettiği mesaj kimliği (isteğe bağlı); yeniden yollanan mesaj iki kez yazılmaz.
type ChatMsg = { from: string; text: string; time: number; k?: string };
type ListItem = { id: string; title: string; by: string; t: number; done?: number; tm?: TmRef };
type PlayState = { playing: boolean; position: number; serverTime: number; touched: boolean };
// film: altyazının ait olduğu yapım ("tt0133093" ya da "tt0944947:1:3"); otomatik altyazı buna bakar.
// assz: .ass metni (gzip + base64), gerçek haliyle çizilir. embed: altyazı videonun
// (MKV) içindeki bir izdir; herkes kendi videosundan okur, içerik gönderilmez.
type SubEmbed = { n: number; kind: "ass" | "srt"; lang: string; name: string };
type SubState = { name: string; data: string; by: string; offset: number; film?: string; assz?: string; embed?: SubEmbed };
type LinkState = { url: string; by: string };
// file: torrentte birden fazla video varsa birlikte izlenecek olan.
type TorrentState = { url: string; by: string; file: { name: string; size: number } | null };

export class Room extends DurableObject<Env> {
  private play: PlayState = { playing: false, position: 0, serverTime: Date.now(), touched: false };
  private shared: Shared | null = null;
  private sub: SubState | null = null;
  // Otomatik altyazıyı şu an kim arıyor (iki kişi aynı anda eklemesin).
  private subAutoClaim: { film: string; id: string; at: number } | null = null;
  private link: LinkState | null = null;
  private torrent: TorrentState | null = null;
  private created = false;
  private ghosts: Record<string, Ghost> = {};
  private chat: ChatMsg[] = [];
  private list: ListItem[] = [];
  // Geçici durumlar (kalıcı değil): biri takıldığı için bekleme, "hazır mısın" sorusu.
  private hold: { id: string; name: string; buf?: boolean; eta?: number } | null = null;
  // first: film bu odada ilk kez başlayacak; at: kimin ne zaman hazır dediği (eskiyen düşer).
  private ask: { id: string; name: string; ok: string[]; first?: boolean; at?: Record<string, number> } | null = null;
  // Bu odada oynamış dosyalar ("boyut|ad"); açık olanların hiçbiri yoksa film ilk kez başlayacak demektir.
  private played: string[] = [];
  private roomName = "";
  // Odaya en son ne zaman girdikleri: kimlik -> zaman. Odada olmayan arkadaşa
  // sohbet bildirimi göndermek için.
  private seen: Record<string, number> = {};
  private lastChatPush = 0;
  // Çak: kişi başı son emoji tepkisi (yalnız bellekte; nesne uyuyunca silinmesi sorun değil).
  private reacts = new Map<string, { emoji: string; t: number; at: number }>();
  private cakAt = new Map<string, number>(); // emoji -> son çak (aynı emoji için 30 sn bekleme)
  // Omzuna yaslan: 20 sn sonra kendiliğinden kapatma zamanlayıcıları (kişi başı).
  private leanT = new Map<string, ReturnType<typeof setTimeout>>();
  // Davete "10 dakikaya" diyenler: kimlik -> ad ve beklenen varış (bkz. comingSoon).
  private soon: Record<string, { name: string; at: number }> = {};
  private accounts() { return this.env.ACCOUNTS.get(this.env.ACCOUNTS.idFromName("all")); }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Oda uykuya geçip uyanınca durumu kalıcı depodan geri yükle.
    ctx.blockConcurrencyWhile(async () => {
      this.play = (await ctx.storage.get<PlayState>("play")) ?? this.play;
      this.hold = (await ctx.storage.get<Room["hold"]>("hold")) ?? null;
      this.ask = (await ctx.storage.get<Room["ask"]>("ask")) ?? null;
      this.played = (await ctx.storage.get<string[]>("played")) ?? [];
      this.shared = (await ctx.storage.get<Shared>("shared")) ?? null;
      this.sub = (await ctx.storage.get<SubState>("sub")) ?? null;
      this.link = (await ctx.storage.get<LinkState>("link")) ?? null;
      this.torrent = (await ctx.storage.get<TorrentState>("torrent")) ?? null;
      this.created = (await ctx.storage.get<boolean>("created")) ?? false;
      this.ghosts = (await ctx.storage.get<Record<string, Ghost>>("ghosts")) ?? {};
      this.chat = (await ctx.storage.get<ChatMsg[]>("chat")) ?? [];
      this.list = (await ctx.storage.get<ListItem[]>("list")) ?? [];
      this.roomName = (await ctx.storage.get<string>("roomName")) ?? "";
      this.soon = (await ctx.storage.get<Room["soon"]>("soon")) ?? {};
      this.seen = (await ctx.storage.get<Record<string, number>>("seen")) ?? {};
    });
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const name = url.searchParams.get("name") || "?";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // Oda yalnızca "Yeni oda oluştur" ile açılır. Olmayan bir koda bağlanan
    // (ör. yanlış yazılmış kod) "noroom" alır ve bağlantı kapanır.
    if (!(await this.exists())) {
      if (url.searchParams.get("create") !== "1") {
        server.accept();
        this.sendTo(server, { type: "noroom" });
        try { server.close(4404, "noroom"); } catch {}
        return new Response(null, { status: 101, webSocket: client });
      }
    }
    if (!this.created) {
      this.created = true;
      await this.ctx.storage.put("created", true);
    }
    // Aynı sekme geri mi geldi? Kopmuş sayılan kaydı ya da hâlâ açık görünen eski
    // bağlantısı varsa kimliği, dosyası ve sesli sohbeti korunur; "katıldı" yazılmaz.
    const rawCid = url.searchParams.get("cid") || "";
    const cid = /^[a-z0-9]{8,32}$/.test(rawCid) ? rawCid : "";
    let old: Attachment | null = null;
    if (cid) {
      for (const w of this.ctx.getWebSockets()) {
        const a = w.deserializeAttachment() as Attachment | null;
        if (a && a.cid === cid && a.name === name) {
          old = a;
          this.left.add(w);
          try { w.close(4000, "replaced"); } catch {}
        }
      }
      const g = this.ghosts[cid];
      if (g) {
        if (g.att.name === name) old = g.att;
        delete this.ghosts[cid];
        await this.saveGhosts();
      }
    }
    this.ctx.acceptWebSocket(server);
    const net = await netTag(req, this.ctx.id.toString());
    const uid = url.searchParams.get("uid") || "";
    const roomName = url.searchParams.get("room") || "";
    const origin = url.searchParams.get("origin") || url.origin;
    const me: Attachment = old ? { ...old, net, cid, uid, origin } : { id: randomId(), name, file: null, net, cid, uid, origin };
    server.serializeAttachment(me);
    if (uid && roomName) {
      if (this.roomName !== roomName) { this.roomName = roomName; await this.ctx.storage.put("roomName", roomName); }
      this.seen[uid] = Date.now();
      await this.ctx.storage.put("seen", this.seen);
      this.ctx.waitUntil(this.accounts().setWhere(uid, roomName).catch(() => {}));
      if (this.soon[uid]) {
        delete this.soon[uid];
        await this.ctx.storage.put("soon", this.soon);
        this.broadcast(this.soonMsg());
      }
    }

    this.sendTo(server, { type: "welcome", id: me.id, storage: !!this.env.FILES, shared: this.shared, ai: !!this.env.AI, resumed: !!old,
      alone: !this.openSockets().some((w) => (w.deserializeAttachment() as Attachment | null)?.id !== me.id) && !Object.keys(this.ghosts).length });
    // Kaldırılmış olanlar da bildirilir: bağlantı kopukken karşı taraf altyazıyı, linki
    // ya da torrenti kaldırdıysa geri gelen tarafta eskisi ekranda kalıyordu.
    this.sendTo(server, this.sub ? { type: "subtitle", ...this.sub, quiet: true } : { type: "subClear", quiet: true });
    this.sendTo(server, this.link ? { type: "link", ...this.link, quiet: true } : { type: "link", url: "", quiet: true });
    this.sendTo(server, this.torrent ? { type: "torrent", ...this.torrent, quiet: true } : { type: "torrent", url: "", quiet: true });
    this.sendTo(server, { type: "history", items: this.chat });
    this.sendTo(server, { type: "list", items: this.list });
    this.sendTo(server, this.stateMsg(""));
    if (this.ask) this.sendTo(server, { type: "ready", ask: this.ask });
    this.sendTo(server, this.soonMsg()); // boş da gider: kopukken gelip çıkmış olabilir
    if (!old) this.broadcast({ type: "system", text: `${name} odaya katıldı`, time: Date.now() });
    this.broadcast(this.presence());
    return new Response(null, { status: 101, webSocket: client });
  }

  // R2 yüklemesi bitince Worker çağırır. Eski dosyanın anahtarını döndürür.
  async setShared(s: Shared): Promise<string | null> {
    const old = this.shared?.key ?? null;
    if (old === s.key) return null; // bitirme isteği yeniden denendi, zaten duyuruldu
    this.shared = s;
    await this.ctx.storage.put("shared", s);
    this.broadcast({ type: "shared", shared: s });
    this.broadcast({ type: "system", text: `${s.by} “${s.name}” dosyasını odaya yükledi`, time: Date.now() });
    return old;
  }

  // Davet bildiriminde "10 dakikaya" diyen kişi. Odadakiler görsün, sonra bağlanana da söylensin.
  async comingSoon(uid: string, name: string): Promise<void> {
    if (await this.hasUser(uid)) return;
    this.soon[uid] = { name, at: Date.now() + SOON_MS };
    await this.ctx.storage.put("soon", this.soon);
    this.broadcast(this.soonMsg(name));
  }
  // yeni: az önce haber veren (yalnızca o an yollanır). Vakti 5 dakikadan çok geçen yazılmaz.
  private soonMsg(yeni?: string) {
    const items = Object.values(this.soon).filter((s) => s.at > Date.now() - 5 * 60_000);
    return { type: "gelecek", items, ...(yeni ? { yeni } : {}) };
  }

  // Oda daha önce oluşturulmuş mu (ya da eski bir odada iz var mı)?
  async exists(): Promise<boolean> {
    return this.created || this.play.touched || !!this.shared || !!this.sub || !!this.link || !!this.torrent || this.openSockets().length > 0;
  }

  // Bu hesap şu an odada mı? (arkadaş listesindeki "odada" bilgisini doğrulamak için)
  async hasUser(uid: string): Promise<boolean> {
    return this.openSockets().some((w) => (w.deserializeAttachment() as Attachment | null)?.uid === uid);
  }

  // Sohbet mesajını, son 3 günde bu odada bulunmuş ama şu an burada olmayan
  // arkadaşlara bildir. Art arda yazılan mesajlar için 10 sn'de bir kez.
  private chatPush(me: Attachment, text: string, now: number) {
    if (!me.uid || !this.roomName || now - this.lastChatPush < 10_000) return;
    const here = new Set(this.openSockets().map((w) => (w.deserializeAttachment() as Attachment | null)?.uid));
    const absent = Object.keys(this.seen).filter((u) => !here.has(u) && now - this.seen[u] < 3 * 864e5);
    if (!absent.length) return;
    this.lastChatPush = now;
    this.ctx.waitUntil(this.accounts().chatNotify(me.uid, this.roomName, text, absent, me.origin || "").catch(() => {}));
  }

  async getDiag(): Promise<unknown[]> {
    return (await this.ctx.storage.get<unknown[]>("diag")) ?? [];
  }

  // Günlük yapay zekâ eşitleme hakkından bir tane kullan.
  async takeSyncToken(): Promise<boolean> {
    const day = new Date().toISOString().slice(0, 10);
    const q = (await this.ctx.storage.get<{ day: string; n: number }>("syncQuota")) ?? { day, n: 0 };
    if (q.day !== day) { q.day = day; q.n = 0; }
    if (q.n >= SYNC_PER_DAY) return false;
    q.n++;
    await this.ctx.storage.put("syncQuota", q);
    return true;
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > MAX_SUB + 4096) return;
    if (raw.length > MAX_MSG && !raw.startsWith('{"type":"subtitle"')) return;
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    const me = ws.deserializeAttachment() as Attachment;
    const now = Date.now();

    switch (m.type) {
      case "ping":
        this.sendTo(ws, { type: "pong", t: m.t, serverTime: now });
        break;

      case "play":
      case "pause":
      case "seek": {
        const pos = Number(m.position);
        if (!(pos >= 0 && pos <= 24 * 3600)) return;
        if (m.type === "play") this.play.playing = true;
        if (m.type === "pause") this.play.playing = false;
        this.play.position = pos;
        // İstemci eylemin anını (sunucu saatiyle) yollarsa konum o ana yazılır;
        // böylece diğerleri ağ gecikmesi kadar geride kalmaz. Eski istemci yollamaz.
        const at = Number(m.at);
        this.play.serverTime = at <= now && at >= now - 1500 ? at : now;
        this.play.touched = true;
        // Beklerken sarmak beklemeyi bitirmez: film yeni yerde bekler, takılan toparlanınca
        // sürer. (Bekleme silinirse film durmuş kalıyor, kendiliğinden devam etmiyordu.)
        if (m.type !== "seek") this.hold = null;
        this.clearAsk();
        await this.savePlay();
        // `gecis`: başka bir dosyaya geçerken gelen durdurma. Eski dosyada kalan taraf
        // bunu kendi videosuna uygulamasın (web/devam.js cwAyri).
        this.broadcast({
          ...this.stateMsg(me.name), byId: me.id, text: m.type,
          ...(typeof m.gecis === "string" && m.gecis ? { gecis: cleanText(m.gecis, 200) } : {}),
        });
        break;
      }

      // Birinin videosu takıldı: herkes onun olduğu yerde bekler; toparlanınca
      // kısa bir payla birlikte devam edilir.
      case "stall": {
        if (m.on) {
          const pos = Number(m.position);
          if (!(pos >= 0 && pos <= 24 * 3600)) return;
          // Film inerken izleniyorsa bekleyen taraf tahmini süreyi de yollar
          // (eta, saniye); bekleme sürerken aynı mesajla günceller.
          const eta = Number(m.eta);
          const etaOk = eta >= 0 && eta < 48 * 3600;
          if (this.hold && this.hold.id === me.id && m.buf) {
            this.hold.eta = etaOk ? Math.round(eta) : undefined;
            this.broadcast({ type: "holdEta", id: me.id, eta: this.hold.eta });
            return;
          }
          if (!this.play.playing || now < this.play.serverTime || this.hold) return;
          if (this.openSockets().length < 2) return;
          this.hold = { id: me.id, name: me.name };
          if (m.buf) { this.hold.buf = true; if (etaOk) this.hold.eta = Math.round(eta); }
          this.play = { playing: false, position: pos, serverTime: now, touched: true };
          await this.savePlay();
          this.broadcast({ ...this.stateMsg(me.name), byId: me.id, text: "stall" });
        } else {
          if (!this.hold || this.hold.id !== me.id) return;
          this.hold = null;
          this.play = { playing: true, position: this.play.position, serverTime: now + RESUME_LEAD_MS, touched: true };
          await this.savePlay();
          this.broadcast({ ...this.stateMsg(me.name), byId: me.id, text: "unstall" });
        }
        break;
      }

      // Uzun moladan sonra: "hazır mısın?" Herkes hazır deyince 3-2-1 başlar.
      case "readyAsk": {
        if (this.play.playing) return;
        if (m.first || this.ask?.first) { await this.firstReady(me, Number(m.age)); break; }
        this.ask = { id: me.id, name: me.name, ok: [] };
        if (!(await this.maybeStart())) { this.saveAsk(); this.broadcast({ type: "ready", ask: this.ask }); }
        break;
      }
      case "readyOk": {
        if (this.ask?.first) { await this.firstReady(me, 0); break; }
        if (!this.ask || this.ask.id === me.id) return;
        if (!this.ask.ok.includes(me.id)) this.ask.ok.push(me.id);
        if (!(await this.maybeStart())) { this.saveAsk(); this.broadcast({ type: "ready", ask: this.ask }); }
        break;
      }
      case "readyCancel":
        if (this.ask?.first) {
          if (this.ask.at) delete this.ask.at[me.id];
          await this.firstStart();
        } else if (this.ask && this.ask.id === me.id) this.clearAsk();
        break;

      case "countdown": {
        // Herkes 3-2-1 sayar; oynatma 3 sn sonra aynı anda başlar.
        const pos = Number(m.position);
        if (!(pos >= 0 && pos <= 24 * 3600)) return;
        this.hold = null;
        this.clearAsk();
        this.play = { playing: true, position: pos, serverTime: now + 3000, touched: true };
        await this.savePlay();
        this.broadcast({ ...this.stateMsg(me.name), text: "countdown" });
        break;
      }

      case "resync":
        // Geride kalan herkes odanın konumuna atlasın.
        this.broadcast({ type: "resync", by: me.name });
        break;

      case "pos": {
        // Herkesin gerçek konumu: kayma uyarısı için diğerlerine iletilir.
        const t = Number(m.t);
        if (!(t >= 0 && t <= 24 * 3600)) return;
        this.broadcast({ type: "pos", id: me.id, name: me.name, t, at: now, buffering: !!m.buffering },
          this.openSockets().filter((w) => w !== ws));
        break;
      }

      case "react": {
        if (!REACTIONS.includes(m.emoji)) return;
        this.broadcast({ type: "react", emoji: m.emoji, from: me.name, fromId: me.id });
        // Çak: iki kişi filmin aynı anına (|t farkı| <= 3 sn) 20 sn içinde aynı
        // tepkiyi verdiyse ikisine {type:"cak"}. Eski istemciler t göndermez, onlarda olmaz.
        const t = Number(m.t);
        if (m.t == null || !(t >= 0 && t <= 24 * 3600)) { this.reacts.delete(me.id); break; }
        for (const [id, r] of this.reacts) {
          if (id === me.id || r.emoji !== m.emoji || Math.abs(r.t - t) > CAK_T || now - r.at > CAK_MS) continue;
          if (now - (this.cakAt.get(m.emoji) ?? 0) < CAK_WAIT) break;
          this.cakAt.set(m.emoji, now);
          this.reacts.delete(id);
          this.reacts.delete(me.id);
          const msg = { type: "cak", emoji: m.emoji, t: Math.round(Math.min(r.t, t) * 10) / 10 };
          for (const w of this.openSockets()) {
            const a = w.deserializeAttachment() as Attachment | null;
            if (a && (a.id === id || a.id === me.id)) this.sendTo(w, msg);
          }
          return;
        }
        this.reacts.set(me.id, { emoji: m.emoji, t, at: now });
        break;
      }

      case "lean": {
        // Omzuna yaslan: köşedeki kendi karakterine basılı tutma. fromId eklenip
        // herkese yayılır; bırakılmazsa (uygulama kapandı vb.) 20 sn sonra kapanır.
        if (typeof m.on !== "boolean") return;
        const was = this.leanT.get(me.id);
        if (was) clearTimeout(was);
        this.leanT.delete(me.id);
        this.broadcast({ type: "lean", on: m.on, from: me.name, fromId: me.id });
        if (m.on) {
          this.leanT.set(me.id, setTimeout(() => {
            this.leanT.delete(me.id);
            this.broadcast({ type: "lean", on: false, from: me.name, fromId: me.id });
          }, LEAN_MS));
        }
        break;
      }

      case "subtitle": {
        const data = typeof m.data === "string" ? m.data : "";
        const assz = typeof m.assz === "string" && /^[A-Za-z0-9+/=]+$/.test(m.assz) ? m.assz : "";
        const e = m.embed;
        const embed: SubEmbed | undefined = e && typeof e === "object" && Number.isInteger(e.n) && e.n > 0 && e.n < 1000 && (e.kind === "ass" || e.kind === "srt")
          ? { n: e.n, kind: e.kind, lang: cleanText(e.lang, 8), name: cleanText(e.name, 80) } : undefined;
        if (!data && !assz && !embed) return;
        if (data.length + assz.length > MAX_SUB) return;
        const film = typeof m.film === "string" && /^tt\d{1,10}(:\d{1,3}:\d{1,4})?$/.test(m.film) ? m.film : undefined;
        this.sub = { name: cleanText(m.name, 200) || "Altyazı", data, by: me.name, offset: 0, ...(film ? { film } : {}), ...(assz ? { assz } : {}), ...(embed ? { embed } : {}) };
        await this.ctx.storage.put("sub", this.sub);
        // quiet: aynı altyazının yeniden ölçeklenmiş hâli (eşitleme), "altyazı ekledi" denmesin.
        this.broadcast({ type: "subtitle", ...this.sub, ...(m.quiet ? { quiet: true } : {}) });
        break;
      }

      case "subOffset": {
        const off = Number(m.offset);
        if (!this.sub || !(Math.abs(off) <= 3600)) return;
        this.sub.offset = Math.round(off * 100) / 100;
        await this.ctx.storage.put("sub", this.sub);
        this.broadcast({ type: "subOffset", offset: this.sub.offset, by: me.name, auto: !!m.auto });
        break;
      }

      // Film açılınca otomatik altyazı: bu film için odada altyazı yoksa ve
      // başkası şu an aramıyorsa "ara" izni verilir (yalnızca soran kişiye).
      case "subAuto": {
        const film = typeof m.film === "string" && /^tt\d{1,10}(:\d{1,3}:\d{1,4})?$/.test(m.film) ? m.film : "";
        if (!film) return;
        let ok = true;
        // Odada elle eklenmiş (filmi bilinmeyen) ya da bu filmin altyazısı varsa dokunma.
        if (this.sub && (!this.sub.film || this.sub.film === film)) ok = false;
        const c = this.subAutoClaim;
        if (ok && c && c.film === film && c.id !== me.id && now - c.at < 120_000) ok = false;
        if (ok) this.subAutoClaim = { film, id: me.id, at: now };
        this.sendTo(ws, { type: "subAuto", film, ok });
        break;
      }

      case "subClear":
        this.sub = null;
        await this.ctx.storage.delete("sub");
        this.broadcast({ type: "subClear", by: me.name });
        break;

      // Odada izlenen video linki (YouTube ya da doğrudan video). Boş = kaldır.
      case "link": {
        const raw = typeof m.url === "string" ? m.url.trim() : "";
        if (!raw) {
          if (!this.link) return;
          this.link = null;
          await this.ctx.storage.delete("link");
          this.broadcast({ type: "link", url: "", by: me.name });
          return;
        }
        if (raw.length > 2048) return;
        let u: URL;
        try { u = new URL(raw); } catch { return; }
        if (u.protocol !== "https:" && u.protocol !== "http:") return;
        this.link = { url: u.href, by: me.name };
        await this.ctx.storage.put("link", this.link);
        this.broadcast({ type: "link", ...this.link });
        break;
      }

      // Odadaki torrent kaynağı (magnet ya da .torrent linki). Boş = kaldır.
      case "torrent": {
        if (!m.url) {
          if (!this.torrent) return;
          this.torrent = null;
          await this.ctx.storage.delete("torrent");
          this.broadcast({ type: "torrent", url: "", by: me.name });
          return;
        }
        const link = cleanTorrentLink(m.url);
        if (!link) return;
        this.torrent = { url: link, by: me.name, file: null };
        await this.ctx.storage.put("torrent", this.torrent);
        this.broadcast({ type: "torrent", ...this.torrent });
        this.broadcast({ type: "system", text: `${me.name} odaya bir torrent kaynağı ekledi`, time: now });
        break;
      }

      // Torrentteki videolardan hangisinin izleneceği seçildi.
      case "torrentFile": {
        const name = cleanText(m.name, 300);
        const size = Number(m.size);
        if (!this.torrent || !name || !(size > 0)) return;
        if (this.torrent.file && this.torrent.file.name === name && this.torrent.file.size === size) return;
        this.torrent.file = { name, size };
        await this.ctx.storage.put("torrent", this.torrent);
        this.broadcast({ type: "torrent", ...this.torrent, quiet: true });
        break;
      }

      // Torrent indirme ilerlemesi: diğerleri karşı tarafın yüzdesini görsün.
      case "tprog": {
        const pct = Number(m.pct);
        if (!(pct >= 0 && pct <= 100)) return;
        this.broadcast({ type: "tprog", id: me.id, name: me.name, pct: Math.floor(pct), phase: cleanText(m.phase, 16) },
          this.openSockets().filter((w) => w !== ws));
        break;
      }

      case "diag": {
        const text = cleanText(m.text, 800);
        if (!text) return;
        const list = (await this.ctx.storage.get<unknown[]>("diag")) ?? [];
        list.push({ t: new Date(now).toISOString(), name: me.name, text });
        await this.ctx.storage.put("diag", list.slice(-40));
        break;
      }

      case "chat": {
        const text = cleanText(m.text, MAX_CHAT);
        if (!text) return;
        const k = typeof m.k === "string" && /^[a-z0-9]{8,32}$/.test(m.k) ? m.k : undefined;
        // Yankısı kaybolduğu için yeniden yollanmış: yalnız gönderene yeniden yankıla.
        const dup = k && this.chat.find((c) => c.k === k && c.from === me.name);
        if (dup) { this.sendTo(ws, { type: "chat", fromId: me.id, ...dup }); return; }
        // Saat her mesajda artar: istemci yeniden bağlanınca kaçırdıklarını buna göre ayırır.
        const last = this.chat.length ? this.chat[this.chat.length - 1].time : 0;
        const time = Math.max(now, last + 1);
        this.chat.push({ from: me.name, text, time, k });
        let chars = this.chat.reduce((n, c) => n + c.text.length, 0);
        while (this.chat.length > MAX_HISTORY || chars > MAX_HISTORY_CHARS) chars -= this.chat.shift()!.text.length;
        await this.ctx.storage.put("chat", this.chat);
        this.broadcast({ type: "chat", from: me.name, fromId: me.id, text, time, k });
        this.chatPush(me, text, now);
        break;
      }

      // İzleme listesi: sıradakiler ve izlenenler odada saklanır.
      case "listAdd": {
        const title = cleanText(m.title, MAX_TITLE);
        if (!title) return;
        const tm = cleanTm(m.tm);
        if (this.list.some((x) => !x.done && (sameFilm(x.tm, tm) || (!(x.tm && tm) && sameTitle(x.title, title))))) return;
        this.list.push({ id: randomId(), title, by: me.name, t: now, ...(tm ? { tm } : {}) });
        await this.saveList();
        break;
      }
      case "listDone": {
        const it = this.list.find((x) => x.id === m.id);
        if (!it) return;
        if (m.done) it.done = now; else delete it.done;
        await this.saveList();
        break;
      }
      case "listDel": {
        const n = this.list.length;
        this.list = this.list.filter((x) => x.id !== m.id);
        if (this.list.length !== n) await this.saveList();
        break;
      }
      // Katalogdaki bir filmi odadakilere göster (film kartındaki "Birlikte bak").
      // "İntroyu atla": biri bu videoda intro / jenerik bulunca odadakilere de söyler
      // (aynı dosyayı izleyenler; TV gibi zayıf cihazlar sesi kendisi incelemez).
      case "intro": {
        const seg = (x: any) => {
          const a = Number(x?.start), b = Number(x?.end);
          return isFinite(a) && isFinite(b) && a >= 0 && b > a && b - a <= 600 && b < 36000 ? { start: a, end: b } : null;
        };
        const op = seg(m.op), ed = seg(m.ed);
        if (!op && !ed) return;
        this.broadcast({ type: "intro", fromId: me.id, name: cleanText(m.name, 200), size: Number(m.size) || 0, op, ed });
        break;
      }

      case "filmShow": {
        const title = cleanText(m.title, MAX_TITLE);
        const tm = cleanTm(m.tm);
        if (!title || !tm) return;
        this.broadcast({ type: "film", from: me.name, fromId: me.id, title, tm });
        break;
      }
      // Film sonuna kadar izlendi: listede varsa işaretle, yoksa geçmişe ekle.
      case "watched": {
        const title = cleanText(m.title, MAX_TITLE);
        if (!title) return;
        // tm: dosya adından bulunan film (katalog). Listede adı ya da kaydı tutan satır işaretlenir.
        const tm = cleanTm(m.tm);
        const it = this.list.find((x) => sameFilm(x.tm, tm)) || this.list.find((x) => !(x.tm && tm) && sameTitle(x.title, title));
        if (it) {
          if (it.done) return;
          it.done = now;
          if (tm && !it.tm) it.tm = tm;
        } else {
          this.list.push({ id: randomId(), title, by: "", t: now, done: now, ...(tm ? { tm } : {}) });
        }
        await this.saveList();
        break;
      }

      case "cam": {
        // Kamerasını açtı / kapattı
        me.cam = !!m.on;
        ws.serializeAttachment(me);
        this.broadcast(this.presence());
        break;
      }

      case "file": {
        // null = dosyayı kapattı (ör. açılamayan link); odadakiler eski dosyayı görmesin.
        const f = m.file;
        if (f !== null && (!f || typeof f !== "object")) return;
        const was = me.file && fileId(me.file);
        me.file = f ? { name: cleanText(f.name, 200), size: Number(f.size) || 0, duration: Number(f.duration) || 0 } : null;
        if (me.file && f.next && typeof f.next === "object" && Number(f.next.size) > 0) {
          me.file.next = { name: cleanText(f.next.name, 200), size: Number(f.next.size) };
        }
        ws.serializeAttachment(me);
        if (this.play.playing) await this.markPlayed();
        this.broadcast(this.presence());
        if (this.ask?.first) {
          // Başka dosyaya geçen yeniden "Hazırım" demeli.
          if (this.ask.at && (!me.file || fileId(me.file) !== was)) delete this.ask.at[me.id];
          await this.firstStart();
        }
        break;
      }

      case "ask": {
        // "Benimkini izleyelim": karşı tarafa hangi videoya geçmesini istediğini duyur.
        if (!me.file) return;
        this.broadcast({ type: "ask", fromId: me.id, from: me.name, file: me.file });
        this.broadcast({ type: "system", text: `${me.name} “${me.file.name}” videosunu birlikte izlemek istiyor`, time: now });
        break;
      }

      case "voice": {
        // Sesli sohbete katıldı / ayrıldı
        me.voice = !!m.on;
        ws.serializeAttachment(me);
        this.broadcast(this.presence());
        break;
      }

      case "signal": {
        // Cihazdan cihaza aktarım, ses ve kamera için WebRTC mesajlarını yalnızca hedefe ilet.
        // Aynı sekme yeniden bağlanınca kimliği korunur; kapanmakta olan eski bağlantısı
        // da aynı kimliği taşır, mesaj ona gidip kaybolmasın (açık olanlar arasında ara).
        if (typeof m.to !== "string" || m.data === undefined) return;
        for (const other of this.openSockets()) {
          if (this.left.has(other)) continue;
          const a = other.deserializeAttachment() as Attachment;
          if (a.id === m.to) {
            this.sendTo(other, { type: "signal", fromId: me.id, from: me.name, data: m.data });
            break;
          }
        }
        break;
      }
    }
  }

  async webSocketClose(ws: WebSocket, _code?: number, reason?: string) {
    await this.leave(ws, reason === "leave");
  }

  async webSocketError(ws: WebSocket) {
    await this.leave(ws, false);
  }

  private left = new WeakSet<WebSocket>();
  private async leave(ws: WebSocket, explicit: boolean) {
    // Hata ve kapanma olayı ikisi birden gelirse "ayrıldı" iki kez yazılmasın.
    if (this.left.has(ws)) return;
    this.left.add(ws);
    const me = ws.deserializeAttachment() as Attachment | null;
    try { ws.close(1000, ""); } catch {}
    if (!me) return;
    const rest = this.ctx.getWebSockets().filter((w) => w !== ws && w.readyState === WebSocket.OPEN);
    // Aynı sekme yeni bağlantıyla zaten içerideyse bu, yerini bıraktığı eski bağlantıdır.
    if (me.cid && rest.some((w) => (w.deserializeAttachment() as Attachment | null)?.cid === me.cid)) return;
    // Bağlantı kendiliğinden koptuysa (kötü internet) hemen "ayrıldı" sayma:
    // kısa süre bekle. O sürede dönerse film hiç durmaz, sesli sohbet de kopmaz.
    if (!explicit && me.cid && rest.length) {
      const now = Date.now();
      this.ghosts[me.cid] = { att: me, until: now + GRACE_MS, leftAt: now, pos: this.currentPos(now) };
      await this.saveGhosts();
      await this.armAlarm();
      this.broadcast(this.presence(rest), rest);
      await this.firstStart(rest);
      return;
    }
    await this.finalLeave(me, rest, null);
  }

  // Bekleme süresi doldu: dönmeyenler artık ayrılmış sayılır.
  async alarm() {
    const now = Date.now();
    let changed = false;
    for (const [cid, g] of Object.entries(this.ghosts)) {
      if (g.until > now) continue;
      delete this.ghosts[cid];
      changed = true;
      const open = this.openSockets();
      if (open.some((w) => (w.deserializeAttachment() as Attachment | null)?.cid === cid)) continue; // çoktan dönmüş
      await this.finalLeave(g.att, open, g);
    }
    if (changed) await this.saveGhosts();
    await this.armAlarm();
  }

  private async finalLeave(me: Attachment, rest: WebSocket[], g: Ghost | null) {
    const now = Date.now();
    // Çıkan zaten izlemiyorduysa (dosyası kapalı ikinci cihaz, bakıp çıkan) ya da aynı
    // hesap başka cihazında dosyayla izliyorsa film durmaz. Dönmesi beklenenler de sayılır;
    // dönmezlerse kendi sıraları gelince durur. İzleyen kimse kalmadıysa saat boşa işlemesin.
    const watching = [...rest.map((w) => w.deserializeAttachment() as Attachment | null), ...Object.values(this.ghosts).map((g) => g.att)]
      .filter((a): a is Attachment => !!a?.file && a.id !== me.id);
    const keep = watching.length > 0 && (!me.file || (!!me.uid && watching.some((a) => a.uid === me.uid)));
    if (this.hold && this.hold.id === me.id) {
      // Film zaten durmuş bekliyor; kalanlar gidenin toparlanmasını beklemesin.
      this.hold = null;
      if (keep) this.play = { playing: true, position: this.play.position, serverTime: now + RESUME_LEAD_MS, touched: true };
      await this.savePlay();
      this.broadcast({ ...this.stateMsg(me.name), byId: me.id, text: keep ? "unstall" : "left" }, rest);
    }
    if (this.ask && !this.ask.first) {
      const ask = this.ask;
      if (ask.id === me.id) this.clearAsk(rest);
      // Bağlantısı kopmuş ama dönmesi beklenen biri daha hazır demediyse onsuz başlama.
      else if (!Object.values(this.ghosts).some((g) => g.att.file && g.att.id !== ask.id && !ask.ok.includes(g.att.id))) await this.maybeStart(rest);
    }
    // Biri çıkınca diğerinin videosu yalnız oynamaya devam etmesin.
    let rewound = false;
    if (this.play.playing && !keep) {
      // Beklenirken kimse sarmadıysa film, kopan kişinin kaldığı yere alınır:
      // döndüğünde kaçırdığı kısım olmaz.
      if (g && g.att.file && this.play.serverTime <= g.leftAt) {
        this.play.position = g.pos;
        rewound = true;
      } else {
        // Geri sayım sürerken (serverTime ileride) konum geriye gitmesin.
        this.play.position = this.currentPos(now);
      }
      this.play.playing = false;
      this.play.serverTime = now;
      await this.savePlay();
      this.broadcast({ ...this.stateMsg(me.name), byId: me.id, text: rewound ? "gone" : "left" }, rest);
    }
    this.broadcast({ type: "system", text: `${me.name} odadan ayrıldı`, time: now }, rest);
    if (me.uid && this.roomName && !rest.some((w) => (w.deserializeAttachment() as Attachment | null)?.uid === me.uid)) {
      this.ctx.waitUntil(this.accounts().setWhere(me.uid, "", this.roomName).catch(() => {}));
    }
    this.broadcast(this.presence(rest), rest);
    await this.firstStart(rest);
  }

  private currentPos(now: number): number {
    const p = this.play;
    return p.playing ? p.position + Math.max(0, now - p.serverTime) / 1000 : p.position;
  }

  // Bekleme (hold) oynatma durumuyla birlikte saklanır: oda uykuya geçip uyanınca
  // kaybolursa takılan taraf "devam" diyemiyor, film durmuş kalıyordu.
  private async savePlay() {
    await this.ctx.storage.put("play", this.play);
    if (this.hold) await this.ctx.storage.put("hold", this.hold);
    else await this.ctx.storage.delete("hold");
    if (this.play.playing) await this.markPlayed();
  }

  // Film oynuyor: açık dosyalar artık "hiç oynamadı" sayılmaz.
  private async markPlayed() {
    const fresh = this.openFiles().filter((k) => !this.played.includes(k));
    if (!fresh.length) return;
    this.played = [...this.played, ...new Set(fresh)].slice(-30);
    await this.ctx.storage.put("played", this.played);
  }
  private openFiles(sockets = this.openSockets()): string[] {
    return [...sockets.map((w) => w.deserializeAttachment() as Attachment), ...Object.values(this.ghosts).map((g) => g.att)]
      .flatMap((a) => (a.file ? [fileId(a.file)] : []));
  }

  // "Hazır mısın?" sorusu da uykuda kaybolmasın (yoksa "Hazırım" boşa gider).
  // Yazma sırası Durable Object'te korunur; beklemeye gerek yok.
  private saveAsk() {
    if (this.ask) this.ctx.storage.put("ask", this.ask).catch(() => {});
    else this.ctx.storage.delete("ask").catch(() => {});
  }

  private async saveGhosts() {
    if (Object.keys(this.ghosts).length) await this.ctx.storage.put("ghosts", this.ghosts);
    else await this.ctx.storage.delete("ghosts");
  }

  private async armAlarm() {
    const times = Object.values(this.ghosts).map((g) => g.until);
    if (times.length) await this.ctx.storage.setAlarm(Math.min(...times));
    else await this.ctx.storage.deleteAlarm();
  }

  private async saveList() {
    // Sınır aşılırsa önce en eski izlenenler düşer.
    while (this.list.length > MAX_LIST) {
      const i = this.list.findIndex((x) => x.done);
      this.list.splice(i >= 0 ? i : 0, 1);
    }
    await this.ctx.storage.put("list", this.list);
    this.broadcast({ type: "list", items: this.list });
  }

  private clearAsk(sockets = this.openSockets()) {
    if (!this.ask) return;
    this.ask = null;
    this.saveAsk();
    this.broadcast({ type: "ready", ask: null }, sockets);
  }

  // Dosyası açık olan herkes (soran dışında) hazır dediyse 3-2-1 başlat.
  private async maybeStart(sockets = this.openSockets()): Promise<boolean> {
    const ask = this.ask;
    if (!ask) return false;
    const need = sockets
      .map((w) => w.deserializeAttachment() as Attachment)
      .filter((a) => a.id !== ask.id && a.file);
    if (need.some((a) => !ask.ok.includes(a.id))) return false;
    await this.startAll(ask.name, sockets);
    return true;
  }

  // Film ilk kez başlayacak ve bu kişi "Hazırım" dedi (age: kaç ms önce).
  private async firstReady(me: Attachment, age: number) {
    if (this.play.playing || !me.file) return;
    if (!this.ask?.first) this.ask = { id: me.id, name: me.name, ok: [], first: true, at: {} };
    (this.ask.at ??= {})[me.id] = Date.now() - (age > 0 ? Math.min(age, FIRST_MS) : 0);
    await this.firstStart();
  }

  // Dosyası açık olan herkes son 3 dakikada hazır dediyse 3-2-1. Bağlantısı kopan ya da
  // basışı eskiyen hazır sayılmaz; aynı hesabın öbür cihazı beklenmez. Karşıda dosyası
  // açık kimse kalmadıysa başlatmaz, soru kalkar.
  private async firstStart(sockets = this.openSockets()): Promise<void> {
    const ask = this.ask;
    if (!ask?.first) return;
    const now = Date.now();
    const at = ask.at ?? {};
    const who = (a: Attachment) => a.uid || a.id;
    const here = sockets.map((w) => w.deserializeAttachment() as Attachment);
    const ready = here.filter((a) => a.file && now - (at[a.id] ?? 0) <= FIRST_MS).sort((a, b) => at[a.id] - at[b.id]);
    const ok = new Set(ready.map(who));
    const files = [...here, ...Object.values(this.ghosts).map((g) => g.att)].filter((a) => a.file);
    if (!ready.length || new Set(files.map(who)).size < 2) { this.clearAsk(sockets); return; }
    if (files.every((a) => ok.has(who(a)))) { await this.startAll(ready[ready.length - 1].name, sockets); return; }
    this.ask = {
      id: ready[0].id, name: ready[0].name, ok: ready.slice(1).map((a) => a.id),
      first: true, at: Object.fromEntries(ready.map((a) => [a.id, at[a.id]])),
    };
    this.saveAsk();
    this.broadcast({ type: "ready", ask: this.ask }, sockets);
  }

  private async startAll(by: string, sockets: WebSocket[]) {
    this.ask = null;
    this.saveAsk();
    this.hold = null;
    this.play = { playing: true, position: this.play.position, serverTime: Date.now() + 3000, touched: true };
    await this.savePlay();
    this.broadcast({ type: "ready", ask: null }, sockets);
    this.broadcast({ ...this.stateMsg(by), text: "countdown" }, sockets);
  }

  private stateMsg(by: string) {
    const p = this.play;
    return { type: "state", playing: p.playing, position: p.position, serverTime: p.serverTime, by, fresh: !p.touched, hold: this.hold };
  }

  private presence(sockets = this.openSockets()) {
    const files = this.openFiles(sockets);
    return {
      type: "presence",
      // Açık dosyaların hiçbiri bu odada oynamadı: film ilk kez başlayacak.
      first: files.length > 0 && !files.some((k) => this.played.includes(k)),
      members: [
        ...sockets.map((w) => {
          const a = w.deserializeAttachment() as Attachment;
          return { id: a.id, name: a.name, file: a.file, voice: !!a.voice, cam: !!a.cam, net: a.net || "" };
        }),
        // Bağlantısı kopmuş, dönmesi beklenenler.
        ...Object.values(this.ghosts).map((g) => (
          { id: g.att.id, name: g.att.name, file: g.att.file, voice: !!g.att.voice, cam: !!g.att.cam, net: g.att.net || "", away: true }
        )),
      ],
    };
  }

  private openSockets() {
    return this.ctx.getWebSockets().filter((w) => w.readyState === WebSocket.OPEN);
  }

  private sendTo(ws: WebSocket, m: unknown) {
    try { ws.send(JSON.stringify(m)); } catch {}
  }

  private broadcast(m: unknown, sockets = this.openSockets()) {
    const s = JSON.stringify(m);
    for (const w of sockets) {
      try { w.send(s); } catch {}
    }
  }
}

const fileId = (f: FileInfo) => `${f.size}|${f.name}`;
function sameFilm(a: TmRef | null | undefined, b: TmRef | null | undefined): boolean {
  return !!a && !!b && a.id === b.id && a.type === b.type;
}
function sameTitle(a: string, b: string): boolean {
  const n = (x: string) => x.toLocaleLowerCase("tr").replace(/[\s._-]+/g, " ").trim();
  return n(a) === n(b);
}

function randomId(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
