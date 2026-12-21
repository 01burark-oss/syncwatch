// Sürüm notları: git geçmişinden web/indir/notlar.json üretir.
//
// Her birleştirilmiş değişiklik (PR başlığı) bir not olur. Her not için, onu ilk
// içeren Android ve Windows derlemesinin numarası da yazılır; uygulama içi güncelleme
// kartı bununla "senin sürümünden bu yana gelenler"i gösterir. Henüz bir derlemeye
// girmemiş notun numarası null'dır (web değişikliği zaten sitede yayındadır).
//
// Dosya her seferinde baştan üretilir (durum tutmaz), bu yüzden aynı anda birden çok
// iş akışı çalıştırsa da sonuç aynıdır. Tam geçmiş gerekir (actions/checkout
// fetch-depth: 0 ya da git fetch --unshallow).
//
//   node scripts/surum-notlari.mjs            -> web/indir/notlar.json yazar
//   node scripts/surum-notlari.mjs --stdout   -> yalnızca ekrana basar
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

const MAX = 200; // dosyada tutulan en yeni not sayısı
const SEP = "\x1f";
const REC = "\x1e";

const raw = execFileSync(
  "git",
  ["log", "--first-parent", "--name-only", `--format=${REC}%H${SEP}%cI${SEP}%an${SEP}%s`, "HEAD"],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);

const commits = raw.split(REC).filter(Boolean).map((block) => {
  const [head, ...rest] = block.split("\n");
  const [sha, date, author, subject] = head.split(SEP);
  const files = rest.map((s) => s.trim()).filter(Boolean);
  return { sha, date, author, subject, files };
}); // en yeniden en eskiye

const buildRe = /^(Android APK|Windows uygulaması) güncellendi \(derleme (\d+)\)$/;
// Mobil kabuğa dokunan değişiklik: uygulamanın kendisini güncellemeden gelmez.
const touchesApp = (files, plat) => files.some((f) =>
  f.startsWith("mobile/") && !(plat === "windows" && f.startsWith("mobile/src-tauri/gen/android/")));

const items = [];
let android = null; // gezerken (yeniden eskiye) en son görülen derleme = bu notu içeren ilk derleme
let windows = null;
for (const c of commits) {
  const b = buildRe.exec(c.subject);
  if (b) {
    if (b[1].startsWith("Android")) android = Number(b[2]);
    else windows = Number(b[2]);
    continue;
  }
  if (c.author === "github-actions[bot]") continue;
  if (/^Merge /.test(c.subject)) continue;
  const pr = /\s*\(#(\d+)\)\s*$/.exec(c.subject);
  const t = c.subject.replace(/\s*\(#\d+\)\s*$/, "").trim();
  if (!t) continue;
  const it = { t, d: c.date.slice(0, 10), android, windows };
  if (pr) it.pr = Number(pr[1]);
  // Uygulamanın kendisinde değişiklik var mı (kartta önce bunlar gösterilir).
  const app = [];
  if (touchesApp(c.files, "android")) app.push("android");
  if (touchesApp(c.files, "windows")) app.push("windows");
  if (app.length) it.app = app;
  items.push(it);
  if (items.length >= MAX) break;
}

const out = JSON.stringify({ items }, null, 0).replace(/\},\{/g, "},\n{") + "\n";
if (process.argv.includes("--stdout")) {
  process.stdout.write(out);
} else {
  mkdirSync("web/indir", { recursive: true });
  writeFileSync("web/indir/notlar.json", out);
}
