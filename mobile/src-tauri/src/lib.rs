//! SyncWatch'ın Android kabuğu. Arayüzün kendisi sitede
//! (syncwatch.01burark.workers.dev) duruyor; uygulama onu açar.
//! Böylece site güncellenince uygulamayı yeniden kurmak gerekmez.

use tauri::{AppHandle, Manager, Url};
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            let handle = app.handle().clone();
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
