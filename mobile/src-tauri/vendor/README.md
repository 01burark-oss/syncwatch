# Ayrılmış kütüphaneler

`librqbit/` crates.io'daki librqbit 9.1.0'ın kopyasıdır (Apache-2.0). SyncWatch
için tek bir değişiklik yapıldı: sınırlı önbellekle izleme (TV gibi az yerli
cihazlar) için torrentin hangi parçaları indireceğini daraltan ve inmiş bir
parçayı "yok" sayıp gerektiğinde yeniden indirten iki fonksiyon.

Değişen yerler `SYNCWATCH:` diye işaretli:
- src/chunk_tracker.rs: `set_window`, `forget_piece`
- src/torrent_state/live/mod.rs: `syncwatch_set_window`, `syncwatch_forget`

İkinci değişiklik (ev modemini korumak): eş bağlantı denemelerine sınır. Aynı
anda en çok N "yarı açık" deneme ve saniyede en çok M yeni deneme (jeton
kovası). Sınırlar `ConnectionOptions.max_half_open / connects_per_sec /
connect_burst` ile verilir; verilmezse eskisi gibi sınırsızdır.
- src/stream_connect.rs: `ConnectGate`, `StreamConnector::connect_slot`
- src/peer_connection.rs: bağlanmadan önce `connect_slot` beklenir
- src/session.rs: seçenekler bağlayıcıya geçirilir

İleri sarınca beklenmesin diye (2026-12): oynatıcının hemen gereksindiği 2 MB'ın
parçalarını bütün eşler birlikte getirir (her eş farklı 16 KB'lık blokları ister,
yarıda kalan blok 0,7 sn sonra başka eşten de istenir). Eskiden parça tek eşindi:
4 MB'lık parçada sarma ~9 sn sürüyordu, şimdi ~2 sn (`torrent/tests/seek.rs`).
- src/piece_tracker.rs: `claim_urgent`, `claim_own`, `claim_leftover`, `solo`
  (ortak parçanın özeti tutmazsa eş atılmaz, parça bir kez de tek eşten istenir)
- src/torrent_state/streaming.rs: `urgent_pieces`, `PER_STREAM_BUF_WIDE`
- src/chunk_tracker.rs: `is_chunk_downloaded`, `requeue_keeping_chunks`
- src/torrent_state/live/mod.rs: parça isteme döngüsü (`request_urgent_chunks`,
  `request_chunk`), `streaming_window` (izlerken eşten en çok ~1 sn'lik blok
  önden istenir; 2 MB'lık kuyruk sarılan yeri bekletiyordu)

Kullanılmayan web arayüzü (webui/) ve test kaynakları (resources/) silindi.
Yeni librqbit sürümüne geçerken bu yamaları yeniden uygulamak gerekir.

## Açılış hızı (bağlantı hakları boşa gitmesin)

- `dht_utils.rs`: magnet çözülürken cevap veren eşler listenin başına konur; bağlanılamayan ya da el sıkışmayan eşler indirmeye devredilmez (indirme başlar başlamaz aynı ölü eşlere yeniden denenip saniyede 5'lik hak harcanmasın).
- `torrent_state/live/mod.rs`: hiç bağlanılamamış eş ilk olarak 10 sn değil ~1 dk sonra yeniden denenir.
- `stream_connect.rs` `ConnectGate::refund`: bağlanan denemenin hakkı geri verilir (saniyede en çok 10). Cevapsız denemeler için sınır değişmez (saniyede 5, aynı anda 24); `tests/gentle.rs` ikisini ayrı denetler, `tests/startup.rs` açılış süresini ölçer.
