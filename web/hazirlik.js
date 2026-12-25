// ---------- "İndir ve izle" hazırlığı ----------
// Kart görününce arkada yalnızca bağlantı kurulur (veri istenmez, hiçbir şey
// inmez); dokununca ilk parça hemen istenir. Bir de ölçülen hızlar burada durur:
// kartta ve bekleme satırında "21:40 gibi" yazısı yalnızca ölçüm güvenilirken çıkar.
//
// transfer.js'ten kullanılanlar: peers, laneKey, newPc, closeLane, sendSignal,
// download, renderOffer. Oradan çağrılanlar: onHatIste, onHatAl, hizTut, offerSure.

// ---------- Önden bağlantı ----------
// Şerit 0 kullanılmaz: eski sürüm gönderici onu "indirme başladı" sayıp ekranında
// gösterir. Yeni sürüm yanıta warm koyar; koymayanla bağlantı bırakılır ve
// dokununca bugüne kadarki yol işler.
const ON_HAT_SERIT = 1;
const ON_HAT_OMUR = 10 * 60 * 1000; // dokunulmayan bağlantı boşuna açık durmasın
let onHat = null;      // { key, want, p, ok, son }
let onHatWant = "";    // hangi kişi + dosya için hazırlanıyor
let onHatKim = null;   // { id, file }
let onHatDeneme = 0;
let onHatT = 0;

function onHatIste(m) {
  const want = m ? `${m.id}|${m.file.size}|${m.file.name}` : "";
  if (want === onHatWant) return;
  onHatBirak();
  onHatWant = want;
  onHatKim = m ? { id: m.id, file: { name: m.file.name, size: m.file.size } } : null;
  onHatDeneme = 0;
  // Film bu cihazda zaten varsa kart birazdan kalkar; ona bağlantı kurulmasın.
  if (want) onHatT = setTimeout(onHatKur, 400);
}

function onHatBirak() {
  clearTimeout(onHatT);
  const h = onHat;
  onHat = null;
  if (!h) return;
  clearTimeout(h.son);
  if (peers.get(h.key) === h.p) closeLane(h.key);
}

async function onHatKur() {
  if (onHat || !onHatKim || download || document.hidden || onHatDeneme >= 4) return;
  onHatDeneme++;
  const { id, file } = onHatKim;
  const key = laneKey(id, ON_HAT_SERIT);
  try {
    await loadIceServers();
    if (onHat || !onHatKim || onHatKim.id !== id || onHatKim.file.name !== file.name || onHatKim.file.size !== file.size || download || peers.has(key)) return;
    const sid = Math.random().toString(36).slice(2, 10);
    const pc = newPc(id, ON_HAT_SERIT, sid);
    const ch = pc.createDataChannel("file", { ordered: true });
    ch.binaryType = "arraybuffer";
    const p = { pc, channel: ch, role: "recv", sid, lane: ON_HAT_SERIT, seg: null, lastData: performance.now(), sideOnly: false };
    const h = onHat = { key, want: onHatWant, p, ok: false, son: 0 };
    const birak = () => { if (onHat === h) onHatBirak(); };
    peers.set(key, p);
    p.onAnswer = (d) => { if (d.v === 2 && d.warm) h.ok = true; else birak(); };
    ch.onclose = birak;
    pc.onconnectionstatechange = () => { if (/^(failed|disconnected)$/.test(pc.connectionState)) birak(); };
    setTimeout(() => { if (ch.readyState !== "open") birak(); }, 25000);
    h.son = setTimeout(birak, ON_HAT_OMUR);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (onHat !== h) return;
    sendSignal(id, { kind: "offer", sdp: offer.sdp, file, v: 2, lane: ON_HAT_SERIT, sid, warm: 1 });
  } catch (err) { console.warn("[SyncWatch] önden bağlantı", err); onHatBirak(); }
}

// Dokunuldu: hazır bağlantıyı indirmeye devret (yoksa null).
function onHatAl(m) {
  const h = onHat;
  if (!h) return null;
  const uygun = h.ok && h.want === `${m.id}|${m.file.size}|${m.file.name}` && peers.get(h.key) === h.p &&
    /^(new|connecting|connected)$/.test(h.p.pc.connectionState) && /^(connecting|open)$/.test(h.p.channel.readyState);
  if (!uygun) { onHatBirak(); return null; }
  onHat = null;
  clearTimeout(h.son);
  peers.delete(h.key);
  return h.p;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && onHatWant && !onHat) { clearTimeout(onHatT); onHatT = setTimeout(onHatKur, 400); }
});

// ---------- Ölçülen hızlar ----------
// Kişi başına (buluttan inende "bulut") son üç filmin ortalama hızı bu cihazda
// saklanır. Aynı film yarıda kesilip sürerse kaydı yenilenir, çoğalmaz.
const HIZ_ANAHTAR = "sw-hiz";
const HIZ_EN_AZ_SN = 30;
const HIZ_EN_AZ_BAYT = 20 * 1024 * 1024;
const HIZ_ESKI_MS = 14 * 24 * 3600 * 1000;
const hizKim = (source, name) => source === "cloud" ? "bulut" : "k:" + String(name || "").toLocaleLowerCase("tr");
const hizAg = () => (navigator.connection && navigator.connection.type) || "";
function hizOku() {
  try { const d = JSON.parse(localStorage.getItem(HIZ_ANAHTAR) || "{}"); return d && typeof d === "object" ? d : {}; } catch { return {}; }
}

// transfer.js'in saniyelik ölçümünden çağrılır (indirme sürerken).
function hizTut(dl, now) {
  if (dl.hizT0 == null) { if (dl.received > (dl.startAt || 0)) { dl.hizT0 = dl.hizYaz = now; dl.hizB0 = dl.received; } return; }
  if (now - dl.hizYaz < 10000) return;
  dl.hizYaz = now;
  const sn = (now - dl.hizT0) / 1000, bayt = dl.received - dl.hizB0;
  if (sn < HIZ_EN_AZ_SN || bayt < HIZ_EN_AZ_BAYT) return;
  const d = hizOku(), kim = hizKim(dl.source, dl.peerName);
  const film = `${dl.file.size}-${dl.file.name}`;
  const l = (Array.isArray(d[kim]) ? d[kim] : []).filter((x) => x && x.f !== film);
  l.push({ f: film, v: Math.round(bayt / sn), t: Date.now(), ag: hizAg() });
  d[kim] = l.slice(-3);
  try { localStorage.setItem(HIZ_ANAHTAR, JSON.stringify(d)); } catch {}
}

// Güvenilir hız (bayt/sn) ya da 0: aynı ağ türünde son iki film birbirini
// %20 içinde tutuyorsa. İkisinin yavaşı alınır (yanlış saat güven kırar).
function hizGuven(kim) {
  const l = (hizOku()[kim] || []).filter((x) => x && x.v > 0 && x.ag === hizAg() && Date.now() - x.t < HIZ_ESKI_MS).slice(-2);
  if (l.length < 2) return 0;
  const a = Math.min(l[0].v, l[1].v), b = Math.max(l[0].v, l[1].v);
  return b <= a * 1.2 ? a : 0;
}

// Karttaki not: basarsan ne zaman takılmadan başlar. Bilinmiyorsa boş.
function offerSure(source, name, size, dur) {
  const v = hizGuven(hizKim(source, name));
  if (!(v > 0) || !(dur > 0) || !isFinite(dur) || !(size > 0) || typeof bufNeed !== "function") return "";
  const pos = state ? Math.min(dur, Math.max(0, expectedPosition() || 0)) : 0;
  const sn = bufNeed(size, dur, pos, v, true) / v;
  if (sn <= 15) return "Hemen başlar.";
  if (sn < 300) return `${bufEtaText(sn).replace(/^./, (c) => c.toLocaleUpperCase("tr"))} sonra takılmadan başlar.`;
  return `Şimdi basarsan ${saatYaz(saatYuvarla(Date.now() + sn * 1000))} gibi takılmadan başlar.`;
}
// Kart ekranda beklerken saat eskimesin.
setInterval(() => { if (!document.hidden && !$("offer").hidden && !$("offerSure").hidden) renderOffer(); }, 30000);

// ---------- Bekleme saati ----------
const saatYuvarla = (ms) => Math.ceil(ms / 300000) * 300000; // 5 dakikaya, geç tarafa
function saatYaz(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
// "21:40'ta", "21:30'da", "21:35'te": ek okunan son sayıya uyar.
function saatEk(ms) {
  const d = new Date(ms), dk = d.getMinutes(), n = dk || d.getHours();
  const son = n % 10;
  const ek = son ? { 1: "de", 2: "de", 3: "te", 4: "te", 5: "te", 6: "da", 7: "de", 8: "de", 9: "da" }[son]
    : { 0: "da", 10: "da", 20: "de", 30: "da", 40: "ta", 50: "de" }[n];
  return `${saatYaz(ms)}'${ek}`;
}

// Bekleme satırı (player.js renderRoomBar) her çizimde kalan süreyi verir; saat
// ancak tahmin en az 15 sn boyunca %20'den az oynadıysa döner, yoksa "" (o zaman
// eskisi gibi "yaklaşık 12 dk" yazar). Bekleyen iki taraf da kendi hesaplar,
// ağdan ek bilgi gitmez.
let saatIz = null; // { id, son: [[zaman, bitiş]], saat }
function saatBekle(h, now = Date.now()) {
  if (!h || !h.buf || !(h.eta >= 300)) { saatIz = null; return ""; }
  if (!saatIz || saatIz.id !== h.id) saatIz = { id: h.id, son: [], saat: 0 };
  const z = saatIz;
  const bit = now + h.eta * 1000;
  if (!z.son.length || now - z.son[z.son.length - 1][0] >= 3000) z.son.push([now, bit]);
  while (z.son.length > 2 && now - z.son[1][0] >= 20000) z.son.shift();
  const uc = z.son.map((x) => x[1]);
  const oynama = Math.max(...uc) - Math.min(...uc);
  if (z.son.length < 4 || now - z.son[0][0] < 15000 || oynama > h.eta * 200) { z.saat = 0; return ""; }
  // Yazılan saat sınırda ileri geri gitmesin.
  if (!z.saat || bit > z.saat + 60000 || bit < z.saat - 7 * 60000) z.saat = saatYuvarla(bit);
  return saatEk(z.saat);
}
