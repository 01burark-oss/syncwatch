// Android uygulamasına bildirim: Firebase Cloud Messaging (HTTP v1).
// Hizmet hesabı anahtarı Cloudflare panelinde FCM_SERVICE_ACCOUNT adıyla
// "secret" olarak durur (Firebase'den indirilen JSON'un tamamı).
import { b64u } from "./push";

type ServiceAccount = { project_id: string; client_email: string; private_key: string };
const enc = new TextEncoder();

let cached: { key: string; token: string; until: number } | null = null;

function parseAccount(raw: string): ServiceAccount | null {
  try {
    const a = JSON.parse(raw);
    return a && a.project_id && a.client_email && a.private_key ? a : null;
  } catch {
    return null;
  }
}

async function accessToken(a: ServiceAccount): Promise<string | null> {
  if (cached && cached.key === a.client_email && cached.until > Date.now()) return cached.token;
  const pem = a.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = b64u(enc.encode(JSON.stringify({
    iss: a.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${head}.${body}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${head}.${body}.${b64u(sig)}`,
    }),
  });
  if (!res.ok) { console.error("fcm token", res.status, (await res.text()).slice(0, 200)); return null; }
  const d = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!d.access_token) return null;
  cached = { key: a.client_email, token: d.access_token, until: Date.now() + ((d.expires_in ?? 3600) - 300) * 1000 };
  return d.access_token;
}

// Yalnızca veri taşıyan mesaj: bildirimi uygulamanın kendisi (PushService) gösterir,
// böylece dokununca doğru odaya gidilir. "gone": cihaz kaydı artık geçersiz.
export async function sendFcm(rawAccount: string, token: string, data: Record<string, string>): Promise<"ok" | "gone" | "fail"> {
  try {
    const a = parseAccount(rawAccount);
    if (!a) { console.error("fcm: FCM_SERVICE_ACCOUNT okunamadı"); return "fail"; }
    const access = await accessToken(a);
    if (!access) return "fail";
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(a.project_id)}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, "content-type": "application/json" },
      body: JSON.stringify({ message: { token, data, android: { priority: "HIGH", ttl: "86400s" } } }),
    });
    if (res.ok) return "ok";
    const text = (await res.text()).slice(0, 300);
    if (res.status === 404 || /UNREGISTERED/.test(text) || (res.status === 400 && /registration token/i.test(text))) return "gone";
    if (res.status === 401) cached = null;
    console.error("fcm", res.status, text);
    return "fail";
  } catch (err) {
    console.error("fcm", err);
    return "fail";
  }
}
