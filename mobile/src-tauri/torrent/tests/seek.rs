//! İleri sarma: eski yerde bekleyen okuma bırakılır, yeni yer hemen iner.
use std::net::{Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};

use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};
use syncwatch_torrent::{Engine, Phase, Source, StreamError, Want};

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("swt-seek-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn seek_drops_the_stale_read() {
    let src = tmp("src");
    let pack = src.join("film");
    std::fs::create_dir_all(&pack).unwrap();
    let mut x = 7u32;
    let data: Vec<u8> = (0..48 << 20)
        .map(|_| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 24) as u8
        })
        .collect();
    std::fs::write(pack.join("film.mkv"), &data).unwrap();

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
        .create_and_serve_torrent(&pack, CreateTorrentOptions { name: None, trackers: vec![], piece_length: Some(256 << 10) })
        .await
        .map_err(|e| format!("{e:?}"))
        .unwrap();
    let bytes = created.as_bytes().unwrap().to_vec();
    let peer: SocketAddr = (Ipv4Addr::LOCALHOST, seed.listen_addr().unwrap().port()).into();

    let out = tmp("out");
    let e = Engine::with_options(out.clone(), false, vec![peer]);
    e.set_download_limit(Some(600_000));
    e.start(Source::Bytes(bytes), Some(Want { name: "film.mkv".into(), size: data.len() as u64 })).await;
    for _ in 0..300 {
        if e.status().phase == Phase::Downloading { break; }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(e.status().phase, Phase::Downloading);

    // Oynatıcı 10. MB'ı bekliyor; kullanıcı 30. MB'a sarıyor.
    let old_at = 10u64 << 20;
    let new_at = 30u64 << 20;
    let e1 = e.clone();
    let t0 = Instant::now();
    let old = tokio::spawn(async move {
        let r = e1.stream_read(old_at, 1 << 20, Duration::from_secs(25)).await;
        (r, t0.elapsed())
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    let t1 = Instant::now();
    let new = e.stream_read(new_at, 1 << 20, Duration::from_secs(25)).await.ok().expect("yeni yer");
    let took = t1.elapsed();
    assert_eq!(new.start, new_at);
    assert!(!new.data.is_empty());
    assert_eq!(new.data[..], data[new_at as usize..new_at as usize + new.data.len()]);
    let (r, waited) = old.await.unwrap();
    match r {
        Err(StreamError::Timeout) => assert!(waited < Duration::from_secs(3), "eski okuma hemen bırakılmalı: {waited:?}"),
        // Hız sınırına rağmen eski parça yeni istekten önce inmiş olabilir.
        Ok(c) => assert_eq!(c.data[..], data[old_at as usize..old_at as usize + c.data.len()]),
        Err(_) => panic!("beklenmeyen hata"),
    }
    eprintln!("yeni yer {took:?} sürdü, eski okuma {waited:?} sonra döndü");

    // Baştaki/sondaki dizin okumaları birbirini bırakmaz.
    let e2 = e.clone();
    let head = tokio::spawn(async move { e2.stream_read(1 << 20, 1000, Duration::from_secs(25)).await });
    tokio::time::sleep(Duration::from_millis(50)).await;
    let tail_at = data.len() as u64 - 1000;
    let tail = e.stream_read(tail_at, 1000, Duration::from_secs(25)).await.ok().expect("son");
    assert_eq!(tail.data[..], data[tail_at as usize..]);
    assert!(head.await.unwrap().is_ok(), "baş okuması bırakılmamalı");

    e.cancel(true).await;
    seed.stop().await;
    for d in [src, out] { let _ = std::fs::remove_dir_all(d); }
}

async fn seeder(dir: &std::path::Path, upload_bps: u32) -> (std::sync::Arc<Session>, Vec<u8>, SocketAddr) {
    let seed = Session::new_with_opts(
        dir.to_path_buf(),
        SessionOptions {
            dht: None,
            persistence: None,
            disable_local_service_discovery: true,
            ipv4_only: true,
            listen: Some(ListenerOptions { listen_addr: (Ipv4Addr::LOCALHOST, 0).into(), ipv4_only: true, ..Default::default() }),
            ratelimits: librqbit::limits::LimitsConfig { upload_bps: std::num::NonZeroU32::new(upload_bps), download_bps: None },
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let (created, _h) = seed
        .create_and_serve_torrent(&dir.join("film"), CreateTorrentOptions { name: None, trackers: vec![], piece_length: Some(1 << 20) })
        .await
        .map_err(|e| format!("{e:?}"))
        .unwrap();
    let bytes = created.as_bytes().unwrap().to_vec();
    let peer: SocketAddr = (Ipv4Addr::LOCALHOST, seed.listen_addr().unwrap().port()).into();
    (seed, bytes, peer)
}

/// Sarılan yerin parçası yavaş bir eşe düşerse hızlı eş devralır; görüntü
/// o tek eşin hızını beklemez.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn seek_does_not_wait_for_a_slow_peer() {
    let mut x = 11u32;
    let data: Vec<u8> = (0..128 << 20)
        .map(|_| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 24) as u8
        })
        .collect();
    let (slow_dir, fast_dir) = (tmp("slow"), tmp("fast"));
    for d in [&slow_dir, &fast_dir] {
        std::fs::create_dir_all(d.join("film")).unwrap();
        std::fs::write(d.join("film").join("film.mkv"), &data).unwrap();
    }
    let (slow, bytes, p1) = seeder(&slow_dir, 120_000).await;
    let (fast, bytes2, p2) = seeder(&fast_dir, 4_000_000).await;
    assert_eq!(bytes, bytes2, "iki kaynak aynı torrent olmalı");

    let out = tmp("out2");
    let e = Engine::with_options(out.clone(), false, vec![p1, p2]);
    e.start(Source::Bytes(bytes), Some(Want { name: "film.mkv".into(), size: data.len() as u64 })).await;
    for _ in 0..300 {
        if e.status().phase == Phase::Downloading { break; }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // Baştan biraz oynat (eşlerin hızı ölçülsün).
    let mut at = 0u64;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(4) {
        let c = e.stream_read(at, 1 << 20, Duration::from_secs(25)).await.ok().expect("baş");
        at += c.data.len() as u64;
    }
    let mut worst = Duration::ZERO;
    for i in 0..20u64 {
        let pos = (30 + i * 4) << 20;
        let t = Instant::now();
        let c = e.stream_read(pos, 1 << 20, Duration::from_secs(25)).await.ok().expect("sarılan yer");
        assert_eq!(c.data[..], data[pos as usize..pos as usize + c.data.len()]);
        worst = worst.max(t.elapsed());
        eprintln!("sarma {i}: {:?}", t.elapsed());
    }
    eprintln!("en uzun bekleme {worst:?}");
    // Yavaş eş 1 MB'lık parçayı ~8 sn'de verir; devralınca çok daha kısa sürer.
    assert!(worst < Duration::from_secs(5), "sarınca bekleme uzun: {worst:?}");

    e.cancel(true).await;
    slow.stop().await;
    fast.stop().await;
    for d in [slow_dir, fast_dir, out] { let _ = std::fs::remove_dir_all(d); }
}
