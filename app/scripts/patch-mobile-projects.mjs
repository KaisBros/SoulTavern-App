import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DARK_BG_HEX = '#04070D';
const ICON_BG_HEX = '#000000';

function walkFiles(dir, predicate, results = []) {
    if (!fs.existsSync(dir)) return results;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkFiles(fullPath, predicate, results);
        } else if (predicate(fullPath, entry.name)) {
            results.push(fullPath);
        }
    }
    return results;
}

function walkDirs(dir, predicate, results = []) {
    if (!fs.existsSync(dir)) return results;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const fullPath = path.join(dir, entry.name);
        if (predicate(fullPath, entry.name)) {
            results.push(fullPath);
        }
        walkDirs(fullPath, predicate, results);
    }
    return results;
}

function buildMainActivityKotlin(packageName) {
    return `package ${packageName}

import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : TauriActivity() {
    override val handleBackNavigation: Boolean = false
    private var activeWebView: WebView? = null
    private var pendingInstallApkFile: File? = null
    private val apkDownloadInFlight = AtomicBoolean(false)

    private fun dispatchApkUpdateEvent(
        state: String,
        percent: Int,
        downloadedBytes: Long,
        totalBytes: Long,
        detail: String,
    ) {
        val payload = JSONObject().apply {
            put("state", state)
            put("percent", percent)
            put("downloadedBytes", downloadedBytes)
            put("totalBytes", totalBytes)
            put("detail", detail)
        }
        runOnUiThread {
            runCatching {
                activeWebView?.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('st-apk-update', { detail: $payload }));",
                    null,
                )
            }
        }
    }

    private fun launchApkPackageInstaller(apkFile: File) {
        if (!apkFile.isFile || apkFile.length() < 1_000_000L) {
            dispatchApkUpdateEvent("error", 0, 0L, 0L, "Gói APK tải về không hợp lệ hoặc bị gián đoạn.")
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
            pendingInstallApkFile = apkFile
            dispatchApkUpdateEvent(
                "needs_permission",
                99,
                apkFile.length(),
                apkFile.length(),
                "Vui lòng bật cho phép cài đặt bản cập nhật từ SoulTavern rồi nhấn Quay lại để cài ngay.",
            )
            val permok = runCatching {
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:$packageName"),
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(permIntent)
                true
            }.getOrDefault(false)
            if (!permok) {
                pendingInstallApkFile = null
                dispatchApkUpdateEvent("error", 0, 0L, 0L, "Không thể mở cài đặt quyền cập nhật trên thiết bị này.")
            }
            return
        }

        pendingInstallApkFile = null
        val launched = runCatching {
            val apkUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apkFile)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(installIntent)
            true
        }.getOrDefault(false)

        if (launched) {
            dispatchApkUpdateEvent(
                "installer_launched",
                100,
                apkFile.length(),
                apkFile.length(),
                "Đã mở trình cập nhật Android. Nhấn Cập nhật để nâng cấp đè giữ nguyên dữ liệu!",
            )
        } else {
            dispatchApkUpdateEvent("error", 0, 0L, 0L, "Không thể khởi chạy trình cài đặt gói của Android.")
        }
    }

    private class AndroidBlobDownloader(private val activity: MainActivity) {
        @JavascriptInterface
        fun saveBase64File(base64Data: String, rawFileName: String, rawMimeType: String): Boolean {
            if (base64Data.isBlank() || base64Data.length > 90_000_000) return false
            return runCatching {
                val commaIdx = base64Data.indexOf(',')
                val cleanBase64 = if (base64Data.startsWith("data:") && commaIdx >= 0) {
                    base64Data.substring(commaIdx + 1)
                } else {
                    base64Data
                }
                val bytes = Base64.decode(cleanBase64, Base64.DEFAULT)
                val safeName = File(rawFileName.ifBlank { "soultavern-export" })
                    .name
                    .replace(Regex("[^a-zA-Z0-9._() -]"), "_")
                    .trim()
                    .trimStart('.')
                    .ifBlank { "soultavern-export" }
                val mime = rawMimeType.ifBlank { "application/octet-stream" }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                        put(MediaStore.MediaColumns.MIME_TYPE, mime)
                        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                        put(MediaStore.MediaColumns.IS_PENDING, 1)
                    }
                    val resolver = activity.contentResolver
                    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return@runCatching false
                    resolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                    } ?: return@runCatching false
                    values.clear()
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                } else {
                    val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                        ?: activity.filesDir
                    if (!dir.exists()) dir.mkdirs()
                    File(dir, safeName).writeBytes(bytes)
                }

                activity.runOnUiThread {
                    Toast.makeText(
                        activity.applicationContext,
                        "Đã lưu tệp: $safeName (Thư mục Tải xuống)",
                        Toast.LENGTH_LONG,
                    ).show()
                }
                true
            }.getOrDefault(false)
        }

        @JavascriptInterface
        fun openExternalUrl(rawUrl: String): Boolean {
            val clean = rawUrl.trim()
            if (!clean.startsWith("https://") && !clean.startsWith("http://")) return false
            return runCatching {
                activity.runOnUiThread {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(clean)).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    activity.startActivity(intent)
                }
                true
            }.getOrDefault(false)
        }

        @JavascriptInterface
        fun startInAppApkUpdate(arm64Url: String, armv7Url: String): Boolean {
            val prefersArm64 = (Build.SUPPORTED_ABIS ?: emptyArray()).any {
                it.contains("arm64", ignoreCase = true) || it.contains("aarch64", ignoreCase = true)
            }
            val chosenUrl = (if (prefersArm64) arm64Url.ifBlank { armv7Url } else armv7Url.ifBlank { arm64Url }).trim()
            if (!chosenUrl.startsWith("https://") && !chosenUrl.startsWith("http://")) return false
            if (!activity.apkDownloadInFlight.compareAndSet(false, true)) return true

            Thread {
                try {
                    activity.dispatchApkUpdateEvent(
                        "checking",
                        2,
                        0L,
                        0L,
                        "Đang kết nối máy chủ tải gói cập nhật Android...",
                    )
                    val updatesDir = File(activity.cacheDir, "updates")
                    if (!updatesDir.exists()) updatesDir.mkdirs()
                    val partFile = File(updatesDir, "SoulTavern_update.apk.part")
                    val finalFile = File(updatesDir, "SoulTavern_update.apk")
                    if (partFile.exists()) partFile.delete()

                    var currentUrl = chosenUrl
                    var conn: HttpURLConnection? = null
                    var redirects = 0
                    while (redirects <= 5) {
                        val candidate = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                            instanceFollowRedirects = false
                            connectTimeout = 15_000
                            readTimeout = 30_000
                            setRequestProperty("User-Agent", "SoulTavern-Android-Updater")
                            setRequestProperty("Accept", "application/octet-stream,*/*")
                        }
                        val code = candidate.responseCode
                        if (code in listOf(301, 302, 303, 307, 308)) {
                            val loc = candidate.getHeaderField("Location")?.trim().orEmpty()
                            candidate.disconnect()
                            if (loc.isBlank()) throw IllegalStateException("Redirect missing Location")
                            currentUrl = URL(URL(currentUrl), loc).toString()
                            redirects += 1
                            continue
                        }
                        conn = candidate
                        break
                    }

                    val activeConn = conn ?: throw IllegalStateException("Too many redirects")
                    try {
                        if (activeConn.responseCode !in 200..299) {
                            throw IllegalStateException("HTTP \${activeConn.responseCode}")
                        }
                        val totalBytes = activeConn.contentLengthLong.coerceAtLeast(0L)
                        var downloaded = 0L
                        var lastEmitAt = 0L
                        activeConn.inputStream.use { input ->
                            FileOutputStream(partFile).use { output ->
                                val buf = ByteArray(64 * 1024)
                                while (true) {
                                    val read = input.read(buf)
                                    if (read <= 0) break
                                    output.write(buf, 0, read)
                                    downloaded += read
                                    val now = System.currentTimeMillis()
                                    if (now - lastEmitAt >= 120L) {
                                        lastEmitAt = now
                                        val pct = if (totalBytes > 0L) {
                                            ((downloaded * 96L) / totalBytes).toInt().coerceIn(3, 96)
                                        } else {
                                            50
                                        }
                                        activity.dispatchApkUpdateEvent(
                                            "downloading",
                                            pct,
                                            downloaded,
                                            totalBytes,
                                            "Đang tải bản cập nhật APK trực tiếp trong ứng dụng...",
                                        )
                                    }
                                }
                                output.flush()
                            }
                        }

                        if (partFile.length() < 1_000_000L) {
                            throw IllegalStateException("APK size too small (\${partFile.length()} bytes)")
                        }
                        val magic = ByteArray(4)
                        val magicRead = FileInputStream(partFile).use { it.read(magic) }
                        if (
                            magicRead < 4 ||
                            magic[0] != 0x50.toByte() ||
                            magic[1] != 0x4B.toByte() ||
                            magic[2] != 0x03.toByte() ||
                            magic[3] != 0x04.toByte()
                        ) {
                            throw IllegalStateException("Invalid APK signature header")
                        }

                        if (finalFile.exists()) finalFile.delete()
                        if (!partFile.renameTo(finalFile)) {
                            partFile.copyTo(finalFile, overwrite = true)
                            partFile.delete()
                        }

                        activity.runOnUiThread {
                            activity.launchApkPackageInstaller(finalFile)
                        }
                    } finally {
                        activeConn.disconnect()
                    }
                } catch (err: Throwable) {
                    val errMsg = err.message ?: "network"
                    activity.dispatchApkUpdateEvent(
                        "error",
                        0,
                        0L,
                        0L,
                        "Tải tự động thất bại ($errMsg). Bạn có thể nhấn Tải qua trình duyệt.",
                    )
                } finally {
                    activity.apkDownloadInFlight.set(false)
                }
            }.start()
            return true
        }
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val darkBg = Color.parseColor("${DARK_BG_HEX}")
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.decorView.setBackgroundColor(darkBg)

        if (Build.VERSION.SDK_INT < 35) {
            window.statusBarColor = darkBg
            window.navigationBarColor = darkBg
        }

        val insetsController = WindowCompat.getInsetsController(window, window.decorView)
        insetsController.isAppearanceLightStatusBars = false
        insetsController.isAppearanceLightNavigationBars = false

        val rootView = findViewById<View>(android.R.id.content)
        rootView.setBackgroundColor(darkBg)

        ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, windowInsets ->
            val systemBars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(systemBars.bottom, ime.bottom)
            view.setPadding(systemBars.left, systemBars.top, systemBars.right, bottomInset)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootView)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = activeWebView
                if (wv != null && wv.canGoBack()) {
                    val history = wv.copyBackForwardList()
                    val prevUrl = if (history.currentIndex > 0) {
                        history.getItemAtIndex(history.currentIndex - 1)?.url
                    } else {
                        null
                    }
                    if (prevUrl != null && !prevUrl.contains("tauri.localhost")) {
                        wv.goBack()
                        return
                    }
                }
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
                isEnabled = true
            }
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        runCatching {
            activeWebView?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('st-app-resumed'));",
                null,
            )
        }
    }

    override fun onResume() {
        super.onResume()
        val pending = pendingInstallApkFile
        if (
            pending != null &&
            pending.isFile &&
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls())
        ) {
            pendingInstallApkFile = null
            launchApkPackageInstaller(pending)
        }
    }

    override fun onPause() {
        runCatching { CookieManager.getInstance().flush() }
        super.onPause()
    }

    override fun onStop() {
        runCatching { CookieManager.getInstance().flush() }
        super.onStop()
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        activeWebView = webView

        val darkBg = Color.parseColor("${DARK_BG_HEX}")
        webView.setBackgroundColor(darkBg)
        webView.overScrollMode = View.OVER_SCROLL_NEVER

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
        }

        webView.settings.apply {
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                offscreenPreRaster = false
            }
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }

        webView.addJavascriptInterface(AndroidBlobDownloader(this), "__STAndroidDownloader")

        webView.setDownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
            if (!url.isNullOrBlank() && (url.startsWith("https://") || url.startsWith("http://"))) {
                val enqueued = runCatching {
                    val fileName = URLUtil.guessFileName(url, contentDisposition, mimetype)
                        .ifBlank { "soultavern-download" }
                    val request = DownloadManager.Request(Uri.parse(url)).apply {
                        setTitle(fileName)
                        setDescription("SoulTavern đang tải tệp xuống")
                        if (!mimetype.isNullOrBlank()) {
                            setMimeType(mimetype)
                        }
                        val cookie = CookieManager.getInstance().getCookie(url)
                        if (!cookie.isNullOrBlank()) {
                            addRequestHeader("Cookie", cookie)
                        }
                        if (!userAgent.isNullOrBlank()) {
                            addRequestHeader("User-Agent", userAgent)
                        }
                        setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                        setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                    }
                    val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                    dm.enqueue(request)
                    Toast.makeText(
                        applicationContext,
                        "Đang tải tệp về thư mục Tải xuống: $fileName",
                        Toast.LENGTH_LONG,
                    ).show()
                    true
                }.getOrDefault(false)

                if (!enqueued) {
                    runCatching {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(intent)
                    }
                }
            }
        }
    }
}
`;
}

function patchAndroidManifestXml(xml) {
    let next = String(xml || '');

    // Idempotently ensure microphone + in-app APK update permissions for Android
    const manifestEntries = [
        '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
        '<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />',
        '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
        '<uses-feature android:name="android.hardware.microphone" android:required="false" />',
    ];
    const missingEntries = manifestEntries.filter((entry) => {
        const nameMatch = entry.match(/android:name="([^"]+)"/);
        return nameMatch ? !next.includes(nameMatch[1]) : false;
    });
    if (missingEntries.length > 0 && /<application\b/.test(next)) {
        next = next.replace(/<application\b/, `${missingEntries.join('\n    ')}\n    <application`);
    }

    // Ensure GPU hardware acceleration & largeHeap are enabled on <application> without altering usesCleartextTraffic
    next = next.replace(/<application\b([^>]*)>/, (match, attrs) => {
        let updated = match;
        if (/android:hardwareAccelerated\s*=/.test(attrs)) {
            updated = updated.replace(/android:hardwareAccelerated\s*=\s*"[^"]*"/, 'android:hardwareAccelerated="true"');
        } else {
            updated = updated.replace(/>$/, ' android:hardwareAccelerated="true">');
        }
        if (/android:largeHeap\s*=/.test(attrs)) {
            updated = updated.replace(/android:largeHeap\s*=\s*"[^"]*"/, 'android:largeHeap="true"');
        } else {
            updated = updated.replace(/>$/, ' android:largeHeap="true">');
        }
        return updated;
    });

    // Ensure main activity uses adjustResize + singleTask (so soultavern:// deep-link returns to existing WebView without wiping PKCE memory)
    next = next.replace(/<activity\b([^>]*MainActivity[^>]*?)(\s*\/)?>/s, (_match, rawAttrs, selfClosing) => {
        let attrs = rawAttrs;
        if (/android:windowSoftInputMode\s*=/.test(attrs)) {
            attrs = attrs.replace(
                /android:windowSoftInputMode\s*=\s*"[^"]*"/,
                'android:windowSoftInputMode="adjustResize"',
            );
        } else {
            attrs = `${attrs} android:windowSoftInputMode="adjustResize"`;
        }
        if (/android:launchMode\s*=/.test(attrs)) {
            attrs = attrs.replace(
                /android:launchMode\s*=\s*"[^"]*"/,
                'android:launchMode="singleTask"',
            );
        } else {
            attrs = `${attrs} android:launchMode="singleTask"`;
        }
        if (selfClosing) {
            return `<activity${attrs}>\n        </activity>`;
        }
        return `<activity${attrs}>`;
    });

    // Register soultavern:// custom deep-link scheme for instant 1-tap return after Discord App / Browser OAuth
    if (!next.includes('android:scheme="soultavern"')) {
        const deepLinkFilter = [
            '            <intent-filter>',
            '                <action android:name="android.intent.action.VIEW" />',
            '                <category android:name="android.intent.category.DEFAULT" />',
            '                <category android:name="android.intent.category.BROWSABLE" />',
            '                <data android:scheme="soultavern" />',
            '            </intent-filter>',
        ].join('\n');
        next = next.replace(/(<activity\b[^>]*MainActivity[^>]*>)/s, `$1\n${deepLinkFilter}`);
    }

    // Register FileProvider so in-app APK auto-updater can hand content:// URI to Android PackageInstaller
    if (!next.includes('androidx.core.content.FileProvider')) {
        const providerXml = [
            '        <provider',
            '            android:name="androidx.core.content.FileProvider"',
            '            android:authorities="${applicationId}.fileprovider"',
            '            android:exported="false"',
            '            android:grantUriPermissions="true">',
            '            <meta-data',
            '                android:name="android.support.FILE_PROVIDER_PATHS"',
            '                android:resource="@xml/st_file_paths" />',
            '        </provider>',
        ].join('\n');
        next = next.replace(/<\/application>/, `${providerXml}\n    </application>`);
    }

    return next;
}

function patchAndroidThemeXml(xml) {
    let next = String(xml || '');
    if (!/<style\b[^>]*>/i.test(next)) return next;

    if (/<item\s+name="android:windowBackground">[^<]*<\/item>/i.test(next)) {
        next = next.replace(
            /<item\s+name="android:windowBackground">[^<]*<\/item>/gi,
            `<item name="android:windowBackground">${DARK_BG_HEX}</item>`,
        );
    } else {
        next = next.replace(
            /(<style\b[^>]*>)/i,
            `$1\n        <item name="android:windowBackground">${DARK_BG_HEX}</item>`,
        );
    }

    return next;
}

export function patchAndroidProject(appDir) {
    const androidMainDir = path.join(appDir, 'src-tauri', 'gen', 'android', 'app', 'src', 'main');
    if (!fs.existsSync(androidMainDir)) {
        throw new Error(`Android generated project not found at: ${androidMainDir}`);
    }

    const summary = {
        mainActivityPath: '',
        manifestPath: '',
        iconsCopied: 0,
        themesPatched: 0,
        backgroundUpdated: false,
    };

    // 1. Patch MainActivity.kt (Edge-to-Edge insets, IME handling, dark system bars, WebView tuning, Back nav)
    const javaDir = path.join(androidMainDir, 'java');
    const mainActivities = walkFiles(javaDir, (_p, name) => name === 'MainActivity.kt');
    if (mainActivities.length === 0) {
        throw new Error(`MainActivity.kt not found under: ${javaDir}`);
    }
    const mainActivityPath = mainActivities[0];
    const origActivity = fs.readFileSync(mainActivityPath, 'utf8');
    const pkgMatch = origActivity.match(/^\s*package\s+([A-Za-z0-9_.]+)/m);
    const packageName = pkgMatch ? pkgMatch[1] : 'com.sillytavern.client';
    fs.writeFileSync(mainActivityPath, buildMainActivityKotlin(packageName), 'utf8');
    summary.mainActivityPath = mainActivityPath;

    // 2. Patch AndroidManifest.xml (hardwareAccelerated + adjustResize, preserving usesCleartextTraffic)
    const manifestPath = path.join(androidMainDir, 'AndroidManifest.xml');
    if (fs.existsSync(manifestPath)) {
        const origManifest = fs.readFileSync(manifestPath, 'utf8');
        const patchedManifest = patchAndroidManifestXml(origManifest);
        if (patchedManifest !== origManifest) {
            fs.writeFileSync(manifestPath, patchedManifest, 'utf8');
        }
        summary.manifestPath = manifestPath;
    }

    // 3. Copy custom SoulTavern Android mipmap icons & ensure dark adaptive icon background
    const resDir = path.join(androidMainDir, 'res');
    const iconsSrcDir = path.join(appDir, 'src-tauri', 'icons', 'android');
    if (fs.existsSync(resDir) && fs.existsSync(iconsSrcDir)) {
        for (const entry of fs.readdirSync(iconsSrcDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || !entry.name.startsWith('mipmap-')) continue;
            const srcMip = path.join(iconsSrcDir, entry.name);
            const dstMip = path.join(resDir, entry.name);
            fs.mkdirSync(dstMip, { recursive: true });
            for (const file of fs.readdirSync(srcMip, { withFileTypes: true })) {
                if (!file.isFile()) continue;
                fs.copyFileSync(path.join(srcMip, file.name), path.join(dstMip, file.name));
                summary.iconsCopied += 1;
            }
        }
    }

    if (fs.existsSync(resDir)) {
        const xmlDir = path.join(resDir, 'xml');
        fs.mkdirSync(xmlDir, { recursive: true });
        fs.writeFileSync(
            path.join(xmlDir, 'st_file_paths.xml'),
            [
                '<?xml version="1.0" encoding="utf-8"?>',
                '<paths>',
                '    <cache-path name="st_apk_updates" path="updates/" />',
                '</paths>',
                '',
            ].join('\n'),
            'utf8',
        );

        const valuesBgPath = path.join(resDir, 'values', 'ic_launcher_background.xml');
        if (fs.existsSync(valuesBgPath)) {
            fs.writeFileSync(
                valuesBgPath,
                `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${ICON_BG_HEX}</color>\n</resources>\n`,
                'utf8',
            );
            summary.backgroundUpdated = true;
        }

        const otherBgFiles = walkFiles(
            resDir,
            (fullPath, name) => name === 'ic_launcher_background.xml' && path.resolve(fullPath) !== path.resolve(valuesBgPath),
        );
        for (const file of otherBgFiles) {
            const raw = fs.readFileSync(file, 'utf8');
            const updated = raw.replace(/#[Ff]{6}/g, ICON_BG_HEX);
            if (updated !== raw) {
                fs.writeFileSync(file, updated, 'utf8');
                summary.backgroundUpdated = true;
            }
        }

        const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
        if (fs.existsSync(anydpiDir)) {
            for (const file of walkFiles(anydpiDir, (_p, name) => /^ic_launcher.*\.xml$/i.test(name))) {
                const raw = fs.readFileSync(file, 'utf8');
                const updated = raw.replace(/@drawable\/ic_launcher_foreground/g, '@mipmap/ic_launcher_foreground');
                if (updated !== raw) {
                    fs.writeFileSync(file, updated, 'utf8');
                }
            }
        }

        // 4. Patch Android theme windowBackground to dark #04070D to eliminate cold-start white flash
        const themeFiles = walkFiles(resDir, (_p, name) => name === 'themes.xml');
        for (const themeFile of themeFiles) {
            const raw = fs.readFileSync(themeFile, 'utf8');
            const updated = patchAndroidThemeXml(raw);
            if (updated !== raw) {
                fs.writeFileSync(themeFile, updated, 'utf8');
                summary.themesPatched += 1;
            }
        }
    }

    return summary;
}

function upsertPlistKey(plistXml, key, valueXml) {
    const keyBlockRe = new RegExp(
        `([ \\t]*)<key>${key}<\\/key>\\s*(?:<string>[\\s\\S]*?<\\/string>|<true\\s*\\/>|<false\\s*\\/>|<integer>[^<]*<\\/integer>)`,
        'm',
    );
    if (keyBlockRe.test(plistXml)) {
        return plistXml.replace(keyBlockRe, `$1<key>${key}</key>\n$1${valueXml}`);
    }
    const closeDictIdx = plistXml.lastIndexOf('</dict>');
    if (closeDictIdx === -1) return plistXml;
    return `${plistXml.slice(0, closeDictIdx)}\t<key>${key}</key>\n\t${valueXml}\n${plistXml.slice(closeDictIdx)}`;
}

export function patchIosProject(appDir) {
    const appleGenDir = path.join(appDir, 'src-tauri', 'gen', 'apple');
    if (!fs.existsSync(appleGenDir)) {
        throw new Error(`iOS generated project not found at: ${appleGenDir}`);
    }

    const summary = {
        iconsCopied: 0,
        infoPlistPaths: [],
    };

    // 1. Copy custom SoulTavern iOS AppIcon PNGs into AppIcon.appiconset
    const iosIconsSrcDir = path.join(appDir, 'src-tauri', 'icons', 'ios');
    const appIconDirs = walkDirs(appleGenDir, (_p, name) => name === 'AppIcon.appiconset');
    if (fs.existsSync(iosIconsSrcDir) && appIconDirs.length > 0) {
        const pngFiles = fs.readdirSync(iosIconsSrcDir).filter((f) => f.toLowerCase().endsWith('.png'));
        for (const appIconDir of appIconDirs) {
            for (const png of pngFiles) {
                fs.copyFileSync(path.join(iosIconsSrcDir, png), path.join(appIconDir, png));
                summary.iconsCopied += 1;
            }
        }
    }

    // 2. Patch iOS Info.plist for light status bar icons on dark theme & full multitasking support
    const infoPlists = walkFiles(appleGenDir, (fullPath, name) => {
        if (name !== 'Info.plist') return false;
        const rel = path.relative(appleGenDir, fullPath).replace(/\\/g, '/');
        return !/(^|\/)(build|DerivedData|Tests|UITests|\.xcodeproj)(\/|$)/i.test(rel);
    });

    for (const plistPath of infoPlists) {
        let content = fs.readFileSync(plistPath, 'utf8');
        content = upsertPlistKey(content, 'UIStatusBarStyle', '<string>UIStatusBarStyleLightContent</string>');
        content = upsertPlistKey(content, 'UIViewControllerBasedStatusBarAppearance', '<false/>');
        content = upsertPlistKey(content, 'UIRequiresFullScreen', '<false/>');
        content = upsertPlistKey(content, 'ITSAppUsesNonExemptEncryption', '<false/>');
        content = upsertPlistKey(content, 'CADisableMinimumFrameDurationOnPhone', '<true/>');
        content = upsertPlistKey(
            content,
            'NSCameraUsageDescription',
            '<string>Cho phép SoulTavern chụp ảnh hoặc quay video khi bạn chọn đính kèm trực tiếp.</string>',
        );
        content = upsertPlistKey(
            content,
            'NSMicrophoneUsageDescription',
            '<string>Cho phép SoulTavern sử dụng micro cho tính năng nhập liệu giọng nói trong cuộc trò chuyện.</string>',
        );
        content = upsertPlistKey(
            content,
            'NSPhotoLibraryUsageDescription',
            '<string>Cho phép SoulTavern chọn ảnh nhân vật, hình nền hoặc tệp đính kèm từ thư viện của bạn.</string>',
        );
        content = upsertPlistKey(
            content,
            'NSPhotoLibraryAddUsageDescription',
            '<string>Cho phép SoulTavern lưu ảnh thẻ nhân vật và tệp xuất ra thư viện của bạn.</string>',
        );
        content = upsertPlistKey(content, 'UIFileSharingEnabled', '<true/>');
        content = upsertPlistKey(content, 'LSSupportsOpeningDocumentsInPlace', '<true/>');
        if (!/<string>soultavern<\/string>/.test(content)) {
            const closeDictIdx = content.lastIndexOf('</dict>');
            if (closeDictIdx !== -1) {
                const urlTypesXml = [
                    '\t<key>CFBundleURLTypes</key>',
                    '\t<array>',
                    '\t\t<dict>',
                    '\t\t\t<key>CFBundleURLName</key>',
                    '\t\t\t<string>com.sillytavern.client</string>',
                    '\t\t\t<key>CFBundleURLSchemes</key>',
                    '\t\t\t<array>',
                    '\t\t\t\t<string>soultavern</string>',
                    '\t\t\t</array>',
                    '\t\t</dict>',
                    '\t</array>',
                    '',
                ].join('\n');
                content = `${content.slice(0, closeDictIdx)}${urlTypesXml}${content.slice(closeDictIdx)}`;
            }
        }
        fs.writeFileSync(plistPath, content, 'utf8');
        summary.infoPlistPaths.push(plistPath);
    }

    return summary;
}

const isDirectRun =
    process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
    const target = String(process.argv[2] || '').trim().toLowerCase();
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const appDir = path.resolve(__dirname, '..');

    if (target === 'android') {
        const res = patchAndroidProject(appDir);
        console.info('[patch-mobile] Android project patched:', JSON.stringify(res));
    } else if (target === 'ios') {
        const res = patchIosProject(appDir);
        console.info('[patch-mobile] iOS project patched:', JSON.stringify(res));
    } else {
        console.error('Usage: node ./scripts/patch-mobile-projects.mjs <android|ios>');
        process.exit(1);
    }
}
