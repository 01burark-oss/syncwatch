//! Ev modemini korumak: eşlere bağlanma denemeleri sınırlı hızda ve sınırlı
//! sayıda "yarı açık" kalmalı. (Modem her deneme için NAT tablosunda satır açar;
//! cevap vermeyen eşlere saniyede onlarca deneme tabloyu doldurur.)
//!
//! Yerelde iki tür sahte eş açılır:
//! - "ölü": kuyruğu dolu dinleyici; bağlantı SYN_SENT'te kalır (cevap vermeyen
//!   eş gibi). Sayısı /proc/net/tcp'den okunur, yalnızca Linux'ta çalışır.
//! - "sessiz": bağlantıyı kabul eder ama hiç konuşmaz; kabul anları sayılır.
#![cfg(target_os = "linux")]

use std::collections::HashSet;
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};
use syncwatch_torrent::{Engine, Source, Want};

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("swg-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Kuyruğu tek bağlantıyla doldurulmuş dinleyici: sonraki SYN'ler düşer.
fn dead_listener() -> (socket2::Socket, TcpStream, u16) {
    use socket2::{Domain, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::STREAM, None).unwrap();
    s.bind(&SocketAddr::from((Ipv4Addr::LOCALHOST, 0)).into()).unwrap();
    s.listen(0).unwrap();
    let port = s.local_addr().unwrap().as_socket().unwrap().port();
    let filler = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    (s, filler, port)
}

/// /proc/net/tcp: uzak portu `ports` içinde olan SYN_SENT (02) bağlantılar.
fn syn_sent_to(ports: &HashSet<u16>) -> Vec<(u16, u16)> {
    let txt = std::fs::read_to_string("/proc/net/tcp").unwrap_or_default();
    txt.lines()
        .skip(1)
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            if f.len() < 4 || f[3] != "02" {
                return None;
            }
            let lport = u16::from_str_radix(f[1].rsplit(':').next()?, 16).ok()?;
            let rport = u16::from_str_radix(f[2].rsplit(':').next()?, 16).ok()?;
            ports.contains(&rport).then_some((lport, rport))
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn connects_gently() {
    // Gerçek kaynak: küçük bir dosya.
    let src = tmp("src");
    let data: Vec<u8> = (0..1_500_000u32).map(|i| (i * 7 % 251) as u8).collect();
    std::fs::write(src.join("film.mkv"), &data).unwrap();
    let seed = Session::new_with_opts(
        src.clone(),
        SessionOptions {
            dht: None,
            persistence: None,
            disable_local_service_discovery: true,
            ipv4_only: true,
            listen: Some(ListenerOptions {
                listen_addr: (Ipv4Addr::LOCALHOST, 0).into(),
                ipv4_only: true,
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let (created, _h) = seed
        .create_and_serve_torrent(&src.join("film.mkv"), CreateTorrentOptions { name: None, trackers: vec![], piece_length: Some(65536) })
        .await
        .map_err(|e| format!("{e:?}"))
        .unwrap();
    let bytes = created.as_bytes().unwrap().to_vec();
    let seed_addr: SocketAddr = (Ipv4Addr::LOCALHOST, seed.listen_addr().unwrap().port()).into();

    // 40 ölü + 60 sessiz eş.
    let mut dead = Vec::new();
    let mut dead_ports = HashSet::new();
    for _ in 0..40 {
        let d = dead_listener();
        dead_ports.insert(d.2);
        dead.push(d);
    }
    let accepts: Arc<Mutex<Vec<Instant>>> = Default::default();
    let mut silent = Vec::new();
    for _ in 0..60 {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        silent.push(l.local_addr().unwrap());
        let acc = accepts.clone();
        std::thread::spawn(move || {
            let mut keep = Vec::new();
            while let Ok((s, _)) = l.accept() {
                acc.lock().unwrap().push(Instant::now());
                keep.push(s);
            }
        });
    }
    // Ölü ve sessiz eşler karışık; gerçek kaynak en sonda.
    let mut peers = Vec::new();
    for i in 0..60 {
        peers.push(silent[i]);
        if i < 40 {
            peers.push((Ipv4Addr::LOCALHOST, dead[i].2).into());
        }
    }
    peers.push(seed_addr);

    let out = tmp("out");
    let e = Engine::with_options(out.clone(), false, peers);
    let t0 = Instant::now();
    e.start(Source::Bytes(bytes), Some(Want { name: "film.mkv".into(), size: data.len() as u64 })).await;

    // 10 sn boyunca izle.
    let mut max_half_open = 0;
    let mut dead_tried: HashSet<u16> = HashSet::new();
    let mut starts_at: Vec<(f64, usize, usize)> = Vec::new();
    while t0.elapsed() < Duration::from_secs(10) {
        let ss = syn_sent_to(&dead_ports);
        max_half_open = max_half_open.max(ss.len());
        dead_tried.extend(ss.iter().map(|x| x.1));
        let started = accepts.lock().unwrap().len() + dead_tried.len();
        starts_at.push((t0.elapsed().as_secs_f64(), started, dead_tried.len()));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let first_sec = starts_at.iter().filter(|x| x.0 <= 1.0).map(|x| x.2).max().unwrap_or(0);
    let (total, dead_total) = { let l = starts_at.last().unwrap(); (l.1, l.2) };
    eprintln!("en çok yarı açık: {max_half_open}, ilk 1 sn: {first_sec} cevapsız deneme, 10 sn: {total} deneme ({dead_total} cevapsız)");
    for (t, n, d) in starts_at.iter().step_by(50) {
        eprintln!("  {t:.1} sn: {n} ({d} cevapsız)");
    }

    assert!(max_half_open <= 24, "aynı anda en çok 24 cevapsız deneme olmalı: {max_half_open}");
    // Cevapsız denemeler: 20'lik ilk hak + saniyede 5 (ölçüm payıyla). Bağlanan
    // denemelerin hakkı geri verilir (saniyede en çok 10), toplam en çok 3 kat.
    assert!(first_sec <= 27, "ilk saniyede çok cevapsız deneme: {first_sec}");
    assert!(dead_total <= 20 + 5 * 10 + 3, "10 sn'de çok cevapsız deneme: {dead_total}");
    assert!(total <= 20 + 15 * 10 + 3, "10 sn'de çok deneme: {total}");
    assert!(total >= 15, "denemeler hiç ilerlememiş: {total}");
    e.cancel(true).await;
    drop(dead);
}
