//! SyncWatch'ın Android ve Windows kabuğu. Arayüzün kendisi sitede
//! (syncwatch.01burark.workers.dev) duruyor; uygulama onu açar.
//! Böylece site güncellenince uygulamayı yeniden kurmak gerekmez.

use std::sync::Arc;

use base64::Engine as _;
use syncwatch_torrent::{CacheMode, Engine, Saved, Source, Status, StreamError, Want};
use tauri::{AppHandle, Manager, State, Url};
use tauri_plugin_deep_link::DeepLinkExt;

const SITE_HOST: &str = "syncwatch.01burark.workers.dev";

/// Davet linki (…/?oda=KOD) geldiyse ana pencereyi o adrese götür.
fn open_invite(app: &AppHandle, urls: &[Url]) {
    let Some(url) = urls
        .iter()
        .find(|u| u.scheme() == "https" && u.host_str() == Some(SITE_HOST))
    else {
        return;
    };
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.navigate(url.clone());
    }
}

// ---------- Torrent ----------
// Site bu komutları çağırır (bkz. web/torrent.js). Yalnızca odaya yapıştırılan
// link iner; indirme bitince dosyayı sayfa parça parça okuyup kendi deposuna alır.
type Torrent<'a> = State<'a, Arc<Engine>>;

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

/// Windows: sayfa yeni kurulum dosyasını sitedeki adresinden indirip parça parça
/// buraya verir (uygulamada TLS'li bir HTTP istemcisi yok), sonra kurulum çalışır.
struct Update(std::sync::Mutex<Option<std::fs::File>>);

fn update_path() -> std::path::PathBuf {
    std::env::temp_dir().join("syncwatch-guncelleme.exe")
}

#[tauri::command]
fn update_begin(update: State<'_, Update>) -> Result<(), String> {
    let file = std::fs::File::create(update_path()).map_err(|e| e.to_string())?;
    *update.0.lock().unwrap() = Some(file);
    Ok(())
}

#[tauri::command]
fn update_write(update: State<'_, Update>, data: String) -> Result<(), String> {
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| e.to_string())?;
    let mut guard = update.0.lock().unwrap();
    let file = guard.as_mut().ok_or("update_begin çağrılmadı")?;
    file.write_all(&bytes).map_err(|e| e.to_string())
}

/// Kurulumu sessiz (yalnızca ilerleme çubuğu) çalıştırır; kurulum bitince
/// uygulamayı kendisi yeniden açar (/R). Eskisini silmeye gerek yok.
#[tauri::command]
fn update_run(app: AppHandle, update: State<'_, Update>) -> Result<(), String> {
    let file = update.0.lock().unwrap().take().ok_or("update_begin çağrılmadı")?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    if !cfg!(windows) {
        return Err("yalnızca Windows".into());
    }
    std::process::Command::new(update_path())
        .args(["/UPDATE", "/P", "/R"])
        .spawn()
        .map_err(|e| e.to_string())?;
    // Kurulum dosyaları değiştirebilsin diye uygulama kapanır.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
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
            app_build,
            update_begin,
            update_write,
            update_run,
            torrent_saved,
            torrent_delete_saved
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            // İnen dosyalar uygulamanın kendi alanında durur; izin gerekmez.
            let dir = app.path().app_data_dir()?.join("torrent");
            app.manage(Engine::new(dir));
            app.manage(Update(std::sync::Mutex::new(None)));
            // Uygulama bir davet linkiyle açıldıysa
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                open_invite(&handle, &urls);
            }
            // Uygulama açıkken yeni bir davet linkine dokunulursa
            let h = handle.clone();
            app.deep_link().on_open_url(move |event| open_invite(&h, &event.urls()));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("SyncWatch başlatılamadı");
}
