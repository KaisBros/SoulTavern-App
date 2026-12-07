const LEGACY_STORAGE_SERVER_URL = 'st_tauri_server_url_v1';
const STORAGE_AUTOCONNECT = 'st_tauri_autoconnect_v1';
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
const CLIENT_VERSION = String(window.__ST_CLIENT_VERSION__ || '1.0.10').trim() || '1.0.10';
const IS_MOBILE_DEVICE = /Android|iPhone|iPad|iPod/i.test(String(navigator.userAgent || ''));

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
    if (isTrustedTargetUrl(fullUrl)) return true;
    try {
        const parsed = new URL(fullUrl);
        return (
            parsed.protocol === 'https:' &&
            parsed.hostname === 'discord.com' &&
            (parsed.pathname === '/oauth2/authorize' || parsed.pathname === '/api/oauth2/authorize')
        );
    } catch {
        return false;
    }
}

function purgeUntrustedStorage() {
    try {
        localStorage.removeItem(LEGACY_STORAGE_SERVER_URL);
        const savedAuto = localStorage.getItem(STORAGE_AUTOCONNECT);
        if (savedAuto !== null && !isAllowedOfficialServerUrl(savedAuto)) {
            localStorage.removeItem(STORAGE_AUTOCONNECT);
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

async function openExternalBrowser(url) {
    if (!isTrustedExternalOpenUrl(url)) return;
    const bridge = window.__TAURI__;
    if (bridge?.core?.invoke) {
        try {
            await bridge.core.invoke('open_system_browser', { url });
            return;
        } catch {}
    }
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
const discordAppLoginBtn = document.getElementById('discordAppLoginBtn');
const browserLoginBtn = document.getElementById('browserLoginBtn');
const directWebviewBtn = document.getElementById('directWebviewBtn');
const appRegCodeGroup = document.getElementById('appRegCodeGroup');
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
const recheckForceUpdateBtn = document.getElementById('recheckForceUpdateBtn');

let activeProbeController = null;
let probeGeneration = 0;
let directNavWatchdog = null;
let directNavInFlight = false;
let pollTimer = null;
let activePollTick = null;
let activeAuthUrl = '';
let latestDownloadPageUrl = '';
let suppressAutoConnect = false;
let lastServerReachable = false;
let forceUpdateRequired = false;

if (IS_MOBILE_DEVICE && discordAppLoginBtn) {
    discordAppLoginBtn.hidden = false;
    browserLoginBtn?.classList.add('btn-browser-alt');
}

function showOnlyPane(targetPane) {
    for (const pane of [autoConnectPane, readyPane, ticketPane, offlinePane, forceUpdatePane]) {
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
    if (forceUpdateDesc) {
        forceUpdateDesc.textContent = `Phiên bản hiện tại (v${CLIENT_VERSION}) bắt buộc phải cập nhật lên ${latestVersion} để tiếp tục sử dụng ${BRAND_NAME}.`;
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
        if (catalog?.version && isNewerVersion(catalog.version, CLIENT_VERSION)) {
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

        const usedFallback = resolvedUrl !== primaryUrl;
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
        if (
            latestRel &&
            latestRel.version &&
            isNewerVersion(latestRel.version, CLIENT_VERSION) &&
            (latestRel.forceUpdate || isForcedVersion(latestRel.version))
        ) {
            activateForcedUpdateLock(resolvedUrl, latestRel.version);
            return;
        }

        if (appRegCodeGroup) {
            appRegCodeGroup.hidden = !Boolean(resolvedData.registrationCodeEnabled);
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

async function startBrowserTicketFlow({ preferDiscordApp = false } = {}) {
    if (forceUpdateRequired) {
        showOnlyPane(forceUpdatePane);
        return;
    }
    stopPolling();
    showAlert('', '');

    const serverUrl = getActiveServerUrl();
    const { verifier, challenge, matchCode } = await generateTicketPkce();
    const typedRegCode = String(appRegCodeInput?.value || '').trim();
    const fallbackBrowserUrl = `${serverUrl}/auth/login?ticket_challenge=${encodeURIComponent(challenge)}${
        typedRegCode ? `&reg_code=${encodeURIComponent(typedRegCode)}` : ''
    }`;
    activeAuthUrl = fallbackBrowserUrl;

    if (preferDiscordApp) {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3500);
        try {
            const res = await fetch(`${serverUrl}/auth/ticket/discord-url`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ticketChallenge: challenge,
                    ...(typedRegCode ? { registrationCode: typedRegCode } : {}),
                }),
                signal: ctrl.signal,
            });
            if (res.ok) {
                const payload = await res.json().catch(() => ({}));
                if (payload?.ok && payload.mode === 'direct' && payload.authorizeUrl && isTrustedExternalOpenUrl(payload.authorizeUrl)) {
                    activeAuthUrl = payload.authorizeUrl;
                }
            }
        } catch {
            // Fall back to standard browser login page
        } finally {
            clearTimeout(t);
        }
    }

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

// Event Listeners
openUpdateBtn?.addEventListener('click', () => {
    const target = latestDownloadPageUrl || `${getActiveServerUrl()}/downloads`;
    openExternalBrowser(target);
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

discordAppLoginBtn?.addEventListener('click', () => {
    startBrowserTicketFlow({ preferDiscordApp: true });
});

browserLoginBtn?.addEventListener('click', () => {
    startBrowserTicketFlow({ preferDiscordApp: false });
});

offlineBrowserLoginBtn?.addEventListener('click', () => {
    startBrowserTicketFlow({ preferDiscordApp: IS_MOBILE_DEVICE });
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
    const target = latestDownloadPageUrl || `${getActiveServerUrl()}/downloads`;
    openExternalBrowser(target);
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
