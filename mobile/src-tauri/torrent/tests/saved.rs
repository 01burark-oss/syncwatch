//! Ayarlar > İndirilenler: cihazdaki torrent klasörlerini listeleme ve silme (ağsız).
use syncwatch_torrent::{Engine, Phase};

#[tokio::test]
async fn lists_and_deletes_saved_downloads() {
    let dir = std::env::temp_dir().join(format!("sw-saved-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let a = dir.join("aaaa").join("Dizi");
    std::fs::create_dir_all(&a).unwrap();
    std::fs::write(a.join("bolum1.mkv"), vec![1u8; 5000]).unwrap();
    std::fs::write(a.join("kapak.jpg"), vec![1u8; 100]).unwrap();
    std::fs::create_dir_all(dir.join("bbbb")).unwrap();
    std::fs::write(dir.join("bbbb").join("film.mp4"), vec![1u8; 300]).unwrap();
    // Torrent seçilmeyen komşu dosyayı da oluşturabilir; ad, kayıtlı dosyadan gelir.
    std::fs::write(dir.join("bbbb").join("ornek.mp4"), vec![0u8; 400]).unwrap();
    std::fs::write(dir.join("bbbb").join(".syncwatch-ad"), "film.mp4").unwrap();
    std::fs::create_dir_all(dir.join("bos")).unwrap();

    let e = Engine::with_options(dir.clone(), false, vec![]);
    let s = e.saved();
    assert_eq!(s.len(), 2, "boş klasör listelenmez: {s:?}");
    assert_eq!((s[0].id.as_str(), s[0].name.as_str(), s[0].size, s[0].active), ("aaaa", "bolum1.mkv", 5100, false));
    assert_eq!((s[1].id.as_str(), s[1].name.as_str(), s[1].size), ("bbbb", "film.mp4", 700));

    // Klasör dışına çıkan adlar reddedilir.
    assert!(e.delete_saved("..").await.is_err());
    assert!(e.delete_saved("aaaa/Dizi").await.is_err());
    assert!(e.delete_saved("").await.is_err());

    e.delete_saved("aaaa").await.unwrap();
    assert!(!dir.join("aaaa").exists());
    let s = e.saved();
    assert_eq!(s.len(), 1);
    assert_eq!(s[0].id, "bbbb");
    // Olmayan bir şeyi silmek hata değil.
    e.delete_saved("aaaa").await.unwrap();
    assert_eq!(e.status().phase, Phase::Idle);
    let _ = std::fs::remove_dir_all(&dir);
}
