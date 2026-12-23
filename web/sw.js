// Service worker: ana ekrana eklenebilme ve bildirimler.
// Önbellekleme yapmıyor; her şey ağdan gelir.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// İnerken izleme: /akis/ altındaki istekleri sayfa yanıtlar (inen dosyanın
// hazır kısmından, bkz. dlstream.js). Başka hiçbir isteğe dokunulmaz.
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin || !u.pathname.startsWith("/akis/")) return;
  e.respondWith(akisFetch(e, u));
});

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

// Sunucudan gelen bildirim: { title, body, url, tag, kind }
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
      data: { url: n.url || "/" },
    });
  })());
});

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
