//! Sınırlı önbellekle izleme: video diske tam yazılmaz.
//!
//! Az yerli cihazlarda (TV) torrentin parçaları tek bir önbellek dosyasında,
//! sabit sayıda "yuva"da tutulur (ör. 500 MB). Oynatılan yerin biraz gerisi ve
//! ilerisi ile dosyanın başı ve sonu (MP4 dizini, MKV işaretleri) burada durur.
//! İzlendikçe geride kalan parçalar unutulur, yuvaları ilerideki parçalara
//! verilir. Unutulan bir yere geri sarılırsa o parça yeniden iner.
//!
//! Hangi parçaların ineceğine `plan` karar verir; librqbit'e pencere olarak
//! verilir (vendor/librqbit'teki küçük yama: `syncwatch_set_window`,
//! `syncwatch_forget`).

use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use librqbit::storage::{BoxStorageFactory, StorageFactory, StorageFactoryExt, TorrentStorage};
use librqbit::{ManagedTorrentShared, TorrentMetadata};

/// Dosyanın başından ve sonundan hep önbellekte duran kısım.
pub const HEAD_PIN: u64 = 16 << 20;
pub const TAIL_PIN: u64 = 16 << 20;

/// Önbellek dosyasının adı (indirme klasöründe).
pub const CACHE_FILE: &str = "syncwatch-onbellek.bin";

#[derive(Clone, Debug)]
struct Geo {
    piece_len: u64,
    total_pieces: u32,
    /// Her dosyanın torrent içindeki başlangıcı.
    file_starts: Vec<u64>,
    /// İzlenen dosyanın torrent içindeki yeri ve boyu.
    file_off: u64,
    file_len: u64,
    /// İzlenen dosyanın parçaları: [first, end)
    first: u32,
    end: u32,
    slots: usize,
}

impl Geo {
    fn piece_at(&self, global: u64) -> u32 {
        ((global / self.piece_len) as u32).min(self.total_pieces.saturating_sub(1))
    }
    fn pinned(&self) -> [(u32, u32); 2] {
        // Küçük önbellekte baş ve son yerin sekizde birini geçmesin.
        let cap = (self.slots as u64 * self.piece_len / 8).max(1);
        let head = HEAD_PIN.min(cap).min(self.file_len).max(1);
        let tail = TAIL_PIN.min(cap).min(self.file_len).max(1);
        let h = (self.first, self.piece_at(self.file_off + head - 1) + 1);
        let t = (self.piece_at(self.file_off + self.file_len - tail), self.end);
        [h, t]
    }
    fn is_pinned(&self, p: u32) -> bool {
        self.pinned().iter().any(|(a, b)| p >= *a && p < *b)
    }
}

struct State {
    geo: Option<Geo>,
    file: Option<Arc<File>>,
    slot_of: HashMap<u32, usize>,
    free: Vec<usize>,
    next_slot: usize,
    /// Tutulacak aralık [keep_lo, keep_hi) ve oynatılan parça.
    keep_lo: u32,
    keep_hi: u32,
    play: u32,
    /// Yer kalmadığı için atılan, librqbit'e "unut" denecek parçalar.
    lost: Vec<u32>,
}

/// Bir torrentin önbelleği. Motor ve librqbit'in depolaması aynı nesneyi paylaşır.
pub struct CacheStore {
    path: PathBuf,
    limit: u64,
    file_index: usize,
    st: Mutex<State>,
}

/// `plan` sonucu.
#[derive(Clone, Debug, Default)]
pub struct Plan {
    /// İndirilebilecek parçalar (parça sayısı uzunluğunda).
    pub window: Vec<bool>,
    /// Önbellekten atılacak, librqbit'e "unut" denecek parçalar.
    pub forget: Vec<u32>,
    /// Oynatılan yerden ileriye kesintisiz inmiş bayt.
    pub ahead: u64,
    /// İleriye en çok tutulabilecek bayt.
    pub ahead_cap: u64,
    /// Önbellekte kullanılan bayt.
    pub used: u64,
}

impl CacheStore {
    pub fn new(dir: &Path, limit: u64, file_index: usize) -> Arc<Self> {
        Arc::new(Self {
            path: dir.join(CACHE_FILE),
            limit,
            file_index,
            st: Mutex::new(State {
                geo: None,
                file: None,
                slot_of: HashMap::new(),
                free: Vec::new(),
                next_slot: 0,
                keep_lo: 0,
                keep_hi: u32::MAX,
                play: 0,
                lost: Vec::new(),
            }),
        })
    }

    /// Dosyanın sonunda sabit tutulan kısmın başı (dosya içinde bayt).
    /// Oradan okumak oynatılan yeri değiştirmez (oynatıcı dizini okuyordur).
    pub fn tail_start(&self) -> Option<u64> {
        let st = self.st.lock().unwrap();
        let g = st.geo.as_ref()?;
        let t = g.pinned()[1].0 as u64 * g.piece_len;
        Some(t.saturating_sub(g.file_off))
    }

    /// Dosyadaki `offset` baytının parçası inmiş ve önbellekte mi?
    pub fn has(&self, offset: u64, have: &[bool]) -> bool {
        let st = self.st.lock().unwrap();
        let Some(g) = st.geo.as_ref() else { return false };
        if offset >= g.file_len {
            return false;
        }
        let p = g.piece_at(g.file_off + offset);
        have.get(p as usize).copied().unwrap_or(false) && st.slot_of.contains_key(&p)
    }

    pub fn limit(&self) -> u64 {
        self.limit
    }

    pub fn factory(self: &Arc<Self>) -> BoxStorageFactory {
        CacheFactory(self.clone()).boxed()
    }

    /// Önbellek dosyasını kapatıp siler.
    pub fn remove(&self) {
        let mut st = self.st.lock().unwrap();
        st.file = None;
        st.slot_of.clear();
        st.free.clear();
        st.next_slot = 0;
        drop(st);
        let _ = std::fs::remove_file(&self.path);
    }

    fn setup(&self, metadata: &TorrentMetadata) -> anyhow::Result<()> {
        let lengths = metadata.lengths();
        let fi = metadata
            .file_infos
            .get(self.file_index)
            .ok_or_else(|| anyhow::anyhow!("dosya yok"))?;
        let piece_len = lengths.default_piece_length() as u64;
        let slots = ((self.limit / piece_len) as usize).max(8);
        let geo = Geo {
            piece_len,
            total_pieces: lengths.total_pieces(),
            file_starts: metadata.file_infos.iter().map(|f| f.offset_in_torrent).collect(),
            file_off: fi.offset_in_torrent,
            file_len: fi.len,
            first: fi.piece_range.start,
            end: fi.piece_range.end.max(fi.piece_range.start + 1),
            slots,
        };
        if let Some(d) = self.path.parent() {
            std::fs::create_dir_all(d)?;
        }
        // Her açılışta boş başlar: hangi yuvada ne olduğu yalnızca bellekte.
        let file = File::options().read(true).write(true).create(true).truncate(true).open(&self.path)?;
        let mut st = self.st.lock().unwrap();
        st.geo = Some(geo);
        st.file = Some(Arc::new(file));
        st.slot_of.clear();
        st.free.clear();
        st.next_slot = 0;
        st.lost.clear();
        Ok(())
    }

    /// Oynatılan yere (`play`: dosya içindeki bayt) göre pencereyi ve atılacak
    /// parçaları hesaplar. `have`: librqbit'in inmiş saydığı parçalar.
    pub fn plan(&self, play: u64, have: &[bool]) -> Option<Plan> {
        let mut st = self.st.lock().unwrap();
        let g = st.geo.clone()?;
        let p = g.piece_at(g.file_off + play.min(g.file_len.saturating_sub(1))).clamp(g.first, g.end - 1);
        let pins = g.pinned();
        let pinned_n: u32 = {
            let (a, b) = (pins[0], pins[1]);
            let overlap = b.0 < a.1;
            if overlap { b.1.max(a.1) - a.0 } else { (a.1 - a.0) + (b.1 - b.0) }
        };
        let slots = g.slots as u32;
        let behind = (slots / 4).max(1);
        let ahead_n = slots.saturating_sub(pinned_n + behind + 2).max(2);
        let win_hi = (p + ahead_n).min(g.end);
        let keep_lo = p.saturating_sub(behind).max(g.first);
        st.keep_lo = keep_lo;
        st.keep_hi = win_hi;
        st.play = p;

        let n = g.total_pieces as usize;
        let mut window = vec![false; n];
        for i in p..win_hi {
            window[i as usize] = true;
        }
        for (a, b) in pins {
            for i in a..b {
                window[i as usize] = true;
            }
        }
        let keep = |i: u32| (i >= keep_lo && i < win_hi) || g.is_pinned(i);

        let mut forget: Vec<u32> = std::mem::take(&mut st.lost);
        for (i, h) in have.iter().enumerate() {
            let i = i as u32;
            if *h && (!keep(i) || !st.slot_of.contains_key(&i)) && !forget.contains(&i) {
                forget.push(i);
            }
        }
        for i in &forget {
            if let Some(s) = st.slot_of.remove(i) {
                st.free.push(s);
            }
        }

        // Oynatılan yerden ileriye kesintisiz inen kısım.
        let start = g.file_off + play.min(g.file_len);
        let mut i = p;
        while i < g.end && have.get(i as usize).copied().unwrap_or(false) && !forget.contains(&i) {
            i += 1;
        }
        let reach = (i as u64 * g.piece_len).min(g.file_off + g.file_len);
        let ahead = reach.saturating_sub(start);
        let used = st.slot_of.len() as u64 * g.piece_len;
        Some(Plan { window, forget, ahead, ahead_cap: ahead_n as u64 * g.piece_len, used })
    }

    /// Yuva yoksa açar; yer kalmadıysa tutulmayacak bir parçayı atar.
    fn slot_for(&self, st: &mut State, piece: u32) -> anyhow::Result<usize> {
        if let Some(s) = st.slot_of.get(&piece) {
            return Ok(*s);
        }
        let g = st.geo.as_ref().ok_or_else(|| anyhow::anyhow!("önbellek hazır değil"))?;
        let slot = if let Some(s) = st.free.pop() {
            s
        } else if st.next_slot < g.slots {
            st.next_slot += 1;
            st.next_slot - 1
        } else {
            // Önce oynatılan yerin en gerisindeki, sonra en ilerisindeki parça.
            let (lo, hi, play) = (st.keep_lo, st.keep_hi, st.play);
            let outside = |i: u32| (i < lo || i >= hi) && !g.is_pinned(i);
            let victim = st
                .slot_of
                .keys()
                .copied()
                .filter(|i| outside(*i))
                .max_by_key(|i| if *i < play { (1, play - i) } else { (0, *i) })
                .or_else(|| {
                    st.slot_of
                        .keys()
                        .copied()
                        .filter(|i| *i > play && *i != piece && !g.is_pinned(*i))
                        .max()
                })
                .ok_or_else(|| anyhow::anyhow!("önbellekte yer yok"))?;
            let s = st.slot_of.remove(&victim).unwrap();
            st.lost.push(victim);
            s
        };
        st.slot_of.insert(piece, slot);
        Ok(slot)
    }

    fn io(&self, file_id: usize, offset: u64, len: usize, mut f: impl FnMut(&File, u64, std::ops::Range<usize>) -> std::io::Result<()>, write: bool) -> anyhow::Result<()> {
        let mut st = self.st.lock().unwrap();
        let g = st.geo.clone().ok_or_else(|| anyhow::anyhow!("önbellek hazır değil"))?;
        let file = st.file.clone().ok_or_else(|| anyhow::anyhow!("önbellek kapalı"))?;
        let base = *g.file_starts.get(file_id).ok_or_else(|| anyhow::anyhow!("dosya yok"))?;
        let mut done = 0usize;
        while done < len {
            let global = base + offset + done as u64;
            let piece = (global / g.piece_len) as u32;
            let within = global % g.piece_len;
            let n = ((g.piece_len - within) as usize).min(len - done);
            let slot = if write {
                self.slot_for(&mut st, piece)?
            } else {
                *st.slot_of.get(&piece).ok_or_else(|| anyhow::anyhow!("parça önbellekte yok: {piece}"))?
            };
            f(&file, slot as u64 * g.piece_len + within, done..done + n)?;
            done += n;
        }
        Ok(())
    }
}

#[cfg(unix)]
fn read_at(f: &File, buf: &mut [u8], off: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    f.read_exact_at(buf, off)
}
#[cfg(unix)]
fn write_at(f: &File, buf: &[u8], off: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    f.write_all_at(buf, off)
}
#[cfg(windows)]
fn read_at(f: &File, mut buf: &mut [u8], mut off: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        let n = f.seek_read(buf, off)?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        buf = &mut buf[n..];
        off += n as u64;
    }
    Ok(())
}
#[cfg(windows)]
fn write_at(f: &File, mut buf: &[u8], mut off: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        let n = f.seek_write(buf, off)?;
        buf = &buf[n..];
        off += n as u64;
    }
    Ok(())
}

#[derive(Clone)]
struct CacheFactory(Arc<CacheStore>);

impl StorageFactory for CacheFactory {
    type Storage = CacheStorage;

    fn create(&self, _shared: &ManagedTorrentShared, metadata: &TorrentMetadata) -> anyhow::Result<CacheStorage> {
        self.0.setup(metadata)?;
        Ok(CacheStorage(self.0.clone()))
    }

    fn clone_box(&self) -> BoxStorageFactory {
        self.clone().boxed()
    }
}

struct CacheStorage(Arc<CacheStore>);

impl TorrentStorage for CacheStorage {
    fn init(&mut self, _shared: &ManagedTorrentShared, _metadata: &TorrentMetadata) -> anyhow::Result<()> {
        Ok(())
    }

    fn pread_exact(&self, file_id: usize, offset: u64, buf: &mut [u8]) -> anyhow::Result<()> {
        let len = buf.len();
        self.0.io(file_id, offset, len, |f, off, r| read_at(f, &mut buf[r], off), false)
    }

    fn pwrite_all(&self, file_id: usize, offset: u64, buf: &[u8]) -> anyhow::Result<()> {
        self.0.io(file_id, offset, buf.len(), |f, off, r| write_at(f, &buf[r], off), true)
    }

    fn remove_file(&self, _file_id: usize, _filename: &Path) -> anyhow::Result<()> {
        Ok(())
    }

    fn remove_directory_if_empty(&self, _path: &Path) -> anyhow::Result<()> {
        Ok(())
    }

    fn ensure_file_length(&self, _file_id: usize, _length: u64) -> anyhow::Result<()> {
        Ok(())
    }

    fn take(&self) -> anyhow::Result<Box<dyn TorrentStorage>> {
        Ok(Box::new(CacheStorage(self.0.clone())))
    }
}
