// Bir isteğin dış istek (fetch) hakkı. Workers ücretsiz planında bir çağrı en fazla 50 dış
// istek yapabilir (izlenen yönlendirmeler de sayılır). R2 gibi Cloudflare hizmetleri ayrı
// sınırdadır (çağrı başına 1000), buradan düşülmez.
export class Budget {
  short = false;        // hak yetmedi ya da kaynak hata verdi: yanıt eksik, sonraki istek tamamlar
  bad: unknown = null;  // son kaynak hatası
  constructor(public left: number) {}
  // n istek ayırır; geriye `keep` kadar hak kalmayacaksa ayırmaz.
  take(n = 1, keep = 0): boolean {
    if (this.left < n + keep) { this.short = true; return false; }
    this.left -= n;
    return true;
  }
}
// Öneri uçlarının (/api/tmdb/recs, /api/ai/recs) hakkı: 50'nin biraz altı.
export const RECS_BUDGET = 45;
