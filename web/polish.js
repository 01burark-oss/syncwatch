// Küçük arayüz cilaları: yüklenirken afiş iskeleti, bilgisayarda afiş sıralarına
// kaydırma okları, telefonda kısa link ipucu. Diğer dosyalara dokunmadan çalışır.
"use strict";

(function () {
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  // ---- Ana sayfa yüklenirken "Yükleniyor…" yerine afiş iskeleti ----
  function skeleton() {
    const box = el("div", "homeRows skelBox");
    box.setAttribute("aria-hidden", "true");
    for (let r = 0; r < 2; r++) {
      const sec = el("div", "homeRow");
      sec.appendChild(el("div", "skel line"));
      const row = el("div", "skelRow");
      for (let i = 0; i < 8; i++) row.appendChild(el("div", "skel"));
      sec.appendChild(row);
      box.appendChild(sec);
    }
    return box;
  }
  const homeRows = document.getElementById("homeRows");
  function swapLoading() {
    const only = homeRows.children.length === 1 ? homeRows.firstElementChild : null;
    if (only && only.classList.contains("listEmpty") && /^Yükleniyor/.test(only.textContent)) only.replaceWith(skeleton());
  }

  // ---- Afiş sıralarına ok düğmeleri (fareyle kaydırmak zor) ----
  const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  function addArrows(row) {
    if (row.dataset.arrows || !row.parentNode) return;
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
    const sync = () => {
      prev.disabled = row.scrollLeft < 8;
      next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 8;
    };
    row.addEventListener("scroll", sync, { passive: true });
    new ResizeObserver(sync).observe(row);
    new MutationObserver(sync).observe(row, { childList: true });
    sync();
  }
  const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
  function scan(root) {
    if (!fine || !root.querySelectorAll) return;
    if (root.classList && root.classList.contains("recsRow")) addArrows(root);
    for (const r of root.querySelectorAll(".recsRow")) addArrows(r);
  }

  if (homeRows) {
    new MutationObserver((muts) => {
      swapLoading();
      for (const m of muts) for (const n of m.addedNodes) scan(n);
    }).observe(homeRows, { childList: true });
    swapLoading();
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
