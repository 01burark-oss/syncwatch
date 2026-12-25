// Uygulama içi güncelleme uyarısı (Android ve Windows uygulaması).
// Uygulama arayüzü siteden yüklediği için web değişiklikleri kendiliğinden gelir;
// bu uyarı yalnızca uygulamanın kendisi (APK / kurulum dosyası) yenilenince çıkar.
// CI her derlemede /indir/android.json ve /indir/windows.json içine derleme
// numarasını yazar; uygulama kendi numarasını köprüden söyler. Eski uygulamada
// köprü yoksa numara 0 sayılır, yani "eski".
(function () {
  if (typeof nativeApp === "undefined" || !(nativeApp || desktopApp)) return;
  const plat = nativeApp ? "android" : "windows";
  const FILE = nativeApp ? "/indir/syncwatch.apk" : "/indir/syncwatch-kurulum.exe";
  const UP = window.SyncWatchUpdate; // Android köprüsü (yeni APK'larda var)
  const KEY = "sw-guncelle-sonra";

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Windows: Tauri köprüsü sayfadan biraz sonra hazır olabilir.
  async function tauriReady() {
    for (let i = 0; i < 20; i++) {
      const T = window.__TAURI_INTERNALS__;
      if (T && typeof T.invoke === "function") return T;
      await sleep(150);
    }
    return null;
  }

  // Bu uygulamanın derleme numarası; bilinmiyorsa null (uyarı gösterilmez).
  let canSelfUpdate = false;
  let curBuild = 0; // kartın sürüm notları için
  // Windows: yeni uygulamalar güncellemeyi kendisi arka planda indirir ve sessiz kurar
  // ("fetch"). Önceki sürüm dosyayı sayfadan parça parça alır ve kurulum penceresi
  // gösterir ("chunks").
  let winMode = "chunks";
  async function currentBuild() {
    const b = await readBuild();
    if (b !== null) curBuild = b;
    return b;
  }
  async function readBuild() {
    if (nativeApp) {
      if (!UP || typeof UP.build !== "function") return 0;
      canSelfUpdate = true;
      try { return Number(UP.build()) || 0; } catch { return 0; }
    }
    const T = await tauriReady();
    if (!T) return null;
    try {
      const b = await T.invoke("app_build");
      canSelfUpdate = true;
      try { await T.invoke("update_status"); winMode = "fetch"; } catch { winMode = "chunks"; }
      return Number(b) || 0;
    } catch {
      return 0; // komut yok: bu özellikten önceki sürüm
    }
  }

  async function latestBuild() {
    try {
      const r = await fetch(`/indir/${plat}.json`, { cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json();
      return Number(j.build) || null;
    } catch { return null; }
  }

  // ---------- Kart ----------
  let card, msg, btn, later, bar;
  let cardBuild = 0;
  function build(latest) {
    card = document.createElement("div");
    card.id = "updCard";
    card.className = "updCard";
    card.setAttribute("role", "status");
    card.innerHTML = `
      <div class="updText">
        <b>Yeni sürüm hazır</b>
        <span class="updMsg"></span>
        <div class="updNotes" hidden></div>
        <div class="updBar" hidden><i></i></div>
      </div>
      <div class="updBtns">
        <button type="button" class="updLater">Sonra</button>
        <button type="button" class="updGo">Güncelle</button>
      </div>`;
    msg = card.querySelector(".updMsg");
    btn = card.querySelector(".updGo");
    later = card.querySelector(".updLater");
    bar = card.querySelector(".updBar");
    msg.textContent = "Eskisini silmene gerek yok, üstüne kurulur. Hesabın ve indirdiklerin yerinde kalır.";
    if (desktopApp && winMode === "fetch" && canSelfUpdate) winReadyText();
    if (apkHazir(latest)) apkReadyText();
    cardBuild = latest;
    later.addEventListener("click", () => {
      try { sessionStorage.setItem(KEY, String(latest)); } catch {}
      card.remove();
    });
    btn.addEventListener("click", () => { go().catch(() => fail()); });
    // TV: kart sayfanın altında duran bir uyarı olunca kumandanın yön tuşları onu sayfadaki
    // düğmelerle karıştırıyordu (Profil'de aşağı basınca sekmeler yerine Güncelle'ye gidiyordu).
    // TV'de küçük bir pencere gibi davranır: odak içinde kalır, "Sonra" ile kapanır.
    if (document.documentElement.classList.contains("tv")) {
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-label", "Yeni sürüm hazır");
      btn.setAttribute("data-tv-start", "");
      later.setAttribute("data-close", ""); // kumandanın Geri tuşu "Sonra" sayılır
    }
    document.body.appendChild(card);
    notes(card.querySelector(".updNotes"), latest);
  }

  // Sürüm notları (notlar.js): senin derlemenden bu yana gelenler, uygulamaya
  // dokunanlar önce. En fazla 4 satır, gerisi "Neler yeni" penceresinde.
  async function notes(box, latest) {
    if (typeof rnForUpdate !== "function") return;
    let list = [];
    try { list = await rnForUpdate(plat, curBuild, latest); } catch {}
    if (!list.length || !box.isConnected) return;
    const SHOW = 4;
    box.appendChild(Object.assign(document.createElement("small"), { className: "updNotesHead", textContent: "Bu sürümde" }));
    const ul = box.appendChild(document.createElement("ul"));
    for (const it of list.slice(0, SHOW)) ul.appendChild(Object.assign(document.createElement("li"), { textContent: it.t }));
    if (list.length > SHOW && typeof openReleaseNotes === "function") {
      const more = box.appendChild(Object.assign(document.createElement("button"), {
        type: "button", className: "updMore", textContent: `ve ${list.length - SHOW} değişiklik daha`,
      }));
      more.addEventListener("click", () => openReleaseNotes());
    }
    box.hidden = false;
  }

  function setProgress(done, total) {
    bar.hidden = false;
    const p = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    bar.firstElementChild.style.width = p + "%";
    btn.textContent = total > 0 ? `İndiriliyor %${p}` : "İndiriliyor…";
  }

  function fail(text) {
    busy = false;
    if (winState === "error") winState = "idle";
    btn.disabled = false;
    btn.textContent = "Tekrar dene";
    bar.hidden = true;
    msg.textContent = text || "Güncelleme indirilemedi. İnternetini kontrol edip tekrar dene.";
  }

  let busy = false;
  async function go() {
    if (busy) return;
    if (!canSelfUpdate) return oldApp();
    busy = true;
    btn.disabled = true;
    later.hidden = true;
    if (nativeApp) return androidUpdate();
    if (winMode === "fetch") return windowsInstall();
    return windowsUpdate();
  }

  // Bu özellikten önceki uygulama kendini güncelleyemez: dosyayı tarayıcıdan indirmesi gerekir.
  function oldApp() {
    const link = location.origin + FILE;
    if (desktopApp) {
      // Windows uygulaması indirmeyi kendisi yapar (İndirilenler klasörüne).
      const a = document.createElement("a");
      a.href = FILE;
      a.download = "syncwatch-kurulum.exe";
      document.body.appendChild(a);
      a.click();
      a.remove();
      msg.textContent = "Kurulum dosyası İndirilenler klasörüne iniyor. Bitince açıp kur; eskisini silmene gerek yok. Bundan sonraki güncellemeler tek tuşla olacak.";
      btn.textContent = "Tekrar indir";
      return;
    }
    navigator.clipboard && navigator.clipboard.writeText(link).catch(() => {});
    msg.textContent = `Bu sürüm kendini güncelleyemiyor. Chrome'da ${link.replace(/^https:\/\//, "")} adresini açıp indir ve kur (link kopyalandı). Eskisini silmene gerek yok; bundan sonraki güncellemeler tek tuşla olacak.`;
    btn.textContent = "Linki kopyala";
  }

  // ---------- Android ----------
  // Yeni APK'larda köprü inmiş dosyayı sürümüyle tanır (readyBuild): güncelleme ana
  // sayfadayken arkada iner, kart "Kur" ile hazır çıkar. Eski APK'larda (readyBuild yok)
  // indirme eskisi gibi düğmeye basınca başlar.
  const apkBg = () => nativeApp && !!UP && typeof UP.readyBuild === "function";
  function apkHazir(latest) {
    try { return apkBg() && UP.readyBuild() >= latest; } catch { return false; }
  }
  // Arkada inebilir mi? Odada (film varken hattı paylaşmasın) ve ölçülü ağda hayır.
  function apkUygun() {
    if (roomId || new URLSearchParams(location.search).get("oda")) return false;
    if (navigator.connection && navigator.connection.saveData) return false;
    try { return !UP.metered(); } catch { return false; }
  }
  // "ready" | "sonra" (yarıda bırakıldı, ana sayfada yeniden denenir) | "error"
  async function apkIndir(latest) {
    if (apkHazir(latest)) return "ready";
    await sleep(4000); // önce ana sayfa yüklensin
    if (busy || !apkUygun()) return "sonra";
    if (!UP.start(location.origin + FILE)) return "error";
    for (;;) {
      await sleep(700);
      if (busy) return "sonra"; // kullanıcı düğmeye bastı, o akış sürdürüyor
      if (!apkUygun()) { UP.stop(); return "sonra"; }
      const p = JSON.parse(UP.progress());
      if (p.state === "ready") return apkHazir(latest) ? "ready" : "error";
      if (p.state !== "downloading") return "error";
    }
  }
  function apkReadyText() {
    msg.textContent = "İndi, kurulmaya hazır. Eskisini silmene gerek yok; hesabın ve indirdiklerin yerinde kalır.";
    btn.textContent = "Kur";
  }

  let waitPerm = false;
  async function androidUpdate() {
    if (apkHazir(cardBuild)) { later.hidden = false; return androidInstall(); }
    if (!UP.start(location.origin + FILE)) return fail();
    for (;;) {
      let p;
      try { p = JSON.parse(UP.progress()); } catch { return fail(); }
      if (p.state === "error") return fail();
      if (p.state === "ready") break;
      // Arkadaki indirme tam bırakılırken basıldıysa baştan başlat.
      if (p.state === "idle" && !UP.start(location.origin + FILE)) return fail();
      setProgress(p.done, p.total);
      await sleep(400);
    }
    setProgress(1, 1);
    androidInstall();
  }

  function androidInstall() {
    const r = UP.install();
    busy = false;
    btn.disabled = false;
    if (r === "izin") {
      waitPerm = true;
      msg.textContent = "Android, SyncWatch'ın güncelleme kurmasına izin istiyor. Açılan ekranda izni ver ve geri dön; kurulum kendiliğinden açılacak.";
      btn.textContent = "Kur";
    } else if (r === "ok") {
      msg.textContent = "Kurulum ekranında \"Güncelle\"ye bas. Uygulama kapanıp yeni sürümle açılır.";
      btn.textContent = "Kur";
    } else {
      fail();
    }
  }

  // İzin ekranından dönünce kurulumu kendiliğinden aç.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && waitPerm && card && card.isConnected) {
      waitPerm = false;
      androidInstall();
    }
  });

  // ---------- Windows (yeni uygulama) ----------
  // Güncelleme arka planda sessizce iner; kart ancak hazır olunca çıkar. "Yeniden başlat"
  // kurulumu sessiz çalıştırır, uygulama birkaç saniyede yeni sürümle açılır. "Sonra"
  // denirse uygulama kapanırken kendiliğinden kurulur.
  let winState = "idle";
  async function winFetch(onProgress) {
    const T = window.__TAURI_INTERNALS__;
    if (winState !== "ready") {
      await T.invoke("update_fetch", { url: location.origin + FILE });
      for (;;) {
        const p = await T.invoke("update_status");
        winState = p.state;
        if (p.state === "ready") break;
        if (p.state !== "down") throw new Error("indirilemedi");
        if (onProgress) onProgress(p.done, p.total);
        await sleep(500);
      }
    }
    return true;
  }

  function winReadyText() {
    if (!card) return;
    later.hidden = false;
    if (winState === "ready") {
      msg.textContent = "Birkaç saniyede yeni sürümle açılır. Sonra dersen uygulamayı kapatırken kendiliğinden kurulur.";
      btn.textContent = "Yeniden başlat";
      btn.disabled = false;
    } else if (winState === "down") {
      msg.textContent = "İndiriliyor… Hazır olunca tek tuşla kurulacak; eskisini silmene gerek yok.";
      btn.textContent = "İndiriliyor…";
      btn.disabled = true;
    } // aksi halde (indirme olmadı) "Güncelle" tuşu indirip kurar
  }

  // Kart açıkken iniyorsa (Ayarlar > Güncellemeleri denetle) ilerlemeyi göster.
  async function winFetchVisible() {
    try {
      await winFetch((d, t) => { if (card && card.isConnected) setProgress(d, t); });
      if (bar) bar.hidden = true;
      winReadyText();
    } catch {
      fail();
    }
  }

  async function windowsInstall() {
    if (winState !== "ready") {
      try {
        await winFetch((d, t) => setProgress(d, t));
      } catch {
        return fail();
      }
    }
    const ov = document.createElement("div");
    ov.className = "updOverlay";
    ov.setAttribute("role", "status");
    ov.innerHTML = '<div class="updSpin"></div><b>Güncelleniyor</b><span>SyncWatch birkaç saniye içinde yeni sürümle açılacak.</span>';
    document.body.appendChild(ov);
    if (card) card.remove();
    await sleep(700); // yazı görünsün
    try {
      await window.__TAURI_INTERNALS__.invoke("update_install");
    } catch {
      ov.remove();
      winState = "idle";
      if (!card || !card.isConnected) document.body.appendChild(card);
      fail("Güncelleme kurulamadı. Tekrar dene.");
    }
  }

  // ---------- Windows (önceki uygulama) ----------
  async function windowsUpdate() {
    const T = window.__TAURI_INTERNALS__;
    const res = await fetch(FILE, { cache: "no-store" });
    if (!res.ok || !res.body) return fail();
    const total = Number(res.headers.get("content-length")) || 0;
    await T.invoke("update_begin");
    const reader = res.body.getReader();
    let done = 0;
    let pend = [];
    let pendLen = 0;
    const flush = async () => {
      if (!pendLen) return;
      const buf = new Uint8Array(pendLen);
      let o = 0;
      for (const c of pend) { buf.set(c, o); o += c.length; }
      pend = []; pendLen = 0;
      let s = "";
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      await T.invoke("update_write", { data: btoa(s) });
    };
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      pend.push(value);
      pendLen += value.length;
      done += value.length;
      setProgress(done, total);
      if (pendLen >= 512 * 1024) await flush();
    }
    await flush();
    if (total && done !== total) return fail();
    msg.textContent = "Kuruluyor… Uygulama birkaç saniye kapanıp yeni sürümle açılacak.";
    btn.textContent = "Kuruluyor…";
    await T.invoke("update_run");
  }

  // ---------- Başlat ----------
  // Açılışta sorulur; uygulama günlerce açık kalabildiği için (TV, arka plandaki telefon)
  // öne gelince de, son sorudan 6 saat geçtiyse yeniden sorulur.
  let lastCheck = 0;
  async function autoCheck() {
    lastCheck = Date.now();
    const [cur, latest] = await Promise.all([currentBuild(), latestBuild()]);
    if (cur === null || !latest || cur >= latest) return;
    // Yerel (CI dışı) derlemede numara 0'dır ama köprü vardır: uyarma.
    if (cur === 0 && canSelfUpdate) return;
    if (desktopApp && winMode === "fetch") {
      // Önce sessizce indir; kart hazır olunca çıksın. "Sonra" denmiş olsa da
      // indirilir: uygulama kapanırken kurulur.
      try { await winFetch(); } catch { winState = "error"; }
    }
    if (apkBg() && !apkHazir(latest)) {
      // Önceki sayfadan süren indirme odaya girilince dursun.
      if (roomId) { try { UP.stop(); } catch {} }
      if (apkUygun()) {
        let r = "error";
        try { r = await apkIndir(latest); } catch {}
        if (r === "sonra") { lastCheck = 0; return; } // kart çıkmaz; ana sayfaya dönünce yine denenir
      }
      // Ölçülü ağ, oda ya da hata: kart bugünkü gibi "Güncelle" ile çıkar, basınca iner.
      if (card && card.isConnected && !busy && apkHazir(latest)) apkReadyText(); // Ayarlar'dan açılmıştı
    }
    try { if (sessionStorage.getItem(KEY) === String(latest)) return; } catch {}
    if (!card || !card.isConnected) build(latest);
  }
  autoCheck();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || busy || (card && card.isConnected) || winState === "ready") return;
    if (Date.now() - lastCheck > 6 * 3600e3) autoCheck().catch(() => {});
  });

  // Ayarlar > "Güncellemeleri denetle": şimdi sorar; yeni sürüm varsa kartı ("Sonra" denmiş
  // olsa bile) yeniden gösterir. { state: "current" | "update" | "error", cur, latest }
  window.swCheckUpdate = async function () {
    const [cur, latest] = await Promise.all([currentBuild(), latestBuild()]);
    if (!latest) return { state: "error", cur };
    if (cur === null || cur >= latest || (cur === 0 && canSelfUpdate)) return { state: "current", cur, latest };
    try { sessionStorage.removeItem(KEY); } catch {}
    if (!card || !card.isConnected) build(latest);
    if (desktopApp && winMode === "fetch" && winState !== "ready" && !busy) winFetchVisible();
    return { state: "update", cur, latest };
  };
})();
