use std::time::Duration;
use tauri::plugin::TauriPlugin;
use tauri::{Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
async fn open_system_browser(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }
    app.opener()
        .open_url(&trimmed, None::<&str>)
        .map_err(|err| err.to_string())
}

/// Intercepts special remote gateway routes inside the WebView:
/// - `/__tauri_launcher`: cleanly returns the WebView to the locked embedded
///   local launcher screen on all 5 OSes (e.g. on logout or reconnect).
/// - `/downloads` and `/downloads/*`: opens the URL in the user's external
///   system browser (Chrome / Edge / Safari) so installers download natively
///   instead of being silently dropped by the embedded WebView.
fn init_launcher_nav_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("launcher-nav")
        .on_navigation(|webview, url| {
            if url.path() == "/__tauri_launcher" {
                let logged_out = url.query().unwrap_or("").contains("logged_out=1");
                let suffix = if logged_out {
                    "index.html?logged_out=1"
                } else {
                    "index.html?reconnect=1"
                };
                let local_origin = if cfg!(windows) || cfg!(target_os = "android") {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                };
                if let Ok(target_url) = format!("{local_origin}/{suffix}").parse() {
                    let wv = webview.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(25));
                        let _ = wv.navigate(target_url);
                    });
                }
                return false;
            }
            if (url.scheme() == "http" || url.scheme() == "https")
                && (url.path() == "/downloads" || url.path().starts_with("/downloads/"))
            {
                // Spawn off the WebView UI thread: on Android, `shouldOverrideUrlLoading` runs on
                // the Main UI thread while `opener().open_url()` dispatches through `MainPipe` and
                // awaits the UI Looper, so calling it synchronously would self-deadlock.
                let app = webview.app_handle().clone();
                let target = url.as_str().to_string();
                std::thread::spawn(move || {
                    let _ = app.opener().open_url(&target, None::<&str>);
                });
                return false;
            }
            true
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(init_launcher_nav_plugin())
        .invoke_handler(tauri::generate_handler![open_system_browser])
        .run(tauri::generate_context!())
        .expect("error while running SillyTavern client");
}
