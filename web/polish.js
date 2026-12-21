// Küçük arayüz cilaları: bilgisayarda afiş sıralarına kaydırma okları, telefonda
// kısa link ipucu (ana sayfa iskeleti home.js'te). Diğer dosyalara dokunmadan çalışır.
"use strict";

(function () {
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  // ---- Afiş sıralarına ok düğmeleri (fareyle kaydırmak zor) ----
  const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  function addArrows(row) {
    if (row.dataset.arrows || !row.parentNode || row.classList.contains("skelRow")) return;
    row.dataset.arrows = "1";
    const wrap = el("div", "rowWrap");
    row.parentNode.insertBefore(wrap, row);
    wrap.appendChild(row);
    const mk = (cls, label, dir) => {
      const b = el("button", "rowArrow " + cls);
      b.type = "button";
      b.setAttribute("aria-label", label);
      b.innerHTML = ARROW;
      if (dir < 0) b.firstChild.style.transform = "scaleX(-1)";
      b.addEventListener("click", () => row.scrollBy({ left: dir * Math.max(240, row.clientWidth * 0.8), behavior: "smooth" }));
      wrap.appendChild(b);
      return b;
    };
    const prev = mk("prev", "Geri kaydır", -1);
    const next = mk("next", "İleri kaydır", 1);
    // Kenarda değilse o kenar hafifçe solar (catalog.css, .rowWrap.fadeL / .fadeR).
    const sync = () => {
      prev.disabled = row.scrollLeft < 8;
      next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 8;
      wrap.classList.toggle("fadeL", !prev.disabled);
      wrap.classList.toggle("fadeR", !next.disabled);
    };
    row.addEventListener("scroll", sync, { passive: true });
    new ResizeObserver(sync).observe(row);
    new MutationObserver(sync).observe(row, { childList: true });
    sync();
  }
  // TV'de kumandayla gezilir, oklar gereksiz (her kaydırmada yeniden hesaplanıyordu).
  let tv = / SyncWatchTV/.test(navigator.userAgent);
  try { tv = tv || new URLSearchParams(location.search).get("tv") === "1" || (localStorage.getItem("sw-tv") === "1" && new URLSearchParams(location.search).get("tv") !== "0"); } catch {}
  const fine = !tv && matchMedia("(hover: hover) and (pointer: fine)").matches;
  function scan(root) {
    if (!fine || !root.querySelectorAll) return;
    if (root.classList && root.classList.contains("recsRow")) addArrows(root);
    for (const r of root.querySelectorAll(".recsRow")) addArrows(r);
  }

  // Ana sayfa sıraları ve "İzlemeye devam et" yeniden çizildikçe yeni sıralara da ok.
  if (fine) {
    const mo = new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) scan(n);
    });
    for (const id of ["homeRows", "homeCont"]) {
      const box = document.getElementById(id);
      if (box) mo.observe(box, { childList: true });
    }
  }
  scan(document);

  // ---- Telefonda link kutusunun ipucu sığsın ----
  const link = document.getElementById("linkInput");
  if (link) {
    const long = link.placeholder;
    const mq = matchMedia("(max-width: 520px)");
    const set = () => { link.placeholder = mq.matches ? "Link yapıştır" : long; };
    mq.addEventListener("change", set);
    set();
  }
})();
