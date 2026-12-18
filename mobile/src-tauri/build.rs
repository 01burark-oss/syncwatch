fn main() {
    // Sitenin (uzak sayfa) çağırabileceği komutlar; izinleri capabilities/site.json verir.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "torrent_start",
            "torrent_choose",
            "torrent_status",
            "torrent_cancel",
            "torrent_read",
        ]),
    ))
    .expect("tauri build");
}
