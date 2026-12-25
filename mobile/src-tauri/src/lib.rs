//! SyncWatch'ın Android ve Windows kabuğu. Arayüzün kendisi sitede
//! (syncwatch.01burark.workers.dev) duruyor; uygulama onu açar.
//! Böylece site güncellenince uygulamayı yeniden kurmak gerekmez.

use std::sync::Arc;

use base64::Engine as _;
use syncwatch_torrent::{CacheMode, Engine, Saved, Source, Status, StreamError, Want};
use tauri::{AppHandle, Manager, State, Url};
use tauri_plugin_deep_link::DeepLinkExt;

const SITE_HOST: &str = "syncwatch.01burark.workers.dev";

/// Davet linki (…/?oda=KOD) ya da yeni bölüm bildirimi (…/?dizi=KİMLİK) geldiyse ana
/// pencereyi o adrese götür. `running`: uygulama zaten açıktı; dizi kartını sayfa
/// kendisi açar (web/bolum.js swDizi), yoksa yeniden yüklenip odadaki film kapanırdı.
fn open_invite(app: &AppHandle, urls: &[Url], running: bool) {
    let Some(url) = urls
        .iter()
        .find(|u| u.scheme() == "https" && u.host_str() == Some(SITE_HOST))
    else {
        return;
    };
    if let Some(win) = app.get_webview_window("main") {
        let show = url.query_pairs().find(|(k, _)| k == "dizi").and_then(|(_, v)| v.parse::<u64>().ok());
        if let (true, Some(id)) = (running, show) {
            let _ = win.eval(format!(
                "window.swDizi?swDizi({id}):location.assign(\"https://{SITE_HOST}/?dizi={id}\")"
            ));
            return;
        }
        let _ = win.navigate(url.clone());
    }
}

// ---------- Torrent ----------
// Site bu komutları çağırır (bkz. web/torrent.js). Yalnızca odaya yapıştırılan
// link iner; indirme bitince dosyayı sayfa parça parça okuyup kendi deposuna alır.
type Torrent<'a> = State<'a, Arc<Engine>>;

/// Sıradaki bölümü ana oynatmadan ayrı, kendi klasöründe önden indiren motor.
/// Ana motorla aynı eş/DHT oturumunu paylaşır; iki DHT dinleyicisi açılmaz.
struct Prefetch {
    main: Arc<Engine>,
    next: Arc<Engine>,
}

/// `link`: magnet ya da .torrent adresi; `data`: .torrent dosyasının içeriği (base64).
/// `cache`: önbellekle izleme (bayt; TV'de 500 MB). Verilmezse yalnızca cihazda
/// filme yetecek yer yoksa kullanılır; 0 verilirse hiç kullanılmaz.
#[tauri::command]
async fn torrent_start(
    engine: Torrent<'_>,
    link: Option<String>,
    data: Option<String>,
    want_name: Option<String>,
    want_size: Option<u64>,
    cache: Option<u64>,
) -> Result<(), String> {
    let source = match (data, link) {
        (Some(d), _) => Source::Bytes(
            base64::engine::general_purpose::STANDARD
                .decode(d.as_bytes())
                .map_err(|e| e.to_string())?,
        ),
        (None, Some(l)) => Source::Link(l),
        (None, None) => return Err("link gerekli".into()),
    };
    let want = match (want_name, want_size) {
        (Some(name), Some(size)) => Some(Want { name, size }),
        _ => None,
    };
    let mode = match cache {
        None => CacheMode::Auto,
        Some(0) => CacheMode::Off,
        Some(n) => CacheMode::Always(n),
    };
    engine.start_with(source, want, mode).await;
    Ok(())
}

#[tauri::command]
async fn torrent_choose(engine: Torrent<'_>, index: usize) -> Result<(), String> {
    engine.choose(index).await;
    Ok(())
}

#[tauri::command]
fn torrent_status(engine: Torrent<'_>) -> Status {
    engine.status()
}

#[tauri::command]
async fn torrent_cancel(engine: Torrent<'_>, delete: bool) -> Result<(), String> {
    engine.cancel(delete).await;
    Ok(())
}

/// Ayarlar > İndirilenler: cihazda duran torrent indirmeleri.
#[tauri::command]
fn torrent_saved(engine: Torrent<'_>) -> Vec<Saved> {
    engine.saved()
}

#[tauri::command]
async fn torrent_delete_saved(engine: Torrent<'_>, id: String) -> Result<(), String> {
    engine.delete_saved(&id).await.map_err(|e| e.to_string())
}

/// İnmiş dosyanın bir parçası (base64).
#[tauri::command]
async fn torrent_read(engine: Torrent<'_>, offset: u64, len: usize) -> Result<String, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        engine
            .read(offset, len)
            .map(|b| base64::engine::general_purpose::STANDARD.encode(b))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- Sıradaki bölümü önden indir ----------
// Ana torrent oynatılırken ikinci motor ayrı klasöre indirir; oynatılan akış
// bozulmaz. İndirme bitince web kopyayı okuyup cihaz depolarına alır.
#[tauri::command]
async fn torrent_prefetch_start(
    state: State<'_, Prefetch>,
    link: Option<String>,
    data: Option<String>,
    want_name: Option<String>,
    want_size: Option<u64>,
) -> Result<(), String> {
    let source = match (data, link) {
        (Some(d), _) => Source::Bytes(
            base64::engine::general_purpose::STANDARD
                .decode(d.as_bytes())
                .map_err(|e| e.to_string())?,
        ),
        (None, Some(l)) => Source::Link(l),
        (None, None) => return Err("link gerekli".into()),
    };
    let want = match (want_name, want_size) {
        (Some(name), Some(size)) => Some(Want { name, size }),
        _ => None,
    };
    Engine::share_session(&state.main, &state.next)
        .await
        .map_err(|e| e.to_string())?;
    state.next.start_with(source, want, CacheMode::Off).await;
    Ok(())
}

#[tauri::command]
fn torrent_prefetch_status(state: State<'_, Prefetch>) -> Status {
    state.next.status()
}

#[tauri::command]
async fn torrent_prefetch_choose(state: State<'_, Prefetch>, index: usize) -> Result<(), String> {
    state.next.choose(index).await;
    Ok(())
}

#[tauri::command]
async fn torrent_prefetch_cancel(state: State<'_, Prefetch>, delete: bool) -> Result<(), String> {
    state.next.cancel(delete).await;
    Ok(())
}

#[tauri::command]
async fn torrent_prefetch_read(
    state: State<'_, Prefetch>,
    offset: u64,
    len: usize,
) -> Result<String, String> {
    let engine = state.next.clone();
    tauri::async_runtime::spawn_blocking(move || {
        engine
            .read(offset, len)
            .map(|b| base64::engine::general_purpose::STANDARD.encode(b))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- İnerken izleme ----------
// Sayfadaki <video>, inmekte olan dosyayı bu özel protokolden okur:
// Android ve Windows'ta http://swstream.localhost/v . Her yanıt dosyanın en
// fazla 1 MB'lık bir parçasıdır (Range); oynatıcı devamını kendisi ister.
// İstenen kısım henüz inmediyse bir süre beklenir, indirici de oraya öncelik verir.
const STREAM_CHUNK: usize = 1024 * 1024;
const STREAM_WAIT: std::time::Duration = std::time::Duration::from_secs(25);
/// Yan okumalar (adreste `aux=1`: altyazı eşitleme, ayrı ses çözücü) kısa bekler.
/// Android'de bu protokolün istekleri sırayla karşılanabiliyor: uzun bekleyen bir
/// yan okuma videonun ve sayfanın öbür isteklerini de bekletir (uygulama donar).
const STREAM_WAIT_AUX: std::time::Duration = std::time::Duration::from_secs(3);

fn stream_mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "ts" | "m2ts" => "video/mp2t",
        "avi" => "video/x-msvideo",
        _ => "application/octet-stream",
    }
}

/// "bytes=A-B" ya da "bytes=A-" başlığından (başlangıç, istenen bitiş) çıkarır.
fn parse_range(v: Option<&str>) -> Option<(u64, Option<u64>)> {
    let Some(v) = v else { return Some((0, None)) };
    let v = v.trim().strip_prefix("bytes=")?;
    let (a, b) = v.split(',').next()?.trim().split_once('-')?;
    let start = a.trim().parse().ok()?;
    let end = match b.trim() {
        "" => None,
        e => Some(e.parse().ok()?),
    };
    Some((start, end))
}

async fn stream_response(engine: Arc<Engine>, request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    let base = || {
        Response::builder()
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, format!("https://{SITE_HOST}"))
            // Yedek oynatıcı dosyanın toplam boyutunu buradan öğrenir.
            .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range")
            .header(header::CACHE_CONTROL, "no-store")
    };
    let plain = |code: StatusCode, text: &str| base().status(code).header(header::CONTENT_TYPE, "text/plain").body(text.as_bytes().to_vec()).unwrap();
    // Sayfa, uygulamanın inerken izlemeyi desteklediğini buradan anlar.
    if request.uri().path() == "/ping" {
        return plain(StatusCode::OK, "ok");
    }
    let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    let Some((start, end)) = parse_range(range) else {
        return plain(StatusCode::BAD_REQUEST, "range");
    };
    let want = end
        .map(|e| e.saturating_sub(start).saturating_add(1))
        .unwrap_or(u64::MAX)
        .min(STREAM_CHUNK as u64) as usize;
    let aux = request.uri().query().is_some_and(|q| q.split('&').any(|kv| kv == "aux=1"));
    let wait = if aux { STREAM_WAIT_AUX } else { STREAM_WAIT };
    match engine.stream_read_as(start, want, wait, aux).await {
        Ok(c) if !c.data.is_empty() => base()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, stream_mime(&c.name))
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", c.start, c.start + c.data.len() as u64 - 1, c.total))
            .header(header::CONTENT_LENGTH, c.data.len())
            .body(c.data)
            .unwrap(),
        Ok(_) => plain(StatusCode::SERVICE_UNAVAILABLE, "empty"),
        Err(StreamError::OutOfRange(total)) => base()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .body(Vec::new())
            .unwrap(),
        Err(StreamError::NotReady) => plain(StatusCode::NOT_FOUND, "not ready"),
        Err(StreamError::Timeout) => plain(StatusCode::SERVICE_UNAVAILABLE, "timeout"),
        Err(StreamError::Failed(e)) => plain(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

// ---------- Güncelleme ----------
// CI her derlemeye kendi numarasını gömer (SYNCWATCH_BUILD). Site bunu
// /indir/windows.json ile karşılaştırıp "Yeni sürüm var" der (bkz. web/guncelle.js).
// Android sürüm numarasını Kotlin köprüsünden (SyncWatchUpdate) alır.
const BUILD: Option<&str> = option_env!("SYNCWATCH_BUILD");

#[tauri::command]
fn app_build() -> u64 {
    BUILD.and_then(|b| b.trim().parse().ok()).unwrap_or(0)
}

/// Windows: yeni kurulum dosyasını uygulama kendisi arka planda indirir
/// (update_fetch), sayfa ilerlemeyi sorar (update_status). Kullanıcı
/// "Yeniden başlat" derse kurulum sessizce çalışır ve uygulamayı yeniden
/// açar (update_install); demezse uygulama kapanırken sessizce kurulur.
#[derive(Default)]
struct UpdateState {
    /// "idle" | "down" | "ready" | "error"
    state: &'static str,
    done: u64,
    total: u64,
    /// Kurulum başlatıldı: kapanışta ikinci kez çalışmasın.
    started: bool,
}

struct Update(std::sync::Mutex<UpdateState>);

fn update_path() -> std::path::PathBuf {
    std::env::temp_dir().join("syncwatch-guncelleme.exe")
}

#[cfg(windows)]
async fn update_download(app: &AppHandle, url: &str) -> Result<(), String> {
    use std::io::Write;
    let set = |f: &dyn Fn(&mut UpdateState)| f(&mut app.state::<Update>().0.lock().unwrap());
    let mut res = reqwest::Client::new()
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let total = res.content_length().unwrap_or(0);
    set(&|s| s.total = total);
    let part = update_path().with_extension("part");
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut done = 0u64;
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        set(&|s| s.done = done);
    }
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    if total > 0 && done != total {
        return Err("eksik indi".into());
    }
    std::fs::rename(&part, update_path()).map_err(|e| e.to_string())
}

/// Yalnızca sitenin kendi kurulum dosyası indirilir.
#[tauri::command]
fn update_fetch(app: AppHandle, update: State<'_, Update>, url: String) -> Result<(), String> {
    let ok = Url::parse(&url)
        .map(|u| u.scheme() == "https" && u.host_str() == Some(SITE_HOST))
        .unwrap_or(false);
    if !ok {
        return Err("geçersiz adres".into());
    }
    if !cfg!(windows) {
        return Err("yalnızca Windows".into());
    }
    {
        let mut s = update.0.lock().unwrap();
        if s.state == "down" || s.state == "ready" {
            return Ok(());
        }
        *s = UpdateState { state: "down", ..Default::default() };
    }
    #[cfg(windows)]
    tauri::async_runtime::spawn(async move {
        let r = update_download(&app, &url).await;
        let update = app.state::<Update>();
        update.0.lock().unwrap().state = if r.is_ok() { "ready" } else { "error" };
    });
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

#[tauri::command]
fn update_status(update: State<'_, Update>) -> serde_json::Value {
    let s = update.0.lock().unwrap();
    serde_json::json!({ "state": if s.state.is_empty() { "idle" } else { s.state }, "done": s.done, "total": s.total })
}

/// İndirilen kurulumu sessiz çalıştırır. `restart`: bitince uygulamayı aç.
fn run_installer(update: &Update, restart: bool) -> Result<(), String> {
    let mut s = update.0.lock().unwrap();
    if s.state != "ready" || s.started {
        return Err("güncelleme hazır değil".into());
    }
    let mut args = vec!["/UPDATE", "/S"];
    if restart {
        args.push("/R");
    }
    std::process::Command::new(update_path())
        .args(args)
        .spawn()
        .map_err(|e| e.to_string())?;
    s.started = true;
    Ok(())
}

/// "Yeniden başlat": kurulum sessizce çalışır, uygulama kapanır ve birkaç
/// saniye sonra yeni sürümle kendiliğinden açılır. Eskisini silmeye gerek yok.
#[tauri::command]
fn update_install(app: AppHandle, update: State<'_, Update>) -> Result<(), String> {
    run_installer(&update, true)?;
    // Kurulum dosyaları değiştirebilsin diye uygulama kapanır.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        app.exit(0);
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Masaüstünde tek kopya çalışsın: iki kopya aynı indirme klasörünü bozardı.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
    }));
    builder
        .plugin(tauri_plugin_deep_link::init())
        .register_asynchronous_uri_scheme_protocol("swstream", |ctx, request, responder| {
            let engine = ctx.app_handle().state::<Arc<Engine>>().inner().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(stream_response(engine, request).await);
            });
        })
        .invoke_handler(tauri::generate_handler![
            torrent_start,
            torrent_choose,
            torrent_status,
            torrent_cancel,
            torrent_read,
            torrent_prefetch_start,
            torrent_prefetch_status,
            torrent_prefetch_choose,
            torrent_prefetch_cancel,
            torrent_prefetch_read,
            app_build,
            update_fetch,
            update_status,
            update_install,
            torrent_saved,
            torrent_delete_saved
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            // İnen dosyalar uygulamanın kendi alanında durur; izin gerekmez.
            let dir = app.path().app_data_dir()?.join("torrent");
            let main = Engine::new(dir);
            app.manage(main.clone());
            // Sıradaki bölümün ön indirmesi ayrı klasörde durur; ana indirmenin
            // "eski dosyaları temizle" adımı bu klasöre dokunmaz.
            let prefetch_dir = app.path().app_data_dir()?.join("torrent-sonraki");
            app.manage(Prefetch { main, next: Engine::new(prefetch_dir) });
            app.manage(Update(std::sync::Mutex::new(UpdateState::default())));
            // Uygulama bir davet linkiyle açıldıysa
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                open_invite(&handle, &urls, false);
            }
            // Uygulama açıkken yeni bir davet linkine dokunulursa
            let h = handle.clone();
            app.deep_link().on_open_url(move |event| open_invite(&h, &event.urls(), true));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("SyncWatch başlatılamadı")
        .run(|app, event| {
            // İndirilmiş ama kurulmamış güncelleme varsa kapanırken sessizce kurulur;
            // bir dahaki açılışta yeni sürüm gelir.
            if let tauri::RunEvent::Exit = event {
                let _ = run_installer(&app.state::<Update>(), false);
            }
        });
}
