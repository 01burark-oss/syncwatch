//! Açılış hızı: modem için konan bağlantı sınırları (saniyede 5 deneme) altında
//! gerçek kaynaklara ne kadar çabuk ulaşılıyor?
//!
//! Gerçek sürülerde listedeki eşlerin çoğu cevap vermez (kapalı, NAT arkasında),
//! bir kısmı bağlantıyı reddeder, bazıları bağlanıp hiç konuşmaz; az sayıda
//! eş gerçekten veri gönderir. Yerelde böyle bir sürü kurulur ve ilk 4 MB'ın
//! ne zaman indiği ölçülür. Hem .torrent (bayt) hem magnet linkiyle.
#![cfg(target_os = "linux")]

use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};
use syncwatch_torrent::{Engine, Phase, Source, Want};

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("sws-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Kuyruğu dolu dinleyici: SYN'ler düşer, deneme zaman aşımına kadar bekler.
fn dead_listener() -> (socket2::Socket, TcpStream, u16) {
    use socket2::{Domain, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::STREAM, None).unwrap();
    s.bind(&SocketAddr::from((Ipv4Addr::LOCALHOST, 0)).into()).unwrap();
    s.listen(0).unwrap();
    let port = s.local_addr().unwrap().as_socket().unwrap().port();
    let filler = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    (s, filler, port)
}

struct Swarm {
    peers: Vec<SocketAddr>,
    bytes: Vec<u8>,
    magnet: String,
    size: u64,
    _keep: Vec<Box<dyn std::any::Any + Send>>,
}

async fn swarm(tag: &str) -> Swarm {
    let src = tmp(&format!("{tag}-src"));
    let mut x = 11u32;
    let data: Vec<u8> = (0..24 << 20)
        .map(|_| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 24) as u8
        })
        .collect();
    std::fs::write(src.join("film.mkv"), &data).unwrap();
    let mut keep: Vec<Box<dyn std::any::Any + Send>> = Vec::new();
    let mut seeds = Vec::new();
    let mut bytes = Vec::new();
    let mut magnet = String::new();
    for i in 0..3 {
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
        let (created, h) = seed
            .create_and_serve_torrent(&src.join("film.mkv"), CreateTorrentOptions { name: None, trackers: vec![], piece_length: Some(1 << 20) })
            .await
            .map_err(|e| format!("{e:?}"))
            .unwrap();
        if i == 0 {
            bytes = created.as_bytes().unwrap().to_vec();
            magnet = format!("magnet:?xt=urn:btih:{}", created.info_hash().as_string());
        }
        seeds.push(SocketAddr::from((Ipv4Addr::LOCALHOST, seed.listen_addr().unwrap().port())));
        keep.push(Box::new(seed));
        keep.push(Box::new(h));
    }
    // 150 cevapsız, 50 reddeden, 30 sessiz eş; 3 gerçek kaynak arada.
    let mut dead = Vec::new();
    for _ in 0..150 {
        let d = dead_listener();
        dead.push(SocketAddr::from((Ipv4Addr::LOCALHOST, d.2)));
        keep.push(Box::new(d));
    }
    let mut refused = Vec::new();
    for _ in 0..50 {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        refused.push(l.local_addr().unwrap());
        drop(l);
    }
    let mut silent = Vec::new();
    for _ in 0..30 {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        silent.push(l.local_addr().unwrap());
        std::thread::spawn(move || {
            let mut k = Vec::new();
            while let Ok((s, _)) = l.accept() {
                k.push(s);
            }
        });
    }
    // Sabit bir karışım (her çalıştırmada aynı sıra).
    let mut peers: Vec<SocketAddr> = Vec::new();
    let (mut d, mut r, mut s) = (dead.into_iter(), refused.into_iter(), silent.into_iter());
    for i in 0..230 {
        let p = match i % 23 {
            0..=14 => d.next(),
            15..=19 => r.next(),
            _ => s.next(),
        };
        if let Some(p) = p.or_else(|| d.next()).or_else(|| r.next()).or_else(|| s.next()) {
            peers.push(p);
        }
    }
    peers.insert(60, seeds[0]);
    peers.insert(130, seeds[1]);
    peers.insert(200, seeds[2]);
    Swarm { peers, bytes, magnet, size: data.len() as u64, _keep: keep }
}

async fn time_to(e: &std::sync::Arc<Engine>, bytes: u64, limit: Duration) -> Option<f64> {
    let t0 = Instant::now();
    while t0.elapsed() < limit {
        let st = e.status();
        if st.phase == Phase::Error {
            panic!("hata: {:?} {:?}", st.error, st.detail);
        }
        if st.done_bytes >= bytes {
            return Some(t0.elapsed().as_secs_f64());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    None
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn startup_reaches_seeds_quickly() {
    let sw = swarm("a").await;
    let want = Some(Want { name: "film.mkv".into(), size: sw.size });

    let out = tmp("out-bytes");
    let e = Engine::with_options(out, false, sw.peers.clone());
    e.start(Source::Bytes(sw.bytes.clone()), want.clone()).await;
    let t_bytes = time_to(&e, 4 << 20, Duration::from_secs(90)).await;
    e.cancel(true).await;

    let out = tmp("out-magnet");
    let e = Engine::with_options(out, false, sw.peers.clone());
    e.start(Source::Link(sw.magnet.clone()), want.clone()).await;
    let t_magnet = time_to(&e, 4 << 20, Duration::from_secs(90)).await;
    e.cancel(true).await;

    eprintln!("ilk 4 MB: .torrent {t_bytes:?} sn, magnet {t_magnet:?} sn");
    let t_bytes = t_bytes.expect(".torrent ile 90 sn'de 4 MB inmedi");
    let t_magnet = t_magnet.expect("magnet ile 90 sn'de 4 MB inmedi");
    assert!(t_bytes < 20.0, ".torrent ile açılış yavaş: {t_bytes:.1} sn");
    assert!(t_magnet < 25.0, "magnet ile açılış yavaş: {t_magnet:.1} sn");
}
