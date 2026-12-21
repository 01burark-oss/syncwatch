//! İnternetsiz deneme: aynı makinede bir kaynak (seed) açılır, indirici ona bağlanır.
use std::net::{Ipv4Addr, SocketAddr};
use std::path::Path;
use std::time::Duration;

use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};
use syncwatch_torrent::{Engine, Phase, Source, StreamError, Want};

fn write(p: &Path, len: usize, seed: u8) -> Vec<u8> {
    let mut x = seed as u32 + 1;
    let data: Vec<u8> = (0..len)
        .map(|_| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 24) as u8
        })
        .collect();
    std::fs::write(p, &data).unwrap();
    data
}

async fn wait(e: &Engine, want: Phase) {
    for _ in 0..600 {
        let s = e.status();
        if s.phase == want {
            return;
        }
        assert_ne!(s.phase, Phase::Error, "hata: {:?} {:?}", s.error, s.detail);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("zaman aşımı: {:?}", e.status());
}

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("swt-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn downloads_only_the_chosen_video() {
    let src = tmp("src");
    let pack = src.join("Sezon 1");
    std::fs::create_dir_all(&pack).unwrap();
    write(&pack.join("bolum1.mkv"), 3_300_000, 1);
    let ep2 = write(&pack.join("bolum2.mkv"), 2_100_000, 2);
    write(&pack.join("oku.txt"), 5000, 3);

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
        .create_and_serve_torrent(&pack, CreateTorrentOptions { name: None, trackers: vec![], piece_length: Some(65536) })
        .await
        .map_err(|e| format!("{e:?}"))
        .unwrap();
    let bytes = created.as_bytes().unwrap().to_vec();
    let peer: SocketAddr = (Ipv4Addr::LOCALHOST, seed.listen_addr().unwrap().port()).into();

    // 1) Seçim: iki video var, kullanıcı ikincisini seçer.
    let out = tmp("out");
    let e = Engine::with_options(out.clone(), false, vec![peer]);
    e.start(Source::Bytes(bytes.clone()), None).await;
    wait(&e, Phase::Choose).await;
    let st = e.status();
    assert_eq!(st.files.len(), 2, "yalnızca videolar listelenir");
    let f = st.files.iter().find(|f| f.name == "bolum2.mkv").unwrap().clone();
    assert_eq!(f.size, ep2.len() as u64);
    assert!(e.read(0, 10).is_err());
    e.choose(f.index).await;
    wait(&e, Phase::Done).await;
    let st = e.status();
    assert_eq!(st.done_bytes, st.total_bytes);
    let mut got = Vec::new();
    loop {
        let chunk = e.read(got.len() as u64, 700_000).unwrap();
        if chunk.is_empty() {
            break;
        }
        got.extend(chunk);
    }
    assert!(got == ep2, "inen dosya kaynakla aynı olmalı");

    // 2) Karşı taraf: aynı dosya adıyla doğrudan iner, sormaz.
    let out2 = tmp("out2");
    let e2 = Engine::with_options(out2.clone(), false, vec![peer]);
    e2.start(Source::Bytes(bytes.clone()), Some(Want { name: "bolum2.mkv".into(), size: ep2.len() as u64 })).await;
    wait(&e2, Phase::Done).await;
    assert_eq!(e2.read(0, 16).unwrap(), &ep2[..16]);
    // Ayarlar > İndirilenler: inen dosya listede, açık indirme olarak görünür.
    let saved = e2.saved();
    assert_eq!(saved.len(), 1, "{saved:?}");
    assert!(saved[0].active && saved[0].name == "bolum2.mkv" && saved[0].size >= ep2.len() as u64, "{saved:?}");

    // 2b) İnerken izleme: indirme yavaşken dosyanın ortasından ve sonundan
    // okunur; istenen yer öncelikle iner ve doğru baytlar gelir.
    let out3 = tmp("out3");
    let e3 = Engine::with_options(out3.clone(), false, vec![peer]);
    e3.set_download_limit(Some(400_000));
    assert!(matches!(e3.stream_read(0, 1000, Duration::from_millis(100)).await, Err(StreamError::NotReady)));
    e3.start(Source::Bytes(bytes.clone()), Some(Want { name: "bolum2.mkv".into(), size: ep2.len() as u64 })).await;
    wait(&e3, Phase::Downloading).await;
    let tail_at = ep2.len() as u64 - 50_000;
    let tail = e3.stream_read(tail_at, 100_000, Duration::from_secs(30)).await.ok().expect("son kısım");
    assert_eq!(tail.total, ep2.len() as u64);
    assert_eq!(tail.start, tail_at);
    assert!(!tail.data.is_empty() && tail.data[..] == ep2[tail_at as usize..tail_at as usize + tail.data.len()]);
    let st = e3.status();
    assert_eq!(st.phase, Phase::Downloading, "sonu okurken indirme sürüyor olmalı: {st:?}");
    assert!(st.done_bytes < st.total_bytes);
    // Baştan sırayla oku (oynatıcının yaptığı gibi), indirme sürerken.
    let mut got = Vec::new();
    while got.len() < ep2.len() {
        let c = e3.stream_read(got.len() as u64, 300_000, Duration::from_secs(30)).await.ok().expect("parça");
        assert_eq!(c.start, got.len() as u64);
        assert!(!c.data.is_empty());
        got.extend(c.data);
    }
    assert!(got == ep2, "inerken okunan dosya kaynakla aynı olmalı");
    assert!(matches!(e3.stream_read(ep2.len() as u64, 10, Duration::from_secs(1)).await, Err(StreamError::OutOfRange(_))));
    wait(&e3, Phase::Done).await;
    // Bittikten sonra da aynı yoldan okunur.
    let c = e3.stream_read(1000, 5000, Duration::from_secs(1)).await.ok().expect("bitince");
    assert_eq!(c.data[..], ep2[1000..6000]);
    e3.cancel(true).await;

    // 3) Vazgeç: dosyalar silinir.
    e2.cancel(true).await;
    assert_eq!(e2.status().phase, Phase::Idle);
    assert_eq!(std::fs::read_dir(&out2).unwrap().count(), 0);

    // 4) Bozuk veri hata verir, takılmaz.
    e2.start(Source::Bytes(b"bu torrent degil".to_vec()), None).await;
    for _ in 0..100 {
        if e2.status().phase == Phase::Error { break; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(e2.status().error.as_deref(), Some("bad_link"));

    seed.stop().await;
    for d in [src, out, out2, out3] { let _ = std::fs::remove_dir_all(d); }
}
