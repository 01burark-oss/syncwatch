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

İleri sarınca donmasın diye (2026-12): oynatıcının beklediği parça yavaş bir
eşte kaldıysa (1.5x, en az 1.5 sn) hızlı eş devralır; devralınan parçada
önceki eşten gelmiş bloklar yeniden istenmez.
- src/piece_tracker.rs: `try_steal_urgent`
- src/torrent_state/streaming.rs: `urgent_pieces`
- src/chunk_tracker.rs: `is_chunk_downloaded`
- src/torrent_state/live/mod.rs: `acquire_next_piece` ve parça isteme döngüsü

Kullanılmayan web arayüzü (webui/) ve test kaynakları (resources/) silindi.
Yeni librqbit sürümüne geçerken bu yamaları yeniden uygulamak gerekir.

## Açılış hızı (bağlantı hakları boşa gitmesin)

- `dht_utils.rs`: magnet çözülürken cevap veren eşler listenin başına konur; bağlanılamayan ya da el sıkışmayan eşler indirmeye devredilmez (indirme başlar başlamaz aynı ölü eşlere yeniden denenip saniyede 5'lik hak harcanmasın).
- `torrent_state/live/mod.rs`: hiç bağlanılamamış eş ilk olarak 10 sn değil ~1 dk sonra yeniden denenir.
- `stream_connect.rs` `ConnectGate::refund`: bağlanan denemenin hakkı geri verilir (saniyede en çok 10). Cevapsız denemeler için sınır değişmez (saniyede 5, aynı anda 24); `tests/gentle.rs` ikisini ayrı denetler, `tests/startup.rs` açılış süresini ölçer.
