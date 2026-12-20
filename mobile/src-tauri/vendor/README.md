# Ayrılmış kütüphaneler

`librqbit/` crates.io'daki librqbit 9.1.0'ın kopyasıdır (Apache-2.0). SyncWatch
için tek bir değişiklik yapıldı: sınırlı önbellekle izleme (TV gibi az yerli
cihazlar) için torrentin hangi parçaları indireceğini daraltan ve inmiş bir
parçayı "yok" sayıp gerektiğinde yeniden indirten iki fonksiyon.

Değişen yerler `SYNCWATCH:` diye işaretli:
- src/chunk_tracker.rs: `set_window`, `forget_piece`
- src/torrent_state/live/mod.rs: `syncwatch_set_window`, `syncwatch_forget`

Kullanılmayan web arayüzü (webui/) ve test kaynakları (resources/) silindi.
Yeni librqbit sürümüne geçerken bu iki yamayı yeniden uygulamak gerekir.
