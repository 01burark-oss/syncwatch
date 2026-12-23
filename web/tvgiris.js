// TV'ye telefonla giriş: kumandayla kullanıcı adı ve şifre yazmak yerine.
//
// TV (html.tv) giriş ekranında: sunucudan 6 karakterlik bir kod alınır, kod ve bir QR
// gösterilir, TV birkaç saniyede bir "onaylandı mı" diye sorar. Onaylanınca oturum çerezi
// gelir ve sayfa yeniden açılır. Kod 10 dakika geçerli, süresi dolunca kendiliğinden yenilenir.
//
// Telefonda (oturumu açık her cihaz): QR'ı okutmak /?tvgiris=KOD adresini açar ve onay
// penceresi çıkar. Ayarlar › Hesap › "TV'ye giriş yap" ile kod elle de yazılır.
// Onaylayan cihaz o hesaba TV için yeni bir oturum açtırır; kendi oturumu değişmez.
//
// Diğer betiklerden kullandıkları: $, toast, myName (app.js).
"use strict";

(function () {
  const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;
  const clean = (v) => String(v || "").toLocaleUpperCase("en").replace(/[^A-Z0-9]/g, "");
  const pretty = (c) => c.slice(0, 3) + " " + c.slice(3);

  // ---------- TV: kod ve QR ----------
  let pair = null, pollTimer = 0, expTimer = 0, panel = null, starting = false;

  function loadQr() {
    if (window.qrcode) return Promise.resolve(window.qrcode);
    return new Promise((res) => {
      const s = document.createElement("script");
      s.src = "/vendor/qrcode/qrcode.js";
      s.onload = () => res(window.qrcode || null);
      s.onerror = () => res(null);
      document.head.appendChild(s);
    });
  }

  function buildPanel() {
    panel = document.createElement("div");
    panel.id = "tvPair";
    panel.className = "tvPair";
    panel.innerHTML = `
      <div class="tvPairQr" aria-hidden="true"></div>
      <div class="tvPairText">
        <strong>Telefonla giriş yap</strong>
        <span>Telefonunda kamerayla QR'ı okut ya da SyncWatch'ta <b>Profil › Ayarlar › TV'ye giriş yap</b> bölümüne bu kodu yaz.</span>
        <p class="tvPairCode" translate="no">··· ···</p>
        <small class="tvPairState">Kod alınıyor…</small>
        <button type="button" class="ghost small tvPairNew">Yeni kod</button>
      </div>`;
    panel.querySelector(".tvPairNew").addEventListener("click", () => start(true));
    const card = document.querySelector("#join .joinCard");
    card.insertBefore(panel, $("authForm"));
    card.classList.add("tvPairOn");
  }

  function setState(t) { if (panel) panel.querySelector(".tvPairState").textContent = t; }

  async function start(force) {
    if (starting || (!force && pair)) return;
    starting = true;
    clearTimeout(pollTimer); clearTimeout(expTimer);
    pair = null;
    setState("Kod alınıyor…");
    try {
      const r = await fetch("/api/auth/tv/start", { method: "POST" });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || "");
      pair = d;
      panel.querySelector(".tvPairCode").textContent = pretty(d.code);
      const url = location.origin + "/?tvgiris=" + d.code;
      const qr = await loadQr();
      const box = panel.querySelector(".tvPairQr");
      if (qr) {
        const q = qr(0, "M");
        q.addData(url);
        q.make();
        box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
      } else box.textContent = "";
      setState("Kod 10 dakika geçerli · telefonda onaylamanı bekliyor");
      expTimer = setTimeout(renew, Math.max(30_000, d.exp - Date.now() - 5_000));
      poll();
    } catch {
      setState("Kod alınamadı. İnternetini kontrol et; 10 saniye sonra yeniden denenecek.");
      expTimer = setTimeout(renew, 10_000);
    } finally {
      starting = false;
    }
  }

  // Süresi dolan kod yenilenir; uygulama arka plandaysa (TV başka uygulamada) yenilenmez ve
  // sorulmaz, öne gelince yeni kod alınır. Yoksa arkada saatlerce 10 dakikada bir kod alıp
  // 10 saniyede bir soruyordu.
  function renew() {
    if (document.hidden) { stop(); setState("Kodun süresi doldu, yenileniyor…"); return; }
    start(true);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && panel && !panel.hidden && !pair && !$("authForm").hidden) start(false);
  });

  function stop() {
    clearTimeout(pollTimer); clearTimeout(expTimer);
    pair = null;
  }

  function poll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (!pair) return;
      // Şifreyle giriş yapıldıysa ya da giriş ekranı kapandıysa bırak.
      if ($("authForm").hidden) { stop(); return; }
      const p = pair;
      try {
        const r = await fetch("/api/auth/tv/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: p.code, secret: p.secret }),
        });
        const d = await r.json().catch(() => ({}));
        if (pair !== p) return;
        if (d.ok) {
          stop();
          setState(`Giriş yapıldı: ${d.name}. Açılıyor…`);
          try { localStorage.setItem("sw-user", d.name); } catch {}
          setTimeout(() => location.reload(), 400);
          return;
        }
        if (d.state === "gone") { renew(); return; }
      } catch {}
      // Sayfa arkadaysa (TV başka uygulamada) daha seyrek sor.
      poll.n = document.hidden ? 10_000 : 2_500;
      poll();
    }, poll.n || 2_500);
  }

  function tvWatch() {
    const form = $("authForm");
    const check = () => {
      if (!document.documentElement.classList.contains("tv")) return;
      if (!form.hidden) {
        if (!panel) buildPanel();
        panel.hidden = false;
        start(false);
      } else if (panel) {
        panel.hidden = true;
        stop();
      }
    };
    new MutationObserver(check).observe(form, { attributes: true, attributeFilter: ["hidden"] });
    check();
  }

  // ---------- Telefon: onay penceresi ----------
  let dlg = null;
  function closeDlg() {
    const el = dlg;
    if (!el) return;
    dlg = null;
    el.classList.remove("open");
    setTimeout(() => el.remove(), 200);
  }

  function openApprove(code) {
    closeDlg();
    const el = document.createElement("div");
    el.className = "endAsk tvPairAsk";
    el.innerHTML = `
      <div class="endAskBackdrop"></div>
      <div class="endAskCard" role="dialog" aria-modal="true" aria-labelledby="tvPairTitle">
        <div class="endAskIcon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 20h8"/></svg></div>
        <h2 id="tvPairTitle">TV'ye giriş yap</h2>
        <p class="endAskText">TV'deki giriş ekranında görünen 6 karakterlik kodu yaz. TV, <b class="tvPairWho"></b> hesabıyla açılır.</p>
        <input class="tvPairInput" maxlength="7" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" placeholder="ABC 123" aria-label="TV kodu">
        <p class="joinErr tvPairErr" hidden></p>
        <button type="button" class="primary big endAskDel tvPairGo">Onayla</button>
        <button type="button" class="endAskKeep tvPairNo">Vazgeç</button>
        <p class="endAskNote">Kodu yalnızca kendi TV'nde gördüysen onayla.</p>
      </div>`;
    document.body.appendChild(el);
    dlg = el;
    requestAnimationFrame(() => el.classList.add("open"));
    el.querySelector(".tvPairWho").textContent = (typeof myName === "string" && myName) || "senin";
    const input = el.querySelector(".tvPairInput");
    const err = el.querySelector(".tvPairErr");
    const go = el.querySelector(".tvPairGo");
    if (code) input.value = pretty(code);
    input.addEventListener("input", () => { err.hidden = true; });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go.click(); } });
    el.querySelector(".endAskBackdrop").addEventListener("click", closeDlg);
    el.querySelector(".tvPairNo").addEventListener("click", closeDlg);
    go.addEventListener("click", async () => {
      const c = clean(input.value);
      if (!CODE_RE.test(c)) { err.textContent = "Kod 6 karakter olmalı (ör. ABC 123)."; err.hidden = false; input.focus(); return; }
      go.disabled = true;
      go.classList.add("busy");
      try {
        const r = await fetch("/api/auth/tv/approve", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: c }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) { err.textContent = d.error || "Olmadı, tekrar dene."; err.hidden = false; return; }
        closeDlg();
        if (typeof toast === "function") toast("TV'de giriş yapıldı");
      } catch {
        err.textContent = "Sunucuya ulaşılamadı. İnternetini kontrol et.";
        err.hidden = false;
      } finally {
        go.disabled = false;
        go.classList.remove("busy");
      }
    });
    if (!code) setTimeout(() => input.focus(), 60);
    else setTimeout(() => go.focus(), 60);
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && dlg) closeDlg(); });
  window.swTvPairPrompt = openApprove;

  // QR'dan gelindiyse: oturum açılınca (gerekirse girişten sonra) onay penceresi.
  function fromLink() {
    const params = new URLSearchParams(location.search);
    const code = clean(params.get("tvgiris"));
    if (!params.has("tvgiris")) return;
    const drop = () => {
      params.delete("tvgiris");
      const q = params.toString();
      try { history.replaceState(history.state, "", location.pathname + (q ? "?" + q : "") + location.hash); } catch {}
    };
    let tries = 0;
    const wait = () => {
      if (typeof myName === "string" && myName && !$("joinForm").hidden) { drop(); openApprove(CODE_RE.test(code) ? code : ""); return; }
      // Girişte kod beklenirken ekran kapanmasın diye uzun bekler (kullanıcı şifre yazıyor olabilir).
      if (++tries < 2400) setTimeout(wait, 250);
    };
    wait();
  }

  tvWatch();
  fromLink();
})();
