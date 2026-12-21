//! Önbellekle izleme (az yerli cihaz): dosya diske tam yazılmaz, oynatılan
//! yerin çevresi sınırlı bir önbellekte durur; geri sarınca o kısım yeniden iner.
use std::net::{Ipv4Addr, SocketAddr};
use std::path::Path;
use std::time::Duration;

use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};
use syncwatch_torrent::{CacheMode, Engine, Phase, Source, Want, CACHE_FILE};

fn write(p: &Path, len: usize, seed: u8) -> Vec<u8> {
    let mut x = seed as u32 + 7;
    let data: Vec<u8> = (0..len)
        .map(|_| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 24) as u8
        })
        .collect();
    std::fs::write(p, &data).unwrap();
    data
}

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("swc-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn disk_size(root: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                total += e.metadata().unwrap().len();
            }
        }
    }
    total
}

async fn read_all(e: &std::sync::Arc<Engine>, from: usize, to: usize, src: &[u8]) {
    let mut at = from;
    while at < to {
        let c = e.stream_read(at as u64, 256 * 1024, Duration::from_secs(30)).await.ok().expect("parça");
        assert_eq!(c.start, at as u64);
        assert!(!c.data.is_empty());
        assert!(c.data[..] == src[at..at + c.data.len()], "bayt farkı {at}");
        at += c.data.len();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plays_through_a_small_cache() {
    let src = tmp("src");
    let pack = src.join("Film");
    std::fs::create_dir_all(&pack).unwrap();
    write(&pack.join("once.mkv"), 1_300_000, 3);
    let film = write(&pack.join("film.mkv"), 12_000_000, 4);

    let seed = Session::new_with_opts(
        src.clone(),
        SessionOptions {
            dht: None,
            persistence: None,
            disable_local_service_discovery: true,
            ipv4_only: true,
            listen: Some(ListenerOptions { listen_addr: (Ipv4Addr::LOCALHOST, 0).into(), ipv4_only: true, ..Default::default() }),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let (created, _h) = seed
        .create_and_serve_torrent(&pack, CreateTorrentOptions { name: None, trackers: vec![], piece_length: Some(65536) })
        .await
        .map_err(|e| format!("{e:?}"))
        .unwrap();
    let bytes = created.as_bytes().unwrap().to_vec();
    let peer: SocketAddr = (Ipv4Addr::LOCALHOST, seed.listen_addr().unwrap().port()).into();

    // 2 MB önbellek (32 yuva), 12 MB film.
    const LIMIT: u64 = 2 << 20;
    let out = tmp("out");
    let e = Engine::with_options(out.clone(), false, vec![peer]);
    e.start_with(
        Source::Bytes(bytes),
        Some(Want { name: "film.mkv".into(), size: film.len() as u64 }),
        CacheMode::Always(LIMIT),
    )
    .await;
    for _ in 0..300 {
        if e.status().phase == Phase::Downloading { break; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let st = e.status();
    assert_eq!(st.phase, Phase::Downloading, "{st:?}");
    assert_eq!(st.cache_limit, LIMIT);

    // Önce sondaki dizin (MP4 moov gibi), sonra baştan sona sırayla.
    let n = film.len();
    read_all(&e, n - 100_000, n, &film).await;
    let mut at = 0;
    let mut max_disk = 0;
    while at < n - 100_000 {
        let to = (at + 1_000_000).min(n - 100_000);
        read_all(&e, at, to, &film).await;
        at = to;
        tokio::time::sleep(Duration::from_millis(600)).await;
        max_disk = max_disk.max(disk_size(&out));
        let st = e.status();
        assert!(st.cache_used <= LIMIT + 65536, "önbellek sınırı aşıldı: {st:?}");
    }
    eprintln!("en çok disk: {max_disk}, durum: {:?}", e.status());
    assert!(max_disk <= LIMIT + 65536, "diskte {max_disk} bayt");
    assert!(out.join(film_dir(&out)).join(CACHE_FILE).exists());

    // Geri sar: baş kısmı hâlâ duruyor (sabit); ortası atılmıştı, yeniden iner.
    read_all(&e, 0, 300_000, &film).await;
    read_all(&e, 4_000_000, 5_500_000, &film).await;
    // Hız sınırı (önbellek doluyken) bir sonraki turda kalkar.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let st = e.status();
    assert_eq!(st.phase, Phase::Downloading, "önbellekte dosya hiç bitmez: {st:?}");
    assert!(st.ahead_bytes > 0 && st.ahead_cap > 0, "{st:?}");

    // Yan okuma (altyazı eşitleme): önbellekte olmayan ileri bir yeri istemek
    // beklemeden "hazır değil" döner ve önbellek penceresini oraya kaydırmaz.
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let before = e.status().ahead_bytes;
    let t0 = std::time::Instant::now();
    let far = e.stream_read_as(10_500_000, 100_000, Duration::from_secs(5), true).await;
    assert!(matches!(far, Err(syncwatch_torrent::StreamError::Timeout)), "uzak yan okuma");
    assert!(t0.elapsed() < Duration::from_millis(500), "yan okuma beklememeli");
    // Önbellekte duran yer yan okumayla da okunur.
    let near = e.stream_read_as(5_420_000, 50_000, Duration::from_secs(5), true).await.ok().expect("yakın yan okuma");
    assert!(near.data[..] == film[5_420_000..5_420_000 + near.data.len()]);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let after = e.status().ahead_bytes;
    assert!(after >= before, "pencere kaymamalı: {before} -> {after}");

    // Durdurunca önbellek silinir.
    e.cancel(false).await;
    assert_eq!(disk_size(&out), 0, "önbellek silinmeli");

    // Yer yetiyorsa (Auto) dosya normal iner.
    let out2 = tmp("out2");
    let e2 = Engine::with_options(out2.clone(), false, vec![peer]);
    let (created2, _) = (created.as_bytes().unwrap().to_vec(), ());
    e2.start(Source::Bytes(created2), Some(Want { name: "film.mkv".into(), size: film.len() as u64 })).await;
    for _ in 0..600 {
        if e2.status().phase == Phase::Done { break; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let st = e2.status();
    assert_eq!(st.phase, Phase::Done, "{st:?}");
    assert_eq!(st.cache_limit, 0);
    e2.cancel(true).await;

    seed.stop().await;
    for d in [src, out, out2] { let _ = std::fs::remove_dir_all(d); }
}

fn film_dir(out: &Path) -> std::path::PathBuf {
    std::fs::read_dir(out).unwrap().flatten().find(|e| e.path().is_dir()).unwrap().file_name().into()
}
