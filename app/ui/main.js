const LEGACY_STORAGE_SERVER_URL = 'st_tauri_server_url_v1';
const STORAGE_AUTOCONNECT = 'st_tauri_autoconnect_v1';
const STORAGE_LAST_HEALTHY_SERVER = 'st_tauri_healthy_server_v1';
const PRIMARY_HEAD_START_MS = 400;
const PROBE_TIMEOUT_MS = 4500;

const DEFAULT_SERVER_URL = normalizeServerUrl(
    window.__ST_DEFAULT_SERVER_URL__ || 'http://localhost:3000',
);
const FALLBACK_SERVER_URLS = Object.freeze(
    Array.from(
        new Set(
            (Array.isArray(window.__ST_FALLBACK_SERVER_URLS__)
                ? window.__ST_FALLBACK_SERVER_URLS__
                : String(window.__ST_FALLBACK_SERVER_URLS__ || '').split(/[\s,;]+/))
                .map(normalizeServerUrl)
                .filter((u) => u && u !== DEFAULT_SERVER_URL),
        ),
    ),
);
const OFFICIAL_SERVER_URLS = Object.freeze(
    Array.from(new Set([DEFAULT_SERVER_URL, ...FALLBACK_SERVER_URLS].filter(Boolean))),
);
const OFFICIAL_SERVER_SET = new Set(OFFICIAL_SERVER_URLS);

const BRAND_NAME = String(window.__ST_BRAND_NAME__ || 'SillyTavern').trim() || 'SillyTavern';
const CLIENT_VERSION = String(window.__ST_CLIENT_VERSION__ || '1.1.3').trim() || '1.1.3';
const IS_IOS_DEVICE = /iPhone|iPad|iPod/i.test(String(navigator.userAgent || ''));

const ERROR_LABELS = {
    account_locked: 'Tài khoản Discord của bạn hiện đang bị khóa. Vui lòng xem thời hạn và lý do trên cửa sổ trình duyệt.',
    not_in_guild: 'Tài khoản Discord của bạn không nằm trong Server Discord được cấp phép.',
    not_in_role: 'Tài khoản Discord của bạn chưa có Role yêu cầu trong Server Discord.',
    registration_code_required: 'Tài khoản Discord này chưa đăng ký trên hệ thống. Vui lòng nhập Mã Đăng Ký rồi thử lại.',
    registration_code_invalid: 'Mã Đăng Ký không chính xác. Nếu bạn đã có tài khoản, hãy xóa trống ô Mã Đăng Ký.',
    registration_code_expired: 'Mã Đăng Ký này đã hết hạn sử dụng. Vui lòng liên hệ Quản trị viên để nhận mã mới.',
    registration_code_exhausted: 'Mã Đăng Ký này đã hết số lượt sử dụng cho phép.',
    registration_code_disabled: 'Mã Đăng Ký này hiện đang tạm khóa bởi Quản trị viên.',
    oauth_cancelled: 'Bạn đã hủy xác thực Discord trên trình duyệt.',
    rate_limited: 'Nhập sai mã đăng ký quá nhiều lần. Vui lòng thử lại sau ít phút.',
    service_unavailable: 'Máy chủ nội bộ hiện đang bận hoặc khởi động lại.',
};

function parseSemver(ver) {
    const m = String(ver || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isForcedVersion(ver) {
    return /^v?\d+\.\d+\.\d+(?:[-_.]?[fF])(?:\b|$)/.test(String(ver || '').trim());
}

function isNewerVersion(remoteVer, currentVer) {
    const r = parseSemver(remoteVer);
    const c = parseSemver(currentVer);
    if (!r || !c) return false;
    for (let i = 0; i < 3; i += 1) {
        if (r[i] > c[i]) return true;
        if (r[i] < c[i]) return false;
    }
    return false;
}

function normalizeServerUrl(raw) {
    let val = String(raw || '').trim();
    if (!val) return '';
    if (!/^https?:\/\//i.test(val)) {
        const isLocal = /^(localhost|127\.0\.0\.1|192\.168\.|10\.)/i.test(val);
        val = `${isLocal ? 'http' : 'https'}://${val}`;
    }
    try {
        const parsed = new URL(val);
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return '';
    }
}

function isAllowedOfficialServerUrl(raw) {
    const normalized = normalizeServerUrl(raw);
    return Boolean(normalized && OFFICIAL_SERVER_SET.has(normalized));
}

function isTrustedTargetUrl(fullUrl) {
    try {
        const origin = new URL(fullUrl).origin;
        return OFFICIAL_SERVER_SET.has(origin);
    } catch {
        return false;
    }
}

function isTrustedExternalOpenUrl(fullUrl) {
    return isTrustedTargetUrl(fullUrl);
}

function purgeUntrustedStorage() {
    try {
        localStorage.removeItem(LEGACY_STORAGE_SERVER_URL);
        const savedAuto = localStorage.getItem(STORAGE_AUTOCONNECT);
        if (savedAuto !== null && !isAllowedOfficialServerUrl(savedAuto)) {
            localStorage.removeItem(STORAGE_AUTOCONNECT);
        }
        const savedHealthy = localStorage.getItem(STORAGE_LAST_HEALTHY_SERVER);
        if (savedHealthy !== null && !isAllowedOfficialServerUrl(savedHealthy)) {
            localStorage.removeItem(STORAGE_LAST_HEALTHY_SERVER);
        }
    } catch {}
}

let activeServerUrl = DEFAULT_SERVER_URL;

function getActiveServerUrl() {
    if (activeServerUrl && OFFICIAL_SERVER_SET.has(activeServerUrl)) {
        return activeServerUrl;
    }
    return DEFAULT_SERVER_URL;
}

function getCandidateServerUrls() {
    try {
        const lastHealthy = normalizeServerUrl(localStorage.getItem(STORAGE_LAST_HEALTHY_SERVER) || '');
        if (lastHealthy && OFFICIAL_SERVER_SET.has(lastHealthy)) {
            return [lastHealthy, ...OFFICIAL_SERVER_URLS.filter((u) => u !== lastHealthy)];
        }
    } catch {}
    return [...OFFICIAL_SERVER_URLS];
}

function getSavedAutoConnectTarget() {
    try {
        const saved = normalizeServerUrl(localStorage.getItem(STORAGE_AUTOCONNECT) || '');
        if (saved && OFFICIAL_SERVER_SET.has(saved)) {
            return saved;
        }
        if (saved) {
            localStorage.removeItem(STORAGE_AUTOCONNECT);
        }
        return '';
    } catch {
        return '';
    }
}

function buildDirectAppEnterUrl(serverUrl) {
    return `${serverUrl}/?app_client=1&app_ver=${encodeURIComponent(CLIENT_VERSION)}`;
}

function navigateToOfficialUrl(fullUrl) {
    if (!isTrustedTargetUrl(fullUrl)) return false;
    window.location.replace(fullUrl);
    return true;
}

function warmPreconnectOrigins(urls) {
    for (const rawUrl of urls) {
        try {
            const origin = new URL(rawUrl).origin;
            if (!origin || !/^https?:\/\//i.test(origin)) continue;
            const existing = Array.from(document.head.querySelectorAll('link[rel="preconnect"]')).some(
                (el) => el.href === origin || el.href === `${origin}/`,
            );
            if (!existing) {
                const dnsLink = document.createElement('link');
                dnsLink.rel = 'dns-prefetch';
                dnsLink.href = origin;
                document.head.appendChild(dnsLink);

                const link = document.createElement('link');
                link.rel = 'preconnect';
                link.href = origin;
                link.crossOrigin = 'anonymous';
                document.head.appendChild(link);
            }
        } catch {}
    }
}

function bytesToBase64Url(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function generateTicketPkce() {
    const randomBytes = new Uint8Array(32);
    crypto.getRandomValues(randomBytes);
    const verifier = bytesToBase64Url(randomBytes);

    const enc = new TextEncoder();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
    const challenge = bytesToBase64Url(digest);

    const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const matchDigest = new Uint8Array(
        await crypto.subtle.digest('SHA-256', enc.encode(`match:${challenge}`)),
    );
    const matchCode =
        `${alphabet[matchDigest[0] % alphabet.length]}${alphabet[matchDigest[1] % alphabet.length]}-` +
        `${alphabet[matchDigest[2] % alphabet.length]}${alphabet[matchDigest[3] % alphabet.length]}`;

    return { verifier, challenge, matchCode };
}

function getTauriInvoke() {
    const fn = typeof window !== 'undefined' ? window.__TAURI__?.core?.invoke : null;
    return typeof fn === 'function' ? fn.bind(window.__TAURI__.core) : null;
}

async function openExternalBrowser(url) {
    if (!isTrustedExternalOpenUrl(url)) return;
    const invoke = getTauriInvoke();
    if (invoke) {
        try {
            await invoke('open_system_browser', { url });
            return;
        } catch {}
    }
    const bridge = typeof window !== 'undefined' ? window.__TAURI__ : null;
    if (bridge?.opener?.openUrl) {
        await bridge.opener.openUrl(url);
        return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
}

// Immediately purge untrusted storage & warm TCP + TLS 1.3 preconnects on launch
purgeUntrustedStorage();
warmPreconnectOrigins(OFFICIAL_SERVER_URLS);

// Apply brand & version labels
document.title = BRAND_NAME;
const brandHeading = document.getElementById('brandHeading');
if (brandHeading) brandHeading.textContent = BRAND_NAME;
const versionBadge = document.getElementById('versionBadge');
if (versionBadge) versionBadge.textContent = `LOCKED // v${CLIENT_VERSION}`;
const autoConnectText = document.getElementById('autoConnectText');
if (autoConnectText) autoConnectText.textContent = `Đang mở phiên làm việc ${BRAND_NAME}...`;

// DOM Elements
const statusDot = document.getElementById('statusDot');
const statusTagText = document.getElementById('statusTagText');
const termServerUrl = document.getElementById('termServerUrl');
const termGatewayState = document.getElementById('termGatewayState');
const termCoreState = document.getElementById('termCoreState');
const updateBanner = document.getElementById('updateBanner');
const updateTitle = document.getElementById('updateTitle');
const updateBody = document.getElementById('updateBody');
const openUpdateBtn = document.getElementById('openUpdateBtn');
const alertBox = document.getElementById('alertBox');
const alertTitle = document.getElementById('alertTitle');
const alertBody = document.getElementById('alertBody');

const autoConnectPane = document.getElementById('autoConnectPane');
const cancelAutoBtn = document.getElementById('cancelAutoBtn');
const readyPane = document.getElementById('readyPane');
const browserLoginBtn = document.getElementById('browserLoginBtn');
const directWebviewBtn = document.getElementById('directWebviewBtn');
const appRegCodeGroup = document.getElementById('appRegCodeGroup');
const appRegCodeLabel = document.getElementById('appRegCodeLabel');
const appRegCodeHint = document.getElementById('appRegCodeHint');
const appRegCodeInput = document.getElementById('appRegCodeInput');
const ticketPane = document.getElementById('ticketPane');
const matchCodeDisplay = document.getElementById('matchCodeDisplay');
const reopenBrowserBtn = document.getElementById('reopenBrowserBtn');
const cancelTicketBtn = document.getElementById('cancelTicketBtn');
const offlinePane = document.getElementById('offlinePane');
const retryConnectBtn = document.getElementById('retryConnectBtn');
const offlineBrowserLoginBtn = document.getElementById('offlineBrowserLoginBtn');
const forceUpdatePane = document.getElementById('forceUpdatePane');
const forceUpdateVer = document.getElementById('forceUpdateVer');
const forceUpdateDesc = document.getElementById('forceUpdateDesc');
const forceUpdateBtn = document.getElementById('forceUpdateBtn');
const forceUpdateBrowserBtn = document.getElementById('forceUpdateBrowserBtn');
const recheckForceUpdateBtn = document.getElementById('recheckForceUpdateBtn');
const autoUpdatePane = document.getElementById('autoUpdatePane');
const autoUpdateVer = document.getElementById('autoUpdateVer');
const autoUpdateTrack = document.getElementById('autoUpdateTrack');
const autoUpdateBarFill = document.getElementById('autoUpdateBarFill');
const autoUpdatePercentText = document.getElementById('autoUpdatePercentText');
const autoUpdateSizeText = document.getElementById('autoUpdateSizeText');
const autoUpdateStatusText = document.getElementById('autoUpdateStatusText');
const autoUpdateRetryBtn = document.getElementById('autoUpdateRetryBtn');
const autoUpdateBrowserBtn = document.getElementById('autoUpdateBrowserBtn');
const autoUpdateBackBtn = document.getElementById('autoUpdateBackBtn');

let activeProbeController = null;
let probeGeneration = 0;
let directNavWatchdog = null;
let directNavInFlight = false;
let pollTimer = null;
let activePollTick = null;
let activeAuthUrl = '';
let latestDownloadPageUrl = '';
let latestKnownRemoteVersion = '';
let latestReleaseAssets = null;
let suppressAutoConnect = false;
let bootRequestedAutoUpdate = false;
let autoUpdateInFlight = false;
let desktopUpdateUnlisten = null;
let lastServerReachable = false;
let forceUpdateRequired = false;

if (IS_IOS_DEVICE) {
    if (forceUpdateBtn) forceUpdateBtn.textContent = 'Mở Safari tải bản mới nhất';
    if (forceUpdateBrowserBtn) forceUpdateBrowserBtn.hidden = true;
}

function showOnlyPane(targetPane) {
    for (const pane of [autoConnectPane, readyPane, ticketPane, offlinePane, forceUpdatePane, autoUpdatePane]) {
        if (pane) pane.hidden = pane !== targetPane;
    }
}

function showAlert(title, message, isInfo = false) {
    if (!title && !message) {
        alertBox.hidden = true;
        return;
    }
    alertBox.hidden = false;
    alertBox.className = isInfo ? 'alert-box info' : 'alert-box';
    alertTitle.textContent = title;
    alertBody.textContent = message;
}

function stopPolling() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    activePollTick = null;
}

function abortActiveProbe() {
    if (activeProbeController) {
        activeProbeController.abort();
        activeProbeController = null;
    }
}

function stopAutoConnect() {
    if (directNavWatchdog) {
        clearTimeout(directNavWatchdog);
        directNavWatchdog = null;
    }
    if (directNavInFlight) {
        directNavInFlight = false;
        try {
            window.stop();
        } catch {}
    }
}

function enterOfficialServer(serverUrl) {
    if (forceUpdateRequired) {
        showOnlyPane(forceUpdatePane);
        return;
    }
    if (!isAllowedOfficialServerUrl(serverUrl)) return;
    stopAutoConnect();
    stopPolling();
    showOnlyPane(autoConnectPane);

    directNavInFlight = true;
    directNavWatchdog = setTimeout(() => {
        directNavWatchdog = null;
        if (!directNavInFlight) return;
        directNavInFlight = false;
        try {
            window.stop();
        } catch {}
        suppressAutoConnect = true;
        showOnlyPane(readyPane);
    }, 5500);

    navigateToOfficialUrl(buildDirectAppEnterUrl(serverUrl));
}

async function probeGatewayHealth(url, timeoutMs = PROBE_TIMEOUT_MS, externalSignal = null) {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
        if (externalSignal.aborted) {
            controller.abort();
        } else {
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(`${url}/gateway/health`, {
            method: 'GET',
            cache: 'no-store',
            signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (data && data.gateway === 'ok') {
            return data;
        }
        throw new Error(`Unexpected response (HTTP ${res.status})`);
    } finally {
        clearTimeout(timer);
        if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort);
        }
    }
}

/**
 * Parallel fast-failover race:
 * Gives primary official URL a 400ms head-start. If it hasn't resolved within 400ms
 * (or fails early), launches all official fallback URLs in parallel and resolves
 * with the first healthy official server (< 1s switchover).
 */
function raceOfficialServers(
    candidates,
    {
        headStartMs = PRIMARY_HEAD_START_MS,
        timeoutMs = PROBE_TIMEOUT_MS,
        signal = null,
        onFallbackStart = null,
    } = {},
) {
    const list = candidates.filter(isAllowedOfficialServerUrl);
    if (list.length === 0) return Promise.resolve(null);

    const [primaryUrl, ...fallbackUrls] = list;
    if (fallbackUrls.length === 0) {
        return probeGatewayHealth(primaryUrl, timeoutMs, signal)
            .then((data) => ({ url: primaryUrl, data }))
            .catch(() => null);
    }

    return new Promise((resolve) => {
        const raceAbort = new AbortController();
        const onOuterAbort = () => finish(null);
        let settled = false;
        let fallbacksLaunched = false;
        let pendingCount = 1;
        let headStartTimer = null;

        function finish(winner) {
            if (settled) return;
            settled = true;
            if (headStartTimer) {
                clearTimeout(headStartTimer);
                headStartTimer = null;
            }
            if (signal) {
                signal.removeEventListener('abort', onOuterAbort);
            }
            raceAbort.abort();
            resolve(winner);
        }

        function markFailed() {
            pendingCount -= 1;
            if (!settled && fallbacksLaunched && pendingCount <= 0) {
                finish(null);
            }
        }

        function launchFallbacks() {
            if (settled || fallbacksLaunched) return;
            fallbacksLaunched = true;
            if (headStartTimer) {
                clearTimeout(headStartTimer);
                headStartTimer = null;
            }
            if (typeof onFallbackStart === 'function') {
                try {
                    onFallbackStart(fallbackUrls);
                } catch {}
            }
            pendingCount += fallbackUrls.length;
            for (const fbUrl of fallbackUrls) {
                probeGatewayHealth(fbUrl, timeoutMs, raceAbort.signal)
                    .then((data) => finish({ url: fbUrl, data }))
                    .catch(() => markFailed());
            }
            if (pendingCount <= 0) {
                finish(null);
            }
        }

        if (signal) {
            if (signal.aborted) {
                finish(null);
                return;
            }
            signal.addEventListener('abort', onOuterAbort, { once: true });
        }

        headStartTimer = setTimeout(launchFallbacks, headStartMs);

        probeGatewayHealth(primaryUrl, timeoutMs, raceAbort.signal)
            .then((data) => finish({ url: primaryUrl, data }))
            .catch(() => {
                if (!fallbacksLaunched) {
                    launchFallbacks();
                }
                markFailed();
            });
    });
}

function activateForcedUpdateLock(serverUrl, latestVersion) {
    latestDownloadPageUrl = `${serverUrl}/downloads`;
    forceUpdateRequired = true;
    stopAutoConnect();
    stopPolling();
    if (updateBanner) updateBanner.hidden = true;
    if (forceUpdateVer) {
        forceUpdateVer.textContent = `v${CLIENT_VERSION} -> ${latestVersion}`;
    }
    latestKnownRemoteVersion = String(latestVersion || '').trim();
    if (forceUpdateDesc) {
        forceUpdateDesc.textContent = IS_IOS_DEVICE
            ? `Phiên bản hiện tại (v${CLIENT_VERSION}) bắt buộc phải cập nhật lên ${latestVersion} để tiếp tục sử dụng ${BRAND_NAME}.`
            : `Phiên bản hiện tại (v${CLIENT_VERSION}) bắt buộc phải cập nhật lên ${latestVersion}. Nhấn nút bên dưới để tự động tải và nâng cấp trực tiếp mà không cần gỡ cài đặt.`;
    }
    if (statusDot) statusDot.className = 'pulse-dot err';
    if (statusTagText) statusTagText.textContent = 'UPDATE // REQUIRED';
    showAlert('', '');
    showOnlyPane(forceUpdatePane);
}

async function fetchReleaseSummaryBeforeEnter(serverUrl, timeoutMs = 2500) {
    if (!isAllowedOfficialServerUrl(serverUrl)) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(`${serverUrl}/downloads/api/releases`, {
            method: 'GET',
            cache: 'no-store',
            signal: controller.signal,
        });
        if (!res.ok) return null;
        const catalog = await res.json();
        if (!catalog || !catalog.version) return null;
        if (catalog.assets && typeof catalog.assets === 'object') {
            latestReleaseAssets = catalog.assets;
        }
        latestKnownRemoteVersion = catalog.version;
        return {
            version: catalog.version,
            forceUpdate: Boolean(catalog.forceUpdate || isForcedVersion(catalog.version)),
        };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function checkAppUpdateInBackground(serverUrl) {
    if (!isAllowedOfficialServerUrl(serverUrl)) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        const res = await fetch(`${serverUrl}/downloads/api/releases`, {
            method: 'GET',
            cache: 'no-store',
            signal: controller.signal,
        });
        if (!res.ok) return;
        const catalog = await res.json();
        if (catalog?.assets && typeof catalog.assets === 'object') {
            latestReleaseAssets = catalog.assets;
        }
        if (catalog?.version && isNewerVersion(catalog.version, CLIENT_VERSION)) {
            latestKnownRemoteVersion = catalog.version;
            latestDownloadPageUrl = `${serverUrl}/downloads`;
            const forced = Boolean(catalog.forceUpdate || isForcedVersion(catalog.version));
            if (forced) {
                activateForcedUpdateLock(serverUrl, catalog.version);
                return;
            }
            forceUpdateRequired = false;
            updateTitle.textContent = `[CẬP NHẬT MỚI // ${catalog.version}]`;
            updateBody.textContent = `Bạn đang dùng v${CLIENT_VERSION}. Đã có bản ${catalog.version} mới hơn.`;
            updateBanner.hidden = false;
        } else {
            forceUpdateRequired = false;
            updateBanner.hidden = true;
            if (forceUpdatePane && !forceUpdatePane.hidden) {
                showOnlyPane(lastServerReachable ? readyPane : offlinePane);
            }
        }
    } catch {
        // Non-blocking background check
    } finally {
        clearTimeout(timer);
    }
}

async function checkServerAndRender({ headStartMs = PRIMARY_HEAD_START_MS } = {}) {
    stopAutoConnect();
    stopPolling();
    abortActiveProbe();
    forceUpdateRequired = false;

    const currentGen = ++probeGeneration;
    const probeController = new AbortController();
    activeProbeController = probeController;

    const candidates = getCandidateServerUrls();
    const primaryUrl = candidates[0] || DEFAULT_SERVER_URL;
    activeServerUrl = primaryUrl;
    warmPreconnectOrigins(candidates);

    termServerUrl.textContent = primaryUrl;
    termGatewayState.className = 'val warn';
    termGatewayState.textContent = 'PROBING...';
    termCoreState.className = 'val';
    termCoreState.textContent = '...';
    statusDot.className = 'pulse-dot';
    statusTagText.textContent = 'CONNECTING // GATEWAY';
    showOnlyPane(null);

    const winner = await raceOfficialServers(candidates, {
        headStartMs,
        timeoutMs: PROBE_TIMEOUT_MS,
        signal: probeController.signal,
        onFallbackStart: (fallbacks) => {
            if (currentGen !== probeGeneration) return;
            termServerUrl.textContent = `${primaryUrl} | ${fallbacks[0] || ''}`;
            termGatewayState.className = 'val warn';
            termGatewayState.textContent = 'FAST_FAILOVER_RACE...';
            statusTagText.textContent = 'FAILOVER // BACKUP_RACE';
        },
    });

    if (currentGen !== probeGeneration) return;
    activeProbeController = null;

    if (winner && winner.url && winner.data) {
        const resolvedUrl = winner.url;
        const resolvedData = winner.data;
        lastServerReachable = true;
        activeServerUrl = resolvedUrl;
        try {
            localStorage.setItem(STORAGE_LAST_HEALTHY_SERVER, resolvedUrl);
        } catch {}

        const usedFallback = resolvedUrl !== DEFAULT_SERVER_URL && resolvedUrl !== primaryUrl;
        termServerUrl.textContent = resolvedUrl;
        statusDot.className = 'pulse-dot ok';
        statusTagText.textContent = usedFallback ? 'BACKUP // ONLINE' : 'GATEWAY // ONLINE';
        termGatewayState.className = 'val ok';
        termGatewayState.textContent = usedFallback ? 'ONLINE (BACKUP FAILOVER)' : 'ONLINE (AES-256-GCM)';

        if (resolvedData.ok) {
            termCoreState.className = 'val ok';
            termCoreState.textContent = 'READY';
        } else {
            termCoreState.className = 'val warn';
            termCoreState.textContent = 'STARTING_OR_MAINTENANCE';
        }

        if (usedFallback) {
            showAlert(
                '[DỰ PHÒNG TỰ ĐỘNG]',
                `Không kết nối được tên miền chính (${primaryUrl}). Ứng dụng đã tự động chuyển sang máy chủ dự phòng chính thức: ${resolvedUrl}`,
                true,
            );
        }

        let latestRel = resolvedData.latestRelease;
        if (!latestRel) {
            latestRel = await fetchReleaseSummaryBeforeEnter(resolvedUrl, 2500);
            if (currentGen !== probeGeneration) return;
        }
        if (latestRel?.version) {
            latestKnownRemoteVersion = latestRel.version;
            latestDownloadPageUrl = `${resolvedUrl}/downloads`;
        }
        if (
            latestRel &&
            latestRel.version &&
            isNewerVersion(latestRel.version, CLIENT_VERSION) &&
            (latestRel.forceUpdate || isForcedVersion(latestRel.version))
        ) {
            activateForcedUpdateLock(resolvedUrl, latestRel.version);
            if (bootRequestedAutoUpdate && !IS_IOS_DEVICE) {
                startSmartAutoUpdate({ fromRemoteSession: true });
            }
            return;
        }

        if (bootRequestedAutoUpdate) {
            startSmartAutoUpdate({ fromRemoteSession: true });
            return;
        }

        if (appRegCodeGroup) {
            const isOptional = Boolean(resolvedData.registrationCodeOptional);
            appRegCodeGroup.hidden = !Boolean(resolvedData.registrationCodeEnabled || isOptional);
            if (appRegCodeLabel?.firstChild && appRegCodeHint) {
                appRegCodeLabel.firstChild.textContent = isOptional ? '// MÃ MỜI / MÃ VIP ' : '// MÃ ĐĂNG KÝ ';
                appRegCodeHint.textContent = isOptional
                    ? '(tùy chọn — bỏ trống để đăng ký Free)'
                    : '(bắt buộc khi tạo tài khoản mới)';
            }
            if (appRegCodeInput) {
                appRegCodeInput.placeholder = isOptional
                    ? 'Có mã mời VIP tân thủ? Nhập tại đây hoặc bỏ trống...'
                    : 'Đã có tài khoản? Bỏ trống ô này...';
            }
        }

        const autoTarget = getSavedAutoConnectTarget();
        if (!suppressAutoConnect && autoTarget && autoTarget === resolvedUrl) {
            enterOfficialServer(resolvedUrl);
            return;
        }

        checkAppUpdateInBackground(resolvedUrl);
        showOnlyPane(readyPane);
        return;
    }

    lastServerReachable = false;
    activeServerUrl = primaryUrl;
    termServerUrl.textContent = primaryUrl;
    statusDot.className = 'pulse-dot err';
    statusTagText.textContent = 'OFFLINE // UNREACHABLE';
    termGatewayState.className = 'val err';
    termGatewayState.textContent = 'UNREACHABLE';
    termCoreState.className = 'val err';
    termCoreState.textContent = 'OFFLINE';

    const triedLabel = candidates.length > 1
        ? `${primaryUrl} và ${candidates.slice(1).join(', ')}`
        : primaryUrl;
    showAlert(
        '[ERR // SERVER_UNREACHABLE]',
        `Không thể kết nối tới hệ thống máy chủ chính thức (${triedLabel}). Vui lòng kiểm tra kết nối mạng rồi nhấn "Thử kết nối lại".`,
    );
    showOnlyPane(offlinePane);
}

async function startBrowserTicketFlow() {
    if (forceUpdateRequired) {
        showOnlyPane(forceUpdatePane);
        return;
    }
    stopPolling();
    showAlert('', '');

    const serverUrl = getActiveServerUrl();
    const { verifier, challenge, matchCode } = await generateTicketPkce();
    const typedRegCode = String(appRegCodeInput?.value || '').trim();
    activeAuthUrl = `${serverUrl}/auth/login?ticket_challenge=${encodeURIComponent(challenge)}${
        typedRegCode ? `&reg_code=${encodeURIComponent(typedRegCode)}` : ''
    }`;

    matchCodeDisplay.textContent = matchCode;
    showOnlyPane(ticketPane);

    await openExternalBrowser(activeAuthUrl);

    const startedAt = Date.now();
    let pollInFlight = false;
    const pollOnce = async () => {
        if (pollInFlight || !pollTimer) return;
        if (Date.now() - startedAt > 120_000) {
            stopPolling();
            showAlert('[TICKET_EXPIRED]', 'Phiên chờ xác thực trên trình duyệt đã hết hạn (2 phút). Vui lòng nhấn thử lại.');
            showOnlyPane(lastServerReachable ? readyPane : offlinePane);
            return;
        }

        pollInFlight = true;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        try {
            const res = await fetch(`${serverUrl}/auth/ticket/poll`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ verifier }),
                signal: controller.signal,
            });
            if (!res.ok) return;
            const status = await res.json();

            if (status.status === 'ready') {
                stopPolling();
                try {
                    localStorage.setItem(STORAGE_AUTOCONNECT, serverUrl);
                } catch {}
                navigateToOfficialUrl(
                    `${serverUrl}/auth/ticket/consume?verifier=${encodeURIComponent(verifier)}&app_ver=${encodeURIComponent(CLIENT_VERSION)}`,
                );
            } else if (status.status === 'denied') {
                stopPolling();
                const friendly =
                    ERROR_LABELS[status.errorCode] ||
                    'Xác thực trên trình duyệt không thành công. Hãy kiểm tra trên trình duyệt và thử lại.';
                showAlert('[AUTH_DENIED]', friendly);
                showOnlyPane(lastServerReachable ? readyPane : offlinePane);
            }
        } catch {
            // Retry on next poll interval
        } finally {
            clearTimeout(timer);
            pollInFlight = false;
        }
    };

    activePollTick = pollOnce;
    pollTimer = setInterval(pollOnce, 1500);
}

function formatMbPair(downloadedBytes, totalBytes) {
    const dl = Number(downloadedBytes || 0);
    const tot = Number(totalBytes || 0);
    if (dl <= 0 && tot <= 0) return '';
    const dlMb = (dl / (1024 * 1024)).toFixed(1);
    if (tot > 0) {
        const totMb = (tot / (1024 * 1024)).toFixed(1);
        return `${dlMb} / ${totMb} MB`;
    }
    return `${dlMb} MB`;
}

function updateAutoProgressUi({ percent = 0, downloadedBytes = 0, totalBytes = 0, detail = '', isError = false } = {}) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    if (autoUpdateBarFill) {
        autoUpdateBarFill.style.width = `${clamped}%`;
    }
    if (autoUpdateTrack) {
        autoUpdateTrack.setAttribute('aria-valuenow', String(clamped));
    }
    if (autoUpdatePercentText) {
        autoUpdatePercentText.textContent = `${clamped}%`;
    }
    const sizeLabel = formatMbPair(downloadedBytes, totalBytes);
    if (autoUpdateSizeText) {
        autoUpdateSizeText.textContent = sizeLabel || (isError ? 'Gián đoạn' : 'Đang xử lý...');
    }
    if (autoUpdateStatusText && detail) {
        autoUpdateStatusText.textContent = detail;
    }
    if (autoUpdateRetryBtn) {
        autoUpdateRetryBtn.hidden = !isError;
    }
}

async function resolveUpdateCapability() {
    if (IS_IOS_DEVICE) {
        return { supported: false, mode: 'browser', installKind: 'ios-ipa' };
    }
    if (
        typeof window !== 'undefined' &&
        window.__STAndroidDownloader &&
        typeof window.__STAndroidDownloader.startInAppApkUpdate === 'function'
    ) {
        return { supported: true, mode: 'android-apk', installKind: 'android-apk' };
    }
    const invoke = getTauriInvoke();
    if (invoke) {
        try {
            const cap = await invoke('get_auto_update_capability');
            if (cap && typeof cap === 'object') return cap;
        } catch {}
    }
    return { supported: false, mode: 'browser', installKind: 'web' };
}

let autoUpdateCameFromRemote = false;

window.addEventListener('st-apk-update', (ev) => {
    const d = ev?.detail || {};
    const isErr = d.state === 'error';
    if (isErr || d.state === 'installer_launched') {
        autoUpdateInFlight = false;
    }
    updateAutoProgressUi({
        percent: isErr ? 0 : (d.percent ?? 0),
        downloadedBytes: d.downloadedBytes ?? 0,
        totalBytes: d.totalBytes ?? 0,
        detail: d.detail || '',
        isError: isErr,
    });
});

async function startSmartAutoUpdate({ fromRemoteSession = false } = {}) {
    const serverUrl = getActiveServerUrl();
    const fallbackUrl = latestDownloadPageUrl || `${serverUrl}/downloads`;
    if (fromRemoteSession) {
        autoUpdateCameFromRemote = true;
    }
    try {
        const cap = await resolveUpdateCapability();
        if (!cap?.supported) {
            if (forceUpdateRequired) {
                showOnlyPane(forceUpdatePane);
            } else if (!autoUpdateCameFromRemote) {
                showOnlyPane(lastServerReachable ? readyPane : offlinePane);
            }
            await openExternalBrowser(fallbackUrl);
            return;
        }

        if (autoUpdateBackBtn) {
            autoUpdateBackBtn.hidden = Boolean(forceUpdateRequired);
        }
        if (autoUpdateVer) {
            autoUpdateVer.textContent = latestKnownRemoteVersion
                ? `v${CLIENT_VERSION} -> ${latestKnownRemoteVersion}`
                : `v${CLIENT_VERSION}`;
        }
        showAlert('', '');
        showOnlyPane(autoUpdatePane);

        if (autoUpdateInFlight) {
            return;
        }
        autoUpdateInFlight = true;
        updateAutoProgressUi({
            percent: 2,
            detail: 'Đang kết nối máy chủ để tải bản cập nhật chính thức...',
            isError: false,
        });

        if (cap.mode === 'android-apk') {
            if (!latestReleaseAssets) {
                await fetchReleaseSummaryBeforeEnter(serverUrl, 5000);
            }
            const arm64Path = latestReleaseAssets?.androidArm64?.url || '';
            const armv7Path = latestReleaseAssets?.androidArmv7?.url || '';
            const arm64Full = arm64Path ? new URL(arm64Path, serverUrl).href : '';
            const armv7Full = armv7Path ? new URL(armv7Path, serverUrl).href : '';
            if (!arm64Full && !armv7Full) {
                autoUpdateInFlight = false;
                updateAutoProgressUi({
                    percent: 0,
                    detail: 'Chưa tìm thấy tệp APK mới trên máy chủ. Bạn có thể mở trang tải trên trình duyệt.',
                    isError: true,
                });
                return;
            }
            if (autoUpdateVer && latestKnownRemoteVersion) {
                autoUpdateVer.textContent = `v${CLIENT_VERSION} -> ${latestKnownRemoteVersion}`;
            }
            const ok = window.__STAndroidDownloader.startInAppApkUpdate(arm64Full, armv7Full);
            if (!ok) {
                autoUpdateInFlight = false;
                await openExternalBrowser(fallbackUrl);
            }
            return;
        }

        // Desktop auto-updater (Windows NSIS / MSI / Portable Ed25519, macOS .app, Linux AppImage / DEB / RPM)
        const invoke = getTauriInvoke();
        if (!invoke) {
            autoUpdateInFlight = false;
            await openExternalBrowser(fallbackUrl);
            return;
        }

        if (!desktopUpdateUnlisten && window.__TAURI__?.event?.listen) {
            desktopUpdateUnlisten = await window.__TAURI__.event.listen('st-desktop-update', (event) => {
                const p = event?.payload || {};
                updateAutoProgressUi({
                    percent: p.percent ?? 0,
                    downloadedBytes: p.downloadedBytes ?? 0,
                    totalBytes: p.totalBytes ?? 0,
                    detail: p.detail || '',
                    isError: false,
                });
            });
        }
        const result = await invoke('perform_desktop_update', { serverUrl });
        autoUpdateInFlight = false;
        if (result && result.updated === false && result.reason === 'up_to_date') {
            updateAutoProgressUi({
                percent: 100,
                detail: 'Ứng dụng của bạn đã ở phiên bản mới nhất!',
                isError: false,
            });
            if (autoUpdateBackBtn) autoUpdateBackBtn.hidden = false;
        }
    } catch (err) {
        autoUpdateInFlight = false;
        showOnlyPane(autoUpdatePane);
        if (autoUpdateBackBtn) {
            autoUpdateBackBtn.hidden = Boolean(forceUpdateRequired);
        }
        const msg = typeof err === 'string' ? err : (err?.message || 'Không thể cài đặt tự động.');
        updateAutoProgressUi({
            percent: 0,
            detail: `${msg} Bạn có thể thử lại hoặc nhấn Tải thủ công qua trình duyệt.`,
            isError: true,
        });
    }
}

// Event Listeners
openUpdateBtn?.addEventListener('click', () => {
    startSmartAutoUpdate({ fromRemoteSession: false });
});

cancelAutoBtn?.addEventListener('click', () => {
    const wasDirect = directNavInFlight;
    stopAutoConnect();
    suppressAutoConnect = true;
    if (wasDirect && !lastServerReachable) {
        checkServerAndRender();
        return;
    }
    showOnlyPane(lastServerReachable ? readyPane : offlinePane);
});

browserLoginBtn?.addEventListener('click', () => {
    startBrowserTicketFlow();
});

offlineBrowserLoginBtn?.addEventListener('click', () => {
    startBrowserTicketFlow();
});

directWebviewBtn?.addEventListener('click', () => {
    const serverUrl = getActiveServerUrl();
    try {
        localStorage.setItem(STORAGE_AUTOCONNECT, serverUrl);
    } catch {}
    enterOfficialServer(serverUrl);
});

reopenBrowserBtn?.addEventListener('click', () => {
    if (activeAuthUrl) {
        openExternalBrowser(activeAuthUrl);
    }
});

cancelTicketBtn?.addEventListener('click', () => {
    stopPolling();
    showOnlyPane(lastServerReachable ? readyPane : offlinePane);
});

retryConnectBtn?.addEventListener('click', () => {
    showAlert('', '');
    checkServerAndRender();
});

forceUpdateBtn?.addEventListener('click', () => {
    startSmartAutoUpdate({ fromRemoteSession: bootRequestedAutoUpdate });
});

forceUpdateBrowserBtn?.addEventListener('click', () => {
    const target = latestDownloadPageUrl || `${getActiveServerUrl()}/downloads`;
    openExternalBrowser(target);
});

autoUpdateRetryBtn?.addEventListener('click', () => {
    startSmartAutoUpdate({ fromRemoteSession: autoUpdateCameFromRemote });
});

autoUpdateBrowserBtn?.addEventListener('click', () => {
    const target = latestDownloadPageUrl || `${getActiveServerUrl()}/downloads`;
    openExternalBrowser(target);
});

autoUpdateBackBtn?.addEventListener('click', () => {
    if (forceUpdateRequired) {
        showOnlyPane(forceUpdatePane);
        return;
    }
    const serverUrl = getActiveServerUrl();
    if (autoUpdateCameFromRemote && lastServerReachable) {
        enterOfficialServer(serverUrl);
        return;
    }
    showOnlyPane(lastServerReachable ? readyPane : offlinePane);
});

recheckForceUpdateBtn?.addEventListener('click', () => {
    showAlert('', '');
    checkServerAndRender();
});

// Boot Handling
const bootParams = new URLSearchParams(window.location.search);
if (bootParams.get('logged_out') === '1') {
    suppressAutoConnect = true;
    try {
        localStorage.removeItem(STORAGE_AUTOCONNECT);
    } catch {}
    showAlert('[LOGGED_OUT]', 'Đã đăng xuất tài khoản Discord khỏi ứng dụng.', true);
}
if (bootParams.get('reconnect') === '1' || bootParams.get('settings') === '1') {
    suppressAutoConnect = true;
}
if (bootParams.get('auto_update') === '1') {
    suppressAutoConnect = true;
    bootRequestedAutoUpdate = true;
    autoUpdateCameFromRemote = true;
    if (bootParams.get('force') === '1') {
        forceUpdateRequired = true;
    }
}

window.addEventListener('pagehide', () => {
    abortActiveProbe();
    if (directNavWatchdog) {
        clearTimeout(directNavWatchdog);
        directNavWatchdog = null;
    }
    directNavInFlight = false;
});

window.addEventListener('focus', () => {
    if (typeof activePollTick === 'function') {
        activePollTick();
    }
});

window.addEventListener('st-app-resumed', () => {
    if (typeof activePollTick === 'function') {
        activePollTick();
    }
});

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (typeof activePollTick === 'function') {
        activePollTick();
    } else if (lastServerReachable && !directNavInFlight) {
        checkAppUpdateInBackground(getActiveServerUrl());
    }
});

checkServerAndRender();
