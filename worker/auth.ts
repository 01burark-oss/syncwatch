// Basit hesap sistemi: kullanıcı adı + şifre.
// Hesaplar ve oturumlar tek bir Durable Object'te (Accounts) durur.
// Şifreler PBKDF2 ile tuzlanıp özetlenir; oturum anahtarının kendisi değil
// yalnızca özeti saklanır. Tarayıcı oturumu HttpOnly çerezle taşır; mobil
// uygulama için aynı anahtar "Authorization: Bearer" ya da ?token= ile de olur.
//
// Şifresini unutan için: hesaplarda e-posta yoktur, bu yüzden her hesabın tek
// kullanımlık bir kurtarma kodu olur (yalnızca özeti saklanır). Kod kayıtta
// gösterilir, oturumu açık bir cihazda Profil'den yenisi alınabilir. Kodla
// şifre yenilenince bütün eski oturumlar kapanır ve yeni bir kod verilir.
import { DurableObject } from "cloudflare:workers";
import { Social } from "./friends";
import { Profiles } from "./tmdb";
import { Olcumler, type Olcum } from "./olcum";

export const COOKIE = "sw_s";
const SESSION_DAYS = 365;
const MAX_USERS = 50;
const PBKDF2_ITER = 100_000;
const LOCK_AFTER = 5;           // art arda bu kadar yanlış şifreden sonra
const LOCK_MS = 5 * 60 * 1000;  // bu süre bekletilir
const FAIL_FORGET_MS = 30 * 60 * 1000; // son yanlıştan bu kadar sonra sayaç sıfırlanır
// Oturum kullanıldıkça uzar: süresinin bu kadarı geçmişse (ayda bir) yeniden 365 gün olur.
// Böylece uygulamayı açan kimse bir yıl dolunca birden çıkış yapmış olmaz.
const RENEW_AFTER_MS = 30 * 864e5;

type User = { name: string; salt: string; hash: string; created: number; rec?: string };
type Fail = { n: number; until: number; at?: number };
type Session = { user: string; name: string; exp: number };
export type AuthUser = { user: string; name: string };

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

function randomHex(n: number): string {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return hex(b);
}

export async function sha256(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: PBKDF2_ITER }, key, 256);
  return hex(bits);
}

// Kurtarma kodu: karışmayan 31 karakterden 12 tane (yaklaşık 59 bit), XXXX-XXXX-XXXX.
const REC_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newRecoveryCode(): string {
  let out = "";
  while (out.length < 12) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    for (const x of b) if (x < 248 && out.length < 12) out += REC_CHARS[x % 31]; // 248 = 8 * 31, sapma olmasın
  }
  return out.slice(0, 4) + "-" + out.slice(4, 8) + "-" + out.slice(8);
}
// Yazılan kodu karşılaştırılacak biçime getirir (boşluk, tire, küçük harf önemsiz).
// TV giriş kodu: 6 karakter (REC_CHARS), boşluk/tire/küçük harf önemsiz.
export function cleanPairCode(v: unknown): string {
  const s = typeof v === "string" ? v.toLocaleUpperCase("en").replace(/[^A-Z0-9]/g, "") : "";
  return s.length === 6 && [...s].every((c) => REC_CHARS.includes(c)) ? s : "";
}
export function cleanRecoveryCode(v: unknown): string {
  const s = typeof v === "string" ? v.toLocaleUpperCase("en").replace(/[^A-Z0-9]/g, "") : "";
  return s.length === 12 ? s : "";
}
const recHash = (code: string) => sha256("rec:" + code.replace(/-/g, ""));

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Kullanıcı adı: 3-24 karakter, harf (Türkçe dahil), rakam, nokta, alt çizgi, tire.
export function cleanUsername(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().normalize("NFC");
  return /^[\p{L}\p{N}._-]{3,24}$/u.test(s) ? s : null;
}
const userKey = (name: string) => "u:" + name.toLocaleLowerCase("tr");

export class Accounts extends DurableObject {
  // Arkadaşlar ve bildirimler (bkz. friends.ts). Worker ve odalar bu nesneye
  // doğrudan RPC ile ulaşır: accounts.social().list(...) yerine tek tek sarmalayıcılar.
  private soc = new Social(this.ctx.storage, () => String((this.env as { FCM_SERVICE_ACCOUNT?: string }).FCM_SERVICE_ACCOUNT || ""));
  fcmRegister(id: string, token: string) { return this.soc.fcmRegister(id, token); }
  fcmUnregister(id: string, token: string) { return this.soc.fcmUnregister(id, token); }
  friendsList(id: string) { return this.soc.list(id); }
  async friendAdd(id: string, name: string, origin: string) { return this.soc.add(id, (await this.keyFor(name)).slice(2), origin); }
  friendAnswer(id: string, name: string, accept: boolean, origin: string) { return this.soc.answer(id, name, accept, origin); }
  friendRemove(id: string, name: string) { return this.soc.remove(id, name); }
  friendInvite(id: string, name: string, room: string, origin: string) { return this.soc.invite(id, name, room, origin); }
  inviteDismiss(id: string, room: string) { return this.soc.dismiss(id, room); }
  inviteReply(k: string) { return this.soc.inviteReply(k); }
  replyNotify(fromId: string, id: string, name: string, room: string, origin: string) { return this.soc.replyNotify(fromId, id, name, room, origin); }
  setWhere(id: string, room: string, onlyIf = "") { return this.soc.setWhere(id, room, onlyIf); }
  chatNotify(fromId: string, room: string, text: string, absent: string[], origin: string) { return this.soc.chatNotify(fromId, room, text, absent, origin); }
  pushKey() { return this.soc.pushKey(); }
  pushSubscribe(id: string, sub: unknown) { return this.soc.subscribe(id, sub); }
  pushUnsubscribe(id: string, endpoint: string) { return this.soc.unsubscribe(id, endpoint); }
  pushTest(id: string, origin: string) { return this.soc.test(id, origin); }

  // Profil: beğenilen ve izlenen filmler (bkz. tmdb.ts).
  private prof = new Profiles(this.ctx.storage);
  profileGet(id: string) { return this.prof.get(id); }
  profileSet(id: string, item: unknown, liked?: boolean, seen?: boolean) { return this.prof.set(id, item, liked, seen); }
  contGet(id: string) { return this.prof.contGet(id); }
  contPut(id: string, item: unknown, entry: Parameters<Profiles["contPut"]>[2]) { return this.prof.contPut(id, item, entry); }
  // Takip edilen diziler ve yeni bölüm bildirimi (bkz. tvmaze.ts).
  folGet(id: string) { return this.prof.folGet(id); }
  folSet(id: string, item: unknown, on: boolean) { return this.prof.folSet(id, item, on); }
  followShows() { return this.prof.followShows(); }
  showChecked(show: number) { return this.prof.airMark(show); }
  async episodeAired(show: { id: number; title: string; poster: string }, ep: { s: number; e: number; name: string; at: number }, users: string[], origin: string) {
    // Önce işaretle: bildirim yarıda kalsa bile aynı bölüm iki kez bildirilmesin.
    await this.prof.airMark(show.id, `${ep.s}x${ep.e}@${ep.at}`);
    const tell: string[] = [];
    for (const u of users) if (await this.prof.contAired(u, show, ep.s, ep.e, ep.name)) tell.push(u);
    await this.soc.episodeNotify(tell, {
      title: `${show.title}: yeni bölüm çıktı`,
      body: `${ep.s}. sezon ${ep.e}. bölüm` + (ep.name ? ` · ${ep.name}` : ""),
      url: `/?dizi=${show.id}`, tag: "bolum-" + show.id, kind: "episode",
    }, origin);
  }
  // Bağlantı ölçümleri (bkz. olcum.ts): hesaba bağlı, kişi başı son 20 kayıt.
  private olc = new Olcumler(this.ctx.storage);
  olcumAdd(id: string, o: Olcum) { return this.olc.add(id, o); }
  olcumRead(id: string, other: string) { return this.olc.read(id, other); }
  // Arkadaşsa görünen adını döndürür.
  async profileFriend(id: string, other: string) { return (await this.prof.isFriend(id, other)) ? this.prof.nameOf(other) : null; }

  // Yanlış deneme sayacı. Eski yanlışlar unutulur: aylar önceki 4 yanlış + bugünkü 1
  // yanlış hesabı kilitlemesin. Kilit bitince sayaç baştan başlar.
  private async failGet(key: string): Promise<Fail> {
    const f = await this.ctx.storage.get<Fail>(key);
    if (!f) return { n: 0, until: 0 };
    const now = Date.now();
    if (f.until <= now && (!f.at || now - f.at > FAIL_FORGET_MS)) return { n: 0, until: 0 };
    return f;
  }
  private async failAdd(key: string, f: Fail): Promise<void> {
    const now = Date.now();
    f.n++;
    f.at = now;
    if (f.n >= LOCK_AFTER) { f.n = 0; f.until = now + LOCK_MS; }
    await this.ctx.storage.put(key, f);
  }

  async register(name: string, password: string): Promise<{ ok: true; token: string; name: string; recovery: string } | { ok: false; error: string; status: number }> {
    const key = userKey(name);
    if (await this.ctx.storage.get(key)) return { ok: false, error: "Bu kullanıcı adı alınmış", status: 409 };
    const count = (await this.ctx.storage.get<number>("count")) ?? 0;
    if (count >= MAX_USERS) return { ok: false, error: "Yeni hesap açılamıyor", status: 403 };
    const salt = randomHex(16);
    const recovery = newRecoveryCode();
    const user: User = { name, salt, hash: await hashPassword(password, salt), created: Date.now(), rec: await recHash(recovery) };
    await this.ctx.storage.put({ [key]: user, count: count + 1 });
    return { ok: true, token: await this.newSession(key, name), name, recovery };
  }

  // Yazılan ada karşılık gelen hesap. İngilizce klavyede "ALI" yazan "ali"yi bulsun diye
  // tam karşılığı yoksa ı/i ayrımı gözetmeden bakılır (yalnızca tek hesap tutuyorsa).
  private async keyFor(name: string): Promise<string> {
    const key = userKey(name);
    if (await this.ctx.storage.get(key)) return key;
    const fold = (k: string) => k.replace(/ı/g, "i");
    const hits = [...(await this.ctx.storage.list({ prefix: "u:" })).keys()].filter((k) => fold(k) === fold(key));
    return hits.length === 1 ? hits[0] : key;
  }

  async login(name: string, password: string): Promise<{ ok: true; token: string; name: string } | { ok: false; error: string; status: number }> {
    const key = await this.keyFor(name);
    const failKey = "f:" + key;
    const fail = await this.failGet(failKey);
    if (fail.until > Date.now()) return { ok: false, error: "Çok fazla deneme. Birkaç dakika sonra tekrar dene.", status: 429 };
    const user = await this.ctx.storage.get<User>(key);
    const hash = await hashPassword(password, user?.salt ?? "yok");
    if (!user || !sameText(hash, user.hash)) {
      await this.failAdd(failKey, fail);
      return { ok: false, error: "Kullanıcı adı ya da şifre yanlış", status: 401 };
    }
    await this.ctx.storage.delete(failKey);
    return { ok: true, token: await this.newSession(key, user.name), name: user.name };
  }

  // Oturumu açık kullanıcıya yeni kurtarma kodu verir; eskisi geçersiz olur.
  async recoveryNew(id: string): Promise<string | null> {
    const key = "u:" + id;
    const user = await this.ctx.storage.get<User>(key);
    if (!user) return null;
    const recovery = newRecoveryCode();
    user.rec = await recHash(recovery);
    await this.ctx.storage.put(key, user);
    return recovery;
  }

  // Kurtarma koduyla yeni şifre. Başarılıysa eski oturumların hepsi kapanır
  // (dropped: Worker'ın belleğindeki kopyalar da silinsin diye) ve yeni kod döner.
  async reset(name: string, code: string, password: string): Promise<
    { ok: true; token: string; name: string; recovery: string; dropped: string[] } | { ok: false; error: string; status: number }> {
    const key = await this.keyFor(name);
    const failKey = "r:" + key;
    const fail = await this.failGet(failKey);
    if (fail.until > Date.now()) return { ok: false, error: "Çok fazla deneme. Birkaç dakika sonra tekrar dene.", status: 429 };
    const user = await this.ctx.storage.get<User>(key);
    const given = await recHash(code);
    if (!user || !user.rec || !sameText(given, user.rec)) {
      await this.failAdd(failKey, fail);
      return { ok: false, error: "Kullanıcı adı ya da kurtarma kodu yanlış", status: 401 };
    }
    const recovery = newRecoveryCode();
    user.salt = randomHex(16);
    user.hash = await hashPassword(password, user.salt);
    user.rec = await recHash(recovery);
    const dropped: string[] = [];
    for (const [k, s] of await this.ctx.storage.list<Session>({ prefix: "s:" })) {
      if (s.user === key) dropped.push(k);
    }
    for (let i = 0; i < dropped.length; i += 128) await this.ctx.storage.delete(dropped.slice(i, i + 128));
    await this.ctx.storage.put(key, user);
    await this.soc.forgetDevices(key.slice(2));
    await this.ctx.storage.delete([failKey, "f:" + key]);
    return { ok: true, token: await this.newSession(key, user.name), name: user.name, recovery, dropped: dropped.map((k) => k.slice(2)) };
  }

  // ---------- TV'ye telefonla giriş ----------
  // TV kısa bir kod (ve yalnızca kendisinin bildiği bir gizli anahtar) alır, kodu ve QR'ı
  // gösterir. Oturumu açık telefon kodu onaylayınca o hesaba yeni bir oturum açılır; TV
  // gizli anahtarıyla sorup oturumu alır. Bekleyen kodlar bellekte durur (10 dakika).
  private pairs = new Map<string, { sh: string; exp: number; token?: string; name?: string }>();
  private pairSweep() {
    const now = Date.now();
    for (const [c, p] of this.pairs) if (p.exp < now) this.pairs.delete(c);
  }
  async pairStart(): Promise<{ code: string; secret: string; exp: number } | null> {
    this.pairSweep();
    if (this.pairs.size > 200) return null;
    let code = "";
    do {
      code = "";
      const b = new Uint8Array(16);
      crypto.getRandomValues(b);
      for (const x of b) if (x < 248 && code.length < 6) code += REC_CHARS[x % 31];
    } while (code.length < 6 || this.pairs.has(code));
    const secret = randomHex(24);
    const exp = Date.now() + 10 * 60_000;
    this.pairs.set(code, { sh: await sha256(secret), exp });
    return { code, secret, exp };
  }
  async pairPoll(code: string, secret: string): Promise<{ state: "wait" } | { state: "gone" } | { state: "ok"; token: string; name: string }> {
    const p = this.pairs.get(code);
    if (!p || p.exp < Date.now() || !sameText(await sha256(secret), p.sh)) return { state: "gone" };
    if (!p.token || !p.name) return { state: "wait" };
    this.pairs.delete(code);
    return { state: "ok", token: p.token, name: p.name };
  }
  async pairApprove(code: string, id: string): Promise<boolean> {
    const p = this.pairs.get(code);
    if (!p || p.exp < Date.now() || p.token) return false;
    const key = "u:" + id;
    const user = await this.ctx.storage.get<User>(key);
    if (!user) return false;
    p.token = await this.newSession(key, user.name);
    p.name = user.name;
    p.exp = Math.min(p.exp, Date.now() + 2 * 60_000); // TV birkaç saniyede alır
    return true;
  }

  async check(tokenHash: string): Promise<AuthUser | null> {
    const s = await this.ctx.storage.get<Session>("s:" + tokenHash);
    if (!s) return null;
    const now = Date.now();
    if (s.exp < now) { await this.ctx.storage.delete("s:" + tokenHash); return null; }
    if (s.exp - now < SESSION_DAYS * 864e5 - RENEW_AFTER_MS) {
      s.exp = now + SESSION_DAYS * 864e5;
      await this.ctx.storage.put("s:" + tokenHash, s);
    }
    return { user: s.user.slice(2), name: s.name };
  }

  async logout(tokenHash: string): Promise<void> {
    await this.ctx.storage.delete("s:" + tokenHash);
  }

  private async newSession(key: string, name: string): Promise<string> {
    const token = randomHex(32);
    const s: Session = { user: key, name, exp: Date.now() + SESSION_DAYS * 864e5 };
    await this.ctx.storage.put("s:" + (await sha256(token)), s);
    return token;
  }
}

// İstekten oturum anahtarını çıkar: çerez, Bearer başlığı ya da ?token=.
export function readToken(req: Request, url: URL): string {
  const h = req.headers.get("Authorization") || "";
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  const q = url.searchParams.get("token");
  if (q) return q;
  const m = (req.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m ? m[1] : "";
}

export function sessionCookie(token: string, url: URL): string {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return token
    ? `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`
    : `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}
