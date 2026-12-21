// Anime yapımlarının film kartındaki AniList bölümü: yeni bölümün ne zaman çıkacağı,
// sezonlar (dönemi, bölüm sayısı, puanı), stüdyo ve AniList bağlantısı.
// Veri /api/tmdb/info yanıtındaki `anime` alanından gelir (worker/anilist.ts).
// Afişlerdeki puan rozeti ve alt yazı catalog.js içindedir (filmTile, tmLine).

const ANI_DAYS = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
const ANI_STATUS = { RELEASING: "Yayında", NOT_YET_RELEASED: "Yakında", HIATUS: "Ara verdi", CANCELLED: "İptal" };

function aniDayDiff(at) {
  const d = new Date(at * 1000), now = new Date();
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { d, days: Math.round((a - b) / 86400000) };
}
function aniDayWord(at) {
  const { d, days } = aniDayDiff(at);
  if (days <= 0) return "bugün";
  if (days === 1) return "yarın";
  if (days < 7) return ANI_DAYS[d.getDay()];
  return d.toLocaleDateString("tr", { day: "numeric", month: "short" });
}
// Afiş altı için kısa: "12. bölüm Cuma".
function aniNextShort(n) {
  if (!n || !n.at || n.at * 1000 < Date.now() - 3600_000) return "";
  return `${n.ep}. bölüm ${aniDayWord(n.at)}`;
}
function aniNextLong(n) {
  if (!n || !n.at || n.at * 1000 < Date.now() - 3600_000) return "";
  const { d, days } = aniDayDiff(n.at);
  const time = d.toLocaleTimeString("tr", { hour: "2-digit", minute: "2-digit" });
  const when = days <= 0 ? `bugün ${time}` : days === 1 ? `yarın ${time}` : `${aniDayWord(n.at)} ${time} (${days} gün sonra)`;
  return `${n.ep}. bölüm ${when}`;
}

function renderAnime(a) {
  const box = $("filmAnime");
  box.textContent = "";
  box.hidden = !a;
  if (!a) return;
  // Dizide yeni bölüm TVmaze'den biliniyorsa (bolum.js, #filmAir) orada yazıyor.
  const tvm = typeof airFor === "function" && filmOpen && filmOpen.type === "tv" ? airFor(filmOpen.id) : null;
  const next = tvm && tvm.next ? "" : aniNextLong(a.n);
  if (next) {
    const p = catEl("p", "aniNext");
    p.append(catEl("b", "", "Yeni bölüm"), catEl("span", "", next));
    box.appendChild(p);
  }
  const seasons = Array.isArray(a.seasons) ? a.seasons : [];
  if (seasons.length) {
    box.appendChild(catEl("p", "menuHead", seasons.length > 1 ? "Sezonlar" : "Sezon"));
    const list = catEl("div", "aniSeasons");
    for (const s of seasons) {
      const row = catEl("a", "aniSeason");
      row.href = s.u;
      row.target = "_blank";
      row.rel = "noopener noreferrer";
      const sub = [s.when, s.e ? `${s.e} bölüm` : "", ANI_STATUS[s.st] || ""].filter(Boolean).join(" · ");
      const left = catEl("span", "aniSeasonText");
      left.append(catEl("strong", "", s.label), catEl("small", "", sub));
      row.appendChild(left);
      if (s.s) row.appendChild(catEl("span", "aniScore", "%" + s.s));
      list.appendChild(row);
    }
    box.appendChild(list);
  }
  const foot = catEl("p", "aniFoot");
  if (a.studio) foot.appendChild(catEl("span", "", "Stüdyo: " + a.studio));
  const link = catEl("a", "linkBtn", "AniList'te aç");
  link.href = a.u;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  foot.appendChild(link);
  box.appendChild(foot);
}
