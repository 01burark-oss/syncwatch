//! SyncWatch'ın gömülü torrent indiricisi.
//!
//! Yalnızca kullanıcının odaya yapıştırdığı tek bir linki indirir; arama,
//! katalog ya da kalıcı paylaşım (seed) yoktur. Aynı anda tek indirme olur,
//! torrentteki dosyalardan yalnızca izlenecek video iner ve indirme bitince
//! torrent durdurulur.
//!
//! Tauri'den bağımsızdır ki masaüstünde de derlenip denenebilsin.
//!
//! Az yerli cihazlarda (TV) video diske tam yazılmaz: oynatılan yerin
//! çevresi sınırlı bir önbellekte tutulur (bkz. `cache`).

mod cache;
pub use cache::CACHE_FILE;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ManagedTorrent, Session,
    SessionOptions,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use serde::Serialize;

type ManagedTorrentHandle = Arc<ManagedTorrent>;

const VIDEO_EXT: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "m4v", "avi", "ts", "m2ts", "mts", "wmv", "asf", "flv", "f4v", "mpg", "mpeg", "vob",
    "rm", "rmvb", "divx", "ogv", "ogm", "3gp", "wtv", "mk3d",
];
/// İndirme klasöründe, inen videonun adını tutan dosya.
const NAME_FILE: &str = ".syncwatch-ad";
/// Magnet linkinde dosya listesi eşlerden gelir; kimse yoksa sonsuza dek beklemesin.
const META_TIMEOUT: Duration = Duration::from_secs(150);
/// DHT'nin bildiği düğümler (sonraki açılışta eş bulma hızlı başlasın).
const DHT_FILE: &str = ".dht.json";
/// Bir torrentte aynı anda bağlı kalınabilecek eş sayısı (kütüphanede 128).
/// Ev hattını doldurmaya 40-60 iyi eş yeter; fazlası modemin bağlantı tablosunu
/// şişirir.
const PEER_LIMIT: usize = 80;

// Ev modemlerini korumak için bağlantı sınırları. Modem her yeni bağlantı
// denemesi için NAT tablosuna bir satır yazar; cevap vermeyen eşlerin satırları
// 1-2 dakika kalır. Saniyede onlarca deneme tabloyu doldurur ve evdeki bütün
// cihazlarda yeni bağlantılar (siteler, speedtest) zaman aşımına uğrar.
// (2026-12-21: 2,9 GB'lık torrentten birkaç dakika sonra burak'ın modemi kilitlendi.)
/// Aynı anda en çok bu kadar eşe bağlanmaya çalışılır (henüz bağlanmamış olanlar).
const MAX_HALF_OPEN: usize = 24;
/// Saniyede en çok bu kadar yeni eş bağlantısı denenir...
const CONNECTS_PER_SEC: u32 = 5;
/// ...başta (ve bir süre denenmeyince) bu kadarı birden denenebilir.
const CONNECT_BURST: u32 = 20;
/// Cevap vermeyen eş için beklenecek süre.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// DHT'nin saniyedeki sorgu sınırı. Kütüphanede 250: her sorgu farklı bir
/// düğüme gider ve modemde ayrı bir UDP satırı açar. Eş bulmak için 25 yeter.
const DHT_QUERIES_PER_SECOND: &str = "25";

/// Her torrente eklenen herkese açık izleyiciler. Yalnızca eş adresi verirler;
/// linkin kendi izleyicileri de kullanılmaya devam eder.
const PUBLIC_TRACKERS: &[&str] = &[
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://explodie.org:6969/announce",
    "udp://tracker.dler.org:6969/announce",
    "udp://opentracker.io:6969/announce",
    "udp://tracker.tiny-vps.com:6969/announce",
    "udp://tracker.qu.ax:6969/announce",
    "http://tracker.opentrackr.org:1337/announce",
];

fn public_trackers() -> std::collections::HashSet<url::Url> {
    PUBLIC_TRACKERS.iter().filter_map(|t| url::Url::parse(t).ok()).collect()
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct FileEntry {
    pub index: usize,
    /// Torrent içindeki yol ("Klasör/bolum.mkv").
    pub path: String,
    /// Yalnızca dosya adı.
    pub name: String,
    pub size: u64,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Idle,
    /// Dosya listesi alınıyor.
    Meta,
    /// Birden fazla video var; kullanıcı seçecek.
    Choose,
    Downloading,
    Done,
    Error,
}

#[derive(Clone, Debug, Serialize)]
pub struct Status {
    pub phase: Phase,
    /// Torrentin adı (biliniyorsa).
    pub title: Option<String>,
    /// `Choose` aşamasında seçilebilecek videolar.
    pub files: Vec<FileEntry>,
    /// İnen / inmiş dosya.
    pub file: Option<FileEntry>,
    pub done_bytes: u64,
    pub total_bytes: u64,
    /// bayt/sn
    pub speed: u64,
    /// Bu indirmede ağdan gelen toplam bayt, yarım parçalar dahil. `done_bytes`
    /// yalnızca biten parçaları saydığı için büyük parçalı torrentte sıçrayarak
    /// ilerler; hız ve kalan süre bundan ölçülür.
    pub fetched_bytes: u64,
    /// Oynatılan yerden dosyanın sonuna kadar inmiş bayt (önbelleksiz izlemede).
    pub later_bytes: Option<u64>,
    pub peers: usize,
    /// Hata kodu: meta_timeout | no_video | bad_link | failed
    pub error: Option<String>,
    pub detail: Option<String>,
    /// Önbellekle izleme: önbelleğin üst sınırı (bayt). 0: dosya tam iniyor.
    pub cache_limit: u64,
    /// Önbellekle izleme: oynatılan yerden ileriye kesintisiz inmiş bayt.
    pub ahead_bytes: u64,
    /// Önbellekle izleme: ileriye en çok tutulabilecek bayt.
    pub ahead_cap: u64,
    /// Önbellekle izleme: önbellekte kullanılan bayt.
    pub cache_used: u64,
}

/// Cihazda duran bir torrent indirmesi (Ayarlar > İndirilenler).
#[derive(Clone, Debug, Serialize)]
pub struct Saved {
    /// Klasör adı (torrentin özeti); silerken bu verilir.
    pub id: String,
    /// İçindeki en büyük dosyanın adı.
    pub name: String,
    /// Klasörün diskte kapladığı toplam boyut.
    pub size: u64,
    /// Şu an inen ya da açık olan indirme mi.
    pub active: bool,
}

/// Önbellekle izleme ne zaman kullanılsın.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CacheMode {
    /// Cihazda filme yetecek yer yoksa.
    Auto,
    /// Her zaman, en çok bu kadar bayt (TV).
    Always(u64),
    /// Hiçbir zaman (dosya tam iner).
    Off,
}

/// Önbelleğin varsayılan boyu.
pub const CACHE_DEFAULT: u64 = 500 << 20;
/// Tam indirme için dosyanın yanında boş kalması gereken yer.
const FREE_MARGIN: u64 = 300 << 20;

/// İnerken izleme için dosyadan okunan bir parça.
pub struct StreamChunk {
    pub data: Vec<u8>,
    /// Parçanın dosyadaki başlangıcı.
    pub start: u64,
    /// Dosyanın tam boyu.
    pub total: u64,
    pub name: String,
}

pub enum StreamError {
    /// İnen bir dosya yok.
    NotReady,
    /// İstenen yer dosyanın dışında.
    OutOfRange(u64),
    /// İstenen kısım süresinde inmedi; biraz sonra yeniden denenebilir.
    Timeout,
    Failed(String),
}

/// Oynatıcının durduğu yeri gösteren imleç: indirici bu noktadan sonrasına öncelik verir.
struct Cursor {
    gen: u64,
    stream: Box<dyn tokio::io::AsyncSeek + Send + Unpin>,
}

pub enum Source {
    /// magnet:… ya da http(s) .torrent adresi
    Link(String),
    /// .torrent dosyasının içeriği
    Bytes(Vec<u8>),
}

/// Karşı tarafın seçtiği dosya; aynı dosya inisin diye.
#[derive(Clone, Debug)]
pub struct Want {
    pub name: String,
    pub size: u64,
}

struct Pending {
    torrent: Vec<u8>,
    peers: Vec<SocketAddr>,
    hash: String,
}

struct Inner {
    gen: u64,
    phase: Phase,
    title: Option<String>,
    files: Vec<FileEntry>,
    file: Option<FileEntry>,
    pending: Option<Pending>,
    handle: Option<ManagedTorrentHandle>,
    path: Option<PathBuf>,
    error: Option<String>,
    detail: Option<String>,
    mode: CacheMode,
    cache: Option<Arc<cache::CacheStore>>,
    /// Oynatıcının en son okuduğu yer (dosya içinde bayt).
    play: u64,
    plan: cache::Plan,
}

impl Inner {
    fn reset(&mut self) {
        self.phase = Phase::Idle;
        self.title = None;
        self.files.clear();
        self.file = None;
        self.pending = None;
        self.handle = None;
        self.path = None;
        self.error = None;
        self.detail = None;
        self.cache = None;
        self.play = 0;
        self.plan = cache::Plan::default();
    }
}

pub struct Engine {
    dir: PathBuf,
    dht: bool,
    /// Her torrente eklenen eşler (testte yerel kaynak için).
    extra_peers: Vec<SocketAddr>,
    /// İndirme hız sınırı, bayt/sn (testte inerken okumayı denemek için).
    limit_bps: Mutex<Option<u32>>,
    session: tokio::sync::OnceCell<Arc<Session>>,
    inner: Mutex<Inner>,
    cursor: tokio::sync::Mutex<Option<Cursor>>,
    /// Oynatıcının filmin ortasından yaptığı son okumalar: (sıra, yer).
    /// İleri sarınca eski yerde bekleyen okuma bırakılsın diye (bkz. stream_read_as).
    seeks: tokio::sync::watch::Sender<(u64, u64)>,
}

/// Dosyanın baş ve son kısmı dizin okumalarıdır (MP4 moov, MKV Cues); oynatıcı
/// açılırken oralardan aynı anda okuyabilir. Sarma yalnızca ortada sayılır.
fn mid_file(offset: u64, size: u64) -> bool {
    offset >= 4 << 20 && !near_end(offset, size)
}

/// Dosyanın son kısmı: oynatıcı dizini buradan okur, oynatılan yer sayılmaz.
fn near_end(offset: u64, size: u64) -> bool {
    offset.saturating_add((16u64 << 20).max(size / 20)) >= size
}

/// Dosyada `play`den sonrasında inmiş bayt.
fn later_bytes(h: &ManagedTorrentHandle, index: usize, play: u64) -> Option<u64> {
    let have = h.live()?.syncwatch_have()?;
    h.with_metadata(|m| {
        let f = m.file_infos.get(index)?;
        let len = m.lengths().default_piece_length() as u64;
        let (from, to) = (f.offset_in_torrent + play, f.offset_in_torrent + f.len);
        let first = from / len;
        Some(
            have.iter()
                .enumerate()
                .skip(first as usize)
                .take_while(|(i, _)| (*i as u64) * len < to)
                .filter(|(_, v)| **v)
                .map(|(i, _)| ((i as u64 + 1) * len).min(to) - ((i as u64) * len).max(from))
                .sum(),
        )
    })
    .ok()
    .flatten()
}

/// İki okuma birbirinden bu kadar uzaksa yenisi sarmadır, eskisi bırakılır.
const SEEK_GAP: u64 = 2 << 20;

fn is_video(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    VIDEO_EXT.contains(&ext.as_str())
}

impl Engine {
    /// `dir`: indirilen dosyaların duracağı klasör (uygulamanın kendi alanı).
    pub fn new(dir: PathBuf) -> Arc<Self> {
        Self::with_options(dir, true, Vec::new())
    }

    pub fn with_options(dir: PathBuf, dht: bool, extra_peers: Vec<SocketAddr>) -> Arc<Self> {
        Arc::new(Self {
            dir,
            dht,
            extra_peers,
            limit_bps: Mutex::new(None),
            session: tokio::sync::OnceCell::new(),
            cursor: tokio::sync::Mutex::new(None),
            seeks: tokio::sync::watch::channel((0, 0)).0,
            inner: Mutex::new(Inner {
                gen: 0,
                phase: Phase::Idle,
                title: None,
                files: Vec::new(),
                file: None,
                pending: None,
                handle: None,
                path: None,
                error: None,
                detail: None,
                mode: CacheMode::Auto,
                cache: None,
                play: 0,
                plan: cache::Plan::default(),
            }),
        })
    }

    /// İki motor aynı DHT/eş oturumunu paylaşsın. Sıradaki bölümü önden indiren
    /// ikinci motor böylece ev modemi için ayrı bir DHT dinleyicisi açmaz.
    /// Her motor kendi klasörüne indirir; oturum yalnızca eşleri paylaşır.
    pub async fn share_session(owner: &Arc<Self>, follower: &Arc<Self>) -> anyhow::Result<()> {
        let session = owner.session().await?;
        // Zaten kendi oturumu açılmışsa dokunma.
        let _ = follower.session.set(session);
        Ok(())
    }

    /// Sonraki indirmeler için hız sınırı koyar (test için).
    pub fn set_download_limit(&self, bps: Option<u32>) {
        *self.limit_bps.lock().unwrap() = bps;
    }

    async fn session(&self) -> anyhow::Result<Arc<Session>> {
        self.session
            .get_or_try_init(|| async {
                std::fs::create_dir_all(&self.dir)?;
                // Gerçek kullanımda (DHT açıkken) eş bulmayı hızlandıran ekler; testte
                // (DHT kapalı, yerel kaynak) internete çıkılmasın.
                let online = self.dht;
                // librqbit-dht sınırı yalnızca bu ortam değişkeninden okur.
                if std::env::var_os("DHT_QUERIES_PER_SECOND").is_none() {
                    std::env::set_var("DHT_QUERIES_PER_SECOND", DHT_QUERIES_PER_SECOND);
                }
                let make = |ipv4_only: bool, listen: bool| SessionOptions {
                    // DHT açık; bildiği düğümler klasöre yazılır ki sonraki açılışta
                    // eşler sıfırdan aranmadan hemen bulunsun.
                    dht: self.dht.then(|| librqbit::DhtSessionConfig {
                        bootstrap_addrs: None,
                        port: None,
                        persistence: Some(librqbit::dht::DhtPersistenceConfig {
                            dump_interval: None,
                            config_filename: Some(self.dir.join(DHT_FILE)),
                        }),
                    }),
                    persistence: None,
                    // Gelen bağlantıları da kabul et (TCP + uTP). Böylece yalnızca bizim
                    // ulaşabildiğimiz eşler değil, bize ulaşabilenler de veri gönderir;
                    // uTP açılınca TCP'si kapalı eşlere de bağlanılır. Modem izin verirse
                    // (UPnP) port dışarıya da açılır.
                    listen: listen.then(|| librqbit::ListenerOptions {
                        mode: librqbit::ListenerMode::TcpAndUtp,
                        listen_addr: if ipv4_only {
                            (std::net::Ipv4Addr::UNSPECIFIED, 0).into()
                        } else {
                            (std::net::Ipv6Addr::UNSPECIFIED, 0).into()
                        },
                        enable_upnp_port_forwarding: online,
                        ipv4_only,
                        ..Default::default()
                    }),
                    connect: Some(librqbit::ConnectionOptions {
                        peer_opts: Some(librqbit::PeerConnectionOptions {
                            connect_timeout: Some(CONNECT_TIMEOUT),
                            ..Default::default()
                        }),
                        max_half_open: Some(MAX_HALF_OPEN),
                        connects_per_sec: Some(CONNECTS_PER_SEC),
                        connect_burst: Some(CONNECT_BURST),
                        ..Default::default()
                    }),
                    peer_limit: Some(PEER_LIMIT),
                    // Linkte az izleyici (tracker) olsa da eş bulunsun.
                    trackers: if online { public_trackers() } else { Default::default() },
                    // Yerel ağ duyurusu (multicast) Android'de ayrı izin ister.
                    disable_local_service_discovery: true,
                    client_name_and_version: Some("SyncWatch 1.0".to_string()),
                    ipv4_only,
                    ..Default::default()
                };
                // IPv6'sız cihazlarda çift yığınlı soket açılamaz; IPv4 ile yeniden dene.
                // Dinleme hiç açılamazsa eskisi gibi yalnızca dışarı bağlan.
                let mut last = None;
                for (v4, listen) in [(false, true), (true, true), (true, false)] {
                    match Session::new_with_opts(self.dir.clone(), make(v4, listen)).await {
                        Ok(s) => return Ok(s),
                        Err(e) => last = Some(e),
                    }
                }
                Err(last.unwrap())
            })
            .await
            .cloned()
    }

    pub fn status(&self) -> Status {
        let g = self.inner.lock().unwrap();
        let mut st = Status {
            phase: g.phase,
            title: g.title.clone(),
            files: if g.phase == Phase::Choose { g.files.clone() } else { Vec::new() },
            file: g.file.clone(),
            done_bytes: 0,
            total_bytes: g.file.as_ref().map(|f| f.size).unwrap_or(0),
            speed: 0,
            peers: 0,
            error: g.error.clone(),
            detail: g.detail.clone(),
            cache_limit: g.cache.as_ref().map(|c| c.limit()).unwrap_or(0),
            ahead_bytes: 0,
            ahead_cap: 0,
            cache_used: 0,
            fetched_bytes: 0,
            later_bytes: None,
        };
        if g.cache.is_some() {
            st.ahead_bytes = g.plan.ahead;
            st.ahead_cap = g.plan.ahead_cap;
            st.cache_used = g.plan.used;
        }
        match g.phase {
            Phase::Done => st.done_bytes = st.total_bytes,
            Phase::Downloading => {
                if let Some(h) = &g.handle {
                    let s = h.stats();
                    // Yarım indirme sürdürülürken önce diskteki kısım denetlenir; o sayaç
                    // inen miktar değildir (%100'e çıkıp gerçek yüzdeye düşerdi).
                    let checking = matches!(s.state, librqbit::TorrentStatsState::Initializing { .. });
                    // Parça sınırları yüzünden toplam, dosyadan biraz büyük görünebilir.
                    if g.cache.is_some() {
                        // Önbellekte "inen" kısım: oynatılan yerden ilerideki hazır veri.
                        st.done_bytes = (g.play + g.plan.ahead).min(st.total_bytes);
                    } else if !checking && s.total_bytes > 0 && st.total_bytes > 0 {
                        let ratio = s.progress_bytes as f64 / s.total_bytes as f64;
                        st.done_bytes = ((st.total_bytes as f64) * ratio.min(1.0)) as u64;
                    }
                    if let Some(live) = s.live {
                        st.speed = (live.download_speed.mbps * 1024.0 * 1024.0) as u64;
                        st.peers = live.snapshot.peer_stats.live as usize;
                        st.fetched_bytes = live.snapshot.fetched_bytes;
                    }
                    if g.cache.is_none() && !checking {
                        st.later_bytes = g.file.as_ref().and_then(|f| later_bytes(h, f.index, g.play));
                    }
                    if let Some(e) = s.error {
                        st.detail = Some(e);
                    }
                }
            }
            _ => {}
        }
        st
    }

    fn fail(&self, gen: u64, code: &str, detail: Option<String>) {
        let mut g = self.inner.lock().unwrap();
        if g.gen != gen {
            return;
        }
        g.phase = Phase::Error;
        g.error = Some(code.to_string());
        g.detail = detail;
        g.handle = None;
    }

    /// Yeni indirme başlatır; süren bir indirme varsa bırakılır.
    pub async fn start(self: &Arc<Self>, source: Source, want: Option<Want>) {
        self.start_with(source, want, CacheMode::Auto).await
    }

    /// `start` gibi; önbellekle izlemenin ne zaman kullanılacağı da verilir.
    pub async fn start_with(self: &Arc<Self>, source: Source, want: Option<Want>, mode: CacheMode) {
        self.stop_current().await;
        let gen = {
            let mut g = self.inner.lock().unwrap();
            g.gen += 1;
            g.reset();
            g.mode = mode;
            g.phase = Phase::Meta;
            g.gen
        };
        let me = self.clone();
        tokio::spawn(async move {
            if let Err(e) = me.resolve(gen, source, want).await {
                me.fail(gen, "failed", Some(format!("{e:#}")));
            }
        });
    }

    async fn resolve(self: &Arc<Self>, gen: u64, source: Source, want: Option<Want>) -> anyhow::Result<()> {
        let session = self.session().await?;
        let add = match source {
            Source::Link(l) => AddTorrent::from_url(l),
            Source::Bytes(b) => AddTorrent::from_bytes(b),
        };
        let opts = AddTorrentOptions {
            list_only: true,
            initial_peers: Some(self.extra_peers.clone()),
            ..Default::default()
        };
        // Vazgeçilince (ya da başka torrent açılınca) arama hemen bırakılsın: yoksa
        // META_TIMEOUT dolana kadar eşlere bağlanmayı sürdürür, modem için sınırlı
        // bağlantı haklarını harcayıp yeni torrenti bekletir.
        let dropped = async {
            while self.inner.lock().unwrap().gen == gen {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        };
        let res = tokio::select! {
            r = tokio::time::timeout(META_TIMEOUT, session.add_torrent(add, Some(opts))) => r,
            _ = dropped => return Ok(()),
        };
        let res = match res {
            Err(_) => {
                self.fail(gen, "meta_timeout", None);
                return Ok(());
            }
            Ok(Err(e)) => {
                self.fail(gen, "bad_link", Some(format!("{e:#}")));
                return Ok(());
            }
            Ok(Ok(r)) => r,
        };
        let AddTorrentResponse::ListOnly(list) = res else {
            anyhow::bail!("beklenmeyen yanıt");
        };
        let title = list.info.name().map(|n| n.to_string());
        let mut videos = Vec::new();
        for (index, d) in list.info.iter_file_details().enumerate() {
            if d.attrs().padding {
                continue;
            }
            let parts: Vec<String> = d.filename.iter_components().map(|c| c.to_string()).collect();
            let name = parts.last().cloned().unwrap_or_default();
            if is_video(&name) {
                videos.push(FileEntry { index, path: parts.join("/"), name, size: d.len });
            }
        }
        let pending = Pending {
            torrent: list.torrent_bytes.to_vec(),
            peers: list.seen_peers,
            hash: list.info_hash.as_string(),
        };
        let pick = match &want {
            Some(w) => videos
                .iter()
                .find(|f| f.size == w.size && f.name == w.name)
                .or_else(|| videos.iter().find(|f| f.size == w.size))
                .or_else(|| videos.iter().find(|f| f.name == w.name))
                .map(|f| f.index),
            None => None,
        }
        // İstenen dosya bu torrentte yoksa (karşı taraf başka şey izliyor olabilir)
        // normal davran: tek video varsa onu indir, yoksa sor.
        .or_else(|| (videos.len() == 1).then(|| videos[0].index));
        {
            let mut g = self.inner.lock().unwrap();
            if g.gen != gen {
                return Ok(());
            }
            g.title = title;
            g.files = videos.clone();
            g.pending = Some(pending);
            if videos.is_empty() {
                g.phase = Phase::Error;
                g.error = Some("no_video".into());
                return Ok(());
            }
            if pick.is_none() {
                g.phase = Phase::Choose;
                return Ok(());
            }
        }
        self.download(gen, pick.unwrap()).await
    }

    /// `Choose` aşamasında kullanıcının seçtiği dosyayı indirir.
    pub async fn choose(self: &Arc<Self>, index: usize) {
        let gen = {
            let g = self.inner.lock().unwrap();
            if g.phase != Phase::Choose {
                return;
            }
            g.gen
        };
        let me = self.clone();
        tokio::spawn(async move {
            if let Err(e) = me.download(gen, index).await {
                me.fail(gen, "failed", Some(format!("{e:#}")));
            }
        });
    }

    async fn download(self: &Arc<Self>, gen: u64, index: usize) -> anyhow::Result<()> {
        let session = self.session().await?;
        let (torrent, peers, out, file, mode) = {
            let mut g = self.inner.lock().unwrap();
            if g.gen != gen {
                return Ok(());
            }
            let Some(file) = g.files.iter().find(|f| f.index == index).cloned() else {
                anyhow::bail!("dosya bulunamadı");
            };
            let Some(p) = g.pending.as_ref() else {
                anyhow::bail!("torrent bilgisi yok");
            };
            let out = self.dir.join(&p.hash);
            let mut peers = p.peers.clone();
            peers.extend(self.extra_peers.iter().copied());
            let r = (p.torrent.clone(), peers, out, file.clone(), g.mode);
            g.file = Some(file);
            g.phase = Phase::Downloading;
            r
        };
        // Başka torrentlerden kalan yarım dosyalar yer tutmasın.
        self.clean_except(Some(&out));
        std::fs::create_dir_all(&out)?;
        let store = self
            .cache_limit(mode, &out, &file)
            .map(|limit| cache::CacheStore::new(&out, limit, index));
        if store.is_some() {
            // Önbellekle izlenecek: yarım kalmış tam indirme yer tutmasın.
            if let Ok(rd) = std::fs::read_dir(&out) {
                for e in rd.flatten() {
                    let p = e.path();
                    if p.is_dir() {
                        let _ = std::fs::remove_dir_all(&p);
                    } else if e.file_name() != CACHE_FILE {
                        let _ = std::fs::remove_file(&p);
                    }
                }
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            if g.gen != gen {
                return Ok(());
            }
            g.cache = store.clone();
        }
        // Ayarlar > İndirilenler hangi videonun indiğini buradan bilir (torrent
        // seçilmeyen dosyaları da yer açmak için boş ya da yarım oluşturabiliyor).
        // Önbellekle izlemede dosya cihazda kalmaz (durunca silinir), ad yazılmaz.
        if store.is_none() {
            let _ = std::fs::write(out.join(NAME_FILE), &file.name);
        }
        let opts = AddTorrentOptions {
            storage_factory: store.as_ref().map(|s| s.factory()),
            only_files: Some(vec![index]),
            // Yarım kalan indirme kaldığı yerden sürsün.
            overwrite: true,
            output_folder: Some(out.to_string_lossy().into_owned()),
            initial_peers: Some(peers),
            ratelimits: librqbit::limits::LimitsConfig {
                upload_bps: None,
                download_bps: self.limit_bps.lock().unwrap().and_then(std::num::NonZeroU32::new),
            },
            ..Default::default()
        };
        let handle = session
            .add_torrent(AddTorrent::from_bytes(torrent), Some(opts))
            .await?
            .into_handle()
            .ok_or_else(|| anyhow::anyhow!("torrent eklenemedi"))?;
        let stale = {
            let mut g = self.inner.lock().unwrap();
            if g.gen == gen {
                g.handle = Some(handle.clone());
            }
            g.gen != gen
        };
        if stale {
            let _ = session.delete(handle.id().into(), false).await;
            if let Some(s) = &store {
                s.remove();
            }
            return Ok(());
        }
        // Disk hatasında (ör. yer bitti) librqbit torrenti kapatır ama
        // wait_until_completed hiç dönmez; hata burada yakalanır. Torrent oturumdan da
        // silinir, yoksa "Tekrar dene" aynı hatalı kaydı geri alırdı.
        if let Some(store) = store {
            // Önbellekle izleme: dosya hiç "bitmez"; pencere oynatılan yerle ilerler.
            let mut ready = false;
            let mut pace = Pace::default();
            loop {
                if self.inner.lock().unwrap().gen != gen {
                    session.ratelimits.set_download_bps(None);
                    return Ok(());
                }
                if let Some(e) = handle.stats().error {
                    session.ratelimits.set_download_bps(None);
                    let _ = session.delete(handle.id().into(), false).await;
                    anyhow::bail!(e);
                }
                ready |= self.cache_tick(&handle, &store);
                let (play, ahead, cap) = {
                    let g = self.inner.lock().unwrap();
                    (g.play, g.plan.ahead, g.plan.ahead_cap)
                };
                let limit = pace.next(play, ahead, cap);
                // Her küçük değişimde sınırlayıcı baştan kurulmasın (%20 tolerans).
                let cur = session.ratelimits.get_download_bps();
                let near = matches!((limit, cur), (Some(a), Some(b)) if (a.get() as f64 - b.get() as f64).abs() < b.get() as f64 * 0.2);
                if limit != cur && !near {
                    session.ratelimits.set_download_bps(limit);
                }
                let ms = if ready { 500 } else { 50 };
                tokio::time::sleep(Duration::from_millis(ms)).await;
            }
        }
        let done = loop {
            if let Ok(r) = tokio::time::timeout(Duration::from_secs(1), handle.wait_until_completed()).await {
                break r;
            }
            if self.inner.lock().unwrap().gen != gen {
                return Ok(());
            }
            if let Some(e) = handle.stats().error {
                break Err(anyhow::anyhow!(e));
            }
        };
        if let Err(e) = done {
            let _ = session.delete(handle.id().into(), false).await;
            return Err(e);
        }
        *self.cursor.lock().await = None;
        let path = find_file(&out, &file).ok_or_else(|| anyhow::anyhow!("inen dosya bulunamadı"))?;
        // Önce "bitti" de (inerken izleyen artık dosyadan okusun), sonra torrenti kapat.
        {
            let mut g = self.inner.lock().unwrap();
            if g.gen != gen {
                return Ok(());
            }
            g.handle = None;
            g.path = Some(path);
            g.phase = Phase::Done;
        }
        // Bitti: paylaşmayı sürdürme, dosyayı bırak.
        let _ = session.delete(handle.id().into(), false).await;
        Ok(())
    }

    async fn stop_current(&self) {
        let (handle, store) = {
            let mut g = self.inner.lock().unwrap();
            g.gen += 1;
            (g.handle.take(), g.cache.take())
        };
        *self.cursor.lock().await = None;
        if let Some(s) = self.session.get() {
            s.ratelimits.set_download_bps(None);
        }
        if let (Some(h), Some(s)) = (handle, self.session.get()) {
            let _ = s.delete(h.id().into(), false).await;
        }
        // Önbellek yalnızca izlerken işe yarar (yuvaların haritası bellekte); silinir.
        if let Some(c) = store {
            c.remove();
        }
    }

    /// Önbellekle izlenecekse önbelleğin boyu.
    fn cache_limit(&self, mode: CacheMode, out: &Path, file: &FileEntry) -> Option<u64> {
        let free = fs4::available_space(out).ok();
        // Önbellek de yer ister: boş alanın bir kısmı kalsın.
        let cap = |want: u64| match free {
            Some(f) => want.min(f.saturating_sub(150 << 20)).max(want.min(64 << 20)),
            None => want,
        };
        // Dosyanın inmiş kısmı yerini zaten kaplıyor; yalnızca kalanı için yer aranır.
        // Yoksa bitmiş ya da yarım film yeniden açılınca silinip önbelleğe geçilirdi.
        let left = {
            use fs4::FileExt;
            let have = std::fs::File::open(file_path(out, file)).and_then(|f| f.allocated_size()).unwrap_or(0);
            file.size.saturating_sub(have)
        };
        match mode {
            CacheMode::Off => None,
            CacheMode::Always(limit) => (file.size > limit).then(|| cap(limit)),
            CacheMode::Auto => match free {
                Some(f) if left > 0 && f < left.saturating_add(FREE_MARGIN) && file.size > CACHE_DEFAULT => Some(cap(CACHE_DEFAULT)),
                _ => None,
            },
        }
    }

    /// Önbellek penceresini oynatılan yere göre günceller. Pencere librqbit'e
    /// verildiyse true.
    fn cache_tick(&self, handle: &ManagedTorrentHandle, store: &cache::CacheStore) -> bool {
        let Some(live) = handle.live() else { return false };
        let Some(have) = live.syncwatch_have() else { return false };
        let play = self.inner.lock().unwrap().play;
        let Some(plan) = store.plan(play, &have) else { return false };
        if !plan.forget.is_empty() {
            let _ = live.syncwatch_forget(&plan.forget);
        }
        let changed = {
            let g = self.inner.lock().unwrap();
            g.plan.window != plan.window
        };
        let ok = !changed || live.syncwatch_set_window(Some(plan.window.clone())).is_ok();
        let mut g = self.inner.lock().unwrap();
        if g.cache.as_ref().is_some_and(|c| std::ptr::eq(c.as_ref(), store)) {
            if ok {
                g.plan = plan;
            } else {
                g.plan.ahead = plan.ahead;
            }
        }
        ok
    }

    /// İndirmeyi durdurur. `delete_files`: yarım dosya da silinsin mi.
    pub async fn cancel(&self, delete_files: bool) {
        self.stop_current().await;
        self.inner.lock().unwrap().reset();
        if delete_files {
            self.clean_except(None);
        }
    }

    /// Şu anki indirmenin klasörü (varsa).
    fn current_dir(&self) -> Option<PathBuf> {
        let g = self.inner.lock().unwrap();
        match g.phase {
            Phase::Downloading | Phase::Done => g.pending.as_ref().map(|p| self.dir.join(&p.hash)),
            _ => None,
        }
    }

    /// Cihazda duran torrent indirmeleri.
    pub fn saved(&self) -> Vec<Saved> {
        let current = self.current_dir();
        let Ok(rd) = std::fs::read_dir(&self.dir) else { return Vec::new() };
        let mut out = Vec::new();
        for e in rd.flatten() {
            let p = e.path();
            let id = e.file_name().to_string_lossy().into_owned();
            if p.is_dir() {
                let (size, biggest) = dir_summary(&p);
                if size == 0 {
                    continue;
                }
                let name = std::fs::read_to_string(p.join(NAME_FILE))
                    .ok()
                    .map(|n| n.trim().to_string())
                    .filter(|n| !n.is_empty())
                    .unwrap_or(biggest);
                out.push(Saved { active: current.as_deref() == Some(p.as_path()), id, name, size });
            } else if let Ok(m) = e.metadata() {
                out.push(Saved { id: id.clone(), name: id, size: m.len(), active: false });
            }
        }
        out.sort_by(|a, b| b.size.cmp(&a.size));
        out
    }

    /// Cihazdaki bir torrent indirmesini siler (`id`: `saved` listesindeki).
    /// O indirme şu an sürüyorsa önce durdurulur.
    pub async fn delete_saved(&self, id: &str) -> anyhow::Result<()> {
        if id.is_empty() || id == "." || id == ".." || id.contains(['/', '\\']) {
            anyhow::bail!("geçersiz ad");
        }
        let p = self.dir.join(id);
        if self.current_dir().as_deref() == Some(p.as_path()) {
            self.cancel(false).await;
        }
        if p.is_dir() {
            std::fs::remove_dir_all(&p)?;
        } else if p.exists() {
            std::fs::remove_file(&p)?;
        }
        Ok(())
    }

    fn clean_except(&self, keep: Option<&Path>) {
        let Ok(rd) = std::fs::read_dir(&self.dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if keep.is_some_and(|k| k == p) || e.file_name() == DHT_FILE {
                continue;
            }
            if p.is_dir() {
                let _ = std::fs::remove_dir_all(&p);
            } else {
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    /// İnerken izleme: dosyanın `offset`ten başlayan en fazla `max` baytını verir.
    /// O kısım henüz inmediyse en çok `wait` kadar bekler; bu sırada indirici
    /// istenen yere öncelik verir. İndirme bittiyse doğrudan dosyadan okur.
    pub async fn stream_read(self: &Arc<Self>, offset: u64, max: usize, wait: Duration) -> Result<StreamChunk, StreamError> {
        self.stream_read_as(offset, max, wait, false).await
    }

    /// `aux`: yan okuma (altyazı eşitleme, ayrı ses çözücü). Oynatılan yeri
    /// değiştirmez, indirme önceliğini oraya taşımaz; önbellekle izlerken
    /// önbellekte olmayan bir yer istenirse beklemeden "hazır değil" döner.
    /// Yoksa filmin ilerisinden okuyan yan okuma önbellek penceresini oraya
    /// kaydırır, oynatılan yerin parçaları silinir ve görüntü donar.
    pub async fn stream_read_as(self: &Arc<Self>, offset: u64, max: usize, wait: Duration, aux: bool) -> Result<StreamChunk, StreamError> {
        let (gen, phase, file, handle) = {
            let g = self.inner.lock().unwrap();
            (g.gen, g.phase, g.file.clone(), g.handle.clone())
        };
        let Some(file) = file else { return Err(StreamError::NotReady) };
        if offset >= file.size {
            return Err(StreamError::OutOfRange(file.size));
        }
        let max = max.clamp(1, 4 << 20).min((file.size - offset) as usize);
        let chunk = |data: Vec<u8>| StreamChunk { data, start: offset, total: file.size, name: file.name.clone() };
        if phase == Phase::Done {
            let me = self.clone();
            return tokio::task::spawn_blocking(move || me.read(offset, max))
                .await
                .map_err(|e| StreamError::Failed(e.to_string()))?
                .map(chunk)
                .map_err(|e| StreamError::Failed(format!("{e:#}")));
        }
        let (Phase::Downloading, Some(handle)) = (phase, handle) else {
            return Err(StreamError::NotReady);
        };
        // Önbellekle izleme: okunan yer oynatılan yerdir (sondaki dizin okuması hariç).
        let store = {
            let mut g = self.inner.lock().unwrap();
            let tail = g.cache.as_ref().and_then(|c| c.tail_start()).unwrap_or(file.size);
            let playing = if g.cache.is_some() { offset < tail || offset == 0 } else { !near_end(offset, file.size) };
            if !aux && g.gen == gen && playing {
                g.play = offset;
            }
            g.cache.clone()
        };
        if let Some(store) = &store {
            if aux {
                let have = handle.live().and_then(|l| l.syncwatch_have());
                if !have.is_some_and(|h| store.has(offset, &h)) {
                    return Err(StreamError::Timeout);
                }
            } else {
                self.cache_tick(&handle, store);
            }
        }
        let fail = |e: anyhow::Error| StreamError::Failed(format!("{e:#}"));
        // İmleci istenen yere taşı: bu istek bittikten sonra da öncelik orada kalsın.
        // Yan okuma önceliği değiştirmez.
        if !aux {
            let mut c = self.cursor.lock().await;
            if c.as_ref().map(|c| c.gen) != Some(gen) {
                *c = None;
                let s = handle.clone().stream(file.index).await.map_err(fail)?;
                *c = Some(Cursor { gen, stream: Box::new(s) });
            }
            if let Some(c) = c.as_mut() {
                let _ = c.stream.seek(std::io::SeekFrom::Start(offset)).await;
            }
        }
        // İleri/geri sarma: oynatıcı yeni yeri ister, eski istek ise hâlâ eski
        // yerin parçasını bekler (25 sn'ye kadar). O bekleyiş indirme önceliğini
        // ikiye böler, Android'de istekler sırayla karşılanıyorsa yeni yeri de
        // bekletir: görüntü donar. Ortadan yapılan her yeni okuma kendini duyurur;
        // ondan uzakta hâlâ ilk baytını bekleyen eski okuma hemen bırakılır.
        let mut seeks = (!aux && mid_file(offset, file.size)).then(|| {
            let mut me = 0;
            self.seeks.send_modify(|v| {
                v.0 += 1;
                v.1 = offset;
                me = v.0;
            });
            let rx = self.seeks.subscribe();
            (me, rx)
        });
        let superseded = async {
            let Some((me, rx)) = seeks.as_mut() else { return std::future::pending().await };
            loop {
                if rx.changed().await.is_err() {
                    return std::future::pending().await;
                }
                let (seq, at) = *rx.borrow_and_update();
                if seq > *me && at.abs_diff(offset) > SEEK_GAP {
                    return;
                }
            }
        };
        tokio::pin!(superseded);
        let mut s = handle.stream(file.index).await.map_err(fail)?;
        s.seek(std::io::SeekFrom::Start(offset)).await.map_err(|e| StreamError::Failed(e.to_string()))?;
        let mut buf = vec![0u8; max];
        let mut n = 0;
        while n < max {
            // İlk bayt için bekle; sonrasında yalnızca hazır olanı al.
            let limit = if n == 0 { wait } else { Duration::from_millis(20) };
            let read = tokio::time::timeout(limit, s.read(&mut buf[n..]));
            let got = if n == 0 {
                tokio::select! {
                    r = read => r,
                    _ = &mut superseded => return Err(StreamError::Timeout),
                }
            } else {
                read.await
            };
            match got {
                Err(_) if n == 0 => return Err(StreamError::Timeout),
                Err(_) => break,
                Ok(Err(e)) if n == 0 => {
                    // İndirme tam bu sırada bittiyse torrent kapanmış olabilir: dosyadan oku.
                    if self.inner.lock().unwrap().phase == Phase::Done {
                        return self
                            .read(offset, max)
                            .map(chunk)
                            .map_err(|e| StreamError::Failed(format!("{e:#}")));
                    }
                    return Err(StreamError::Failed(e.to_string()));
                }
                Ok(Err(_)) => break,
                Ok(Ok(0)) => break,
                Ok(Ok(r)) => n += r,
            }
        }
        buf.truncate(n);
        Ok(chunk(buf))
    }

    /// İnmiş dosyadan bir parça okur (sayfa dosyayı kendi deposuna kopyalar).
    pub fn read(&self, offset: u64, len: usize) -> anyhow::Result<Vec<u8>> {
        use std::io::{Read, Seek, SeekFrom};
        let path = {
            let g = self.inner.lock().unwrap();
            if g.phase != Phase::Done {
                anyhow::bail!("dosya hazır değil");
            }
            g.path.clone().ok_or_else(|| anyhow::anyhow!("dosya yok"))?
        };
        let mut f = std::fs::File::open(path)?;
        f.seek(SeekFrom::Start(offset))?;
        let mut buf = vec![0u8; len.min(8 << 20)];
        let mut n = 0;
        while n < buf.len() {
            let r = f.read(&mut buf[n..])?;
            if r == 0 {
                break;
            }
            n += r;
        }
        buf.truncate(n);
        Ok(buf)
    }
}

/// Klasördeki dosyaların toplam boyutu ve en büyük dosyanın adı.
fn dir_summary(root: &Path) -> (u64, String) {
    let mut total = 0u64;
    let mut best = (0u64, String::new());
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if e.file_name() == NAME_FILE {
                continue;
            } else if let Ok(m) = e.metadata() {
                total += m.len();
                if m.len() >= best.0 {
                    best = (m.len(), e.file_name().to_string_lossy().into_owned());
                }
            }
        }
    }
    (total, best.1)
}

/// Dosyanın indirme klasöründeki yeri.
fn file_path(root: &Path, file: &FileEntry) -> PathBuf {
    file.path.split('/').fold(root.to_path_buf(), |p, c| p.join(c))
}

fn find_file(root: &Path, file: &FileEntry) -> Option<PathBuf> {
    let direct = file_path(root, file);
    if std::fs::metadata(&direct).map(|m| m.len() == file.size).unwrap_or(false) {
        return Some(direct);
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).ok()?.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if e.file_name().to_string_lossy() == file.name
                && e.metadata().map(|m| m.len() == file.size).unwrap_or(false)
            {
                return Some(p);
            }
        }
    }
    None
}

/// Önbellekle izlerken indirme hızı. Önbellek ilk dakikalarda tam hızla
/// dolarken zayıf cihazlar (TV) parça doğrulama ve diske yazmayla boğuluyor,
/// görüntü takılıyordu. İleride yeterince kısım birikince hız, filmin
/// tüketildiği hızın iki katıyla sınırlanır; azalınca sınır kalkar.
///
/// Açılışta (ya da sarmadan sonra) oynatmaya yetecek kadar kısım (`early`)
/// tam hızla iner; oradan üst eşiğe kadar dolum da ölçülü yapılır (`FILL_BPS`
/// ya da bit hızının dört katı). Eskiden bu ara bölge sınırsızdı: hızlı bir
/// hatta TV, film tam açılırken saniyede 7-10 MB doğrulayıp yazıyordu.
#[derive(Default)]
struct Pace {
    last_play: u64,
    last_at: Option<std::time::Instant>,
    last_move: Option<std::time::Instant>,
    /// Oynatıcının okuduğu yerin toplam ilerlemesi ve bu sırada geçen süre
    /// (sarmalar ve uzun duraklamalar sayılmaz). Oranı filmin bit hızıdır.
    moved: f64,
    secs: f64,
    limited: bool,
}

impl Pace {
    const MIN_BPS: f64 = 1024.0 * 1024.0;
    /// Bit hızı henüz ölçülmediyken sınır.
    const START_BPS: f64 = 2.0 * 1024.0 * 1024.0;
    /// Önbellek dolarken (oynatmaya yetecek kısım indikten sonra) en düşük hız.
    const FILL_BPS: f64 = 4.0 * 1024.0 * 1024.0;

    fn rate(&self) -> Option<f64> {
        // Açılışta oynatıcı hızlıca biraz ileriyi okur; ölçüm biraz sürsün.
        (self.secs >= 45.0).then(|| self.moved / self.secs)
    }

    fn next(&mut self, play: u64, ahead: u64, cap: u64) -> Option<std::num::NonZeroU32> {
        let now = std::time::Instant::now();
        match self.last_at {
            Some(t) if now.duration_since(t).as_secs_f64() >= 2.0 => {
                let dt = now.duration_since(t).as_secs_f64();
                let d = play.wrapping_sub(self.last_play);
                if play > self.last_play && d < (64 << 20) {
                    self.moved += d as f64;
                    self.last_move = Some(now);
                }
                // Duraklatılmışken süre sayılmaz (yoksa hız düşük ölçülür).
                if self.last_move.is_some_and(|m| now.duration_since(m).as_secs_f64() < 10.0) {
                    self.secs += dt;
                }
                self.last_play = play;
                self.last_at = Some(now);
            }
            Some(_) => {}
            None => {
                self.last_play = play;
                self.last_at = Some(now);
            }
        }
        let hi = (cap / 4).clamp(48 << 20, 128 << 20).min(cap.saturating_mul(9) / 10);
        let lo = hi * 3 / 5;
        if cap == 0 || ahead < lo {
            self.limited = false;
        } else if ahead >= hi {
            self.limited = true;
        }
        let bps = if self.limited {
            match self.rate() {
                Some(r) => (r * 2.0).max(Self::MIN_BPS),
                None => Self::START_BPS,
            }
        } else {
            // Oynatmaya yetecek kısım (en az 16 MB, üst eşiğin üçte biri) tam hızla iner.
            let early = (hi / 3).max(16 << 20).min(hi);
            if cap == 0 || ahead < early {
                return None;
            }
            match self.rate() {
                Some(r) => (r * 4.0).max(Self::FILL_BPS),
                None => Self::FILL_BPS,
            }
        };
        std::num::NonZeroU32::new(bps.min(u32::MAX as f64) as u32)
    }
}

#[cfg(test)]
mod pace_tests {
    use super::Pace;

    const MB: u64 = 1 << 20;

    #[test]
    fn baslangic_ve_sarma_tam_hizla() {
        let mut p = Pace::default();
        // Önbellek yok: hiç sınır yok.
        assert_eq!(p.next(0, 200 * MB, 0), None);
        // Az kısım varken (açılış, sarma sonrası) tam hız.
        assert_eq!(p.next(0, 10 * MB, 375 * MB), None);
    }

    #[test]
    fn dolum_olculu_ust_esikte_film_hizi() {
        let mut p = Pace::default();
        let cap = 375 * MB; // hi = 93 MB, early = 31 MB
        let fill = p.next(0, 40 * MB, cap).expect("dolum sınırlı olmalı").get() as f64;
        assert_eq!(fill, Pace::FILL_BPS);
        let hi = p.next(0, 100 * MB, cap).expect("üst eşikte sınır").get() as f64;
        assert_eq!(hi, Pace::START_BPS);
        // Üst eşikten 60%'ın altına inmeden sınır sürer.
        assert!(p.next(0, 70 * MB, cap).is_some_and(|b| b.get() as f64 == Pace::START_BPS));
        // 60%'ın altına inince dolum hızına döner, early altında sınır kalkar.
        assert!(p.next(0, 50 * MB, cap).is_some_and(|b| b.get() as f64 == Pace::FILL_BPS));
        assert_eq!(p.next(0, 5 * MB, cap), None);
    }
}
