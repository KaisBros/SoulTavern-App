#[cfg_attr(not(target_os = "ios"), allow(unused_imports))]
use std::collections::HashMap;
use std::path::{Path, PathBuf};
#[cfg_attr(not(target_os = "ios"), allow(unused_imports))]
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::plugin::TauriPlugin;
use tauri::webview::{DownloadEvent, WebviewWindowBuilder};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::Emitter;
use tauri::{Manager, Runtime};
use tauri_plugin_opener::OpenerExt;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri_plugin_updater::UpdaterExt;

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn dispatch_open_external_url_main_thread<R: Runtime>(
    app: tauri::AppHandle<R>,
    target: String,
) -> Result<(), String> {
    let app_clone = app.clone();
    app.run_on_main_thread(move || {
        let _ = app_clone.opener().open_url(&target, None::<&str>);
    })
    .map_err(|err| err.to_string())
}

fn dispatch_open_external_url<R: Runtime>(app: tauri::AppHandle<R>, target: String) {
    #[cfg(target_os = "ios")]
    {
        let _ = dispatch_open_external_url_main_thread(app, target);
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
        return dispatch_open_external_url_main_thread(app, trimmed);
    }
    #[cfg(not(target_os = "ios"))]
    {
        app.opener()
            .open_url(&trimmed, None::<&str>)
            .map_err(|err| err.to_string())
    }
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowsInstallKind {
    Nsis,
    Msi,
    Portable,
}

#[cfg(target_os = "windows")]
fn is_dir_writable_probe(dir: &Path) -> bool {
    let probe = dir.join(format!(".st-upd-probe-{}.tmp", std::process::id()));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "windows")]
fn detect_windows_install_kind() -> WindowsInstallKind {
    match tauri::utils::platform::bundle_type() {
        Some(tauri::utils::config::BundleType::Nsis) => return WindowsInstallKind::Nsis,
        Some(tauri::utils::config::BundleType::Msi) => return WindowsInstallKind::Msi,
        _ => {}
    }

    let Ok(exe_path) = std::env::current_exe() else {
        return WindowsInstallKind::Nsis;
    };
    let Some(exe_dir) = exe_path.parent() else {
        return WindowsInstallKind::Nsis;
    };

    if exe_dir.join("uninstall.exe").is_file() {
        return WindowsInstallKind::Nsis;
    }

    let file_name_lower = exe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if file_name_lower.contains("portable") {
        return WindowsInstallKind::Portable;
    }

    let dir_lower = exe_dir.to_string_lossy().to_ascii_lowercase();
    for env_key in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
        if let Ok(pf) = std::env::var(env_key) {
            let pf_clean = pf.trim().to_ascii_lowercase();
            if !pf_clean.is_empty() && dir_lower.starts_with(&pf_clean) {
                return WindowsInstallKind::Msi;
            }
        }
    }

    if !is_dir_writable_probe(exe_dir) {
        return WindowsInstallKind::Msi;
    }

    WindowsInstallKind::Portable
}

#[cfg(target_os = "windows")]
fn cleanup_windows_portable_old_exe() {
    if let Ok(exe_path) = std::env::current_exe() {
        let old_bak = exe_path.with_extension("exe.old");
        if old_bak.exists() {
            let _ = std::fs::remove_file(&old_bak);
        }
    }
}

#[tauri::command]
fn get_auto_update_capability() -> serde_json::Value {
    #[cfg(target_os = "windows")]
    {
        let kind = match detect_windows_install_kind() {
            WindowsInstallKind::Nsis => "windows-nsis",
            WindowsInstallKind::Msi => "windows-msi",
            WindowsInstallKind::Portable => "windows-portable",
        };
        return serde_json::json!({
            "supported": true,
            "mode": "desktop",
            "installKind": kind,
        });
    }
    #[cfg(target_os = "macos")]
    {
        let in_readonly_dmg = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().starts_with("/Volumes/"))
            .unwrap_or(false);
        return serde_json::json!({
            "supported": !in_readonly_dmg,
            "mode": if in_readonly_dmg { "browser" } else { "desktop" },
            "installKind": if in_readonly_dmg { "macos-dmg-readonly" } else { "macos-app" },
        });
    }
    #[cfg(target_os = "linux")]
    {
        let is_appimage = std::env::var_os("APPIMAGE").is_some()
            || matches!(
                tauri::utils::platform::bundle_type(),
                Some(tauri::utils::config::BundleType::AppImage)
            );
        let (supported, install_kind) = if is_appimage {
            (true, "linux-appimage")
        } else {
            match tauri::utils::platform::bundle_type() {
                Some(tauri::utils::config::BundleType::Deb) => (true, "linux-deb"),
                Some(tauri::utils::config::BundleType::Rpm) => (true, "linux-rpm"),
                _ => (false, "linux-package"),
            }
        };
        return serde_json::json!({
            "supported": supported,
            "mode": if supported { "desktop" } else { "browser" },
            "installKind": install_kind,
        });
    }
    #[cfg(target_os = "android")]
    {
        return serde_json::json!({
            "supported": true,
            "mode": "android-apk",
            "installKind": "android-apk",
        });
    }
    #[cfg(target_os = "ios")]
    {
        return serde_json::json!({
            "supported": false,
            "mode": "browser",
            "installKind": "ios-ipa",
        });
    }
    #[cfg(not(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "linux",
        target_os = "android",
        target_os = "ios"
    )))]
    serde_json::json!({
        "supported": false,
        "mode": "browser",
        "installKind": "unknown",
    })
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn emit_desktop_update_event(
    app: &tauri::AppHandle,
    state: &str,
    percent: u32,
    downloaded_bytes: u64,
    total_bytes: u64,
    detail: &str,
) {
    let _ = app.emit(
        "st-desktop-update",
        serde_json::json!({
            "state": state,
            "percent": percent,
            "downloadedBytes": downloaded_bytes,
            "totalBytes": total_bytes,
            "detail": detail,
        }),
    );
}

#[tauri::command]
async fn perform_desktop_update(
    app: tauri::AppHandle,
    server_url: String,
) -> Result<serde_json::Value, String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (&app, &server_url);
        return Err("Desktop updater is not available on mobile platforms".to_string());
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let trimmed = server_url.trim().trim_end_matches('/').to_string();
        if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
            return Err("Invalid Gateway server URL".to_string());
        }
        let endpoint: tauri::Url = format!("{trimmed}/downloads/api/updater/latest.json")
            .parse()
            .map_err(|err| format!("Invalid updater manifest URL: {err}"))?;

        emit_desktop_update_event(
            &app,
            "checking",
            2,
            0,
            0,
            "Đang kiểm tra gói cập nhật có chữ ký số Ed25519...",
        );

        #[cfg(target_os = "windows")]
        let win_kind = detect_windows_install_kind();

        let mut builder = app
            .updater_builder()
            .endpoints(vec![endpoint])
            .map_err(|err| format!("Không thể khởi tạo trình cập nhật: {err}"))?;

        #[cfg(target_os = "windows")]
        {
            builder = match win_kind {
                WindowsInstallKind::Portable => builder.target("windows-x86_64-portable"),
                WindowsInstallKind::Msi => builder.target("windows-x86_64-msi"),
                WindowsInstallKind::Nsis => builder,
            };
        }

        let updater = builder
            .build()
            .map_err(|err| format!("Không thể cấu hình trình cập nhật: {err}"))?;

        let Some(update) = updater
            .check()
            .await
            .map_err(|err| format!("Không thể tải thông tin bản cập nhật: {err}"))?
        else {
            emit_desktop_update_event(
                &app,
                "up_to_date",
                100,
                0,
                0,
                "Ứng dụng đã ở phiên bản mới nhất.",
            );
            return Ok(serde_json::json!({
                "updated": false,
                "reason": "up_to_date",
            }));
        };

        let target_version = update.version.clone();

        #[cfg(target_os = "windows")]
        if win_kind == WindowsInstallKind::Portable {
            let mut downloaded: u64 = 0;
            let mut last_pct: u32 = 0;
            let app_dl = app.clone();
            let app_fin = app.clone();

            let verified_bytes = update
                .download(
                    move |chunk_len, content_len| {
                        downloaded += chunk_len as u64;
                        let total = content_len.unwrap_or(0);
                        let pct = if total > 0 {
                            ((downloaded.saturating_mul(95)) / total).clamp(3, 95) as u32
                        } else {
                            50
                        };
                        if pct != last_pct {
                            last_pct = pct;
                            emit_desktop_update_event(
                                &app_dl,
                                "downloading",
                                pct,
                                downloaded,
                                total,
                                "Đang tải bản Portable mới và xác thực chữ ký số...",
                            );
                        }
                    },
                    move || {
                        emit_desktop_update_event(
                            &app_fin,
                            "verifying",
                            97,
                            0,
                            0,
                            "Đã xác thực chữ ký Ed25519 thành công. Đang thay thế tệp thực thi...",
                        );
                    },
                )
                .await
                .map_err(|err| format!("Tải hoặc xác thực chữ ký bản Portable thất bại: {err}"))?;

            if verified_bytes.len() < 1_000_000 || !verified_bytes.starts_with(b"MZ") {
                return Err("Tệp Portable tải về không hợp lệ.".to_string());
            }

            let current_exe = std::env::current_exe()
                .map_err(|err| format!("Không xác định được đường dẫn tệp Portable: {err}"))?;
            let old_bak = current_exe.with_extension("exe.old");
            let _ = std::fs::remove_file(&old_bak);

            std::fs::rename(&current_exe, &old_bak).map_err(|err| {
                format!("Không thể đổi tên tệp Portable đang chạy để nâng cấp tại chỗ: {err}")
            })?;

            if let Err(write_err) = std::fs::write(&current_exe, &verified_bytes) {
                let _ = std::fs::rename(&old_bak, &current_exe);
                return Err(format!("Không thể ghi tệp Portable mới: {write_err}"));
            }

            emit_desktop_update_event(
                &app,
                "restarting",
                100,
                verified_bytes.len() as u64,
                verified_bytes.len() as u64,
                "Cập nhật hoàn tất! Đang tự khởi động lại ứng dụng...",
            );

            let _ = std::process::Command::new(&current_exe).spawn();
            let app_exit = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(250));
                app_exit.exit(0);
            });

            return Ok(serde_json::json!({
                "updated": true,
                "version": target_version,
                "installKind": "windows-portable",
            }));
        }

        let mut downloaded: u64 = 0;
        let mut last_pct: u32 = 0;
        let app_dl = app.clone();
        let app_fin = app.clone();

        update
            .download_and_install(
                move |chunk_len, content_len| {
                    downloaded += chunk_len as u64;
                    let total = content_len.unwrap_or(0);
                    let pct = if total > 0 {
                        ((downloaded.saturating_mul(94)) / total).clamp(3, 94) as u32
                    } else {
                        50
                    };
                    if pct != last_pct {
                        last_pct = pct;
                        emit_desktop_update_event(
                            &app_dl,
                            "downloading",
                            pct,
                            downloaded,
                            total,
                            "Đang tải gói cập nhật chính thức...",
                        );
                    }
                },
                move || {
                    emit_desktop_update_event(
                        &app_fin,
                        "installing",
                        97,
                        0,
                        0,
                        "Đã xác thực chữ ký số. Đang tự động cài đặt bản nâng cấp...",
                    );
                },
            )
            .await
            .map_err(|err| format!("Cài đặt tự động thất bại: {err}"))?;

        emit_desktop_update_event(
            &app,
            "restarting",
            100,
            0,
            0,
            "Cập nhật hoàn tất! Đang tự khởi động lại ứng dụng...",
        );

        let app_restart = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            app_restart.restart();
        });

        Ok(serde_json::json!({
            "updated": true,
            "version": target_version,
            "installKind": "desktop-installer",
        }))
    }
}

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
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

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn resolve_unique_download_in_dir(docs_dir: &Path, current_dest: &Path) -> (PathBuf, String) {
    let raw_name = current_dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("soultavern-export");
    let safe_name = sanitize_ios_download_name(raw_name);
    let mut candidate = docs_dir.join(&safe_name);

    let (stem, ext) = {
        let path_ref = Path::new(&safe_name);
        let stem_owned = path_ref
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("soultavern-export")
            .to_string();
        let ext_owned = path_ref
            .extension()
            .and_then(|e| e.to_str())
            .filter(|e| !e.is_empty())
            .map(|e| format!(".{e}"))
            .unwrap_or_default();
        (stem_owned, ext_owned)
    };

    let mut counter: u32 = 1;
    let mut final_name = safe_name;
    while candidate.exists() && counter < 10_000 {
        final_name = format!("{stem} ({counter}){ext}");
        candidate = docs_dir.join(&final_name);
        counter += 1;
    }
    (candidate, final_name)
}

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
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
    Some(resolve_unique_download_in_dir(&docs_dir, current_dest))
}

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn handle_ios_download_event(
    webview: &tauri::Webview,
    event: DownloadEvent<'_>,
    ios_pending_names: &Arc<Mutex<HashMap<String, String>>>,
) {
    match event {
        DownloadEvent::Requested {
            url, destination, ..
        } => {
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
            url, path, success, ..
        } => {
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
        _ => {}
    }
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
            if url.path() == "/__app_auto_update" {
                let forced = url.query().unwrap_or("").contains("force=1");
                let suffix = if forced {
                    "index.html?auto_update=1&force=1"
                } else {
                    "index.html?auto_update=1"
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
    #[cfg(target_os = "windows")]
    cleanup_windows_portable_old_exe();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(init_launcher_nav_plugin())
        .setup(|app| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;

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
                    #[cfg(target_os = "ios")]
                    handle_ios_download_event(&webview, event, &ios_pending_names);

                    #[cfg(not(target_os = "ios"))]
                    let _ = (&webview, &event);

                    true
                })
                .build()?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_system_browser,
            get_auto_update_capability,
            perform_desktop_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running SillyTavern client");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ios_download_helpers_sanitize_and_deduplicate_cleanly() {
        assert_eq!(sanitize_ios_download_name(".."), "soultavern-export");
        assert_eq!(
            sanitize_ios_download_name("character:card?.png"),
            "character_card_.png"
        );

        let tmp = std::env::temp_dir().join(format!("st-ios-dl-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).expect("create temp dir");

        let src = PathBuf::from("/tmp/Preset_v1.json");
        let (first_path, first_name) = resolve_unique_download_in_dir(&tmp, &src);
        assert_eq!(first_name, "Preset_v1.json");
        std::fs::write(&first_path, b"{}").expect("write first");

        let (second_path, second_name) = resolve_unique_download_in_dir(&tmp, &src);
        assert_eq!(second_name, "Preset_v1 (1).json");
        assert_eq!(second_path, tmp.join("Preset_v1 (1).json"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
