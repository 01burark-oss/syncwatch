// Ayarlar sayfası: dağınık tercihleri tek yerde toplar. Kendi mantığı yok; her satır
// asıl özelliğin düğmesine basar ya da onun işlevini çağırır, böylece odadaki menüler
// de aynı durumu gösterir.
//
// Kullandıkları: $, toast, safeSet, myName, avatarColor, initials, nativeApp, desktopApp,
// WIN_APP_URL, fmtSize, showTab (home.js), subAutoOn / subSize / subPos / SUB_SIZES /
// SUB_POS / setSubLook / findLang / renderFindLangs (subs.js), pttMode / strongNs /
// setStrongNs (voice.js). Ambiyans ve otomatik altyazı odadaki menü düğmesiyle değişir.
"use strict";

const stUI = (function () {
  const body = $("stBody");
  const tv = () => document.documentElement.classList.contains("tv");
  const UA = navigator.userAgent;
  const onIOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  const I = {
    ambi: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2M12 19.2v2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M2.8 12h2M19.2 12h2M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4"/>',
    avatar: '<circle cx="8" cy="7.5" r="2.6"/><circle cx="16" cy="7.5" r="2.6"/><path d="M4 20v-4.5a4 4 0 0 1 8 0M12 15.5a4 4 0 0 1 8 0V20M11 15h2"/>',
    tv: '<rect x="3" y="4.5" width="18" height="12.5" rx="2.5"/><path d="M8.5 20.5h7"/>',
    auto: '<path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7z"/><path d="M18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
    size: '<path d="M3.5 18 8 6l4.5 12M5.2 14h5.6M14.5 18l3-7.5 3 7.5M15.6 15.6h3.8"/>',
    pos: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7.5 15.5h9M12 7.5v4.5M9.8 9.8 12 12l2.2-2.2"/>',
    lang: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.5 3.4 5.4 3.4 8.5s-1 6-3.4 8.5c-2.4-2.5-3.4-5.4-3.4-8.5s1-6 3.4-8.5z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    noise: '<path d="M3.5 12h1.5M7.5 8.5v7M11.5 5v14M15.5 8.5v7M19.5 11v2"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    down: '<path d="M12 4v10.5M7.5 10 12 14.5l4.5-4.5M5 19.5h14"/>',
    phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="3"/><path d="M11 18.5h2"/>',
    pc: '<rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M9 20h6M12 16v4"/>',
    fresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16.5 6.5 19 9M14 9l2 2"/>',
    out: '<path d="M14 4.5h3.5A1.5 1.5 0 0 1 19 6v12a1.5 1.5 0 0 1-1.5 1.5H14M10 16l-4-4 4-4M6 12h9"/>',
    next: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
    prev: '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
    minus: '<path d="M6 12h12"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    chat: '<path d="M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 17 16h-6l-4.5 3.5V16H7a2.5 2.5 0 0 1-2.5-2.5z"/>',
    rotate: '<rect x="3" y="8" width="13" height="9" rx="2"/><path d="M14 3.5h1.5A4.5 4.5 0 0 1 20 8v1.5M18 7.5l2 2 2-2"/>',
    calm: '<path d="M3.5 12c2-3 4-3 6 0s4 3 6 0 4-3 5 0"/>',
    plus: '<path d="M6 12h12M12 6v12"/>',
    signal: '<path d="M5 19.5v-3M9.7 19.5v-6.5M14.3 19.5V9.5M19 19.5v-14"/>',
    lite: '<path d="M13 3.5 5.5 13h5.5l-1 7.5 7.5-9.5H12z"/>',
  };
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[k]}</svg>`;
  const mk = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const syncs = []; // her çizimde ve geri dönüşte tazelenen satırlar
  const refresh = () => { for (const f of syncs) f(); };

  function section(title, note) {
    const sec = mk("section", "stSec");
    if (title) sec.appendChild(mk("h3", "stSecTitle", title));
    const card = mk("div", "stCard");
    sec.appendChild(card);
    if (note) sec.appendChild(mk("p", "stNote", note));
    body.appendChild(sec);
    return card;
  }
  // Satırın sol yanı: simge kutusu + başlık + açıklama.
  function lead(el, icon, title, desc) {
    const ic = mk("span", "stIcon");
    ic.innerHTML = svg(icon);
    const txt = mk("span", "stText");
    const d = mk("small", "", desc || "");
    txt.append(mk("strong", "", title), d);
    el.append(ic, txt);
    return d;
  }

  // Aç/kapa: bütün satır tek düğme (kumandayla da kolay).
  function toggle(card, o) {
    const b = mk("button", "stRow stToggle");
    b.type = "button";
    b.setAttribute("role", "switch");
    const d = lead(b, o.icon, o.title, "");
    b.appendChild(mk("span", "stSwitch"));
    const sync = () => {
      const on = !!o.get();
      b.setAttribute("aria-checked", on ? "true" : "false");
      d.textContent = typeof o.desc === "function" ? o.desc(on) : o.desc;
      b.disabled = !!(o.busy && o.busy());
    };
    b.addEventListener("click", async () => { await o.set(!o.get()); sync(); });
    syncs.push(sync);
    sync();
    card.appendChild(b);
    b._sync = sync;
    return b;
  }

  // Eksi / değer / artı (altyazı boyutu, konumu).
  function stepper(card, o) {
    const row = mk("div", "stRow stStatic");
    lead(row, o.icon, o.title, o.desc);
    const box = mk("div", "stStep");
    const minus = mk("button", "stStepBtn"); minus.type = "button"; minus.innerHTML = svg(o.icons ? o.icons[0] : "minus");
    const plus = mk("button", "stStepBtn"); plus.type = "button"; plus.innerHTML = svg(o.icons ? o.icons[1] : "plus");
    minus.setAttribute("aria-label", o.labels[0]);
    plus.setAttribute("aria-label", o.labels[1]);
    const val = mk("output", "stStepVal");
    val.setAttribute("aria-live", "polite");
    box.append(minus, val, plus);
    row.appendChild(box);
    const sync = () => {
      const [i, n, label] = o.get();
      val.textContent = label;
      // disabled yerine aria-disabled: kumandayla odak üstünden atlamasın.
      minus.setAttribute("aria-disabled", i <= 0 ? "true" : "false");
      plus.setAttribute("aria-disabled", i >= n - 1 ? "true" : "false");
    };
    const go = (b, d) => b.addEventListener("click", () => { if (b.getAttribute("aria-disabled") !== "true") { o.step(d); sync(); } });
    go(minus, -1);
    go(plus, 1);
    syncs.push(sync);
    sync();
    card.appendChild(row);
  }

  // İki-üç seçenekli hap (altyazı arama dili).
  function choice(card, o) {
    const row = mk("div", "stRow stStatic");
    lead(row, o.icon, o.title, o.desc);
    const box = mk("div", "stSeg");
    box.setAttribute("role", "radiogroup");
    box.setAttribute("aria-label", o.title);
    const btns = o.options.map(([v, label]) => {
      const b = mk("button", "", label);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.addEventListener("click", () => { o.set(v); sync(); });
      box.appendChild(b);
      return [v, b];
    });
    const sync = () => { const cur = o.get(); for (const [v, b] of btns) b.setAttribute("aria-checked", v === cur ? "true" : "false"); };
    row.appendChild(box);
    syncs.push(sync);
    sync();
    card.appendChild(row);
  }

  // Dokununca bir şey yapan satır (sağda ok ya da küçük hap).
  function action(card, o) {
    const b = mk(o.href ? "a" : "button", "stRow stAction" + (o.danger ? " danger" : ""));
    if (o.href) { b.href = o.href; if (o.download) b.setAttribute("download", ""); }
    else b.type = "button";
    const d = lead(b, o.icon, o.title, o.desc);
    if (o.pill) b.appendChild(mk("span", "stPill", o.pill));
    else b.appendChild(mk("span", "stChevron")).innerHTML = svg("next");
    if (o.onClick) b.addEventListener("click", o.onClick);
    card.appendChild(b);
    return { el: b, desc: d };
  }

  function info(card, o) {
    const row = mk("div", "stRow stInfo");
    row.tabIndex = -1; // TV'de kumanda üstünden geçebilsin
    const d = lead(row, o.icon, o.title, o.desc);
    card.appendChild(row);
    return { el: row, desc: d };
  }

  // Odadaki menü düğmesine bas: o özelliğin kendi kodu çalışsın.
  const press = (id) => { const b = $(id); if (b) b.click(); };
  const checked = (id) => { const b = $(id); return !!b && b.getAttribute("aria-checked") === "true"; };

  // ---------- Altyazı önizlemesi ----------
  function subPreview(card) {
    const box = mk("div", "stPreview");
    box.setAttribute("aria-hidden", "true");
    const line = mk("span", "stPrevSub", "Mısırlar hazır, başlıyoruz!");
    box.appendChild(line);
    card.appendChild(box);
    const sync = () => {
      if (typeof SUB_SIZES === "undefined") return;
      line.style.setProperty("--s", String(SUB_SIZES[subSize][1]));
      const p = SUB_POS[subPos][1];
      line.classList.toggle("top", p === "top");
      line.style.setProperty("--lift", p === "top" ? "0%" : p);
    };
    syncs.push(sync);
    sync();
  }

  // ---------- İndirilenler (tarayıcı deposundaki "indirilenler" klasörü) ----------
  async function downloadsSize() {
    try {
      // indirilenler.js: uygulamanın torrent klasörü de sayılır.
      if (typeof listDownloads === "function") {
        const items = await listDownloads();
        return { n: items.length, bytes: items.reduce((a, d) => a + (d.size || 0), 0) };
      }
      if (!navigator.storage || !navigator.storage.getDirectory) return null;
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("indirilenler");
      let n = 0, bytes = 0;
      for await (const h of dir.values()) {
        if (h.kind !== "file") continue;
        try { bytes += (await h.getFile()).size; n++; } catch {}
      }
      return { n, bytes };
    } catch { return { n: 0, bytes: 0 }; }
  }

  // ---------- Bildirimler (friends.js'teki #notifBtn) ----------
  let notifWatch = null;
  function notifRows(card, sec) {
    const btn = $("notifBtn"), hint = $("notifHint");
    if (!btn) { sec.hidden = true; return; }
    const t = toggle(card, {
      icon: "bell",
      title: "Bildirimler",
      desc: (on) => on ? "Arkadaşın seni odaya çağırınca haber veririz" : "Davet ve istekleri kaçırma",
      get: () => btn.getAttribute("aria-pressed") === "true",
      set: () => btn.click(),
      busy: () => btn.disabled,
    });
    // Açılamıyorsa (eski uygulama, iPhone'da ana ekran yok) nedeni satırın kendisinde yazar.
    const off = info(card, { icon: "bell", title: "Bildirimler", desc: "" });
    const note = mk("p", "stHint");
    sec.appendChild(note);
    const sync = () => {
      const h = hint && !hint.hidden ? hint.textContent : "";
      t._sync();
      t.hidden = btn.hidden;
      off.el.hidden = !btn.hidden;
      off.desc.textContent = h;
      note.textContent = btn.hidden ? "" : h;
      note.hidden = btn.hidden || !h;
      sec.hidden = btn.hidden && !h;
    };
    syncs.push(sync);
    sync();
    // Açma kapama sunucuya gidip gelir; bitince satır kendiliğinden güncellensin.
    if (notifWatch) notifWatch.disconnect();
    notifWatch = new MutationObserver(sync);
    notifWatch.observe(btn, { attributes: true, attributeFilter: ["aria-pressed", "hidden", "disabled"] });
    if (hint) notifWatch.observe(hint, { attributes: true, childList: true, characterData: true, subtree: true });
  }


  // ---------- Bağlantı sayıları (olcum.js kayıtları, /api/olcum) ----------
  // Kendinin ve her arkadaşının son kayıtları; hız işleri gerçek sayılara göre seçilsin diye.
  const OLC_CIHAZ = { tv: ["tv", "TV"], telefon: ["phone", "Telefon"], pc: ["pc", "Bilgisayar"] };
  const OLC_AN = { giris: "Girişte", son: "Film bitince", cikis: "Yarıda çıkınca" };
  const OLC_ILK = 3; // kişi başı önce bu kadar kayıt, gerisi "Hepsini göster"le
  const sn = (ms) => (ms / 1000).toLocaleString("tr-TR", { maximumFractionDigits: ms < 1000 ? 2 : 1 }) + " sn";
  function olcTarih(t) {
    const d = new Date(t), bugun = new Date();
    const dun = new Date(bugun.getFullYear(), bugun.getMonth(), bugun.getDate() - 1);
    const saat = d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === bugun.toDateString()) return "Bugün " + saat;
    if (d.toDateString() === dun.toDateString()) return "Dün " + saat;
    return d.toLocaleDateString("tr-TR", { day: "numeric", month: "short" }) + " " + saat;
  }
  function olcSatir(o) {
    const [ic, cihaz] = OLC_CIHAZ[o.cihaz] || OLC_CIHAZ.pc;
    const bas = [olcTarih(o.t), cihaz + (o.uyg ? " uygulaması" : " tarayıcısı")];
    if (o.net) bas.push(o.net.toUpperCase());
    const alt = [OLC_AN[o.an] || ""];
    if (o.acilisMs != null) alt.push("Açılış " + sn(o.acilisMs));
    if (o.odaMs != null) alt.push("Odaya giriş " + sn(o.odaMs));
    if (o.an !== "giris") {
      alt.push(o.takilma ? `${o.takilma} takılma, ${sn(o.beklemeMs || 0)} bekleme` : "Takılma yok");
      if (o.izlenenSn != null) alt.push(Math.round(o.izlenenSn / 60) + " dk izlendi");
    }
    return { icon: ic, title: bas.join(" · "), desc: alt.filter(Boolean).join(" · ") };
  }
  function olcKart(sec, kim, list) {
    sec.appendChild(mk("p", "stOlcKim", kim));
    const card = mk("div", "stCard");
    sec.appendChild(card);
    if (!list.length) {
      info(card, { icon: "signal", title: "Henüz kayıt yok", desc: "Odaya girince ve film bitince burada görünür" });
      return;
    }
    const rows = list.map((o) => info(card, olcSatir(o)).el);
    if (rows.length > OLC_ILK) {
      rows.slice(OLC_ILK).forEach((r) => (r.hidden = true));
      const more = action(card, {
        icon: "next", title: `Hepsini göster (${rows.length})`, desc: "",
        onClick: () => { rows.forEach((r) => (r.hidden = false)); more.el.remove(); },
      });
    }
  }
  function olcSection() {
    const sec = mk("section", "stSec stOlc");
    sec.appendChild(mk("h3", "stSecTitle", "Bağlantı sayıları"));
    const wait = mk("div", "stCard");
    info(wait, { icon: "signal", title: "Yükleniyor…", desc: "" });
    sec.appendChild(wait);
    sec.appendChild(mk("p", "stNote", "Odaya girişte ve film bitince açılış, bağlantı ve takılma süreleri kaydedilir. Film adı ya da konum kaydedilmez."));
    const note = sec.lastChild;
    const get = (u) => fetch("/api/olcum" + (u ? "?u=" + encodeURIComponent(u) : ""), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    (async () => {
      const [me, fr] = await Promise.all([
        get(""),
        fetch("/api/friends", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      const names = fr && Array.isArray(fr.friends) ? fr.friends.map((f) => f.name) : [];
      const theirs = await Promise.all(names.map((n) => get(n)));
      if (!sec.isConnected) return;
      wait.remove();
      if (!me) {
        const c = mk("div", "stCard");
        info(c, { icon: "signal", title: "Sayılar alınamadı", desc: "İnternetini kontrol edip Ayarlar'ı yeniden aç" });
        sec.insertBefore(c, note);
        return;
      }
      const frag = document.createDocumentFragment();
      // Önce arkadaşlar (asıl merak edilen onların cihazı), sonra sen.
      theirs.forEach((r, i) => { if (r) olcKart(frag, r.name || names[i], r.list || []); });
      olcKart(frag, "Sen", me.list || []);
      sec.insertBefore(frag, note);
    })();
    return sec;
  }

  function draw() {
    syncs.length = 0;
    body.textContent = "";

    // ---- Hesap kartı ----
    const me = mk("div", "stMe");
    const av = mk("span", "avatar big stAvatar");
    av.style.setProperty("--c", avatarColor(myName || "?"));
    av.textContent = initials(myName || "?");
    const who = mk("div", "stMeText");
    who.append(mk("strong", "", myName || "Misafir"), mk("small", "", nativeApp ? (tv() ? "Televizyon uygulaması" : "Android uygulaması") : desktopApp ? "Windows uygulaması" : "Tarayıcı"));
    me.append(av, who);
    body.appendChild(me);

    // ---- Görüntü ----
    const g = section("Görüntü");
    toggle(g, {
      icon: "ambi", title: "Ambiyans ışığı",
      desc: (on) => on ? "Videonun renkleri kenarlara yumuşakça taşar" : "Kapalı · kenarlar düz siyah",
      get: () => checked("smAmbi"),
      set: () => press("smAmbi"),
    });
    toggle(g, {
      icon: "avatar", title: "Avatarlar",
      desc: (on) => on ? "Oynatıcının sol altında, emojilere tepki verir" : "Kapalı · yalnız bu cihazda",
      get: () => checked("smAvatar"),
      set: () => press("smAvatar"),
    });
    // Hafif görünüm (sw-lite, index.html swLiteSync): kendiliğinden karar verilir; elle seçilen
    // değer kendiliğinden olanla aynıysa saklanmaz, yani varsayılan "otomatik" kalır.
    if (typeof window.swLiteSync === "function") {
      const safeGetLite = () => { try { return localStorage.getItem("sw-lite"); } catch { return null; } };
      toggle(g, {
        icon: "lite", title: "Hafif görünüm",
        desc: (on) => (on ? "Buzlu cam ve parlama efektleri azaltıldı" : "Kapalı · bütün efektler açık") +
          (safeGetLite() == null ? " · otomatik" : ""),
        get: () => document.documentElement.classList.contains("lite"),
        set: (on) => {
          try {
            if (on === window.swLiteAuto()) localStorage.removeItem("sw-lite");
            else localStorage.setItem("sw-lite", on ? "1" : "0");
          } catch {}
          window.swLiteSync();
        },
      });
    }
    // TV kipi: TV'nin kendi uygulamasında hep açık (gizli); uygulamada ve ?tv=1 ile açılmışsa değiştirilebilir.
    const forcedTv = / SyncWatchTV/.test(UA);
    const storedTv = (() => { try { return localStorage.getItem("sw-tv") === "1"; } catch { return false; } })();
    if (!forcedTv && (storedTv || (nativeApp && /Android/i.test(UA)))) {
      toggle(g, {
        icon: "tv", title: "TV modu",
        desc: (on) => on ? "Kumandayla gezinme, iri düğmeler" : "Televizyonda açarsan kumandayla gezinirsin",
        get: tv,
        set: (on) => {
          // tv.js ?tv=1 / ?tv=0 ile açıp kapatır; sayfa yeniden yüklenir.
          const u = new URL(location.href);
          u.searchParams.set("tv", on ? "1" : "0");
          location.replace(u.toString());
        },
      });
    }

    // ---- Oynatma (yeni tercihler; anahtarlar: sw-remain, sw-bubbles, sw-autorot, sw-calm) ----
    const pref = (k, def) => { try { const v = localStorage.getItem(k); return v == null ? def : v === "1"; } catch { return def; } };
    const o = section("Oynatma");
    toggle(o, {
      icon: "clock", title: "Kalan süreyi göster",
      desc: (on) => on ? "Oynatıcıda filmin bitmesine kalan süre yazar" : "Kapalı · geçen süre yazar (süreye dokunarak da değişir)",
      get: () => pref("sw-remain", false),
      set: (on) => { safeSet("sw-remain", on ? "1" : "0"); if (typeof renderTime === "function") try { renderTime(); } catch {} },
    });
    toggle(o, {
      icon: "chat", title: "Videoda sohbet balonları",
      desc: (on) => on ? "Tam ekranda gelen mesaj videonun üstünde kısa süre görünür" : "Kapalı · mesajlar yalnızca sohbette",
      get: () => pref("sw-bubbles", true),
      set: (on) => safeSet("sw-bubbles", on ? "1" : "0"),
    });
    if (!tv() && matchMedia("(pointer: coarse) and (hover: none)").matches) {
      toggle(o, {
        icon: "rotate", title: "Ekranı kendiliğinden çevir",
        desc: (on) => on ? "Yatay video oynayınca telefon yan döner" : "Kapalı · telefonu kendin çevirirsin",
        get: () => pref("sw-autorot", true),
        set: (on) => safeSet("sw-autorot", on ? "1" : "0"),
      });
    }
    toggle(o, {
      icon: "calm", title: "Az hareket",
      desc: (on) => on ? "Geçişler ve canlandırmalar kapalı" : "Kapalı · geçişler yumuşak ve canlı",
      get: () => pref("sw-calm", false),
      set: (on) => {
        safeSet("sw-calm", on ? "1" : "0");
        document.documentElement.classList.toggle("calm", on);
        if (typeof window.swLiteSync === "function") { window.swLiteSync(); refresh(); } // hafif görünüm kendiliğindeyse o da değişir
      },
    });

    // ---- Altyazı ----
    if (typeof setSubLook === "function") {
      const s = section("Altyazı");
      toggle(s, {
        icon: "auto", title: "Otomatik Türkçe altyazı",
        desc: (on) => on ? "Film açılınca bulunur ve sese göre eşitlenir" : "Kapalı · altyazıyı kendin eklersin",
        get: () => subAutoOn,
        set: () => press("smAutoFind"),
      });
      subPreview(s);
      stepper(s, {
        icon: "size", title: "Boyut", desc: "Bu cihazda geçerli",
        labels: ["Küçült", "Büyüt"],
        get: () => [subSize, SUB_SIZES.length, SUB_SIZES[subSize][0]],
        step: (d) => { setSubLook(subSize + d, subPos); refresh(); },
      });
      stepper(s, {
        icon: "pos", title: "Konum", desc: "Ekrandaki yeri",
        labels: ["Aşağı al", "Yukarı al"], icons: ["minus", "plus"],
        get: () => [subPos, SUB_POS.length, SUB_POS[subPos][0]],
        step: (d) => { setSubLook(subSize, subPos + d); refresh(); },
      });
      choice(s, {
        icon: "lang", title: "Arama dili", desc: "“Altyazı bul”da önce bu dil",
        options: [["tur", "Türkçe"], ["eng", "İngilizce"]],
        get: () => findLang,
        set: (v) => { findLang = v; safeSet("sw-sublang", v); renderFindLangs(); },
      });
    }

    // ---- Ses ----
    if (typeof setStrongNs === "function") {
      const v = section("Sesli sohbet", "Sesli sohbet odada mikrofon düğmesine dokununca başlar.");
      toggle(v, {
        icon: "mic", title: "Bas konuş",
        desc: (on) => on ? (tv() || !matchMedia("(pointer: fine)").matches ? "Konuşurken düğmeyi basılı tut" : "Konuşurken düğmeyi ya da V tuşunu basılı tut") : "Kapalı · mikrofon hep açık",
        get: () => pttMode,
        set: () => press("vmPtt"),
      });
      toggle(v, {
        icon: "noise", title: "Güçlü gürültü engelleme",
        desc: (on) => on ? "Fan, klavye, sokak sesini siler" : "Kapalı · tarayıcının normal engellemesi",
        get: () => strongNs,
        set: (on) => setStrongNs(on),
      });
    }

    // ---- Bildirimler ----
    const nCard = section("Bildirimler");
    notifRows(nCard, nCard.parentNode);

    // ---- İndirilenler ----
    if (navigator.storage && navigator.storage.getDirectory) {
      const d = section("İndirilenler");
      const open = typeof openDownloads === "function";
      const row = open
        ? action(d, { icon: "down", title: "Bu cihazdakiler", desc: "Hesaplanıyor…", onClick: () => openDownloads() })
        : info(d, { icon: "down", title: "Bu cihazdakiler", desc: "Hesaplanıyor…" });
      downloadsSize().then((r) => {
        if (!r) { d.parentNode.hidden = true; return; }
        row.desc.textContent = r.n ? `${r.n} video · ${fmtSize(r.bytes)}` : "Henüz indirilen video yok";
        if (!open && r.n) row.desc.textContent += " · film bitince silmeyi sorarız";
      });
    }

    // ---- Bağlantı sayıları ----
    body.appendChild(olcSection());

    // ---- Uygulama ----
    const a = section("Uygulama");
    action(a, {
      icon: "fresh", title: "Güncel sürüm",
      desc: nativeApp || desktopApp ? "Yenilikler kendiliğinden gelir, yeniden kurmaya gerek yok" : "Site hep son sürümle açılır",
      pill: "Yenile",
      onClick: () => location.reload(),
    });
    if (typeof openReleaseNotes === "function") {
      // Sürüm notları (notlar.js): her değişiklik, görülmemişler "N yeni".
      const rn = action(a, {
        icon: "auto", title: "Neler yeni",
        desc: "Son değişiklikler, güne göre",
        onClick: () => openReleaseNotes(),
      });
      rnUnseen().then((n) => { if (n) rn.desc.textContent = `${n} yeni değişiklik · son değişiklikler`; });
    }
    if (nativeApp || desktopApp) {
      // Uygulamanın kendisi (APK / kurulum dosyası) için yeni sürüm var mı, şimdi sor.
      let checking = false;
      const up = action(a, {
        icon: "down", title: "Güncellemeleri denetle",
        desc: "Uygulamanın yeni sürümü var mı bakar",
        pill: "Denetle",
        onClick: async () => {
          if (checking || typeof window.swCheckUpdate !== "function") return;
          checking = true;
          up.desc.textContent = "Denetleniyor…";
          let r = { state: "error" };
          try { r = await window.swCheckUpdate(); } catch {}
          checking = false;
          const n = r.cur ? ` · derleme ${r.cur}` : "";
          up.desc.textContent =
            r.state === "update" ? `Yeni sürüm var (derleme ${r.latest}) · alttaki karttan güncelle` :
            r.state === "current" ? `Güncelsin${n}` :
            "Denetlenemedi, internetini kontrol edip tekrar dene";
        },
      });
    }
    if (!nativeApp && !desktopApp && !onIOS) {
      const android = /Android/i.test(UA);
      const rows = [
        { icon: "phone", title: "Android uygulaması", desc: "Telefon ve televizyon için · bildirim, küçük pencere", href: "/indir/syncwatch.apk", download: true, pill: "İndir" },
        { icon: "pc", title: "Windows uygulaması", desc: "Torrentle izleme, tek tıkla açılış", href: WIN_APP_URL, download: true, pill: "İndir" },
      ];
      if (!android && /Windows NT/i.test(UA)) rows.reverse();
      for (const r of rows) action(a, r);
    }

    // ---- Hesap ----
    const h = section("Hesap");
    if (!document.documentElement.classList.contains("tv") && typeof window.swTvPairPrompt === "function") {
      action(h, {
        icon: "tv", title: "TV'ye giriş yap",
        desc: "TV'deki 6 karakterlik kodu yaz, şifre gerekmez",
        onClick: () => window.swTvPairPrompt(""),
      });
    }
    action(h, {
      icon: "key", title: "Kurtarma kodu",
      desc: "Şifreni unutursan bununla girersin",
      onClick: () => press("pgRecovery"),
    });
    action(h, {
      icon: "out", title: "Çıkış yap", danger: true,
      desc: "Bu cihazdan çıkarsın",
      onClick: () => press("pgLogout"),
    });

    // ---- Hakkında ----
    const about = mk("footer", "stAbout");
    about.append(
      mk("strong", "", "SyncWatch"),
      mk("span", "", "Uzakta da yan yana izleyin."),
      mk("small", "", "Film bilgileri TMDB'den alınır. SyncWatch, TMDB tarafından onaylanmış ya da sertifikalandırılmış değildir. Başlık logoları ve geniş görsellerin çoğu fanart.tv'den gelir. Önerilerin bir kısmı Trakt'tan (trakt.tv) gelir."),
    );
    body.appendChild(about);
  }

  $("stBack").addEventListener("click", () => window.settingsBack());
  // Pencereden (ör. kurtarma kodu) dönünce değerler taze olsun.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && syncs.length) refresh(); });

  return { draw, refresh };
})();

function drawSettings() { stUI.draw(); }
function openSettings() {
  showTab("settings"); // showTab çizer (home.js); ikinci kez çizmek indirilenleri iki kez sayıyordu
  if (document.documentElement.classList.contains("tv")) {
    const first = document.querySelector("#stBody button.stRow, #stBody .stStepBtn");
    if (first) setTimeout(() => first.focus(), 0);
  }
}
window.settingsBack = () => showTab("profile");
