// Service worker: ana ekrana eklenebilme ve bildirimler.
// Önbellekleme yapmıyor; her şey ağdan gelir.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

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
