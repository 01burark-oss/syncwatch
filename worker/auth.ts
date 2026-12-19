// Basit hesap sistemi: kullanıcı adı + şifre.
// Hesaplar ve oturumlar tek bir Durable Object'te (Accounts) durur.
// Şifreler PBKDF2 ile tuzlanıp özetlenir; oturum anahtarının kendisi değil
// yalnızca özeti saklanır. Tarayıcı oturumu HttpOnly çerezle taşır; mobil
// uygulama için aynı anahtar "Authorization: Bearer" ya da ?token= ile de olur.
import { DurableObject } from "cloudflare:workers";
import { Social } from "./friends";
import { Profiles } from "./tmdb";

export const COOKIE = "sw_s";
const SESSION_DAYS = 365;
const MAX_USERS = 50;
const PBKDF2_ITER = 100_000;
const LOCK_AFTER = 5;           // art arda bu kadar yanlış şifreden sonra
const LOCK_MS = 5 * 60 * 1000;  // bu süre bekletilir

type User = { name: string; salt: string; hash: string; created: number };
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
  friendAdd(id: string, name: string, origin: string) { return this.soc.add(id, name, origin); }
  friendAnswer(id: string, name: string, accept: boolean, origin: string) { return this.soc.answer(id, name, accept, origin); }
  friendRemove(id: string, name: string) { return this.soc.remove(id, name); }
  friendInvite(id: string, name: string, room: string, origin: string) { return this.soc.invite(id, name, room, origin); }
  inviteDismiss(id: string, room: string) { return this.soc.dismiss(id, room); }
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
  // Arkadaşsa görünen adını döndürür.
  async profileFriend(id: string, other: string) { return (await this.prof.isFriend(id, other)) ? this.prof.nameOf(other) : null; }

  async register(name: string, password: string): Promise<{ ok: true; token: string; name: string } | { ok: false; error: string; status: number }> {
    const key = userKey(name);
    if (await this.ctx.storage.get(key)) return { ok: false, error: "Bu kullanıcı adı alınmış", status: 409 };
    const count = (await this.ctx.storage.get<number>("count")) ?? 0;
    if (count >= MAX_USERS) return { ok: false, error: "Yeni hesap açılamıyor", status: 403 };
    const salt = randomHex(16);
    const user: User = { name, salt, hash: await hashPassword(password, salt), created: Date.now() };
    await this.ctx.storage.put({ [key]: user, count: count + 1 });
    return { ok: true, token: await this.newSession(key, name), name };
  }

  async login(name: string, password: string): Promise<{ ok: true; token: string; name: string } | { ok: false; error: string; status: number }> {
    const key = userKey(name);
    const failKey = "f:" + key;
    const fail = (await this.ctx.storage.get<{ n: number; until: number }>(failKey)) ?? { n: 0, until: 0 };
    if (fail.until > Date.now()) return { ok: false, error: "Çok fazla deneme. Birkaç dakika sonra tekrar dene.", status: 429 };
    const user = await this.ctx.storage.get<User>(key);
    const hash = await hashPassword(password, user?.salt ?? "yok");
    if (!user || !sameText(hash, user.hash)) {
      fail.n++;
      if (fail.n >= LOCK_AFTER) { fail.n = 0; fail.until = Date.now() + LOCK_MS; }
      await this.ctx.storage.put(failKey, fail);
      return { ok: false, error: "Kullanıcı adı ya da şifre yanlış", status: 401 };
    }
    await this.ctx.storage.delete(failKey);
    return { ok: true, token: await this.newSession(key, user.name), name: user.name };
  }

  async check(tokenHash: string): Promise<AuthUser | null> {
    const s = await this.ctx.storage.get<Session>("s:" + tokenHash);
    if (!s) return null;
    if (s.exp < Date.now()) { await this.ctx.storage.delete("s:" + tokenHash); return null; }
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
