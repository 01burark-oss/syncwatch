// Film bitince: uygulamanın bu cihaza indirdiği kopya silinsin mi diye sorar.
//
// Yalnızca uygulamanın kendi indirdiği dosyalar için sorulur:
//   - tarayıcı deposundaki ("indirilenler", OPFS) kopya: odadan, cihazdan
//     cihaza ya da torrentle inen dosya,
//   - bilgisayarda bu oturumda "Kaydet" penceresiyle indirilen dosya.
// Kullanıcının kendi diskinden seçtiği dosyaya hiç dokunulmaz, soru da çıkmaz.
// Herkes kendi cihazındaki kopya için ayrı karar verir; odaya bir şey gitmez.
//
// Diğer betiklerden kullandıkları: video, myFileObj, fileLoaded, fileKey,
// closeMyFile, fmtSize, toast, fsElement, diag, download, upload.

const endAsked = new Set(); // bu oturumda sorulan dosyalar ("Sakla" denince tekrar sorma)
let endAskEl = null;

// Bu dosya uygulamanın indirdiği, silinebilir bir kopya mı?
function deletableCopy(f) {
  if (!f) return null;
  if (f._opfsName) return "opfs";
  if (f._src === "indirme" && f._handle && typeof f._handle.remove === "function") return "disk";
  return null;
}

async function deleteCopy(f) {
  if (f._opfsName) {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("indirilenler");
    await dir.removeEntry(f._opfsName);
    return;
  }
  const h = f._handle;
  if (h.queryPermission && (await h.queryPermission({ mode: "readwrite" })) !== "granted") {
    if ((await h.requestPermission({ mode: "readwrite" })) !== "granted") throw new Error("izin yok");
  }
  await h.remove();
}

function closeEndAsk() {
  const el = endAskEl;
  if (!el) return;
  endAskEl = null;
  el.classList.remove("open");
  setTimeout(() => el.remove(), 200);
}

function showEndAsk(f, kind) {
  closeEndAsk();
  const el = document.createElement("div");
  el.className = "endAsk";
  const where = kind === "opfs" ? "bu cihazda" : "bilgisayarında";
  el.innerHTML = `
    <div class="endAskBackdrop" data-keep></div>
    <div class="endAskCard" role="dialog" aria-modal="true" aria-labelledby="endAskTitle">
      <div class="endAskIcon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></div>
      <h2 id="endAskTitle">Film bitti</h2>
      <p class="endAskText">İndirilen video ${where} <strong class="endAskSize"></strong> yer kaplıyor. Silinsin mi?</p>
      <p class="endAskName"></p>
      <button type="button" class="primary big endAskDel">Sil, yer aç</button>
      <button type="button" class="endAskKeep" data-keep>Sakla</button>
      <p class="endAskNote">Silersen tekrar izlemek için yeniden indirmen gerekir.</p>
    </div>`;
  el.querySelector(".endAskSize").textContent = fmtSize(f.size);
  el.querySelector(".endAskName").textContent = f.name;
  el.addEventListener("click", (e) => { if (e.target.closest("[data-keep]")) closeEndAsk(); });
  const del = el.querySelector(".endAskDel");
  del.addEventListener("click", async () => {
    if (del.disabled) return;
    del.disabled = true;
    del.textContent = "Siliniyor…";
    // Önce videoyu kapat: açık dosya bazı sistemlerde silinemez.
    const open = myFileObj === f;
    if (open) closeMyFile();
    try {
      await deleteCopy(f);
      toast(`Video silindi, ${fmtSize(f.size)} yer açıldı`);
    } catch (err) {
      if (typeof diag === "function") diag(`silme hatası ${err && err.name}: ${err && err.message}`);
      // Zaten yoksa silinmiş sayılır.
      toast(err && err.name === "NotFoundError" ? "Video zaten silinmiş" : "Video silinemedi");
    }
    closeEndAsk();
  });
  // Tam ekrandayken yalnızca tam ekran öğesinin içindekiler görünür.
  ((typeof fsElement === "function" && fsElement()) || document.body).appendChild(el);
  endAskEl = el;
  requestAnimationFrame(() => el.classList.add("open"));
  el.querySelector(".endAskKeep").focus({ preventScroll: true });
}

video.addEventListener("ended", () => {
  const f = myFileObj;
  if (!f || !fileLoaded) return;
  // Sıradaki bölüme geçiliyorsa araya girme (devam.js).
  if (typeof cwAdvancing === "function" && cwAdvancing()) return;
  const kind = deletableCopy(f);
  if (!kind) return;
  // Süresi yazmayan dosyalarda gerçek süreyi bulmak için sona atlanıyor: o sayılmaz.
  if (!(video.duration > 0) || !isFinite(video.duration)) return;
  // Bu dosya şu an odaya yükleniyorsa ya da karşıya gönderiliyorsa silme sorusu bekler.
  if (typeof upload !== "undefined" && upload && upload.file === f) return;
  const key = fileKey(f);
  if (endAsked.has(key)) return;
  endAsked.add(key);
  showEndAsk(f, kind);
});

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && endAskEl) closeEndAsk(); });
// Soru açıkken başka dosyaya geçildiyse ya da video kapandıysa soru da kalksın.
video.addEventListener("emptied", () => { if (endAskEl && !endAskEl.querySelector(".endAskDel").disabled) closeEndAsk(); });
