// Kurtarma kodu: şifresini unutan kişi giriş ekranındaki "Şifreni mi unuttun?"
// ile kullanıcı adı + bu kod + yeni şifre yazar (form app.js içinde, showAuth).
// Hesaplarda e-posta olmadığı için başka bir yol yoktur; bu yüzden kod kayıttan
// hemen sonra gösterilir ve Ayarlar > Hesap > "Kurtarma kodu" ile yenisi alınır.
// Sunucu yalnızca kodun özetini tutar: kod bir kez gösterilir, tekrar okunamaz.
//
// Diğer betiklerden kullandıkları: $, toast.

let recEl = null;

function closeRecovery() {
  const el = recEl;
  if (!el) return;
  recEl = null;
  el.classList.remove("open");
  setTimeout(() => el.remove(), 200);
}

function recoveryDialog(inner) {
  closeRecovery();
  const el = document.createElement("div");
  el.className = "endAsk recAsk";
  el.innerHTML = `
    <div class="endAskBackdrop"></div>
    <div class="endAskCard" role="dialog" aria-modal="true" aria-labelledby="recTitle">
      <div class="endAskIcon"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5"/></svg></div>
      ${inner}
    </div>`;
  document.body.appendChild(el);
  recEl = el;
  requestAnimationFrame(() => el.classList.add("open"));
  // Klavye ve kumanda pencerenin içinden başlasın (arkadaki formda kalmasın); yeni kod
  // sorusunda yanlışlıkla Enter eski kodu geçersiz kılmasın diye odak "Vazgeç"te.
  setTimeout(() => { if (recEl === el) { const f = el.querySelector(inner.includes("recNew") ? ".recDone" : ".endAskCard button"); if (f) f.focus({ preventScroll: true }); } }, 0);
  return el;
}

// kind: "new" (yeni hesap), "reset" (şifre yenilendi), "fresh" (profilden istendi)
function showRecoveryCode(code, kind) {
  const title = kind === "reset" ? "Şifren yenilendi" : "Kurtarma kodun";
  const text = kind === "reset"
    ? "Eski kodun kullanıldı, yeni kurtarma kodun bu. Diğer cihazlardaki oturumların kapatıldı."
    : kind === "fresh"
      ? "Yeni kodun bu. Eski kodun artık geçmez."
      : "Şifreni unutursan hesabına yalnızca bu kodla dönebilirsin.";
  const el = recoveryDialog(`
      <h2 id="recTitle">${title}</h2>
      <p class="endAskText">${text}</p>
      <p class="recCode" translate="no"></p>
      <button type="button" class="primary big endAskDel recCopy">Kodu kopyala</button>
      <button type="button" class="endAskKeep recDone">Kaydettim</button>
      <p class="endAskNote">Kodu güvenli bir yere yaz. Bir daha gösterilmez, ama Ayarlar'dan yenisini alabilirsin.</p>`);
  el.querySelector(".recCode").textContent = code;
  el.querySelector(".recCopy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast("Kod kopyalandı");
    } catch {
      // Pano kapalıysa kodu seç, kullanıcı elle kopyalasın.
      const r = document.createRange();
      r.selectNodeContents(el.querySelector(".recCode"));
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      toast("Kopyalanamadı, kodu elle kopyala");
    }
  });
  el.querySelector(".recDone").addEventListener("click", closeRecovery);
}

// Profil: "Kurtarma kodu". Yeni kod eskisini geçersiz kıldığı için önce sorulur.
$("pgRecovery").addEventListener("click", () => {
  const el = recoveryDialog(`
      <h2 id="recTitle">Kurtarma kodu</h2>
      <p class="endAskText">Şifreni unutursan giriş ekranında bu kodla yeni şifre belirlersin. Yeni kod alınca eski kodun geçmez olur.</p>
      <p class="recGap"></p>
      <button type="button" class="primary big endAskDel recNew">Yeni kod al</button>
      <button type="button" class="endAskKeep recDone">Vazgeç</button>`);
  el.querySelector(".recDone").addEventListener("click", closeRecovery);
  el.querySelector(".endAskBackdrop").addEventListener("click", closeRecovery);
  const btn = el.querySelector(".recNew");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const r = await fetch("/api/auth/recovery", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.recovery) { toast(d.error || "Kod alınamadı, tekrar dene."); return; }
      showRecoveryCode(d.recovery, "fresh");
    } catch {
      toast("Sunucuya ulaşılamadı. İnternetini kontrol et.");
    } finally {
      btn.disabled = false;
    }
  });
});

document.addEventListener("keydown", (e) => {
  // Kod gösterilirken Esc ile yanlışlıkla kapanmasın; yalnızca soru penceresi kapanır.
  if (e.key === "Escape" && recEl && recEl.querySelector(".recNew")) closeRecovery();
});
