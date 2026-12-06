const STORAGE_SERVER_URL = 'st_tauri_server_url_v1';
const STORAGE_AUTOCONNECT = 'st_tauri_autoconnect_v1';

const DEFAULT_SERVER_URL = normalizeServerUrl(
    window.__ST_DEFAULT_SERVER_URL__ || 'http://localhost:3000',
);
const FALLBACK_SERVER_URLS = Array.from(
    new Set(
        (Array.isArray(window.__ST_FALLBACK_SERVER_URLS__)
            ? window.__ST_FALLBACK_SERVER_URLS__
            : String(window.__ST_FALLBACK_SERVER_URLS__ || '').split(/[\s,;]+/))
            .map(normalizeServerUrl)
            .filter((u) => u && u !== DEFAULT_SERVER_URL),
    ),
);
const BRAND_NAME = String(window.__ST_BRAND_NAME__ || 'SillyTavern').trim() || 'SillyTavern';
const CLIENT_VERSION = String(window.__ST_CLIENT_VERSION__ || '1.0.3').trim() || '1.0.3';

const ERROR_LABELS = {
    account_locked: 'Tài khoản Discord của bạn hiện đang bị khóa. Vui lòng xem thời hạn và lý do trên cửa sổ trình duyệt.',
    not_in_guild: 'Tài khoản Discord của bạn không nằm trong Server Discord được cấp phép.',
    not_in_role: 'Tài khoản Discord của bạn chưa có Role yêu cầu trong Server Discord.',
    oauth_cancelled: 'Bạn đã hủy xác thực Discord trên trình duyệt.',
    rate_limited: 'Nhập sai mã đăng ký quá nhiều lần. Vui lòng thử lại sau ít phút.',
    service_unavailable: 'Máy chủ nội bộ hiện đang bận hoặc khởi động lại.',
};

function parseSemver(ver) {
    const m = String(ver || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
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

function getEffectiveServerUrl() {
    try {
        const saved = normalizeServerUrl(localStorage.getItem(STORAGE_SERVER_URL) || '');
        return saved || DEFAULT_SERVER_URL;
    } catch {
        return DEFAULT_SERVER_URL;
    }
}

let activeServerUrl = '';

function getActiveServerUrl() {
    return activeServerUrl || getEffectiveServerUrl();
}

function getCandidateServerUrls() {
    const primary = getEffectiveServerUrl();
    const list = [primary, ...FALLBACK_SERVER_URLS];
    if (DEFAULT_SERVER_URL && !list.includes(DEFAULT_SERVER_URL)) {
        list.push(DEFAULT_SERVER_URL);
    }
    return Array.from(new Set(list.filter(Boolean)));
}

function getSavedAutoConnectTarget() {
    try {
        return normalizeServerUrl(localStorage.getItem(STORAGE_AUTOCONNECT) || '');
    } catch {
        return '';
    }
}

function buildDirectAppEnterUrl(serverUrl) {
    return `${serverUrl}/?app_client=1&app_ver=${encodeURIComponent(CLIENT_VERSION)}`;
}

function injectDnsPrefetch(serverUrl) {
    try {
        const origin = new URL(serverUrl).origin;
        if (!origin || !/^https?:\/\//i.test(origin)) return;
        let link = document.getElementById('stDnsPrefetch');
        if (!link) {
            link = document.createElement('link');
            link.id = 'stDnsPrefetch';
            link.rel = 'dns-prefetch';
            document.head.appendChild(link);
        }
        if (link.href !== origin && link.href !== `${origin}/`) {
            link.href = origin;
        }
    } catch {}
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

// Apply brand name
document.title = BRAND_NAME;
const brandHeading = document.getElementById('brandHeading');
if (brandHeading) brandHeading.textContent = BRAND_NAME;
const autoConnectText = document.getElementById('autoConnectText');
if (autoConnectText) autoConnectText.textContent = `Đang mở phiên làm việc ${BRAND_NAME}...`;

// DOM Elements
const statusDot = document.getElementById('statusDot');
const statusTagText = document.getElementById('statusTagText');
const toggleSettingsBtn = document.getElementById('toggleSettingsBtn');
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
const settingsDrawer = document.getElementById('settingsDrawer');
const serverUrlInput = document.getElementById('serverUrlInput');
const serverDrawerHint = document.getElementById('serverDrawerHint');
const saveServerBtn = document.getElementById('saveServerBtn');
const resetServerBtn = document.getElementById('resetServerBtn');
if (serverDrawerHint && FALLBACK_SERVER_URLS.length > 0) {
    serverDrawerHint.textContent = `Máy chủ dự phòng tự động: ${FALLBACK_SERVER_URLS.join(', ')} (tự chuyển khi tên miền chính gián đoạn).`;
}

const autoConnectPane = document.getElementById('autoConnectPane');
const cancelAutoBtn = document.getElementById('cancelAutoBtn');
const readyPane = document.getElementById('readyPane');
const browserLoginBtn = document.getElementById('browserLoginBtn');
const directWebviewBtn = document.getElementById('directWebviewBtn');
const ticketPane = document.getElementById('ticketPane');
const matchCodeDisplay = document.getElementById('matchCodeDisplay');
const reopenBrowserBtn = document.getElementById('reopenBrowserBtn');
const cancelTicketBtn = document.getElementById('cancelTicketBtn');
const offlinePane = document.getElementById('offlinePane');
const retryConnectBtn = document.getElementById('retryConnectBtn');

let autoTimer = null;
let directNavWatchdog = null;
let directNavInFlight = false;
let pollTimer = null;
let activeAuthUrl = '';
let latestDownloadPageUrl = '';
let suppressAutoConnect = false;

function showOnlyPane(targetPane) {
    for (const pane of [autoConnectPane, readyPane, ticketPane, offlinePane]) {
        pane.hidden = pane !== targetPane;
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
}

function stopAutoConnect() {
    if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
    }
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

function startDirectAutoConnect(serverUrl) {
    stopAutoConnect();
    stopPolling();
    injectDnsPrefetch(serverUrl);

    serverUrlInput.value = serverUrl;
    termServerUrl.textContent = serverUrl;
    termGatewayState.className = 'val ok';
    termGatewayState.textContent = 'DIRECT // FAST_BOOT';
    termCoreState.className = 'val warn';
    termCoreState.textContent = 'LOADING...';
    statusDot.className = 'pulse-dot ok';
    statusTagText.textContent = 'CONNECTING // DIRECT';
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
        checkServerAndRender({ primaryTimeoutMs: 3500 });
    }, 5500);

    window.location.replace(buildDirectAppEnterUrl(serverUrl));
}

async function probeGatewayHealth(url, timeoutMs = 5000) {
    const res = await fetch(`${url}/gateway/health`, {
        method: 'GET',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (data && data.gateway === 'ok') {
        return data;
    }
    throw new Error(`Unexpected response (HTTP ${res.status})`);
}

async function checkAppUpdateInBackground(serverUrl) {
    try {
        const res = await fetch(`${serverUrl}/downloads/api/releases`, {
            method: 'GET',
            cache: 'no-store',
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return;
        const catalog = await res.json();
        if (catalog?.version && isNewerVersion(catalog.version, CLIENT_VERSION)) {
            latestDownloadPageUrl = `${serverUrl}/downloads`;
            updateTitle.textContent = `[CẬP NHẬT MỚI // ${catalog.version}]`;
            updateBody.textContent = `Bạn đang dùng v${CLIENT_VERSION}. Đã có bản ${catalog.version} mới hơn.`;
            updateBanner.hidden = false;
            // Pause instant auto-connect if an update banner just appeared? Keep subtle if already auto-connecting;
            // users inside the app also see the update inside the Floating Control Bubble!
        } else {
            updateBanner.hidden = true;
        }
    } catch {}
}

async function checkServerAndRender({ primaryTimeoutMs = 5000 } = {}) {
    stopAutoConnect();
    stopPolling();

    const candidates = getCandidateServerUrls();
    const primaryUrl = candidates[0] || DEFAULT_SERVER_URL;
    activeServerUrl = primaryUrl;
    injectDnsPrefetch(primaryUrl);
    serverUrlInput.value = primaryUrl;
    termServerUrl.textContent = primaryUrl;
    termGatewayState.className = 'val warn';
    termGatewayState.textContent = 'PROBING...';
    termCoreState.className = 'val';
    termCoreState.textContent = '...';
    statusDot.className = 'pulse-dot';
    statusTagText.textContent = 'CONNECTING // GATEWAY';
    showOnlyPane(null);

    let resolvedUrl = '';
    let resolvedData = null;

    for (let i = 0; i < candidates.length; i += 1) {
        const candidateUrl = candidates[i];
        if (i > 0) {
            termServerUrl.textContent = candidateUrl;
            termGatewayState.className = 'val warn';
            termGatewayState.textContent = `FAILOVER (${i}/${candidates.length - 1})...`;
            statusTagText.textContent = 'FAILOVER // BACKUP_SERVER';
            injectDnsPrefetch(candidateUrl);
        }
        try {
            const timeoutMs = i === 0 ? primaryTimeoutMs : 4500;
            const data = await probeGatewayHealth(candidateUrl, timeoutMs);
            resolvedUrl = candidateUrl;
            resolvedData = data;
            break;
        } catch {}
    }

    if (resolvedUrl && resolvedData) {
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
                `Không kết nối được máy chủ chính (${primaryUrl}). Ứng dụng đã tự động chuyển sang máy chủ dự phòng: ${resolvedUrl}`,
                true,
            );
        }

        const autoTarget = getSavedAutoConnectTarget();
        if (!suppressAutoConnect && autoTarget === resolvedUrl) {
            showOnlyPane(autoConnectPane);
            window.location.replace(buildDirectAppEnterUrl(resolvedUrl));
            return;
        }

        checkAppUpdateInBackground(resolvedUrl);
        showOnlyPane(readyPane);
        return;
    }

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
        `Không thể kết nối tới máy chủ (${triedLabel}). Hãy kiểm tra kết nối mạng hoặc nhấn nút "Máy chủ" ở góc trên để đổi địa chỉ.`,
    );
    showOnlyPane(offlinePane);
}

async function startBrowserTicketFlow() {
    stopPolling();
    showAlert('', '');

    const serverUrl = getActiveServerUrl();
    const { verifier, challenge, matchCode } = await generateTicketPkce();
    activeAuthUrl = `${serverUrl}/auth/login?ticket_challenge=${encodeURIComponent(challenge)}`;

    matchCodeDisplay.textContent = matchCode;
    showOnlyPane(ticketPane);

    await openExternalBrowser(activeAuthUrl);

    const startedAt = Date.now();
    pollTimer = setInterval(async () => {
        if (Date.now() - startedAt > 120_000) {
            stopPolling();
            showAlert('[TICKET_EXPIRED]', 'Phiên chờ xác thực trên trình duyệt đã hết hạn (2 phút). Vui lòng nhấn thử lại.');
            showOnlyPane(readyPane);
            return;
        }

        try {
            const res = await fetch(`${serverUrl}/auth/ticket/poll`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ verifier }),
                signal: AbortSignal.timeout(4500),
            });
            if (!res.ok) return;
            const status = await res.json();

            if (status.status === 'ready') {
                stopPolling();
                try {
                    localStorage.setItem(STORAGE_AUTOCONNECT, serverUrl);
                } catch {}
                window.location.replace(
                    `${serverUrl}/auth/ticket/consume?verifier=${encodeURIComponent(verifier)}&app_ver=${encodeURIComponent(CLIENT_VERSION)}`,
                );
            } else if (status.status === 'denied') {
                stopPolling();
                const friendly =
                    ERROR_LABELS[status.errorCode] ||
                    'Xác thực trên trình duyệt không thành công. Hãy kiểm tra trên trình duyệt và thử lại.';
                showAlert('[AUTH_DENIED]', friendly);
                showOnlyPane(readyPane);
            }
        } catch {}
    }, 1500);
}

// Event Listeners
openUpdateBtn?.addEventListener('click', () => {
    const target = latestDownloadPageUrl || `${getActiveServerUrl()}/downloads`;
    openExternalBrowser(target);
});

toggleSettingsBtn.addEventListener('click', () => {
    const wasDirect = directNavInFlight;
    stopAutoConnect();
    suppressAutoConnect = true;
    settingsDrawer.hidden = !settingsDrawer.hidden;
    toggleSettingsBtn.classList.toggle('active', !settingsDrawer.hidden);
    if (!settingsDrawer.hidden) {
        serverUrlInput.value = getEffectiveServerUrl();
        serverUrlInput.focus();
    }
    if (wasDirect) {
        checkServerAndRender();
    }
});

saveServerBtn.addEventListener('click', () => {
    const normalized = normalizeServerUrl(serverUrlInput.value);
    if (!normalized) {
        showAlert('[INVALID_URL]', 'Địa chỉ máy chủ không hợp lệ. Ví dụ đúng: https://st.domain.com hoặc http://localhost:3000');
        return;
    }
    try {
        localStorage.setItem(STORAGE_SERVER_URL, normalized);
        localStorage.removeItem(STORAGE_AUTOCONNECT);
    } catch {}
    settingsDrawer.hidden = true;
    toggleSettingsBtn.classList.remove('active');
    showAlert('', '');
    checkServerAndRender();
});

resetServerBtn.addEventListener('click', () => {
    try {
        localStorage.removeItem(STORAGE_SERVER_URL);
        localStorage.removeItem(STORAGE_AUTOCONNECT);
    } catch {}
    serverUrlInput.value = DEFAULT_SERVER_URL;
    settingsDrawer.hidden = true;
    toggleSettingsBtn.classList.remove('active');
    showAlert('[SERVER_RESET]', `Đã khôi phục địa chỉ máy chủ mặc định: ${DEFAULT_SERVER_URL}`, true);
    checkServerAndRender();
});

cancelAutoBtn.addEventListener('click', () => {
    const wasDirect = directNavInFlight;
    stopAutoConnect();
    suppressAutoConnect = true;
    if (wasDirect) {
        checkServerAndRender();
        return;
    }
    showOnlyPane(readyPane);
});

browserLoginBtn.addEventListener('click', () => {
    startBrowserTicketFlow();
});

directWebviewBtn.addEventListener('click', () => {
    const serverUrl = getActiveServerUrl();
    try {
        localStorage.setItem(STORAGE_AUTOCONNECT, serverUrl);
    } catch {}
    window.location.replace(buildDirectAppEnterUrl(serverUrl));
});

reopenBrowserBtn.addEventListener('click', () => {
    if (activeAuthUrl) {
        openExternalBrowser(activeAuthUrl);
    }
});

cancelTicketBtn.addEventListener('click', () => {
    stopPolling();
    showOnlyPane(readyPane);
});

retryConnectBtn.addEventListener('click', () => {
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
if (bootParams.get('settings') === '1') {
    suppressAutoConnect = true;
    settingsDrawer.hidden = false;
    toggleSettingsBtn.classList.add('active');
}

window.addEventListener('pagehide', () => {
    if (directNavWatchdog) {
        clearTimeout(directNavWatchdog);
        directNavWatchdog = null;
    }
    directNavInFlight = false;
});

const initialServerUrl = getEffectiveServerUrl();
injectDnsPrefetch(initialServerUrl);
const savedAutoTarget = getSavedAutoConnectTarget();
if (!suppressAutoConnect && savedAutoTarget && savedAutoTarget === initialServerUrl && navigator.onLine !== false) {
    startDirectAutoConnect(initialServerUrl);
} else {
    checkServerAndRender();
}
