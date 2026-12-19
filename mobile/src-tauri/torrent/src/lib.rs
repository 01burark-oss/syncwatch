//! SyncWatch'ın gömülü torrent indiricisi.
//!
//! Yalnızca kullanıcının odaya yapıştırdığı tek bir linki indirir; arama,
//! katalog ya da kalıcı paylaşım (seed) yoktur. Aynı anda tek indirme olur,
//! torrentteki dosyalardan yalnızca izlenecek video iner ve indirme bitince
//! torrent durdurulur.
//!
//! Tauri'den bağımsızdır ki masaüstünde de derlenip denenebilsin.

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

const VIDEO_EXT: &[&str] = &["mp4", "mkv", "webm", "mov", "m4v", "avi", "ts", "m2ts", "wmv", "flv", "mpg", "mpeg"];
/// İndirme klasöründe, inen videonun adını tutan dosya.
const NAME_FILE: &str = ".syncwatch-ad";
/// Magnet linkinde dosya listesi eşlerden gelir; kimse yoksa sonsuza dek beklemesin.
const META_TIMEOUT: Duration = Duration::from_secs(150);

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
    pub peers: usize,
    /// Hata kodu: meta_timeout | no_video | bad_link | failed
    pub error: Option<String>,
    pub detail: Option<String>,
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
}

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
            }),
        })
    }

    /// Sonraki indirmeler için hız sınırı koyar (test için).
    pub fn set_download_limit(&self, bps: Option<u32>) {
        *self.limit_bps.lock().unwrap() = bps;
    }

    async fn session(&self) -> anyhow::Result<Arc<Session>> {
        self.session
            .get_or_try_init(|| async {
                std::fs::create_dir_all(&self.dir)?;
                let make = |ipv4_only: bool| SessionOptions {
                    // DHT açık ama diske kaydedilmez (varsayılan klasör Android'de yok).
                    dht: self.dht.then(|| librqbit::DhtSessionConfig {
                        bootstrap_addrs: None,
                        port: None,
                        persistence: None,
                    }),
                    persistence: None,
                    // Gelen bağlantı dinlenmez; telefon yalnızca dışarı bağlanır.
                    listen: None,
                    // Yerel ağ duyurusu (multicast) Android'de ayrı izin ister.
                    disable_local_service_discovery: true,
                    client_name_and_version: Some("SyncWatch 1.0".to_string()),
                    ipv4_only,
                    ..Default::default()
                };
                // IPv6'sız cihazlarda çift yığınlı soket açılamaz; IPv4 ile yeniden dene.
                match Session::new_with_opts(self.dir.clone(), make(false)).await {
                    Ok(s) => Ok(s),
                    Err(_) => Session::new_with_opts(self.dir.clone(), make(true)).await,
                }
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
        };
        match g.phase {
            Phase::Done => st.done_bytes = st.total_bytes,
            Phase::Downloading => {
                if let Some(h) = &g.handle {
                    let s = h.stats();
                    // Parça sınırları yüzünden toplam, dosyadan biraz büyük görünebilir.
                    if s.total_bytes > 0 && st.total_bytes > 0 {
                        let ratio = s.progress_bytes as f64 / s.total_bytes as f64;
                        st.done_bytes = ((st.total_bytes as f64) * ratio.min(1.0)) as u64;
                    }
                    if let Some(live) = s.live {
                        st.speed = (live.download_speed.mbps * 1024.0 * 1024.0) as u64;
                        st.peers = live.snapshot.peer_stats.live as usize;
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
        self.stop_current().await;
        let gen = {
            let mut g = self.inner.lock().unwrap();
            g.gen += 1;
            g.reset();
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
        let res = match tokio::time::timeout(META_TIMEOUT, session.add_torrent(add, Some(opts))).await {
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
        let (torrent, peers, out, file) = {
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
            let r = (p.torrent.clone(), peers, out, file.clone());
            g.file = Some(file);
            g.phase = Phase::Downloading;
            r
        };
        // Başka torrentlerden kalan yarım dosyalar yer tutmasın.
        self.clean_except(Some(&out));
        std::fs::create_dir_all(&out)?;
        // Ayarlar > İndirilenler hangi videonun indiğini buradan bilir (torrent
        // seçilmeyen dosyaları da yer açmak için boş ya da yarım oluşturabiliyor).
        let _ = std::fs::write(out.join(NAME_FILE), &file.name);
        let opts = AddTorrentOptions {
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
            return Ok(());
        }
        handle.wait_until_completed().await?;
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
        let handle = {
            let mut g = self.inner.lock().unwrap();
            g.gen += 1;
            g.handle.take()
        };
        *self.cursor.lock().await = None;
        if let (Some(h), Some(s)) = (handle, self.session.get()) {
            let _ = s.delete(h.id().into(), false).await;
        }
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
            if keep.is_some_and(|k| k == p) {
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
        let fail = |e: anyhow::Error| StreamError::Failed(format!("{e:#}"));
        // İmleci istenen yere taşı: bu istek bittikten sonra da öncelik orada kalsın.
        {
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
        let mut s = handle.stream(file.index).await.map_err(fail)?;
        s.seek(std::io::SeekFrom::Start(offset)).await.map_err(|e| StreamError::Failed(e.to_string()))?;
        let mut buf = vec![0u8; max];
        let mut n = 0;
        while n < max {
            // İlk bayt için bekle; sonrasında yalnızca hazır olanı al.
            let limit = if n == 0 { wait } else { Duration::from_millis(20) };
            match tokio::time::timeout(limit, s.read(&mut buf[n..])).await {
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

fn find_file(root: &Path, file: &FileEntry) -> Option<PathBuf> {
    let direct = file.path.split('/').fold(root.to_path_buf(), |p, c| p.join(c));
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
