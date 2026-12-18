//! İnternetsiz deneme: aynı makinede bir kaynak (seed) açılır, indirici ona bağlanır.
use std::net::{Ipv4Addr, SocketAddr};
use std::path::Path;
use std::time::Duration;

use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};
use syncwatch_torrent::{Engine, Phase, Source, Want};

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
    for d in [src, out, out2] { let _ = std::fs::remove_dir_all(d); }
}
