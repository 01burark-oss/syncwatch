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

Kullanılmayan web arayüzü (webui/) ve test kaynakları (resources/) silindi.
Yeni librqbit sürümüne geçerken bu yamaları yeniden uygulamak gerekir.
