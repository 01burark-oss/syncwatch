// Arkadaşlar, oda davetleri ve bildirim abonelikleri.
// Veriler hesap nesnesinin (Accounts) deposunda durur:
//   fr:<kimlik>    -> { friends, inc, out }   (kimlik = küçük harfli kullanıcı adı)
//   inv:<kimlik>   -> bekleyen oda davetleri
//   dv:<özet>      -> davet bildiriminin cevap anahtarı (tek kullanımlık, 2 saat)
//   ps:<kimlik>    -> bildirim abonelikleri (cihaz başına bir tane)
//   pe:<özet>      -> abonelik adresi hangi hesapta
//   where:<kimlik> -> şu an hangi odada
//   vapid          -> Web Push anahtar çifti
//   fc:<kimlik>    -> Android uygulamasının cihaz kayıtları (Firebase)
//   ft:<özet>      -> cihaz kaydı hangi hesapta
import { newVapid, PushSub, sendPush, validSub, Vapid } from "./push";
import { sha256 } from "./auth";
import { sendFcm } from "./fcm";

const MAX_FRIENDS = 30;
const MAX_PENDING = 20;
const MAX_SUBS = 8;
const INVITE_MS = 6 * 3600 * 1000;
const REPLY_MS = 2 * 3600 * 1000;
export const SOON_MS = 10 * 60 * 1000; // "10 dakikaya"

type Rel = { friends: string[]; inc: string[]; out: string[] };
type Invite = { from: string; room: string; t: number };
type Reply = { to: string; from: string; room: string; exp: number; used?: boolean };
type FcmTok = { token: string; t: number };
type Where = { room: string; t: number };
export type Note = { title: string; body: string; url: string; tag: string; kind: string; k?: string };
export type Result = { ok: true; [k: string]: unknown } | { ok: false; error: string; status: number };

const idOf = (name: string) => name.toLocaleLowerCase("tr");
const fail = (error: string, status = 400): Result => ({ ok: false, error, status });

export class Social {
  // fcm: Firebase hizmet hesabı (ayarlı değilse boş); Android uygulamasına bildirim için.
  constructor(private st: DurableObjectStorage, private fcm: () => string = () => "") {}

  private async rel(id: string): Promise<Rel> {
    return (await this.st.get<Rel>("fr:" + id)) ?? { friends: [], inc: [], out: [] };
  }
  private async nameOf(id: string): Promise<string | null> {
    return (await this.st.get<{ name: string }>("u:" + id))?.name ?? null;
  }
  private async names(ids: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const id of ids) { const n = await this.nameOf(id); if (n) out.push(n); }
    return out;
  }

  async list(id: string): Promise<Result> {
    const r = await this.rel(id);
    const friends: { name: string; room: string }[] = [];
    for (const f of r.friends) {
      const name = await this.nameOf(f);
      if (!name) continue;
      const w = await this.st.get<Where>("where:" + f);
      friends.push({ name, room: w && Date.now() - w.t < 24 * 3600 * 1000 ? w.room : "" });
    }
    friends.sort((a, b) => a.name.localeCompare(b.name, "tr"));
    const invites: { from: string; room: string; t: number }[] = [];
    for (const i of await this.invites(id)) {
      const from = await this.nameOf(i.from);
      if (from && r.friends.includes(i.from)) invites.push({ from, room: i.room, t: i.t });
    }
    return { ok: true, friends, incoming: await this.names(r.inc), outgoing: await this.names(r.out), invites };
  }

  private async invites(id: string): Promise<Invite[]> {
    const all = (await this.st.get<Invite[]>("inv:" + id)) ?? [];
    return all.filter((i) => Date.now() - i.t < INVITE_MS);
  }

  // İstek gönder. Karşı taraf zaten istek göndermişse doğrudan arkadaş olunur.
  async add(id: string, targetName: string, origin: string): Promise<Result> {
    const tid = idOf(targetName);
    if (tid === id) return fail("Kendini ekleyemezsin");
    const tName = await this.nameOf(tid);
    const myName = await this.nameOf(id);
    if (!tName || !myName) return fail("Böyle bir kullanıcı bulunamadı", 404);
    const mine = await this.rel(id);
    if (mine.friends.includes(tid)) return fail("Zaten arkadaşsınız", 409);
    if (mine.inc.includes(tid)) return this.answer(id, tName, true, origin);
    if (mine.out.includes(tid)) return { ok: true, state: "sent", name: tName };
    if (mine.friends.length >= MAX_FRIENDS) return fail("Arkadaş listen dolu");
    if (mine.out.length >= MAX_PENDING) return fail("Bekleyen çok fazla isteğin var");
    const theirs = await this.rel(tid);
    if (theirs.inc.length >= MAX_PENDING) return fail("Bu kullanıcı şu an istek alamıyor");
    mine.out.push(tid);
    theirs.inc.push(id);
    await this.st.put({ ["fr:" + id]: mine, ["fr:" + tid]: theirs });
    await this.notify([tid], {
      title: "Arkadaşlık isteği", body: `${myName} seni arkadaş olarak eklemek istiyor`,
      url: "/", tag: "istek-" + id, kind: "request",
    }, origin);
    return { ok: true, state: "sent", name: tName };
  }

  async answer(id: string, fromName: string, accept: boolean, origin: string): Promise<Result> {
    const fid = idOf(fromName);
    const mine = await this.rel(id);
    if (!mine.inc.includes(fid)) return fail("Bu istek geri alınmış ya da zaten yanıtlanmış", 404);
    const theirs = await this.rel(fid);
    mine.inc = mine.inc.filter((x) => x !== fid);
    theirs.out = theirs.out.filter((x) => x !== id);
    if (accept) {
      if (mine.friends.length >= MAX_FRIENDS || theirs.friends.length >= MAX_FRIENDS) return fail("Arkadaş listesi dolu");
      if (!mine.friends.includes(fid)) mine.friends.push(fid);
      if (!theirs.friends.includes(id)) theirs.friends.push(id);
    }
    await this.st.put({ ["fr:" + id]: mine, ["fr:" + fid]: theirs });
    if (accept) {
      const myName = (await this.nameOf(id)) ?? id;
      await this.notify([fid], {
        title: "Artık arkadaşsınız", body: `${myName} arkadaşlık isteğini kabul etti`,
        url: "/", tag: "kabul-" + id, kind: "accept",
      }, origin);
    }
    return { ok: true, state: accept ? "friends" : "declined", name: (await this.nameOf(fid)) ?? fromName };
  }

  // Arkadaşı sil ya da gönderilmiş isteği geri al.
  async remove(id: string, name: string): Promise<Result> {
    const oid = idOf(name);
    const mine = await this.rel(id);
    const theirs = await this.rel(oid);
    const drop = (r: Rel, x: string) => {
      const n = r.friends.length + r.inc.length + r.out.length;
      r.friends = r.friends.filter((v) => v !== x);
      r.inc = r.inc.filter((v) => v !== x);
      r.out = r.out.filter((v) => v !== x);
      return r.friends.length + r.inc.length + r.out.length !== n;
    };
    // Hiç bağı olmayan (ya da olmayan) bir ad için boş kayıt yazılmasın; çift dokunuş da zararsız.
    const a = drop(mine, oid), b = drop(theirs, id);
    if (!a && !b) return { ok: true };
    await this.st.put({ ["fr:" + id]: mine, ["fr:" + oid]: theirs });
    const dropInv = async (who: string, from: string) => {
      const all = (await this.st.get<Invite[]>("inv:" + who)) ?? [];
      const rest = all.filter((i) => i.from !== from && Date.now() - i.t < INVITE_MS);
      if (rest.length !== all.length) await this.st.put("inv:" + who, rest);
    };
    await dropInv(id, oid);
    await dropInv(oid, id);
    await this.dropReplies((v) => (v.to === id && v.from === oid) || (v.to === oid && v.from === id));
    return { ok: true };
  }

  async invite(id: string, name: string, room: string, origin: string): Promise<Result> {
    const tid = idOf(name);
    const mine = await this.rel(id);
    if (!mine.friends.includes(tid)) return fail("Önce arkadaş olmanız gerekiyor", 403);
    const myName = (await this.nameOf(id)) ?? id;
    const list = (await this.invites(tid)).filter((i) => i.from !== id);
    list.push({ from: id, room, t: Date.now() });
    await this.st.put("inv:" + tid, list.slice(-10));
    // Bildirimdeki "10 dakikaya" düğmesi uygulama kapalıyken de çalışsın: oturum yerine yalnızca
    // bu davete cevap vermeye yarayan bir anahtar gider (burada özeti durur). Yeni davet eskisini düşürür.
    await this.dropReplies((v) => v.to === tid && v.from === id);
    const k = [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, "0")).join("");
    await this.st.put("dv:" + (await sha256(k)), { to: tid, from: id, room, exp: Date.now() + REPLY_MS } satisfies Reply);
    const sent = await this.notify([tid], {
      title: `${myName} seni çağırıyor`, body: "Birlikte izlemek için dokun",
      url: "/?oda=" + encodeURIComponent(room), tag: "davet-" + id, kind: "invite", k,
    }, origin);
    return { ok: true, pushed: sent > 0 };
  }

  // Seçilen ve süresi geçmiş cevap anahtarlarını siler.
  private async dropReplies(pick: (v: Reply) => boolean): Promise<void> {
    const now = Date.now();
    for (const [key, v] of await this.st.list<Reply>({ prefix: "dv:" })) if (v.exp < now || pick(v)) await this.st.delete(key);
  }

  // Davet bildiriminden "10 dakikaya". Kimlik anahtarın kendisidir. Aynı anahtar ikinci kez
  // gelirse (ağ koptu, ikinci cihaz) yine "tamam" denir ama çağırana yeniden haber gitmez.
  async inviteReply(k: string): Promise<Result> {
    const key = "dv:" + (await sha256(k));
    const v = await this.st.get<Reply>(key);
    if (!v || v.exp < Date.now()) return fail("Bu davetin süresi geçmiş", 410);
    if (!(await this.rel(v.to)).friends.includes(v.from)) return fail("Önce arkadaş olmanız gerekiyor", 403);
    if (v.used) return { ok: true, again: true };
    await this.st.put(key, { ...v, used: true } satisfies Reply);
    return { ok: true, again: false, id: v.to, name: (await this.nameOf(v.to)) ?? v.to, from: v.from, room: v.room };
  }
  async replyNotify(fromId: string, id: string, name: string, room: string, origin: string): Promise<void> {
    await this.notify([fromId], {
      title: `${name} 10 dakikaya geliyor`, body: "Çağrını gördü, haber verdi",
      url: "/?oda=" + encodeURIComponent(room), tag: "cevap-" + id, kind: "reply",
    }, origin);
  }

  async dismiss(id: string, room: string): Promise<Result> {
    await this.st.put("inv:" + id, (await this.invites(id)).filter((i) => i.room !== room));
    return { ok: true };
  }

  // Oda nesnesi bildirir: kullanıcı odaya girdi (room) ya da çıktı ("").
  async setWhere(id: string, room: string, onlyIf = ""): Promise<void> {
    if (room) {
      await this.st.put("where:" + id, { room, t: Date.now() } satisfies Where);
      // Odaya girdiyse o odanın daveti artık gereksiz.
      const inv = await this.invites(id);
      if (inv.some((i) => i.room === room)) await this.st.put("inv:" + id, inv.filter((i) => i.room !== room));
      await this.dropReplies((v) => v.to === id && v.room === room);
      return;
    }
    const w = await this.st.get<Where>("where:" + id);
    if (w && (!onlyIf || w.room === onlyIf)) await this.st.delete("where:" + id);
  }

  // Odada yazılan mesajı, o odada daha önce bulunmuş ama şu an orada olmayan
  // arkadaşlara bildir.
  async chatNotify(fromId: string, room: string, text: string, absent: string[], origin: string): Promise<void> {
    const mine = await this.rel(fromId);
    const to = absent.filter((a) => mine.friends.includes(a));
    if (!to.length) return;
    const myName = (await this.nameOf(fromId)) ?? fromId;
    await this.notify(to, {
      title: myName, body: text.length > 140 ? text.slice(0, 139) + "…" : text,
      url: "/?oda=" + encodeURIComponent(room), tag: "sohbet-" + fromId, kind: "chat",
    }, origin);
  }

  // Takip edilen dizinin yeni bölümü çıktı (bkz. tvmaze.ts).
  async episodeNotify(ids: string[], note: Note, origin: string): Promise<number> {
    return this.notify(ids, note, origin);
  }

  // ---------- Bildirim abonelikleri ----------
  async vapid(): Promise<Vapid> {
    let v = await this.st.get<Vapid>("vapid");
    if (!v) { v = await newVapid(); await this.st.put("vapid", v); }
    return v;
  }
  async pushKey(): Promise<Result> {
    return { ok: true, key: (await this.vapid()).pub };
  }

  async subscribe(id: string, raw: unknown): Promise<Result> {
    const sub = validSub(raw);
    if (!sub) return fail("Bildirim aboneliği geçersiz");
    const pe = "pe:" + (await sha256(sub.endpoint));
    // Aynı cihazda başka hesap açıldıysa bildirimler eski hesaba gitmesin.
    const prev = await this.st.get<string>(pe);
    if (prev && prev !== id) await this.dropSub(prev, sub.endpoint);
    const list = ((await this.st.get<PushSub[]>("ps:" + id)) ?? []).filter((s) => s.endpoint !== sub.endpoint);
    list.push(sub);
    while (list.length > MAX_SUBS) {
      const old = list.shift()!;
      await this.st.delete("pe:" + (await sha256(old.endpoint)));
    }
    await this.st.put({ ["ps:" + id]: list, [pe]: id });
    return { ok: true };
  }

  async unsubscribe(id: string, endpoint: string): Promise<Result> {
    await this.dropSub(id, endpoint);
    return { ok: true };
  }

  private async dropSub(id: string, endpoint: string): Promise<void> {
    const list = (await this.st.get<PushSub[]>("ps:" + id)) ?? [];
    const rest = list.filter((s) => s.endpoint !== endpoint);
    if (rest.length !== list.length) await this.st.put("ps:" + id, rest);
    await this.st.delete("pe:" + (await sha256(endpoint)));
  }

  // Şifre yenilenince bütün cihazların bildirim kaydı silinir (kaybolan telefona
  // gitmesin); hesabı açık olan cihaz uygulama açılınca kendini yeniden kaydeder.
  async forgetDevices(id: string): Promise<void> {
    for (const s of (await this.st.get<PushSub[]>("ps:" + id)) ?? []) await this.dropSub(id, s.endpoint);
    for (const t of (await this.st.get<FcmTok[]>("fc:" + id)) ?? []) await this.dropFcm(id, t.token);
  }

  // Android uygulaması: Firebase cihaz kaydı.
  async fcmRegister(id: string, token: string): Promise<Result> {
    if (!/^[\w:\-.]{20,4096}$/.test(token)) return fail("Cihaz kaydı geçersiz");
    const ft = "ft:" + (await sha256(token));
    const prev = await this.st.get<string>(ft);
    if (prev && prev !== id) await this.dropFcm(prev, token);
    const list = ((await this.st.get<FcmTok[]>("fc:" + id)) ?? []).filter((t) => t.token !== token);
    list.push({ token, t: Date.now() });
    while (list.length > MAX_SUBS) {
      const old = list.shift()!;
      await this.st.delete("ft:" + (await sha256(old.token)));
    }
    await this.st.put({ ["fc:" + id]: list, [ft]: id });
    return { ok: true };
  }
  async fcmUnregister(id: string, token: string): Promise<Result> {
    await this.dropFcm(id, token);
    return { ok: true };
  }
  private async dropFcm(id: string, token: string): Promise<void> {
    const list = (await this.st.get<FcmTok[]>("fc:" + id)) ?? [];
    const rest = list.filter((t) => t.token !== token);
    if (rest.length !== list.length) await this.st.put("fc:" + id, rest);
    await this.st.delete("ft:" + (await sha256(token)));
  }

  async test(id: string, origin: string): Promise<Result> {
    const n = await this.notify([id], {
      title: "Bildirimler açık", body: "Arkadaşın seni çağırınca burada göreceksin.",
      url: "/", tag: "deneme", kind: "test",
    }, origin);
    return n > 0 ? { ok: true } : fail("Bildirim gönderilemedi", 502);
  }

  // Kaç cihaza ulaştığını döndürür.
  private async notify(ids: string[], note: Note, origin: string): Promise<number> {
    let sent = 0;
    let v: Vapid | null = null;
    for (const id of ids) {
      const list = (await this.st.get<PushSub[]>("ps:" + id)) ?? [];
      if (list.length) {
        v ??= await this.vapid();
        const results = await Promise.all(list.map((s) => sendPush(v!, s, note, origin)));
        sent += results.filter((r) => r === "ok").length;
        const gone = list.filter((_, i) => results[i] === "gone");
        for (const g of gone) await this.dropSub(id, g.endpoint);
      }
      const account = this.fcm();
      const toks = account ? (await this.st.get<FcmTok[]>("fc:" + id)) ?? [] : [];
      if (toks.length) {
        const results = await Promise.all(toks.map((t) => sendFcm(account, t.token, { ...note })));
        sent += results.filter((r) => r === "ok").length;
        for (const [i, t] of toks.entries()) if (results[i] === "gone") await this.dropFcm(id, t.token);
      }
    }
    return sent;
  }
}
