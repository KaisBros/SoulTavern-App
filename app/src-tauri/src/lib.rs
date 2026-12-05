use std::time::Duration;
use tauri::plugin::TauriPlugin;
use tauri::Runtime;
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
fn open_system_browser(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }
    app.opener()
        .open_url(trimmed, None::<&str>)
        .map_err(|err| err.to_string())
}

/// Intercepts `/__tauri_launcher` navigations from the remote SillyTavern server
/// (e.g. when switching Server URL or logging out) and cleanly returns the WebView
/// to the embedded local launcher screen on all 5 OSes.
fn init_launcher_nav_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("launcher-nav")
        .on_navigation(|webview, url| {
            if url.path() == "/__tauri_launcher" {
                let logged_out = url.query().unwrap_or("").contains("logged_out=1");
                let suffix = if logged_out {
                    "index.html?logged_out=1"
                } else {
                    "index.html?settings=1"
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
