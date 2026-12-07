#[cfg(target_os = "ios")]
use std::collections::HashMap;
#[cfg(target_os = "ios")]
use std::path::{Path, PathBuf};
#[cfg(target_os = "ios")]
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::plugin::TauriPlugin;
use tauri::webview::{DownloadEvent, WebviewWindowBuilder};
use tauri::{Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

fn dispatch_open_external_url<R: Runtime>(app: tauri::AppHandle<R>, target: String) {
    #[cfg(target_os = "ios")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = app_clone.opener().open_url(&target, None::<&str>);
        });
    }
    #[cfg(not(target_os = "ios"))]
    {
        // Spawn off the WebView UI thread: on Android, `shouldOverrideUrlLoading` runs on
        // the Main UI thread while `opener().open_url()` dispatches through `MainPipe` and
        // awaits the UI Looper, so calling it synchronously would self-deadlock.
        std::thread::spawn(move || {
            let _ = app.opener().open_url(&target, None::<&str>);
        });
    }
}

#[tauri::command]
async fn open_system_browser(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }
    #[cfg(target_os = "ios")]
    {
        let app_clone = app.clone();
        return app
            .run_on_main_thread(move || {
                let _ = app_clone.opener().open_url(&trimmed, None::<&str>);
            })
            .map_err(|err| err.to_string());
    }
    #[cfg(not(target_os = "ios"))]
    {
        app.opener()
            .open_url(&trimmed, None::<&str>)
            .map_err(|err| err.to_string())
    }
}

#[cfg(target_os = "ios")]
fn sanitize_ios_download_name(raw_name: &str) -> String {
    let base = Path::new(raw_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("soultavern-export");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ' | '(' | ')') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.');
    if trimmed.is_empty() {
        "soultavern-export".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(target_os = "ios")]
fn resolve_ios_download_destination(
    app: &tauri::AppHandle,
    current_dest: &Path,
) -> Option<(PathBuf, String)> {
    let docs_dir = app
        .path()
        .document_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .ok()?;
    let _ = std::fs::create_dir_all(&docs_dir);

    let raw_name = current_dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("soultavern-export");
    let safe_name = sanitize_ios_download_name(raw_name);
    let mut candidate = docs_dir.join(&safe_name);

    let path_ref = Path::new(&safe_name);
    let stem = path_ref
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("soultavern-export");
    let ext = path_ref
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| !e.is_empty())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();

    let mut counter: u32 = 1;
    let mut final_name = safe_name;
    while candidate.exists() && counter < 10_000 {
        final_name = format!("{stem} ({counter}){ext}");
        candidate = docs_dir.join(&final_name);
        counter += 1;
    }
    Some((candidate, final_name))
}

/// Intercepts special remote gateway routes inside the WebView:
/// - `/__tauri_launcher`: cleanly returns the WebView to the locked embedded
///   local launcher screen on all 5 OSes (e.g. on logout or reconnect).
/// - `/__app_open_external?url=...`: explicitly opens a user-tapped external
///   http/https link in the system browser without interfering with embedded
///   subframe iframes inside SillyTavern character cards.
/// - `/downloads` and `/downloads/*`: opens the URL in the user's external
///   system browser (Chrome / Edge / Safari) so installers download natively
///   instead of being silently dropped by the embedded WebView.
fn init_launcher_nav_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("launcher-nav")
        .on_navigation(|webview, url| {
            if url.scheme() == "soultavern" {
                return false;
            }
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
            if url.path() == "/__app_open_external" {
                if let Some((_, raw_target)) = url.query_pairs().find(|(k, _)| k == "url") {
                    let target = raw_target.trim().to_string();
                    if target.starts_with("http://") || target.starts_with("https://") {
                        dispatch_open_external_url(webview.app_handle().clone(), target);
                    }
                }
                return false;
            }
            if (url.scheme() == "http" || url.scheme() == "https")
                && (url.path() == "/downloads" || url.path().starts_with("/downloads/"))
            {
                dispatch_open_external_url(webview.app_handle().clone(), url.as_str().to_string());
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
        .setup(|app| {
            let win_cfg = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or_else(|| std::io::Error::other("missing main window config"))?;

            #[cfg(target_os = "ios")]
            let ios_pending_names: Arc<Mutex<HashMap<String, String>>> =
                Arc::new(Mutex::new(HashMap::new()));

            let builder = WebviewWindowBuilder::from_config(app.handle(), &win_cfg)?;
            builder
                .on_download(move |webview, event| {
                    #[cfg(not(target_os = "ios"))]
                    let _ = &webview;

                    match event {
                        DownloadEvent::Requested {
                            #[cfg(target_os = "ios")]
                            url,
                            #[cfg(target_os = "ios")]
                            destination,
                            ..
                        } => {
                            #[cfg(target_os = "ios")]
                            if let Some((target_path, final_name)) =
                                resolve_ios_download_destination(webview.app_handle(), destination)
                            {
                                *destination = target_path;
                                if let Ok(mut map) = ios_pending_names.lock() {
                                    map.insert(url.as_str().to_string(), final_name);
                                }
                            }
                        }
                        DownloadEvent::Finished {
                            #[cfg(target_os = "ios")]
                            url,
                            #[cfg(target_os = "ios")]
                            path,
                            #[cfg(target_os = "ios")]
                            success,
                            ..
                        } => {
                            #[cfg(target_os = "ios")]
                            {
                                let tracked = ios_pending_names
                                    .lock()
                                    .ok()
                                    .and_then(|mut map| map.remove(url.as_str()));
                                if success {
                                    let file_name = tracked
                                        .or_else(|| {
                                            path.as_ref()
                                                .and_then(|p| p.file_name())
                                                .and_then(|n| n.to_str())
                                                .map(|s| s.to_string())
                                        })
                                        .unwrap_or_else(|| "soultavern-export".to_string());
                                    if let Ok(escaped) = serde_json::to_string(&file_name) {
                                        let js = format!(
                                            "window.dispatchEvent(new CustomEvent('st-native-download-done', {{ detail: {{ fileName: {escaped} }} }}));"
                                        );
                                        let _ = webview.eval(&js);
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                    true
                })
                .build()?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![open_system_browser])
        .run(tauri::generate_context!())
        .expect("error while running SillyTavern client");
}
