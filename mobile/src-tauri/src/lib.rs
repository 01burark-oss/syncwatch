//! SyncWatch'ın Android ve Windows kabuğu. Arayüzün kendisi sitede
//! (syncwatch.01burark.workers.dev) duruyor; uygulama onu açar.
//! Böylece site güncellenince uygulamayı yeniden kurmak gerekmez.

use std::sync::Arc;

use base64::Engine as _;
use syncwatch_torrent::{Engine, Source, Status, Want};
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
#[tauri::command]
async fn torrent_start(
    engine: Torrent<'_>,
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
    engine.start(source, want).await;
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
        .invoke_handler(tauri::generate_handler![
            torrent_start,
            torrent_choose,
            torrent_status,
            torrent_cancel,
            torrent_read
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            // İnen dosyalar uygulamanın kendi alanında durur; izin gerekmez.
            let dir = app.path().app_data_dir()?.join("torrent");
            app.manage(Engine::new(dir));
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
