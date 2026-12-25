// Service worker: ana ekrana eklenebilme ve bildirimler.
// Önbellekleme yapmıyor; her şey ağdan gelir.
//
// Sayfa açılışı: ağ yoksa tarayıcının hata sayfası yerine "Bağlanılamadı" ekranı çıkar.
// Eski Android WebView'da (Chrome < 110; ör. güncellenmemiş TV) dokunulmaz: orada uygulama
// köprüsünü (__TAURI_INTERNALS__) sayfaya, isteği kendisi görürse ekleyebiliyor; sayfayı
// service worker getirirse torrent ve güncelleme komutları kaybolurdu. mobile/www/index.html
// aynı eşiğe bakar, birlikte değiştir.
const eskiWebView = (() => {
  const m = /Android.*Chrome\/(\d+)/.exec(self.navigator.userAgent);
  return !!m && Number(m[1]) < 110;
})();
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  // Ağ isteği service worker'ın uyanmasını beklemesin.
  const np = self.registration.navigationPreload;
  if (np) { try { await (eskiWebView ? np.disable() : np.enable()); } catch {} }
  await self.clients.claim();
})()));
// İnerken izleme: /akis/ altındaki istekleri sayfa yanıtlar (inen dosyanın
// hazır kısmından, bkz. dlstream.js). Onun dışında yalnızca sayfa açılışına bakılır.
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin) return;
  if (u.pathname.startsWith("/akis/")) return e.respondWith(akisFetch(e, u));
  if (e.request.mode === "navigate" && e.request.method === "GET" && !eskiWebView) e.respondWith(sayfaFetch(e, u));
});

async function sayfaFetch(e, u) {
  try {
    return (await e.preloadResponse) || (await fetch(e.request));
  } catch (err) {
    if (u.pathname !== "/" && u.pathname !== "/index.html") throw err;
    return new Response(BAGLANILAMADI, {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
}

// mobile/www/index.html'deki ekranın aynısı. Adres (ör. ?oda=KOD) değişmediği için
// "Tekrar dene" aynı yere götürür; ağ geri gelince kendiliğinden dener.
const BAGLANILAMADI = `<!doctype html>
<html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>SyncWatch</title>
<style>
  html,body{margin:0;height:100%;background:#000;color:#fff;font-family:system-ui,sans-serif}
  main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;box-sizing:border-box;text-align:center}
  svg{width:72px;height:72px}
  h1{margin:0;font-size:22px}
  p{margin:0;color:#9a9a9a;line-height:1.5}
  button{margin-top:8px;border:0;border-radius:999px;padding:14px 28px;background:#4fcf7f;color:#04170b;font-weight:600;font-size:16px}
  button:focus{outline:3px solid #4fcf7f;outline-offset:4px}
</style></head>
<body><main>
  <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M24 18l22 14-22 14z" fill="#4fcf7f"/></svg>
  <h1>Bağlanılamadı</h1>
  <p>İnternet bağlantını kontrol edip tekrar dene.</p>
  <button id="retry">Tekrar dene</button>
</main>
<script>
  const b = document.getElementById("retry");
  const go = () => { b.disabled = true; b.textContent = "Deneniyor…"; location.reload(); };
  b.onclick = go;
  b.focus(); // televizyonda kumandayla basılabilsin
  addEventListener("online", go);
</script>
</body></html>`;

async function akisFetch(e, u) {
  const H = { "Cache-Control": "no-store" };
  if (u.pathname === "/akis/ping") return new Response("ok", { headers: H });
  let client = e.clientId ? await self.clients.get(e.clientId) : null;
  if (!client) client = (await self.clients.matchAll({ type: "window" }))[0];
  if (!client) return new Response("", { status: 503, headers: H });
  const m = /bytes=(\d+)-(\d*)/.exec(e.request.headers.get("range") || "bytes=0-");
  const start = Number(m ? m[1] : 0);
  const end = m && m[2] ? Number(m[2]) : -1;
  const r = await new Promise((res) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => res(null), 40000);
    ch.port1.onmessage = (ev) => { clearTimeout(timer); res(ev.data); };
    client.postMessage({ type: "akis", start, end }, [ch.port2]);
  });
  if (!r || !r.ok) {
    const status = (r && r.status) || 503;
    const h = { ...H };
    if (status === 416 && r.total) h["Content-Range"] = `bytes */${r.total}`;
    return new Response("", { status, headers: h });
  }
  // Sayfa hep 1 MB'a kadar verir; daha azı istendiyse fazlası kesilir (Safari
  // videoyu açarken önce 2 bayt ister, uymayan yanıtı kabul etmez).
  const buf = end >= start ? r.buf.slice(0, end - start + 1) : r.buf;
  const len = buf.byteLength;
  return new Response(buf, {
    status: 206,
    headers: {
      ...H,
      "Content-Type": r.mime || "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Length": String(len),
      "Content-Range": `bytes ${start}-${start + len - 1}/${r.total}`,
    },
  });
}

// Sunucudan gelen bildirim: { title, body, url, tag, kind, k? }
// k: davete özel, tek kullanımlık cevap anahtarı (bkz. worker/friends.ts invite).
self.addEventListener("push", (e) => {
  let n = {};
  try { n = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Açık sayfalar arkadaş listesini hemen yenilesin.
    for (const w of wins) w.postMessage({ type: "push", kind: n.kind || "", url: n.url || "/" });
    await self.registration.showNotification(n.title || "SyncWatch", {
      body: n.body || "",
      tag: n.tag || "syncwatch",
      renotify: true,
      icon: "/icon-192.png",
      badge: "/badge.png",
      data: { url: n.url || "/", k: n.k || "", tag: n.tag || "" },
      ...(n.kind === "invite" && n.k ? { actions: DAVET_DUGME } : {}),
    });
  })());
});

const DAVET_DUGME = [{ action: "geliyorum", title: "Geliyorum" }, { action: "10dk", title: "10 dakikaya" }];
// "10 dakikaya": uygulama açılmadan çağırana haber gider; sonuç aynı bildirimde yazar.
async function davetCevap(eski) {
  const { k, url, tag } = eski.data;
  let durum = 0;
  try {
    durum = (await fetch("/api/davet/cevap", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ k }),
    })).status;
  } catch {}
  const oldu = durum === 200, bitti = durum === 403 || durum === 410;
  await self.registration.showNotification(oldu ? "Haber verildi" : eski.title, {
    body: oldu ? "10 dakikaya geleceğini biliyor. Hazır olunca dokun."
      : bitti ? "Bu davetin süresi geçmiş." : "Haber gönderilemedi. Tekrar dene ya da dokunup odaya gir.",
    tag, silent: true, icon: "/icon-192.png", badge: "/badge.png",
    data: oldu || bitti ? { url } : eski.data,
    ...(oldu || bitti ? {} : { actions: DAVET_DUGME }),
  });
}

// Tarayıcı aboneliği kendiliğinden yenilediyse (Firefox bunu yapar; abonelik süresi de
// dolabilir) yenisini sunucuya bildir. Yoksa bildirimler uygulama yeniden açılana kadar
// sessizce gelmez. Çerez bu istekte de gider (aynı site).
self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil((async () => {
    const old = e.oldSubscription;
    let sub = e.newSubscription;
    try {
      if (!sub) {
        let key = old && old.options && old.options.applicationServerKey;
        if (!key) {
          const r = await fetch("/api/push/key", { cache: "no-store" });
          const d = r.ok ? await r.json() : null;
          if (!d || !d.key) return;
          const bin = atob(d.key.replace(/-/g, "+").replace(/_/g, "/"));
          key = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        }
        sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      const post = (path, body) => fetch(path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      await post("/api/push/subscribe", sub.toJSON());
      if (old && old.endpoint && old.endpoint !== sub.endpoint) await post("/api/push/unsubscribe", { endpoint: old.endpoint });
    } catch {}
  })());
});

self.addEventListener("notificationclick", (e) => {
  if (e.action === "10dk" && e.notification.data && e.notification.data.k) {
    e.waitUntil(davetCevap(e.notification));
    return;
  }
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Zaten o odada açık bir pencere varsa onu öne getir.
    for (const w of wins) {
      if (w.url === url) return w.focus();
    }
    // Giriş ekranında bekleyen pencere varsa onu odaya götür; odadaki pencereye dokunma.
    for (const w of wins) {
      if (!new URL(w.url).searchParams.get("oda")) {
        try { await w.navigate(url); return w.focus(); } catch {}
      }
    }
    return self.clients.openWindow(url);
  })());
});
