// TV kumanda taraması: her ekranda görünen her odaklanabilir öğeye yalnızca yön tuşlarıyla
// ulaşılabiliyor mu, odak ekran dışına kaçıyor mu? (web/tv.js)
//
// Kullanım (yerel sunucu açıkken; Playwright ayrıca kurulu olmalı):
//   node scripts/tv-tarama.mjs [http://127.0.0.1:8787] [video.webm]
// Katalog uçları (TMDB) sahte verilerle taklit edilir; "tvtarama" test hesabı kullanılır.
// Her düğümde öğe programla odaklanır, dört yön denenir, varılan öğeler kuyruğa girer.
// Çıktıda UNREACHED (hiçbir yoldan ulaşılamayan) ve OFFSCREEN (odak ekran dışına gitti) satırları.
import { createRequire } from "node:module";
// require: genel kurulu Playwright da (NODE_PATH) bulunsun.
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.argv[2] || "http://127.0.0.1:8787";
const VIDEO = process.argv[3] || "";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC", "base64");
const items = (n, off = 0, type) => Array.from({ length: n }, (_, i) => ({ id: 1000 + off + i, type: type || (i % 2 ? "tv" : "movie"), title: "Film " + (off + i), year: 2020, poster: "/p.jpg", rating: 7 }));

async function mock(page) {
  await page.route(/image\.tmdb\.org|assets\.fanart\.tv/, (r) => r.fulfill({ body: PNG, contentType: "image/png" }));
  await page.route(/\/api\/(tmdb|ai)\//, (r) => {
    const u = new URL(r.request().url()), p = u.pathname;
    let b = { items: [] };
    if (p.endsWith("/home")) b = { rows: Array.from({ length: 5 }, (_, k) => ({ title: "Sıra " + k, items: items(16, k * 100), disc: { type: "movie", genre: 28 } })) };
    else if (p.endsWith("/recs")) b = { items: items(10), basis: "trend" };
    else if (p.endsWith("/hero")) b = { items: items(3).map((x) => ({ ...x, backdrop: "/b.jpg", genres: ["Dram"] })) };
    else if (p.endsWith("/genres")) b = { movie: [{ id: 28, name: "Aksiyon" }, { id: 35, name: "Komedi" }], tv: [{ id: 18, name: "Dram" }] };
    else if (p.endsWith("/discover")) { const pg = +u.searchParams.get("page") || 1; b = { items: items(20, pg * 100, u.searchParams.get("type")), page: pg, pages: 3 }; }
    else if (p.endsWith("/info")) b = { year: 2020, type: u.searchParams.get("type"), genres: ["Dram"], by: ["Yön"], cast: ["A"], overview: "Özet ".repeat(80), providers: null };
    else if (p.endsWith("/search")) b = { items: items(12) };
    r.fulfill({ body: JSON.stringify(b), contentType: "application/json" });
  });
}

async function scan(page, name) {
  const setup = await page.evaluate(() => {
    const POP = "[role=dialog], .voiceMenu, #reactPick, #readyOverlay";
    const F = "button, a[href], input:not([type=hidden]), select, textarea, [tabindex], .frProf, [role=button]";
    const SKIP = ".cwDel, .rowArrow, #people:empty"; // tv.js ile aynı
    const shown = (el) => el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
    const open = [...document.querySelectorAll(POP)].filter(shown);
    const sc = open.length ? open[open.length - 1] : document.body;
    document.querySelectorAll("[data-scan]").forEach((e) => e.removeAttribute("data-scan"));
    const all = [...sc.querySelectorAll(F)].filter((el) => !el.disabled && shown(el) && !el.matches(SKIP) &&
      !el.closest("[inert],[aria-hidden=true]") && el.getBoundingClientRect().width > 1);
    all.forEach((el, i) => el.setAttribute("data-scan", String(i)));
    const lab = (a) => (a.id ? "#" + a.id : a.tagName.toLowerCase() + "." + String(a.className).trim().split(/\s+/)[0]) +
      " «" + (a.getAttribute("aria-label") || a.textContent || "").trim().replace(/\s+/g, " ").slice(0, 28) + "»";
    return { labels: all.map(lab), start: (document.activeElement && document.activeElement.getAttribute("data-scan")) || "0" };
  });
  const seen = new Set([setup.start]), queue = [setup.start], bad = new Set();
  while (queue.length && seen.size < 400) {
    const id = queue.shift();
    for (const k of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
      const ok = await page.evaluate((id) => {
        const el = document.querySelector(`[data-scan="${id}"]`);
        if (!el) return false;
        el.focus({ preventScroll: true });
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        return document.activeElement === el;
      }, id);
      if (!ok) break;
      await page.keyboard.press(k);
      await page.waitForTimeout(30);
      const r = await page.evaluate(() => {
        const a = document.activeElement, b = a.getBoundingClientRect();
        return { to: a.getAttribute("data-scan"), vis: b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth };
      });
      if (r.to != null && r.to !== id && !r.vis) bad.add(`OFFSCREEN ${setup.labels[id]} --${k}--> ${setup.labels[r.to]}`);
      if (r.to != null && !seen.has(r.to)) { seen.add(r.to); queue.push(r.to); }
    }
  }
  // Sonsuz kayan ızgarada "Daha fazla göster" hep yeni afişlerin altında kalır (aşağı inince
  // afişler eklenir); ona ulaşılamaması sorun değil.
  const un = setup.labels.filter((l, i) => !seen.has(String(i)) && !/Daha fazla göster/.test(l));
  console.log(`${name}: ${setup.labels.length} öğe, ulaşılan ${seen.size}`);
  for (const u of un) console.log("   UNREACHED", u);
  for (const b of bad) console.log("   " + b);
  return un.length + bad.size;
}

const browser = await chromium.launch();
let problems = 0;
for (const [w, h] of [[960, 540], [1920, 1080]]) {
  console.log(`\n### ${w}x${h}`);
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("PAGEERROR", e.message); problems++; });
  await mock(page);
  // calm: kaydırma anında olur, tarama beklemeden ölçer.
  await page.addInitScript(() => { window.showSaveFilePicker = undefined;
    document.addEventListener("DOMContentLoaded", () => document.documentElement.classList.add("calm")); });
  await page.goto(BASE + "/?tv=1");
  await page.waitForTimeout(1500);
  problems += await scan(page, "giriş");
  // Yerel sunucuda hesap sayısı sınırlı: aynı test hesabı açılır ya da ona girilir.
  await page.evaluate(async () => {
    const body = JSON.stringify({ name: "tvtarama", password: "tvtarama123" }), headers = { "content-type": "application/json" };
    const r = await fetch("/api/auth/register", { method: "POST", headers, body });
    if (!r.ok) await fetch("/api/auth/login", { method: "POST", headers, body });
  });
  await page.goto(BASE + "/?tv=1");
  await page.waitForTimeout(2000);
  problems += await scan(page, "ana sayfa");
  for (const tab of ["search", "friends", "profile", "settings"]) {
    await page.evaluate((t) => showTab(t), tab);
    await page.waitForTimeout(1000);
    problems += await scan(page, tab);
  }
  await page.evaluate(() => showTab("home"));
  await page.waitForTimeout(800);
  await page.evaluate(() => document.querySelector(".homeRow .tile").click());
  await page.waitForTimeout(1200);
  problems += await scan(page, "film kartı");
  await page.evaluate(() => window.swTvBack());
  await page.evaluate(() => { showTab("watch"); document.getElementById("createBtn").click(); });
  await page.waitForTimeout(2500);
  problems += await scan(page, "oda");
  if (VIDEO) {
    await page.setInputFiles("#fileInput", VIDEO);
    await page.waitForTimeout(2500);
    await page.evaluate(() => { document.getElementById("readyOverlay").hidden = true; showCtrls(); document.getElementById("cPlay").focus(); });
    await page.waitForTimeout(300);
    problems += await scan(page, "oynatıcı");
  }
  await ctx.close();
}
await browser.close();
console.log(problems ? `\n${problems} sorun` : "\nSorun yok");
process.exitCode = problems ? 1 : 0;
