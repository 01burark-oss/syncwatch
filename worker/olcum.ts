// Bağlantı ölçümü ("Yamur'un sayıları"): her cihaz odaya girince ve film bitince
// küçük bir rapor bırakır (açılış, odaya giriş, takılma süreleri, ağ türü). Amaç,
// hız işlerini tahminle değil gerçek cihazdaki sayılarla seçmek.
//
// Kayıtlar odaya değil hesaba bağlıdır (oda değişince kaybolmasın): Accounts
// nesnesinin deposunda `olc:<kimlik>` anahtarında, kişi başı son 20 kayıt.
// Ad, film adı, IP gibi bir şey saklanmaz; yalnızca aşağıdaki sayılar ve türler.
//
//   POST /api/olcum           -> kendi kaydını ekler
//   GET  /api/olcum?u=<ad>    -> kendinin ya da bir ARKADAŞININ son kayıtları
import type { AuthUser } from "./auth";

const MAX_KAYIT = 20;
const AN = ["giris", "son", "cikis"] as const;
const NET = ["slow-2g", "2g", "3g", "4g"];
const CIHAZ = ["tv", "telefon", "pc"];

export type Olcum = {
  t: number;                      // sunucunun kayıt anı (ms)
  an: (typeof AN)[number];
  cihaz: string;                  // tv | telefon | pc
  uyg: boolean;                   // uygulama mı, tarayıcı mı
  acilisMs?: number;              // sayfanın hazır olması (navigation timing)
  odaMs?: number;                 // odaya katılma isteğinden welcome'a
  wsMs?: number;                  // WebSocket bağlanması
  net?: string;                   // navigator.connection.effectiveType
  rtt?: number;                   // ms
  downlink?: number;              // Mbit/sn
  bellek?: number;                // GB (deviceMemory)
  cekirdek?: number;              // hardwareConcurrency
  takilma?: number;               // oynarken "waiting" sayısı (sarma sonrası hariç)
  beklemeMs?: number;             // o takılmaların toplam süresi
  sarBekleme?: number;            // sarmadan sonraki bekleme sayısı (ayrı)
  izlenenSn?: number;             // bu oturumda gerçekten oynayan süre
};

// Sayı: sonlu, 0..max arası, tam sayıya yuvarlanır (downlink için ondalık).
function num(v: unknown, max: number, frac = false): number | undefined {
  if (typeof v !== "number" || !isFinite(v) || v < 0) return undefined;
  const n = Math.min(v, max);
  return frac ? Math.round(n * 10) / 10 : Math.round(n);
}

export function cleanOlcum(raw: unknown): Olcum | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const an = AN.find((a) => a === r.an);
  if (!an) return null;
  const o: Olcum = {
    t: Date.now(),
    an,
    cihaz: CIHAZ.includes(r.cihaz as string) ? (r.cihaz as string) : "pc",
    uyg: r.uyg === true,
  };
  const set = <K extends keyof Olcum>(k: K, v: Olcum[K] | undefined) => { if (v !== undefined) o[k] = v; };
  set("acilisMs", num(r.acilisMs, 600_000));
  set("odaMs", num(r.odaMs, 600_000));
  set("wsMs", num(r.wsMs, 600_000));
  if (NET.includes(r.net as string)) o.net = r.net as string;
  set("rtt", num(r.rtt, 60_000));
  set("downlink", num(r.downlink, 10_000, true));
  set("bellek", num(r.bellek, 1024, true));
  set("cekirdek", num(r.cekirdek, 256));
  set("takilma", num(r.takilma, 100_000));
  set("beklemeMs", num(r.beklemeMs, 86_400_000));
  set("sarBekleme", num(r.sarBekleme, 100_000));
  set("izlenenSn", num(r.izlenenSn, 86_400));
  return o;
}

// Accounts içinde çalışır (bkz. auth.ts).
export class Olcumler {
  constructor(private st: DurableObjectStorage) {}

  async add(id: string, o: Olcum): Promise<void> {
    const list = (await this.st.get<Olcum[]>("olc:" + id)) ?? [];
    list.push(o);
    await this.st.put("olc:" + id, list.slice(-MAX_KAYIT));
  }

  // other kendisi ya da arkadaşı değilse null.
  async read(id: string, other: string): Promise<{ name: string; list: Olcum[] } | null> {
    if (other !== id) {
      const r = await this.st.get<{ friends: string[] }>("fr:" + id);
      if (!r?.friends?.includes(other)) return null;
    }
    const u = await this.st.get<{ name: string }>("u:" + other);
    if (!u) return null;
    const list = (await this.st.get<Olcum[]>("olc:" + other)) ?? [];
    return { name: u.name, list: list.slice().reverse() }; // en yeni önce
  }
}

export type OlcumStore = {
  olcumAdd(id: string, o: Olcum): Promise<void>;
  olcumRead(id: string, other: string): Promise<{ name: string; list: Olcum[] } | null>;
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function olcumApi(req: Request, url: URL, acc: OlcumStore, who: AuthUser): Promise<Response> {
  if (req.method === "POST") {
    let body: unknown = null;
    try { body = await req.json(); } catch {}
    const o = cleanOlcum(body);
    if (!o) return json({ error: "Geçersiz kayıt" }, 400);
    await acc.olcumAdd(who.user, o);
    return json({ ok: true });
  }
  if (req.method === "GET") {
    const u = (url.searchParams.get("u") || "").trim().normalize("NFC").toLocaleLowerCase("tr");
    const r = await acc.olcumRead(who.user, u || who.user);
    if (!r) return json({ error: "Bu kişinin sayılarını göremezsin" }, 403);
    return json({ ok: true, ...r });
  }
  return json({ error: "Bulunamadı" }, 404);
}
