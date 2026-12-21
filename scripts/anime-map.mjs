// worker/anime-map.json'u yeniden üretir: TMDB dizi kimliği + sezon + bölüm →
// MyAnimeList kimliği (AniSkip MAL kimliğiyle çalışır).
// Kaynak: Fribb/anime-lists (anime-list-full.json). Kullanım: node scripts/anime-map.mjs
// Çıktı: { "<tmdb tv>": [[sezon, bölüm kayması, mal], ...] } (sezon, kaymaya göre sıralı)
import { writeFileSync } from "node:fs";

const SRC = "https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json";
const KINDS = new Set(["TV", "ONA", "OVA", "SPECIAL"]);
const RANK = { TV: 0, ONA: 1, OVA: 2, SPECIAL: 3 };

const res = await fetch(SRC);
if (!res.ok) throw new Error(`liste indirilemedi: ${res.status}`);
const list = await res.json();
const map = {};
for (const e of list) {
  const tv = e?.themoviedb_id?.tv;
  const s = e?.season?.tmdb;
  if (!Number.isInteger(tv) || !Number.isInteger(e.mal_id) || !Number.isInteger(s) || s < 1 || !KINDS.has(e.type)) continue;
  const off = Number.isInteger(e?.episode_offset?.tmdb) ? e.episode_offset.tmdb : 0;
  const rows = (map[tv] ||= []);
  const same = rows.findIndex((r) => r[0] === s && r[1] === off);
  if (same >= 0) {
    // Aynı sezon ve kaymada iki kayıt: TV olan kalsın.
    if (RANK[e.type] < rows[same][3]) rows[same] = [s, off, e.mal_id, RANK[e.type]];
    continue;
  }
  rows.push([s, off, e.mal_id, RANK[e.type]]);
}
const out = {};
for (const k of Object.keys(map).sort((a, b) => a - b)) {
  out[k] = map[k].sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((r) => r.slice(0, 3));
}
writeFileSync(new URL("../worker/anime-map.json", import.meta.url), JSON.stringify(out) + "\n");
console.log(`${Object.keys(out).length} dizi yazıldı`);
