// Web Push (RFC 8291 + VAPID, RFC 8292) yalnızca WebCrypto ile.
// Anahtar çifti ilk kullanımda üretilir ve hesap nesnesinde saklanır;
// panelden ayrıca bir şey eklemek gerekmez.

export type PushSub = { endpoint: string; p256dh: string; auth: string; t: number };
export type Vapid = { pub: string; jwk: JsonWebKey };

const enc = new TextEncoder();

export function b64u(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Bildirimler yalnızca bilinen tarayıcı bildirim servislerine gönderilir;
// istemcinin verdiği adrese körü körüne istek atılmaz.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
export function validSub(v: any): PushSub | null {
  try {
    const endpoint = String(v?.endpoint || "");
    const p256dh = String(v?.keys?.p256dh || "");
    const auth = String(v?.keys?.auth || "");
    if (endpoint.length > 1000) return null;
    const u = new URL(endpoint);
    if (u.protocol !== "https:" || !PUSH_HOSTS.some((r) => r.test(u.hostname))) return null;
    if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) return null;
    return { endpoint, p256dh, auth, t: Date.now() };
  } catch {
    return null;
  }
}

export async function newVapid(): Promise<Vapid> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
  const pub = b64u((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { pub, jwk };
}

async function vapidHeader(v: Vapid, endpoint: string, contact: string): Promise<string> {
  const key = await crypto.subtle.importKey("jwk", v.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: contact,
  })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
}

// aes128gcm (RFC 8188) tek kayıtlık gövde.
export async function encryptPayload(sub: PushSub, plain: Uint8Array): Promise<Uint8Array> {
  const uaPub = unb64u(sub.p256dh);
  const authSecret = unb64u(sub.auth);
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const eph = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const asPub = new Uint8Array((await crypto.subtle.exportKey("raw", eph.publicKey)) as ArrayBuffer);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as any, eph.privateKey, 256));
  const ikm = await hkdf(authSecret, secret, concat(enc.encode("WebPush: info\0"), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plain, new Uint8Array([2]))));
  const head = new Uint8Array(21);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = asPub.length;
  return concat(head, asPub, ct);
}

// "gone": abonelik artık geçersiz, silinmeli.
export async function sendPush(v: Vapid, sub: PushSub, payload: unknown, contact: string, topic?: string): Promise<"ok" | "gone" | "fail"> {
  try {
    const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
    const headers: Record<string, string> = {
      Authorization: await vapidHeader(v, sub.endpoint, contact),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
      Urgency: "high",
    };
    if (topic) headers.Topic = topic;
    const res = await fetch(sub.endpoint, { method: "POST", headers, body });
    if (res.status === 404 || res.status === 410) return "gone";
    if (!res.ok) { console.error("push", res.status, (await res.text()).slice(0, 200)); return "fail"; }
    return "ok";
  } catch (err) {
    console.error("push", err);
    return "fail";
  }
}
