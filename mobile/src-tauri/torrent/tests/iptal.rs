//! Bırakılan magnet arka planda aranmaya devam etmesin: modem için sınırlı
//! bağlantı haklarını harcayıp sonra açılan torrenti bekletirdi.
#![cfg(target_os = "linux")]
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};
use syncwatch_torrent::{Engine, Phase, Source, Want};

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("swi-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Kuyruğu dolu dinleyici: SYN'ler düşer, deneme zaman aşımına kadar bekler.
fn dead_listener() -> (socket2::Socket, TcpStream, SocketAddr) {
    use socket2::{Domain, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::STREAM, None).unwrap();
    s.bind(&SocketAddr::from((Ipv4Addr::LOCALHOST, 0)).into()).unwrap();
    s.listen(0).unwrap();
    let addr = s.local_addr().unwrap().as_socket().unwrap();
    let filler = TcpStream::connect(addr).unwrap();
    (s, filler, addr)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancelled_magnet_frees_the_connect_slots() {
    let src = tmp("src");
    let data = vec![7u8; 3 << 20];
    std::fs::write(src.join("film.mkv"), &data).unwrap();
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
        .create_and_serve_torrent(&src.join("film.mkv"), CreateTorrentOptions { name: None, trackers: vec![], piece_length: Some(1 << 20) })
        .await
        .map_err(|e| format!("{e:?}"))
        .unwrap();
    let bytes = created.as_bytes().unwrap().to_vec();
    let mut peers = vec![SocketAddr::from((Ipv4Addr::LOCALHOST, seed.listen_addr().unwrap().port()))];
    let dead: Vec<_> = (0..200).map(|_| dead_listener()).collect();
    peers.extend(dead.iter().map(|d| d.2));

    let out = tmp("out");
    let e = Engine::with_options(out.clone(), false, peers);
    // Kimsede olmayan bir magnet açılır, 3 sn sonra vazgeçilir.
    e.start(Source::Link(format!("magnet:?xt=urn:btih:{}", "ab".repeat(20))), None).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    e.cancel(true).await;

    let t = Instant::now();
    e.start(Source::Bytes(bytes), Some(Want { name: "film.mkv".into(), size: data.len() as u64 })).await;
    while e.status().phase != Phase::Done && t.elapsed() < Duration::from_secs(60) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let took = t.elapsed();
    eprintln!("yeni torrent {took:?} sürdü");
    e.cancel(true).await;
    seed.stop().await;
    for d in [src, out] {
        let _ = std::fs::remove_dir_all(d);
    }
    assert!(took < Duration::from_secs(8), "bırakılan magnet yenisini bekletti: {took:?}");
}
