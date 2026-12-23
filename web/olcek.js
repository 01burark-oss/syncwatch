// Görüntü boyutu: Sığdır (bantlı, varsayılan), Doldur (kenarları kırpıp ekranı
// doldurur; telefonda 21:9 film için), Uzat (oranı bozarak tam kaplar) ve
// %100–%200 arası yakınlaştırma. Videonun kendisine (ya da yedek oynatıcının
// tuvaline) CSS transform uygulanır; çerçeve taşanı keser. Tercih cihaza özel
// (ekranlar farklı), odadaki diğer kişiye gitmez. Kısayol: Z.
(function olcekInit() {
  const KEY = "sw-olcek";
  const FITS = { sigdir: "Sığdır", doldur: "Doldur", uzat: "Uzat" };
  const ZMIN = 1, ZMAX = 2, ZSTEP = 0.1;
  let fit = "sigdir", zoom = 1;
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "{}");
    if (FITS[v.fit]) fit = v.fit;
    if (v.zoom >= ZMIN && v.zoom <= ZMAX) zoom = v.zoom;
  } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ fit, zoom })); } catch {} };

  function targets() {
    const list = [video];
    const c = pWrap.querySelector(".yedekKatman canvas");
    if (c) list.push(c);
    return list;
  }
  function apply() {
    const W = video.clientWidth, H = video.clientHeight;
    const vw = video.videoWidth, vh = video.videoHeight;
    let sx = 1, sy = 1;
    if (W && H && vw && vh && fit !== "sigdir") {
      const s = Math.min(W / vw, H / vh);        // "contain" ile çizilen boy
      const dw = vw * s, dh = vh * s;
      if (fit === "doldur") sx = sy = Math.max(W / dw, H / dh);
      else { sx = W / dw; sy = H / dh; }
    }
    sx *= zoom; sy *= zoom;
    const t = Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002 ? "" : `scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    for (const el of targets()) if (el.style.transform !== t) el.style.transform = t;
  }
  function render() {
    for (const b of document.querySelectorAll("#olcekSeg button")) b.setAttribute("aria-checked", b.dataset.fit === fit ? "true" : "false");
    const pct = Math.round(zoom * 100);
    $("olcekYuzde").textContent = "%" + pct;
    $("olcekYuzde").classList.toggle("on", pct !== 100);
    $("olcekEksi").disabled = zoom <= ZMIN + 1e-6;
    $("olcekArti").disabled = zoom >= ZMAX - 1e-6;
  }
  function set(f, z, say) {
    fit = f; zoom = Math.round(Math.min(ZMAX, Math.max(ZMIN, z)) * 10) / 10;
    save(); render(); apply();
    if (say && typeof toast === "function") toast(FITS[fit] + (zoom !== 1 ? " · %" + Math.round(zoom * 100) : ""));
  }

  const stop = (fn) => (e) => { e.stopPropagation(); fn(); if (typeof showCtrls === "function") showCtrls(); };
  for (const b of document.querySelectorAll("#olcekSeg button")) b.addEventListener("click", stop(() => set(b.dataset.fit, zoom)));
  $("olcekEksi").addEventListener("click", stop(() => set(fit, zoom - ZSTEP)));
  $("olcekArti").addEventListener("click", stop(() => set(fit, zoom + ZSTEP)));
  $("olcekYuzde").addEventListener("click", stop(() => set(fit, 1)));

  // Klavye: Z sırayla Sığdır → Doldur → Uzat.
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea, [contenteditable]") || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.key === "z" || e.key === "Z") && !$("app").hidden && !pWrap.classList.contains("empty")) {
      const keys = Object.keys(FITS);
      set(keys[(keys.indexOf(fit) + 1) % keys.length], zoom, true);
      e.preventDefault();
    }
  });
  try {
    const i = KBD_ROWS.findIndex((r) => r[0][0] === "Esc");
    KBD_ROWS.splice(i < 0 ? KBD_ROWS.length : i, 0, [["Z"], "Sığdır / Doldur / Uzat"]);
  } catch {}

  for (const ev of ["loadedmetadata", "resize", "emptied", "loadeddata"]) video.addEventListener(ev, apply);
  if (window.ResizeObserver) new ResizeObserver(apply).observe(video);
  window.addEventListener("resize", apply);
  // Yedek oynatıcının tuvali sonradan eklenir.
  // Yalnızca tuval eklenince (altyazı, süre yazısı, tepkiler de bu ağaçta değişiyor;
  // her birinde ölçüm yapmak boşuna sayfa düzeni hesaplatıyordu).
  const hasCanvas = (n) => n.nodeType === 1 && (n.tagName === "CANVAS" || !!n.querySelector("canvas"));
  new MutationObserver((recs) => {
    for (const r of recs) for (const n of r.addedNodes) if (hasCanvas(n)) { apply(); return; }
  }).observe(pWrap, { childList: true, subtree: true });
  render(); apply();
})();
