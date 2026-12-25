// Ayarlar > "İndirilenler": bu cihazda duran indirilmiş videoları ve kapladıkları
// yeri gösterir, kullanıcı istediğini (ya da hepsini) kendisi siler.
// Hiçbir şey kendiliğinden silinmez; yarım torrent indirmesi de silinmedikçe
// kaldığı yerden sürer.
//
// İki yer var:
//   - tarayıcı deposu (OPFS "indirilenler"): odadan, cihazdan cihaza ya da
//     eski sürümde torrentten inen kopyalar,
//   - uygulamanın torrent klasörü (Android / Windows uygulaması, torrent_saved).
// Kullanıcının kendi diskinden seçtiği dosyalar burada görünmez.
//
// Diğer betiklerden kullandıkları: $, toast, fmtSize, myFileObj, closeMyFile,
// tInvoke, nativeApp, desktopApp, diag.

let dlEl = null;

function closeDownloads() {
  const el = dlEl;
  if (!el) return;
  dlEl = null;
  el.classList.remove("open");
  setTimeout(() => el.remove(), 200);
  // Ayarlar açıksa "N video · boyut" satırı güncellensin.
  const home = document.getElementById("join");
  if (home && home.dataset.tab === "settings" && typeof drawSettings === "function") drawSettings();
}

async function opfsDownloads() {
  if (!navigator.storage || !navigator.storage.getDirectory) return [];
  let dir;
  try { dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("indirilenler"); } catch { return []; }
  const out = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== "file") continue;
    let size = 0;
    try { size = (await h.getFile()).size; } catch {}
    // Depodaki ad "boyut-ad" biçiminde.
    const m = /^\d+-(.+)$/.exec(name);
    out.push({
      kind: "opfs", id: name, name: m ? m[1] : name, size,
      open: typeof myFileObj !== "undefined" && myFileObj && myFileObj._opfsName === name,
      busy: dlBusyWith(name),
    });
  }
  return out;
}

// null: uygulama bu listeyi vermiyor (tarayıcı ya da eski sürüm).
async function torrentDownloads() {
  if (typeof tInvoke !== "function") return null;
  try {
    const list = await tInvoke("torrent_saved");
    return (list || []).map((t) => ({ kind: "torrent", id: t.id, name: t.name || t.id, size: t.size, open: !!t.active }));
  } catch { return null; }
}

// Bu dosya şu an odadan iniyor mu (ya da yarıda durup devam bekliyor mu)?
// İnerken depo işçisi dosyayı açık tutar; önce indirme bırakılmazsa silinemez.
function dlBusyWith(name) {
  if (typeof siraTutuyor === "function" && siraTutuyor(name)) return true;
  return typeof download !== "undefined" && !!download && !!download.sink && download.sink.opfsName === name;
}

async function deleteDownload(d) {
  if (d.kind === "torrent") {
    await tInvoke("torrent_delete_saved", { id: d.id });
    return;
  }
  if (typeof siraTutuyor === "function" && siraTutuyor(d.id)) await siraVazgec();
  if (dlBusyWith(d.id) && typeof cancelDownload === "function") await cancelDownload();
  // Açık video önce kapanır: açık dosya bazı sistemlerde silinemez.
  if (d.open && typeof closeMyFile === "function") closeMyFile();
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("indirilenler");
  await dir.removeEntry(d.id);
  if (typeof siraSilindi === "function") siraSilindi(d.id);
}

// Ayarlar'daki özet için: bu cihazdaki tüm indirilenler.
async function listDownloads() {
  const [opfs, tor] = await Promise.all([opfsDownloads().catch(() => []), torrentDownloads()]);
  return [...(tor || []), ...opfs];
}

async function openDownloads() {
  closeDownloads();
  const el = document.createElement("div");
  el.className = "endAsk dlAsk";
  el.innerHTML = `
    <div class="endAskBackdrop" data-close></div>
    <div class="endAskCard" role="dialog" aria-modal="true" aria-labelledby="dlsTitle">
      <div class="endAskIcon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19.5h14"/></svg></div>
      <h2 id="dlsTitle">İndirilenler</h2>
      <p class="endAskText dlSum">Yükleniyor…</p>
      <ul class="dlList"></ul>
      <p class="endAskNote dlOld" hidden>Uygulamayı güncelleyince torrentle inen videolar da burada görünür.</p>
      <button type="button" class="primary big endAskDel dlAll" hidden>Hepsini sil</button>
      <button type="button" class="endAskKeep" data-close>Kapat</button>
      <p class="endAskNote">Sildiğin videoyu tekrar izlemek için yeniden indirmen gerekir. Yarım kalan indirme silinmedikçe kaldığı yerden sürer.</p>
    </div>`;
  el.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeDownloads(); });
  document.body.appendChild(el);
  dlEl = el;
  requestAnimationFrame(() => el.classList.add("open"));
  el.querySelector(".endAskKeep").focus({ preventScroll: true });

  let items = [];
  const sum = el.querySelector(".dlSum");
  const list = el.querySelector(".dlList");
  const all = el.querySelector(".dlAll");
  const draw = () => {
    list.textContent = "";
    const total = items.reduce((a, d) => a + (d.size || 0), 0);
    sum.textContent = items.length
      ? `${items.length} video, toplam ${fmtSize(total)} yer kaplıyor.`
      : "Bu cihazda indirilmiş video yok.";
    all.hidden = items.length < 2;
    if (!all.disabled) { sure = false; all.textContent = "Hepsini sil"; }
    for (const d of items) {
      const li = document.createElement("li");
      li.className = "dlItem";
      const txt = document.createElement("div");
      txt.className = "dlText";
      const nm = document.createElement("strong");
      nm.textContent = d.name;
      nm.title = d.name;
      const sub = document.createElement("small");
      sub.textContent = `${fmtSize(d.size)} · ${d.kind === "torrent" ? "torrent" : "odadan indirildi"}${d.busy ? " · iniyor, silersen indirme durur" : d.open ? (d.kind === "torrent" ? " · son indirme" : " · şu an açık") : ""}`;
      txt.append(nm, sub);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ghost small dlDel";
      b.textContent = "Sil";
      b.setAttribute("aria-label", `${d.name} sil`);
      b.addEventListener("click", async () => {
        if (b.disabled) return;
        b.disabled = true;
        b.textContent = "Siliniyor…";
        if (await removeOne(d)) toast(`Video silindi, ${fmtSize(d.size)} yer açıldı`);
        draw();
      });
      li.append(txt, b);
      list.appendChild(li);
    }
  };
  const removeOne = async (d) => {
    try {
      await deleteDownload(d);
    } catch (err) {
      if (!(err && err.name === "NotFoundError")) {
        if (typeof diag === "function") diag(`indirilen silinemedi ${err && err.name}: ${err && err.message || err}`);
        toast("Video silinemedi");
        return false;
      }
    }
    items = items.filter((x) => x !== d);
    return true;
  };
  let sure = false;
  all.addEventListener("click", async () => {
    if (all.disabled) return;
    // Tek dokunuşla hepsi gitmesin: önce bir kez daha sorulur.
    if (!sure) { sure = true; all.textContent = `Eminim, ${items.length} videoyu sil`; return; }
    sure = false;
    all.disabled = true;
    all.textContent = "Siliniyor…";
    const freed = items.reduce((a, d) => a + (d.size || 0), 0);
    for (const d of [...items]) await removeOne(d);
    all.disabled = false;
    all.textContent = "Hepsini sil";
    if (!items.length) toast(`Hepsi silindi, ${fmtSize(freed)} yer açıldı`);
    draw();
  });

  const [opfs, tor] = await Promise.all([opfsDownloads().catch(() => []), torrentDownloads()]);
  if (dlEl !== el) return;
  items = [...(tor || []), ...opfs].sort((a, b) => b.size - a.size);
  const inApp = (typeof nativeApp !== "undefined" && nativeApp) || (typeof desktopApp !== "undefined" && desktopApp);
  el.querySelector(".dlOld").hidden = !(inApp && tor === null);
  draw();
}

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && dlEl) closeDownloads(); });
