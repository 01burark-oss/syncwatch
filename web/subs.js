// Altyazı: odaya paylaşılır, herkeste aynı anda görünür.
// - .srt / .vtt okunur (Türkçe karakterler için UTF-8 değilse Windows-1254).
// - Kaydırma (±0,5 sn) odadaki herkese uygulanır.
// - Otomatik eşitleme: videonun (dosya ya da inerken izlenen akış) birkaç yerinden ses
//   çalmadan okunur, konuşma olan anlar cihazda bulunur (subvad.js, ffsubsync
//   yöntemi) ve altyazı satırlarıyla FFT ile hizalanır; birkaç saniye sürer.
//   Emin olunamazsa sunucudaki Whisper'a sorulur. Dil fark etmez (İngilizce ses
//   + Türkçe altyazı da olur), çünkü kelimelere değil konuşmanın ne zaman olduğuna bakılır.
// - Otomatik Türkçe altyazı: film/dizi açılınca (dosya, torrent ya da odadan
//   indirme) arka planda aranır, en uygunu odaya eklenir ve oynatma başlamadan
//   eşitlenir. Odada iki kişi aynı anda açarsa sunucu yalnızca birine izin verir.
//
// app.js'teki genel değişken/fonksiyonları kullanır:
//   $, video, send, toast, roomId, myName, myFileObj, fmtTime
"use strict";

let subCues = [];        // [{ start, end, html }] (kaydırmasız, sıralı)
let subName = "";
let subOffset = 0;       // sn; artı = altyazı daha geç görünür
let subOn = true;        // bu cihazda göster/gizle
let aiAvailable = false; // sunucu söyler (welcome)
let syncBusy = false;
// Otomatik Türkçe altyazı (aşağıda)
let subAutoOn = localStorage.getItem("sw-sub-auto") !== "0";
let subFilm = "";        // açık videonun yapım kimliği: tt0133093 ya da tt0944947:1:3
let subAutoName = "";    // en son bakılan video (aynı videoda yeniden aranmasın)
let subAutoSeq = 0;
let subAutoWait = null;  // sunucudan izin beklenen arama sonucu
// .ass/.ssa: ham metin (gerçek haliyle çizilir, assub.js) ya da videonun içindeki iz
let subAss = "";         // dosyadan/internetten gelen ASS metni
let subEmbed = null;     // { n, kind, lang, name }: videonun (MKV) içindeki altyazı izi
let subMsgSeq = 0;

const subLayer = $("subLayer");

// ---------- Dosyadan okuma ----------
$("subInput").addEventListener("change", (e) => { loadSubtitle(e.target.files[0]); e.target.value = ""; });

async function loadSubtitle(f) {
  if (!f) return;
  if (f.size > 3 * 1024 * 1024) { toast("Altyazı dosyası çok büyük"); return; }
  shareSubtitle(f.name, await f.arrayBuffer());
}

// Altyazı içeriğini (dosyadan ya da internetten) çözüp odaya paylaşır.
function shareSubtitle(name, buf, opts) {
  const text = subDecode(buf);
  if (assIs(name, text)) return shareAss(name, text, opts);
  const cues = parseSubs(text);
  if (!cues.length) { toast("Bu dosyada altyazı satırı bulunamadı"); return false; }
  const data = JSON.stringify(cues.map((c) => [round2(c.start), round2(c.end), c.text]));
  if (data.length > 900 * 1024) { toast("Altyazı dosyası çok büyük"); return false; }
  setSubs(name, cues, 0);
  // Odaya paylaş ("type" ilk alan olmalı, sunucu büyük mesajı buna göre kabul eder).
  const msg = { type: "subtitle", name, data };
  // Hangi filmin altyazısı (otomatik altyazı, başka filme geçince bunu değiştirir).
  if (subFilm) msg.film = subFilm;
  send(msg);
  toast(opts && opts.toast || "Altyazı eklendi · odadaki herkeste görünür");
  return true;
}

const round2 = (x) => Math.round(x * 100) / 100;

// Altyazı dosyasının kodlaması: UTF-16 (BOM ile), UTF-8, değilse Windows-1254.
// Neredeyse tamamı UTF-8 olup birkaç bozuk bayt taşıyan dosya da UTF-8 sayılır
// (yoksa bütün Türkçe harfler "Ã¼" gibi bozuk çıkıyordu).
function subDecode(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder("utf-16le").decode(b);
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder("utf-16be").decode(b);
  // BOM'suz UTF-16: ilk baytlarda sıfırlar çoğunlukta tek ya da çift sırada durur.
  if (b.length >= 8) {
    let ev = 0, od = 0;
    const n = Math.min(b.length, 400) & ~1;
    for (let i = 0; i < n; i += 2) { if (!b[i]) ev++; if (!b[i + 1]) od++; }
    if (od > n / 4 && ev < n / 40) return new TextDecoder("utf-16le").decode(b);
    if (ev > n / 4 && od < n / 40) return new TextDecoder("utf-16be").decode(b);
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch {}
  const loose = new TextDecoder("utf-8").decode(b);
  const bad = (loose.match(/\uFFFD/g) || []).length;
  const good = (loose.match(/[^\x00-\x7F\uFFFD]/g) || []).length;
  if (bad <= 8 && good >= bad * 20) return loose.replace(/\uFFFD/g, "");
  return new TextDecoder("windows-1254").decode(b);
}

// .ass/.ssa: odaya sıkıştırılmış ham metin (assz) gider, herkes gerçek haliyle görür.
// Eski sayfalar için sığarsa düz satırlar (data) da eklenir.
function shareAss(name, text, opts) {
  const cues = assCues(text);
  if (!cues.length) { toast("Bu dosyada altyazı satırı bulunamadı"); return false; }
  if (text.length > 12 * 1024 * 1024) { toast("Altyazı dosyası çok büyük"); return false; }
  setSubs(name, cues, 0, { ass: text });
  const film = subFilm;
  assPack(text).then((assz) => {
    if (assz.length > 880 * 1024) { toast("Altyazı odaya gönderilemeyecek kadar büyük, yalnızca sende görünüyor"); return; }
    let data = JSON.stringify(cues.map((c) => [round2(c.start), round2(c.end), c.text]));
    if (data.length + assz.length > 880 * 1024) data = "";
    const msg = { type: "subtitle", name, data, assz };
    if (film) msg.film = film;
    if (opts && opts.quiet) msg.quiet = true;
    send(msg);
  }).catch((err) => console.warn("ass paylaşma", err));
  if (!(opts && opts.quiet)) toast(opts && opts.toast || "Altyazı eklendi · odadaki herkeste görünür");
  return true;
}

function parseTime(s) {
  const m = s.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/);
  if (!m) return NaN;
  return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, "0")) / 1000;
}

function parseSubs(text) {
  const out = [];
  const blocks = text.replace(/^﻿/, "").replace(/\r/g, "").split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split("\n").filter((l) => l.trim() !== "");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, z] = lines[i].split("-->");
    const start = parseTime(a), end = parseTime(z);
    if (!(end > start)) continue;
    const text = cleanCueText(lines.slice(i + 1).join("\n"));
    if (!text) continue;
    out.push({ start, end, text });
  }
  out.sort((x, y) => x.start - y.start);
  return out;
}

const SUB_ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: "\u00a0", lrm: "", rlm: "" };
function cleanCueText(t) {
  return String(t)
    .replace(/\{\\[^}]*\}/g, "")           // {\an8} gibi SSA etiketleri
    .replace(/<(?!\/?(i|b|u)>)[^>]*>/gi, "")  // i/b/u dışındaki etiketler
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp|lrm|rlm);/g, (_, k) => SUB_ENT[k]) // .vtt'deki karakter adları
    .trim();
}

// Metni güvenli HTML'e çevir: yalnızca <i>, <b>, <u> ve satır sonu kalır.
function safeHtml(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/&lt;(\/?)(i|b|u)&gt;/gi, "<$1$2>")
    .replace(/\n/g, "<br>");
}

// ---------- Odadan gelenler ----------
function onSubMessage(m) {
  if (m.type === "subtitle") {
    const seq = ++subMsgSeq;
    if (m.embed && typeof m.embed === "object") {
      if (!sameEmbed(m.embed, subEmbed)) setSubs(m.name, [], Number(m.offset) || 0, { embed: m.embed });
      else { subName = m.name; subOffset = Number(m.offset) || 0; renderSubMenu(); }
      if (!m.quiet && m.by !== myName) toast(`${m.by} videodaki altyazıyı açtı`);
      return;
    }
    if (typeof m.assz === "string" && m.assz) {
      assUnpack(m.assz).then((text) => {
        if (seq !== subMsgSeq) return;
        if (text === subAss && m.name === subName) { subOffset = Number(m.offset) || 0; renderSubMenu(); return; }
        setSubs(m.name, assCues(text), Number(m.offset) || 0, { ass: text });
        if (!m.quiet && m.by !== myName) toast(`${m.by} altyazı ekledi`);
      }).catch((err) => console.warn("ass açılamadı", err));
      return;
    }
    let cues = [];
    try {
      cues = JSON.parse(m.data)
        .map(([start, end, text]) => ({ start: +start, end: +end, text: cleanCueText(text) }))
        .filter((c) => c.end > c.start && c.text);
    } catch { return; }
    setSubs(m.name, cues, Number(m.offset) || 0);
    if (!m.quiet && m.by !== myName) toast(`${m.by} altyazı ekledi`);
  } else if (m.type === "subOffset") {
    subOffset = Number(m.offset) || 0;
    renderSubMenu();
    renderSubNow(true);
    if (m.by !== myName) toast(`${m.by} altyazıyı ${fmtOffset(subOffset)} olarak ayarladı${m.auto ? " (otomatik)" : ""}`);
  } else if (m.type === "subAuto") {
    subAutoAnswer(m);
  } else if (m.type === "subClear") {
    setSubs("", [], 0);
    if (m.by !== myName) toast(`${m.by} altyazıyı kaldırdı`);
  }
}

function setSubs(name, cues, offset, extra) {
  subName = name;
  // HTML her zaman burada, güvenli biçimde üretilir.
  for (const c of cues) c.html = safeHtml(c.text);
  subCues = cues;
  subOffset = offset;
  const ass = (extra && extra.ass) || "";
  const embed = (extra && extra.embed) || null;
  const was = subAss, wasEmbed = subEmbed;
  subAss = ass;
  subEmbed = embed;
  if (embed) { if (!sameEmbed(embed, wasEmbed)) embedOpen(); }
  else {
    embedStop();
    if (ass && ass !== was) assOpenText(ass);
    else if (!ass) assHide();
  }
  renderSubMenu();
  renderSubNow(true);
}
function sameEmbed(a, b) { return !!a && !!b && a.n === b.n && a.kind === b.kind; }

// ---------- Ekrana çizme ----------
let lastSubHtml = null;
function activeCues(t) {
  // İkili arama: başlangıcı t'den küçük son satır; geriye doğru çakışanları topla.
  let lo = 0, hi = subCues.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (subCues[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const res = [];
  for (let i = idx; i >= 0 && i > idx - 6; i--) if (subCues[i].end > t) res.unshift(subCues[i]);
  return res;
}
function renderSubNow(force) {
  const t = video.currentTime - subOffset;
  const html = subOn && subCues.length ? activeCues(t).map((c) => `<span>${c.html}</span>`).join("<br>") : "";
  if (!force && html === lastSubHtml) return;
  lastSubHtml = html;
  subLayer.innerHTML = html;
  subLayer.hidden = !html;
}
// Altyazı yokken her karede uyanmasın (ana sayfada da sürekli kare istiyordu, zayıf
// cihazda boşuna iş): o zaman 250 ms'de bir bakılır, altyazı gelince karede bir.
(function loop() {
  const busy = subCues.length || assInst;
  if (subCues.length) renderSubNow(false);
  if (assInst) assApply();
  if (busy) requestAnimationFrame(loop); else setTimeout(loop, 250);
})();

// ---------- Görünüm (boyut ve konum, bu cihaza özel) ----------
const SUB_SIZES = [["Küçük", 0.75], ["Normal", 1], ["Büyük", 1.3], ["Çok büyük", 1.65]];
const SUB_POS = [["Altta", "0%"], ["Biraz yukarıda", "10%"], ["Ortaya yakın", "22%"], ["Üstte", "top"]];
function readIdx(key, def, max) {
  let v = def;
  try { const x = localStorage.getItem(key); if (x !== null && x !== "") v = Number(x); } catch {}
  return v >= 0 && v <= max ? Math.round(v) : def;
}
let subSize = readIdx("sw-sub-size", 1, SUB_SIZES.length - 1);
let subPos = readIdx("sw-sub-pos", 0, SUB_POS.length - 1);
function applySubLook() {
  subLayer.style.setProperty("--subScale", String(SUB_SIZES[subSize][1]));
  const pos = SUB_POS[subPos][1];
  subLayer.classList.toggle("top", pos === "top");
  subLayer.style.setProperty("--subLift", pos === "top" ? "0%" : pos);
  $("smSizeVal").textContent = SUB_SIZES[subSize][0];
  $("smPosVal").textContent = SUB_POS[subPos][0];
  $("smSizeMinus").disabled = subSize === 0;
  $("smSizePlus").disabled = subSize === SUB_SIZES.length - 1;
  $("smPosDown").disabled = subPos === 0;
  $("smPosUp").disabled = subPos === SUB_POS.length - 1;
}
function setSubLook(size, pos) {
  subSize = Math.max(0, Math.min(SUB_SIZES.length - 1, size));
  subPos = Math.max(0, Math.min(SUB_POS.length - 1, pos));
  try { localStorage.setItem("sw-sub-size", String(subSize)); localStorage.setItem("sw-sub-pos", String(subPos)); } catch {}
  applySubLook();
}
$("smSizeMinus").addEventListener("click", () => setSubLook(subSize - 1, subPos));
$("smSizePlus").addEventListener("click", () => setSubLook(subSize + 1, subPos));
$("smPosDown").addEventListener("click", () => setSubLook(subSize, subPos - 1));
$("smPosUp").addEventListener("click", () => setSubLook(subSize, subPos + 1));
applySubLook();

// ---------- Kaydırma ----------
function fmtOffset(o) {
  if (Math.abs(o) < 0.05) return "0 sn";
  return (o > 0 ? "+" : "−") + Math.abs(o).toFixed(1).replace(".", ",") + " sn";
}
function setOffset(o, auto) {
  subOffset = round2(Math.max(-3600, Math.min(3600, o)));
  renderSubMenu();
  renderSubNow(true);
  send({ type: "subOffset", offset: subOffset, auto: !!auto });
}

// ---------- Menü (oynatıcıdaki altyazı butonu) ----------
function renderSubMenu() {
  const has = subCues.length > 0 || !!subEmbed || !!subAss;
  if (typeof renderEmbedList === "function") renderEmbedList();
  $("smEmpty").hidden = has || findOpen;
  $("smHas").hidden = !has || findOpen;
  $("smFind").hidden = !findOpen;
  $("cSubs").classList.toggle("on", has && subOn);
  if (typeof renderSubAuto === "function") renderSubAuto();
  if (!has) return;
  // .ass kendi boyut ve konumuyla çizilir; bu ayarlar yalnızca düz altyazı için.
  const assLook = (subAss || (subEmbed && subEmbed.kind === "ass")) && assSupported();
  for (const el of document.querySelectorAll("#smHas .smLook")) el.hidden = assLook;
  $("smName").textContent = subName + (subEmbed && embMissing ? " · açtığın videoda bu iz yok" : "");
  $("smShow").setAttribute("aria-checked", subOn ? "true" : "false");
  $("smOffset").textContent = fmtOffset(subOffset);
  $("smAuto").disabled = syncBusy || !!subEmbed;
  if (subEmbed) $("smAutoSub").textContent = "Videonun kendi altyazısı, zaten eşit";
  else if (!syncBusy) $("smAutoSub").textContent = "Filmin sesine bakıp altyazıyı konuşmaya oturtur";
}
$("smAdd").addEventListener("click", () => $("subInput").click());
$("smReplace").addEventListener("click", () => $("subInput").click());
$("smShow").addEventListener("click", () => { subOn = !subOn; renderSubMenu(); renderSubNow(true); });
$("smMinus").addEventListener("click", () => setOffset(subOffset - 0.5));
$("smPlus").addEventListener("click", () => setOffset(subOffset + 0.5));
$("smReset").addEventListener("click", () => setOffset(0));
$("smClear").addEventListener("click", () => { send({ type: "subClear" }); setSubs("", [], 0); });
$("smAuto").addEventListener("click", () => autoSync());

// ---------- İnternetten altyazı bulma ----------
// Dosya adından film/dizi tahmin edilir, sunucu altyazıları listeler; en uygun
// olan kendiliğinden odaya eklenir, liste başka sürüm seçmek için açık kalır.
let findOpen = false;
let findLang = localStorage.getItem("sw-sublang") || "tur";
let findBusy = false;
let findSeq = 0;
let findUrl = "";       // şu an odaya eklenen sonucun adresi
let findResults = [];

function openSubFind() {
  findOpen = true;
  $("sfQ").value = "";
  $("sfInfo").textContent = "";
  $("sfList").textContent = "";
  findResults = [];
  renderSubMenu();
  renderFindLangs();
  const name = findFileName();
  if (name) runSubFind(true);
  else { $("sfInfo").textContent = "Film ya da dizi adını yaz (dizi için: Dark S01E03)"; $("sfQ").focus(); }
}
function findFileName() {
  if (typeof myFile !== "undefined" && myFile && myFile.name) return myFile.name;
  return "";
}
function renderFindLangs() {
  for (const b of document.querySelectorAll(".sfLangs button")) b.classList.toggle("on", b.dataset.lang === findLang);
}

// OpenSubtitles dosya özeti: boyut + ilk ve son 64 KB'ın 64 bitlik toplamı.
async function movieHash(f) {
  const CH = 65536;
  if (!f || f.size < CH * 2) return "";
  const M = (1n << 64n) - 1n;
  let h = BigInt(f.size);
  for (const part of [f.slice(0, CH), f.slice(f.size - CH)]) {
    const dv = new DataView(await part.arrayBuffer());
    for (let i = 0; i + 8 <= dv.byteLength; i += 8) h = (h + dv.getBigUint64(i, true)) & M;
  }
  return h.toString(16).padStart(16, "0");
}

async function runSubFind(autoPick) {
  const seq = ++findSeq;
  const q = $("sfQ").value.trim();
  const name = findFileName();
  if (!q && !name) { $("sfInfo").textContent = "Film ya da dizi adını yaz"; return; }
  findBusy = true;
  $("sfInfo").textContent = "Aranıyor…";
  $("sfList").textContent = "";
  try {
    const p = new URLSearchParams({ name, lang: findLang });
    if (q) p.set("q", q);
    if (myFileObj) {
      const h = await movieHash(myFileObj).catch(() => "");
      if (h) { p.set("hash", h); p.set("size", String(myFileObj.size)); }
    }
    const res = await fetch(`/api/subs/search?${p}`);
    const data = await res.json().catch(() => ({}));
    if (seq !== findSeq) return;
    if (!res.ok) throw new Error(data.error || "Arama yapılamadı");
    const langName = findLang === "tur" ? "Türkçe" : "İngilizce";
    if (!data.match) {
      $("sfInfo").textContent = `"${(data.guess && data.guess.title) || q}" bulunamadı. Adı düzeltip tekrar ara.`;
      if (!q && data.guess) $("sfQ").value = data.guess.title;
      return;
    }
    const m = data.match;
    const label = m.name + (m.year ? ` (${m.year})` : "") + (m.type === "series" ? ` · ${m.season}. sezon ${m.episode}. bölüm` : "");
    if (!q) $("sfQ").value = m.type === "series" ? `${m.name} S${String(m.season).padStart(2, "0")}E${String(m.episode).padStart(2, "0")}` : m.name + (m.year ? ` ${m.year}` : "");
    findResults = data.results || [];
    $("sfInfo").textContent = findResults.length
      ? `${label} · ${findResults.length} ${langName} altyazı`
      : `${label} için ${langName} altyazı bulunamadı`;
    renderFindList();
    const best = findResults.find((r) => !r.forced) || findResults[0];
    if (autoPick && best) await pickFound(best, label);
  } catch (err) {
    if (seq === findSeq) $("sfInfo").textContent = String(err && err.message || err);
  } finally {
    if (seq === findSeq) findBusy = false;
  }
}

function renderFindList() {
  const list = $("sfList");
  list.textContent = "";
  findResults.forEach((r, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "vmRow" + (r.url === findUrl && subCues.length ? " current" : "");
    const span = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = r.release;
    const small = document.createElement("small");
    const state = r.url === findUrl && subCues.length ? "Odada açık" : r.hashMatch ? "Bu dosyayla birebir eşleşiyor" : i === 0 && !r.forced ? "En uygun görünen" : "";
    small.textContent = [state, r.forced ? "Yalnızca yabancı dildeki konuşmalar" : "", r.note].filter(Boolean).join(" · ");
    span.append(strong, small);
    b.append(span);
    b.addEventListener("click", () => pickFound(r));
    list.append(b);
  });
}

let pickBusy = false;
async function pickFound(r) {
  if (pickBusy) return;
  pickBusy = true;
  try {
    const res = await fetch(`/api/subs/get?u=${encodeURIComponent(r.url)}`);
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || "Altyazı indirilemedi"); }
    const buf = await res.arrayBuffer();
    const name = r.name || (/\.(srt|vtt|ass|ssa)$/i.test(r.release) ? r.release : r.release + ".srt");
    if (shareSubtitle(name, buf)) findUrl = r.url;
  } catch (err) {
    toast(String(err && err.message || err));
  } finally {
    pickBusy = false;
    // Liste yeniden çizilirken tıklanan satır yok olmasın (menü kapanmasın).
    setTimeout(renderFindList, 0);
  }
}

$("smFind1").addEventListener("click", openSubFind);
$("smFind2").addEventListener("click", openSubFind);
$("sSubFind").addEventListener("click", () => {
  closeSheet();
  // Bu tıklama bittikten sonra aç (belge tıklaması menüyü kapatmasın).
  setTimeout(() => {
    closePlayerMenus();
    $("subMenu").hidden = false;
    pWrap.classList.add("menuOpen");
    openSubFind();
  }, 0);
});
$("sfBack").addEventListener("click", () => { findOpen = false; findSeq++; renderSubMenu(); });
$("sfForm").addEventListener("submit", (e) => { e.preventDefault(); runSubFind(false); });
for (const b of document.querySelectorAll(".sfLangs button")) {
  b.addEventListener("click", () => {
    findLang = b.dataset.lang;
    localStorage.setItem("sw-sublang", findLang);
    renderFindLangs();
    runSubFind(false);
  });
}

// Klavye: g / h ile 0,5 sn kaydır (yaygın oynatıcı kısayolu), c ile aç/kapa.
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, [contenteditable]") || e.ctrlKey || e.metaKey || e.altKey || !subCues.length || $("app").hidden) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === "g") setOffset(subOffset - 0.5);
  else if (k === "h") setOffset(subOffset + 0.5);
  else if (k === "c") { subOn = !subOn; renderSubMenu(); renderSubNow(true); }
});

// ---------- Otomatik eşitleme ----------
const SYNC_WINDOW = 45;   // sn ses
const SYNC_SEARCH = 120;  // ±sn arama aralığı
const BIN = 0.1;          // sn

function syncStatus(text) { $("smAutoSub").textContent = text; }

// Sesin okunacağı kaynak: cihazdaki dosya ya da inerken izlenen akış
// (uygulamadaki torrent: swstream adresi; odadan indirme: /akis/v).
// Akışta File nesnesi yoktur, ses aynı adresten ikinci bir oynatıcıyla okunur.
function syncSource() {
  if (myFileObj) return myFileObj;
  if (typeof linkMode === "undefined" || linkMode !== "stream") return null;
  const cur = video.currentSrc || video.src || "";
  if (!/^https?:/.test(cur)) return null;
  try {
    const u = new URL(cur);
    u.searchParams.set("n", `s${Date.now()}`);
    // Yan okuma: uygulama oynatılan yeri buna göre kaydırmasın (bkz. sescoz.js).
    u.searchParams.set("aux", "1");
    return { url: u.href, cors: u.origin !== location.origin };
  } catch { return null; }
}

// quiet: otomatik altyazıdan sonra kendiliğinden çalışır; olmazsa sessizce bırakır.
// Hızlı yol: ses izi videodan doğrudan (çalmadan) okunur, filmin birkaç yerinden
// parça alınır ve hepsi aynı anda yapay zekâya sorulur. Parçaların bulduğu
// kaymalar birbirini tutmalı; tutmuyorsa altyazı başka bir kare hızına (25 /
// 23,976 fps) göre yapılmış olabilir, o zaman altyazı ölçeklenip yeniden denenir.
// Ses izi okunamazsa eski yol: tek parça, gerçek zamanlı dinleme.
async function autoSync(quiet) {
  if (syncBusy || !subCues.length || subEmbed) return;
  const source = syncSource();
  if (!source) { if (quiet) return; toast(typeof linkMode !== "undefined" && linkMode ? "Otomatik eşitleme linkten izlerken çalışmaz, ±0,5 ile ayarlayabilirsin" : "Önce video dosyasını seç"); return; }
  syncBusy = true;
  renderSubMenu();
  const cuesAtStart = subKey(); // odadan aynı altyazı geri gelince dizi değişir, içerik değişmez
  try {
    let wins = null;
    syncWhy = "";
    try {
      wins = await fastWindows(source, quiet);
    } catch (err) {
      console.warn("hızlı ses okuma olmadı, gerçek zamanlı dinlenecek", err);
      syncDiag(String(err && err.message || err).slice(0, 80));
    }
    if (!wins || !wins.length) { const why = syncWhy; syncDiag("yavaş yola dönüldü"); syncWhy = why || "bilinmiyor"; }
    if (subKey() !== cuesAtStart) return; // bu arada altyazı değişti
    let r;
    if (wins && wins.length) {
      r = await localSync(wins, quiet);
      if (subKey() !== cuesAtStart) return;
      if (!r) {
        if (!aiAvailable) throw new Error(SYNC_UNSURE);
        syncStatus(quiet ? "Altyazı arkada zamanlanıyor…" : "Yapay zekâ konuşmayı çözümlüyor…");
        const spansList = await whisperAll(wins);
        if (subKey() !== cuesAtStart) return;
        r = solveSync(wins, spansList);
      }
    } else {
      // Yavaş yol: iki yeri aynı anda gerçek zamanlı dinle; iki ölçüm birbirini tutmalı.
      const why = syncWhy ? ` · hızlı okuma olmadı: ${syncWhy}` : "";
      syncStatus(quiet ? "Altyazı arkada zamanlanıyor…" : `Ses dinleniyor…${why}`);
      const dur = video.duration || 0;
      const isFile = typeof source.url !== "string";
      const lo = isFile ? 0 : Math.max(0, Math.min(video.currentTime, dur - 300));
      let hi = isFile ? dur : Math.min(dur, lo + 600);
      // TV önbelleği: önbellekte olmayan yeri dinlemeye çalışma.
      const cbuf = !isFile && typeof tStream !== "undefined" && tStream && tStream.buf;
      if (cbuf && typeof cbuf.aheadTime === "function") hi = Math.max(lo + SYNC_WINDOW, Math.min(hi, video.currentTime + cbuf.aheadTime(dur)));
      let starts = pickWindows(2, lo, hi, SYNC_WINDOW);
      if (!starts.length) starts = [pickWindow()];
      const prog = starts.map(() => 0);
      const caps = await Promise.allSettled(starts.map((st, i) => captureAudio(source, st, SYNC_WINDOW, (sec) => {
        prog[i] = sec;
        if (!quiet) syncStatus(`Ses dinleniyor… ${Math.round(Math.min(...prog))}/${SYNC_WINDOW} sn${why}`);
      })));
      const slowWins = caps.filter((c) => c.status === "fulfilled").map((c) => ({ ...c.value, dur: SYNC_WINDOW }));
      if (!slowWins.length) throw caps[0].reason || new Error("Ses alınamadı");
      if (subKey() !== cuesAtStart) return;
      r = await localSync(slowWins, quiet);
      if (subKey() !== cuesAtStart) return;
      if (!r) {
        if (!aiAvailable) throw new Error(SYNC_UNSURE);
        syncStatus("Yapay zekâ konuşmayı çözümlüyor…");
        const spansList = await whisperAll(slowWins);
        if (subKey() !== cuesAtStart) return;
        r = solveSync(slowWins, spansList);
      }
    }
    if (subKey() !== cuesAtStart) return;
    if (r.scale !== 1 && subAss) {
      // .ass: metindeki zamanlar ölçeklenip odaya yeniden paylaşılır.
      shareAss(subName, assRescale(subAss, r.scale), { quiet: true });
    } else if (r.scale !== 1) {
      // Kare hızı farkı: satırlar ölçeklenip odaya yeniden paylaşılır.
      const scaled = subCues.map((c) => ({ start: round2(c.start * r.scale), end: round2(c.end * r.scale), text: c.text }));
      const data = JSON.stringify(scaled.map((c) => [c.start, c.end, c.text]));
      setSubs(subName, scaled, 0);
      const msg = { type: "subtitle", name: subName, data, quiet: true };
      if (subFilm) msg.film = subFilm;
      send(msg);
    }
    setOffset(r.offset, true);
    toast(`Altyazı eşitlendi: ${fmtOffset(r.offset)}` + (r.scale !== 1 ? " · kare hızı da düzeltildi" : ""));
  } catch (err) {
    if (quiet) console.warn("otomatik eşitleme", err);
    else toast(String(err && err.message || err));
  } finally {
    syncBusy = false;
    renderSubMenu();
  }
}

const SYNC_UNSURE = "Emin olamadım. Konuşmalı bir sahnede ✨ Otomatik eşitle'yi tekrar dene ya da ±0,5 ile ayarla";

// Cihazda, yapay zekâsız eşitleme (subvad.js). Emin değilse null.
async function localSync(wins, quiet) {
  if (typeof vadSync !== "function" || typeof Worker === "undefined") return null;
  if (!quiet) syncStatus("Konuşma aranıyor…");
  try {
    const r = await vadSync(wins, subCues);
    if (!r) syncDiag("cihazda emin olunamadı");
    return r;
  } catch (err) {
    console.warn("cihazda eşitleme olmadı", err);
    syncDiag("cihazda eşitleme: " + String(err && err.message || err).slice(0, 60));
    return null;
  }
}

function subKey() { const a = subCues[0], z = subCues[subCues.length - 1]; return a ? `${subName}|${subCues.length}|${a.start}|${z.end}` : ""; }

// Ses parçalarını yapay zekâya gönder (en fazla 3'ü aynı anda). Olmayan parça null.
async function whisperAll(wins) {
  const out = new Array(wins.length).fill(null);
  let next = 0, lastErr = null;
  const worker = async () => {
    while (next < wins.length) {
      const i = next++;
      const w = wins[i];
      try {
        const res = await fetch(`/api/subsync?room=${encodeURIComponent(roomId)}`, { method: "POST", body: whisperWav(w), headers: { "content-type": "audio/wav" } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { lastErr = new Error(data.error || "Eşitleme yapılamadı"); if (data.limit) break; continue; }
        out[i] = (data.words && data.words.length ? data.words : data.segments || [])
          .map((x) => ({ start: x.start + w.t0, end: x.end + w.t0 }));
      } catch (err) { lastErr = err; }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (!out.some(Boolean)) throw lastErr || new Error("Eşitleme yapılamadı");
  return out;
}

// Whisper'a en çok 40 sn gönderilir (uzun parça yavaş ve kotayı yer).
function whisperWav(w) {
  if (!w.wav) {
    const max = Math.min(w.pcm.length, Math.round(WHISPER_MAX * w.rate));
    w.wav = toWav16k([w.pcm.subarray(0, max)], w.rate);
    w.dur = Math.min(w.dur, WHISPER_MAX);
  }
  return w.wav;
}
const WHISPER_MAX = 40;

// Kare hızı farkları: altyazı 23,976'ya göre, video 25 fps (ve tersi) en sık olanı.
const SYNC_SCALES = [1, 25 / 23.976, 23.976 / 25, 25 / 24, 24 / 25, 24 / 23.976, 23.976 / 24];

// Parçaların kaymaları: en kalabalık uyumlu küme (0,5 sn içinde).
function syncCluster(found) {
  let best = [];
  for (const a of found) {
    const c = found.filter((b) => Math.abs(b.offset - a.offset) <= 0.5);
    if (c.length > best.length || (c.length === best.length && c.reduce((s, x) => s + x.score, 0) > best.reduce((s, x) => s + x.score, 0))) best = c;
  }
  return best;
}

function solveSync(wins, spansList) {
  const ok = wins.map((w, i) => ({ w, spans: spansList[i] })).filter((x) => x.spans);
  for (const scale of SYNC_SCALES) {
    const cues = scale === 1 ? subCues : subCues.map((c) => ({ start: c.start * scale, end: c.end * scale }));
    const found = [];
    for (const { w, spans } of ok) {
      const a = alignOffset(spans, w.t0, w.t0 + w.dur, cues);
      if (a && a.confidence >= 1.1) found.push(a);
    }
    const c = syncCluster(found);
    // Tek parça yalnızca başka parça yoksa ve çok net ise yeter.
    const enough = c.length >= 2 ? c.length * 2 >= found.length : ok.length === 1 && c.length === 1 && c[0].confidence >= 1.25;
    if (!enough) continue;
    const offs = c.map((x) => x.offset).sort((x, y) => x - y);
    return { scale, offset: round2(offs[Math.floor(offs.length / 2)]) };
  }
  if (!ok.length) throw new Error("Ses çözümlenemedi");
  throw new Error(SYNC_UNSURE);
}

// Ses izini çalmadan, doğrudan videodan okuyup birkaç parça (16 kHz WAV) çıkar.
// Cihazdaki dosyada filmin her yerinden; akışta yalnızca inmiş (ya da hemen
// inecek) baş kısımdan.
const FAST_WIN = 75;     // sn; cihazda konuşma bulmak ucuz, uzun parça daha güvenilir
let syncWhy = "";      // hızlı yol neden olmadı (menüde de gösterilir)
function syncDiag(t) { syncWhy = t; try { if (typeof diag === "function") diag("altyazı eşitleme: " + t); } catch {} }
async function fastWindows(source, quiet) {
  if (typeof sesCozHazirla !== "function" || !window.AudioContext && !window.webkitAudioContext) { syncDiag("çözücü yok"); return null; }
  syncStatus(quiet ? "Altyazı arkada zamanlanıyor…" : "Ses okunuyor…");
  await sesCozHazirla();
  const isFile = typeof source.url !== "string";
  let size = 0, streamState = null;
  if (!isFile) {
    streamState = (typeof tStream !== "undefined" && tStream) || (typeof dls !== "undefined" && dls) || null;
    size = (streamState && streamState.size) || 0;
    if (!size) { syncDiag("akış boyutu bilinmiyor"); return null; }
  }
  const input = new Mediabunny.Input({ source: isFile ? new Mediabunny.BlobSource(source) : scUrlSource(source.url, size), formats: Mediabunny.ALL_FORMATS });
  try {
    const tracks = await input.getAudioTracks();
    let track = null;
    for (const t of tracks) if (await t.canDecode().catch(() => false)) { track = t; break; }
    if (!track) { syncDiag("ses izi çözülemiyor (" + (tracks.map((t) => t.codec).join(", ") || "ses izi yok") + ")"); return null; }
    const sink = new Mediabunny.AudioBufferSink(track);
    const dur = video.duration || (await input.computeDuration());
    let lo = 0, hi = dur;
    if (!isFile) {
      // Odadan indirme baştan sırayla iner: inmiş kısmın içinde kal (gerekirse biraz bekle).
      const buf = streamState && streamState.buf;
      const seqDl = buf && buf.sequential;
      // TV'deki önbellekle izleme: yalnızca önbellekte duran kısım okunabilir
      // (oynatılan yerin biraz ilerisi); dışını okumak filmi dondururdu.
      const cached = buf && typeof buf.aheadTime === "function";
      lo = Math.max(0, Math.min(video.currentTime, dur - 600));
      hi = Math.min(dur, lo + 900);
      if (seqDl || cached) {
        const availT = cached ? () => video.currentTime + buf.aheadTime(dur) - 15
          : () => (buf.done() ? dur : buf.have() / size * dur - 15);
        if (cached) lo = Math.max(lo, video.currentTime + 5);
        const need = cached ? FAST_WIN * 3 : 200;
        for (let i = 0; i < 80 && availT() < lo + need; i++) {
          syncStatus(quiet ? "Altyazı arkada zamanlanıyor (indirme bekleniyor)…" : "İndirmenin biraz ilerlemesi bekleniyor…");
          await new Promise((r) => setTimeout(r, 3000));
        }
        hi = Math.min(hi, availT());
        if (hi - lo < FAST_WIN * 2) { syncDiag("akışta yeterli kısım inmedi"); return null; }
      }
    }
    const starts = pickWindows(isFile ? 6 : 4, lo, hi, FAST_WIN);
    const wins = [], gotList = [];
    for (const [k, start] of starts.entries()) {
      if (!quiet) syncStatus(`Ses okunuyor… ${k + 1}/${starts.length}`);
      const chunks = [];
      let t0 = null, rate = 48000, got = 0;
      for await (const w of sink.buffers(start, start + FAST_WIN)) {
        const b = w.buffer;
        if (t0 === null) t0 = w.timestamp;
        rate = b.sampleRate;
        const a = b.getChannelData(0), c = b.numberOfChannels > 1 ? b.getChannelData(1) : a;
        const mono = new Float32Array(a.length);
        for (let i = 0; i < a.length; i++) mono[i] = (a[i] + c[i]) / 2;
        chunks.push(mono);
        got += mono.length / rate;
      }
      gotList.push(Math.round(got));
      if (t0 !== null && got >= 15) wins.push({ pcm: flatPcm(chunks), rate, t0, dur: got });
    }
    if (!wins.length) syncDiag(starts.length
      ? `ses parçası okunamadı (${isFile ? "dosya" : "akış"}, ${track.codec}, okunan sn: ${gotList.join("/")}, aralık ${Math.round(lo)}-${Math.round(hi)})`
      : `altyazının yoğun olduğu yer yok (${isFile ? "dosya" : "akış"}, aralık ${Math.round(lo)}-${Math.round(hi)}, ${subCues.length} satır)`);
    return wins;
  } finally {
    try { input.dispose(); } catch {}
  }
}

// [lo, hi] aralığını n parçaya böl, her birinde altyazının en yoğun olduğu yeri seç.
function pickWindows(n, lo, hi, len) {
  const out = [], weak = [];
  const cov = (a) => {
    let s = 0;
    for (const c of subCues) {
      const x = Math.max(a, c.start + subOffset), y = Math.min(a + len, c.end + subOffset);
      if (y > x) s += y - x;
    }
    return s / len;
  };
  // Baştaki ve sondaki jenerikten kaçın (cihazdaki dosyada).
  const span = hi - lo;
  const step = span / n;
  for (let i = 0; i < n; i++) {
    const a0 = lo + i * step, a1 = Math.max(a0, lo + (i + 1) * step - len);
    let best = a0, bc = -1;
    for (let a = a0; a <= a1; a += 10) { const c = cov(a); if (c > bc) { bc = c; best = a; } }
    if (bc >= 0.25) out.push(best);
    else if (bc > 0) weak.push([bc, best]);
  }
  // Hiçbir yerde yoğun konuşma yoksa en iyi birkaç yerle yine dene.
  if (out.length < 2) for (const [, a] of weak.sort((x, y) => y[0] - x[0]).slice(0, n - out.length)) out.push(a);
  return out.sort((x, y) => x - y);
}

// Altyazının yoğun olduğu, şu anki konuma yakın bir 45 sn'lik bölüm seç.
function pickWindow() {
  const dur = video.duration || 0;
  const coverage = (a) => {
    let s = 0;
    for (const c of subCues) {
      const x = Math.max(a, c.start), y = Math.min(a + SYNC_WINDOW, c.end);
      if (y > x) s += y - x;
    }
    return s / SYNC_WINDOW;
  };
  const now = Math.max(0, video.currentTime - subOffset);
  for (let a = now; a < Math.min(dur, now + 600) - SYNC_WINDOW; a += 15) {
    if (coverage(a) >= 0.45) return Math.max(0, a + subOffset);
  }
  let best = now, bestCov = -1;
  for (let a = 0; a < dur - SYNC_WINDOW; a += 30) {
    const c = coverage(a);
    if (c > bestCov) { bestCov = c; best = a; }
  }
  return Math.max(0, Math.min(best, Math.max(0, dur - SYNC_WINDOW)));
}

// Konuşma zamanları ile altyazı satırlarını üst üste en iyi oturtan kaymayı bul.
// Dönen confidence: en iyi skorun, ondan uzak ikinci en iyi skora oranı.
function alignOffset(spans, w0, w1, cues) {
  const n = Math.round((w1 - w0) / BIN);
  const speech = new Uint8Array(n);
  for (const s of spans) {
    for (let i = Math.max(0, Math.floor((s.start - w0) / BIN)); i < Math.min(n, Math.ceil((s.end - w0) / BIN)); i++) speech[i] = 1;
  }
  const sTotal = speech.reduce((a, b) => a + b, 0);
  if (sTotal < 30) return null; // 3 sn'den az konuşma
  const near = (cues || subCues).filter((c) => c.end > w0 - SYNC_SEARCH && c.start < w1 + SYNC_SEARCH);
  const scores = [];
  for (let k = -SYNC_SEARCH / BIN; k <= SYNC_SEARCH / BIN; k++) {
    const d = k * BIN;
    // Pencereye düşen satırlar (d kadar kaydırılmış)
    const sub = new Uint8Array(n);
    for (const c of near) {
      const a = c.start + d, b = c.end + d;
      if (b <= w0 || a >= w1) continue;
      for (let i = Math.max(0, Math.floor((a - w0) / BIN)); i < Math.min(n, Math.ceil((b - w0) / BIN)); i++) sub[i] = 1;
    }
    let both = 0, cTotal = 0;
    for (let i = 0; i < n; i++) { cTotal += sub[i]; both += sub[i] & speech[i]; }
    scores.push({ d, score: cTotal ? both / Math.sqrt(sTotal * cTotal) : 0 });
  }
  let bi = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i].score > scores[bi].score) bi = i;
  // Altyazı satırları genelde konuşmayla başlar, biraz sonra biter. Skorun
  // düz olduğu aralıkta satır başını konuşma başına oturtan (en büyük) kaymayı seç.
  let bj = bi;
  while (bj + 1 < scores.length && scores[bj + 1].score >= scores[bi].score * 0.995) bj++;
  const best = scores[bj];
  let second = 0;
  for (const s of scores) if (Math.abs(s.d - best.d) > 2 && s.score > second) second = s.score;
  if (best.score < 0.3) return null;
  return { offset: round2(best.d), score: best.score, confidence: second ? best.score / second : 9 };
}

// Videonun [start, start+dur] aralığındaki sesini gizli bir oynatıcıyla
// gerçek zamanlı çal (kullanıcı duymaz), 16 kHz mono WAV olarak topla.
function captureAudio(file, start, dur, onProgress) {
  return new Promise((resolve, reject) => {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { reject(new Error("Bu tarayıcı ses işlemeyi desteklemiyor")); return; }
    const ctx = new AC();
    const v = document.createElement("video");
    const isFile = typeof file.url !== "string";
    const url = isFile ? URL.createObjectURL(file) : file.url;
    // Başka adresten gelen akışın sesi ancak CORS ile okunabilir (yoksa sessizlik gelir).
    if (!isFile && file.cors) v.crossOrigin = "anonymous";
    v.src = url;
    v.preload = "auto";
    v.playsInline = true;
    const chunks = [];
    let t0 = null;
    let done = false;
    let proc = null;
    let loud = false; // sıfırdan farklı örnek geldi mi
    const cleanup = () => {
      done = true;
      try { v.pause(); } catch {}
      try { proc && proc.disconnect(); } catch {}
      v.removeAttribute("src"); v.load();
      if (isFile) URL.revokeObjectURL(url);
      ctx.close().catch(() => {});
    };
    const fail = (msg) => { if (!done) { cleanup(); reject(new Error(msg)); } };
    const timer = setTimeout(() => fail("Ses alınamadı (zaman aşımı)"), (dur + 40) * 1000);

    v.addEventListener("error", () => fail("Video sesi okunamadı"), { once: true });
    v.addEventListener("loadedmetadata", () => { v.currentTime = Math.min(start, Math.max(0, (v.duration || start) - dur)); }, { once: true });
    v.addEventListener("seeked", async () => {
      try {
        const src = ctx.createMediaElementSource(v);
        proc = ctx.createScriptProcessor(4096, 2, 1);
        const mute = ctx.createGain();
        mute.gain.value = 0; // kullanıcı bu sesi duymasın
        src.connect(proc);
        proc.connect(mute);
        mute.connect(ctx.destination);
        proc.onaudioprocess = (e) => {
          if (done || v.paused) return;
          if (t0 === null) t0 = v.currentTime;
          const ib = e.inputBuffer;
          const a = ib.getChannelData(0);
          const b = ib.numberOfChannels > 1 ? ib.getChannelData(1) : a;
          const mono = new Float32Array(a.length);
          for (let i = 0; i < a.length; i++) { mono[i] = (a[i] + b[i]) / 2; if (mono[i]) loud = true; }
          chunks.push(mono);
          const got = chunks.length * 4096 / ctx.sampleRate;
          onProgress && onProgress(got);
          if (got >= dur || v.ended) finish();
        };
        if (ctx.state === "suspended") await ctx.resume();
        await v.play();
      } catch (err) {
        fail("Ses çalınamadı: ekrana bir kez dokunup tekrar dene");
      }
    }, { once: true });
    v.addEventListener("ended", () => finish());

    function finish() {
      if (done) return;
      clearTimeout(timer);
      const rate = ctx.sampleRate;
      const startT = t0 == null ? start : t0;
      cleanup();
      if (!chunks.length) { reject(new Error("Ses alınamadı")); return; }
      // Akışta ses tümüyle sıfırsa tarayıcı sesi okutmuyordur; yapay zekâya boşuna sorma.
      if (!isFile && !loud) { reject(new Error("Bu akışın sesi okunamadı; indirme bitince tekrar dene ya da ±0,5 ile ayarla")); return; }
      resolve({ pcm: flatPcm(chunks), rate, t0: startT });
    }
  });
}

function flatPcm(chunks) {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

function toWav16k(chunks, rate) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const ratio = rate / 16000;
  const outLen = Math.floor(total / ratio);
  const pcm = new Int16Array(outLen);
  // Basit ortalama ile 16 kHz'e indir.
  let ci = 0, off = 0;
  const flat = new Float32Array(total);
  for (const c of chunks) { flat.set(c, off); off += c.length; }
  for (let i = 0; i < outLen; i++) {
    const a = Math.floor(i * ratio), b = Math.min(total, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += flat[j];
    const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: "audio/wav" });
}

// ---------- Videonun içindeki altyazılar (MKV) ----------
// Tarayıcı MKV'deki altyazı izlerini göstermez. mkvsub.js dosyayı kendisi okur.
// Odaya yalnızca "videonun şu izi" bilgisi gider (embed); herkes kendi
// videosundan okur, böylece büyük anime altyazıları ve yazı tipleri ağdan geçmez.
let embProbeCache = null;   // { key, src, p }
let embFontCache = null;    // { key, p }
let embTracks = [];         // açık videodaki altyazı izleri (menü için)
let embScan = null;
let embRun = 0;
let embMissing = false;

function embedSource() {
  if (myFileObj) return { src: myFileObj, key: `f:${myFileObj.name}:${myFileObj.size}` };
  if (typeof linkMode === "undefined" || linkMode !== "stream") return null;
  const st = (typeof tStream !== "undefined" && tStream) || (typeof dls !== "undefined" && dls) || null;
  const cur = video.currentSrc || video.src || "";
  if (!st || !st.size || !/^https?:/.test(cur)) return null;
  try {
    const u = new URL(cur);
    u.searchParams.set("n", `m${Date.now()}`);
    return { src: { url: u.href, size: st.size }, key: `u:${st.name || ""}:${st.size}` };
  } catch { return null; }
}
function embProbe() {
  const s = embedSource();
  if (!s) return Promise.resolve(null);
  if (embProbeCache && embProbeCache.key === s.key) return embProbeCache.p;
  const p = mkvProbe(s.src).catch((err) => { console.warn("mkv okunamadı", err); return null; });
  embProbeCache = { key: s.key, src: s.src, p };
  return p;
}
function embFind(info, e) {
  if (!info || !e) return null;
  return info.tracks.find((t) => t.num === e.n && t.kind === e.kind) || info.tracks.find((t) => t.kind === e.kind && t.lang === e.lang) || null;
}
const EMB_LANGS = { tur: "Türkçe", tr: "Türkçe", eng: "İngilizce", en: "İngilizce", jpn: "Japonca", ja: "Japonca", ara: "Arapça", ger: "Almanca", deu: "Almanca", fre: "Fransızca", fra: "Fransızca", spa: "İspanyolca", ita: "İtalyanca", por: "Portekizce", rus: "Rusça" };
function embLabel(t) {
  const lang = EMB_LANGS[t.lang] || "";
  const name = t.name && t.name.toLowerCase() !== (lang || "").toLowerCase() ? t.name : "";
  return [lang, name].filter(Boolean).join(" · ") || `Altyazı ${t.num}`;
}
function embTurkish(tracks) {
  const tr = tracks.filter((t) => t.lang === "tur" || t.lang === "tr" || /türk|turk/i.test(t.name));
  const score = (t) => (t.kind === "ass" ? 4 : 0) + (t.forced || /forced|zorunlu|şarkı|song|sign/i.test(t.name) ? -8 : 0) + (t.def ? 1 : 0);
  return tr.sort((a, b) => score(b) - score(a))[0] || null;
}

function shareEmbed(t, opts) {
  const e = { n: t.num, kind: t.kind, lang: String(t.lang || "").slice(0, 8), name: embLabel(t).slice(0, 80) };
  const name = `${e.name} (videonun içinden)`;
  setSubs(name, [], 0, { embed: e });
  send({ type: "subtitle", name, data: "", embed: e });
  toast((opts && opts.toast) || "Videodaki altyazı açıldı · odadaki herkeste görünür");
}

function embedStop() {
  embRun++;
  embMissing = false;
  if (embScan) { embScan.stop(); embScan = null; }
}

function embAddCue(c) {
  c.html = safeHtml(c.text);
  let i = subCues.length;
  while (i > 0 && subCues[i - 1].start > c.start) i--;
  subCues.splice(i, 0, c);
}

async function embedOpen() {
  embedStop();
  const run = embRun;
  const want = subEmbed;
  const s = embedSource();
  const info = await embProbe();
  if (run !== embRun || want !== subEmbed) return;
  const tr = embFind(info, want);
  subCues = [];
  lastSubHtml = null;
  if (!tr) {
    assHide();
    embMissing = !!s;
    renderSubMenu();
    return;
  }
  if (tr.kind === "ass") assShow(assHeader(tr.header)).then((ok) => { if (ok && run === embRun) assLoadVideoFonts(); });
  else assHide();
  embScan = mkvScan(s.src, info, {
    track: tr,
    getTime: () => video.currentTime,
    onEvents: (evs) => {
      if (run !== embRun) return;
      for (const ev of evs) {
        let text;
        if (tr.kind === "ass") { assChunk(ev); text = assChunkText(ev.data); }
        else text = cleanCueText(ev.data);
        if (text) embAddCue({ start: ev.start, end: ev.end, text });
      }
      renderSubNow(true);
      if (subCues.length === evs.length) renderSubMenu();
    },
  });
}

// Videodaki (MKV) yazı tipleri: ASS çizilirken kullanılır.
async function assLoadVideoFonts() {
  const info = await embProbe();
  const c = embProbeCache;
  if (!info || !info.fonts.length || !c) return;
  if (!embFontCache || embFontCache.key !== c.key) embFontCache = { key: c.key, p: mkvFontData(c.src, info).catch(() => []) };
  const key = embFontCache.key;
  const list = await embFontCache.p;
  assAddFonts(key, list);
}
async function assOpenText(text) {
  if (await assShow(text)) assLoadVideoFonts();
}

function renderEmbedList() {
  const box = $("smEmbed");
  if (!box) return;
  box.hidden = findOpen || !embTracks.length;
  if (box.hidden) return;
  box.textContent = "";
  const head = document.createElement("p");
  head.className = "smEmbedHead";
  head.textContent = "Videodaki altyazılar";
  box.append(head);
  for (const t of embTracks) {
    const b = document.createElement("button");
    b.type = "button";
    const cur = subEmbed && subEmbed.n === t.num && subEmbed.kind === t.kind && !embMissing;
    b.className = "vmRow" + (cur ? " current" : "");
    const span = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = embLabel(t);
    const small = document.createElement("small");
    small.textContent = [cur ? "Odada açık" : "", t.kind === "ass" ? "Renkli, efektli (ASS)" : "Düz yazı", t.forced ? "Yalnızca yazılar" : ""].filter(Boolean).join(" · ");
    span.append(strong, small);
    b.append(span);
    b.addEventListener("click", () => { if (!cur) shareEmbed(t); setTimeout(renderSubMenu, 0); });
    box.append(b);
  }
}

// Yeni video açılınca: izleri listele; odadaki altyazı videonun içindense yeniden oku.
// Cihazdaki dosyada app.js çağırır (dosya hazır olunca), akışta video olayı.
video.addEventListener("loadedmetadata", () => { if (!myFileObj && embedSource()) onSubVideoReady(); });
async function onSubVideoReady() {
  const info = await embProbe();
  embTracks = info ? info.tracks : [];
  if (subEmbed) embedOpen();
  else if (subAss && assInst) assLoadVideoFonts();
  renderSubMenu();
}

// ---------- Otomatik Türkçe altyazı ----------
// Video açılınca (meta yüklenince) dosya adından film bulunur, Türkçe altyazılar
// sunucudan alınır. Odada bu filmin altyazısı yoksa sunucuya "ben arıyorum"
// denir; izin gelirse en uygun altyazı eklenir, sonra ses dinlenerek zamanlanır.
// Hepsi arka planda; film başlamadan biter ya da izlerken sessizce tamamlanır.

function renderSubAuto() {
  $("smAutoFind").setAttribute("aria-checked", subAutoOn ? "true" : "false");
  $("smAutoFind").hidden = findOpen;
}
$("smAutoFind").addEventListener("click", () => {
  subAutoOn = !subAutoOn;
  try { localStorage.setItem("sw-sub-auto", subAutoOn ? "1" : "0"); } catch {}
  renderSubAuto();
  if (subAutoOn) { subAutoName = ""; subAutoStart(); }
});
renderSubAuto();

video.addEventListener("loadedmetadata", () => setTimeout(subAutoStart, 1200));

async function subAutoStart() {
  const name = findFileName();
  if (!name || name === subAutoName) return;
  // YouTube'da ses okunamaz ve dosya adı yoktur.
  if (typeof linkMode !== "undefined" && linkMode === "youtube") return;
  subAutoName = name;
  subFilm = "";
  subAutoWait = null;
  const seq = ++subAutoSeq;
  try {
    // Önce videonun içine bak (anime MKV'lerinde altyazı çoğu zaman içindedir).
    const info = await embProbe();
    if (seq !== subAutoSeq) return;
    if (subEmbed && embedSource() && !embFind(info, subEmbed)) {
      // Odadaki altyazı önceki videonun içindendi (ör. sıradaki bölüme geçildi).
      send({ type: "subClear" });
      setSubs("", [], 0);
    }
    const tr = info && subAutoOn && !subCues.length && !subAss && !subEmbed ? embTurkish(info.tracks) : null;
    if (tr) { shareEmbed(tr, { toast: "Videodaki Türkçe altyazı açıldı" }); return; }
    const p = new URLSearchParams({ name, lang: "tur" });
    if (myFileObj) {
      const h = await movieHash(myFileObj).catch(() => "");
      if (h) { p.set("hash", h); p.set("size", String(myFileObj.size)); }
    }
    const res = await fetch(`/api/subs/search?${p}`);
    const data = await res.json().catch(() => ({}));
    if (seq !== subAutoSeq || !res.ok || !data.match) return;
    const m = data.match;
    subFilm = m.type === "series" ? `${m.imdb}:${m.season || 1}:${m.episode || 1}` : m.imdb;
    if (!subAutoOn || !(data.results || []).length) return;
    // TV zayıf: odada başka biri varsa altyazıyı onun eklemesi ve sesle
    // eşitlemesi beklenir (eşitleme odadaki herkese geçer). Gelmezse TV yapar.
    if (typeof tIsTv === "function" && tIsTv() && typeof members !== "undefined" && members.some((x) => x.id !== myId)) {
      await new Promise((r) => setTimeout(r, 25000));
      if (seq !== subAutoSeq || subCues.length || subAss || subEmbed) return;
    }
    subAutoWait = { film: subFilm, results: data.results, seq };
    send({ type: "subAuto", film: subFilm });
  } catch (err) {
    console.warn("otomatik altyazı", err);
  }
}

async function subAutoAnswer(m) {
  const w = subAutoWait;
  if (!w || m.film !== w.film) return;
  subAutoWait = null;
  if (!m.ok || w.seq !== subAutoSeq || !subAutoOn) return;
  // İlk birkaç sonuçtan inebilen ilki (bazı arşivler RAR ya da bozuk olabilir).
  // "Forced" (yalnızca yabancı dildeki birkaç satır) altyazı kendiliğinden seçilmez;
  // adında yazmasa da satırı filme göre çok az olan dosya da öyle sayılır, başka
  // seçenek kalmazsa en son o açılır.
  let thin = null;
  const use = (r, name, buf) => {
    if (!shareSubtitle(name, buf, { toast: "Türkçe altyazı bulundu ve eklendi" })) return false;
    findUrl = r.url;
    // Dosyayla birebir eşleşen altyazı zaten doğru zamanlıdır.
    // TV'de sesle eşitleme kendiliğinden çalışmaz: zayıf işlemcide (ses çözme ve
    // konuşma arama) görüntüyü dakikalarca takıltıyordu. Altyazı menüsündeki
    // "Otomatik eşitle" ile elle yapılabilir.
    const weak = typeof tIsTv === "function" && tIsTv();
    if (!r.hashMatch && !weak) setTimeout(() => { if (w.seq === subAutoSeq) autoSync(true); }, 300);
    return true;
  };
  for (const r of w.results.filter((x) => !x.forced).slice(0, 4)) {
    if (w.seq !== subAutoSeq) return;
    try {
      const res = await fetch(`/api/subs/get?u=${encodeURIComponent(r.url)}`);
      if (!res.ok) continue;
      const buf = await res.arrayBuffer();
      if (w.seq !== subAutoSeq) return;
      const name = r.name || (/\.(srt|vtt|ass|ssa)$/i.test(r.release) ? r.release : r.release + ".srt");
      if (looksForced(buf)) { if (!thin) thin = { r, name, buf }; continue; }
      if (use(r, name, buf)) return;
    } catch (err) {
      console.warn("otomatik altyazı indirme", err);
    }
  }
  if (thin && w.seq === subAutoSeq) use(thin.r, thin.name, thin.buf);
}

// Filmin süresine göre çok az satırı olan altyazı (forced ya da yarım dosya).
// Normal bir filmde dakikada 6-15 satır olur; forced dosyada çoğu zaman 1'in altı.
function looksForced(buf) {
  const dur = isFinite(video.duration) ? video.duration : 0;
  if (dur < 20 * 60) return false;
  let text = "";
  try { text = subDecode(buf.slice(0, 2_000_000)); } catch { return false; }
  const lines = (text.match(/-->|^Dialogue:/gm) || []).length;
  return lines > 0 && lines < (dur / 60) * 1.5;
}
