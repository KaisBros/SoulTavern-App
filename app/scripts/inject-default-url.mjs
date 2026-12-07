import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(appRoot, '..');

const RELEASE_TAG_RE = /^v?(\d+\.\d+\.\d+)(?:[-_.]?[fF])?$/;
const ANDROID_VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:[-_.]?([fF]))?$/;

/**
 * Computes a strictly monotonic Android `versionCode` (`1..=2_100_000_000`) from `X.Y.Z` or `X.Y.ZF`:
 * - `1.1.0`  -> `10010000` (`> 1000009` from `v1.0.9F`, so Android treats `1.1.0+` as an upgrade)
 * - `1.1.0F` -> `10010001` (same SemVer with trailing `F` hotfix still increments `versionCode`!)
 * - `1.1.1`  -> `10010010`
 */
export function computeAndroidVersionCode(rawVersionOrTag = '') {
    const match = String(rawVersionOrTag || '').trim().match(ANDROID_VERSION_RE);
    if (!match) return null;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]);
    if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
        return null;
    }
    const isForcedF = Boolean(match[4]);
    const rawCode = (major * 1_000_000 + minor * 1_000 + patch) * 10 + (isForcedF ? 1 : 0);
    return Math.min(2_100_000_000, Math.max(1, Math.trunc(rawCode)));
}

export function syncReleaseTagVersion(appRootDir, rawReleaseTag = '') {
    const trimmed = String(rawReleaseTag || '').trim();
    const match = trimmed.match(RELEASE_TAG_RE);
    if (!match) return '';

    const numericVersion = match[1];
    const nextAndroidVersionCode = computeAndroidVersionCode(trimmed);
    const pkgPath = path.join(appRootDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.version !== numericVersion) {
            pkg.version = numericVersion;
            fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
        }
    }

    const tauriConfPath = path.join(appRootDir, 'src-tauri', 'tauri.conf.json');
    if (fs.existsSync(tauriConfPath)) {
        const conf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
        let changed = false;
        if (conf.version !== numericVersion) {
            conf.version = numericVersion;
            changed = true;
        }
        if (nextAndroidVersionCode && conf.bundle && typeof conf.bundle === 'object') {
            const curCode = conf.bundle?.android?.versionCode;
            if (curCode !== nextAndroidVersionCode) {
                conf.bundle.android = {
                    ...(conf.bundle.android || {}),
                    versionCode: nextAndroidVersionCode,
                };
                changed = true;
            }
        }
        if (changed) {
            fs.writeFileSync(tauriConfPath, `${JSON.stringify(conf, null, 2)}\n`, 'utf8');
        }
    }

    const cargoTomlPath = path.join(appRootDir, 'src-tauri', 'Cargo.toml');
    if (fs.existsSync(cargoTomlPath)) {
        const rawCargo = fs.readFileSync(cargoTomlPath, 'utf8');
        const nextCargo = rawCargo.replace(
            /^(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
            `$1${numericVersion}$2`,
        );
        if (nextCargo !== rawCargo) {
            fs.writeFileSync(cargoTomlPath, nextCargo, 'utf8');
        }
    }

    return numericVersion;
}

function normalizeUrl(raw) {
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

function escapeHtmlAttr(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

export function runSyncUrl() {
    const targetFile = path.resolve(appRoot, 'ui/server-config.js');
    const indexHtmlFile = path.resolve(appRoot, 'ui/index.html');
    const brandJsonPath = path.resolve(projectRoot, 'config/brand.json');
    const pkgJsonPath = path.resolve(appRoot, 'package.json');

    const syncedVersion = syncReleaseTagVersion(appRoot, process.env.RELEASE_TAG);

    let brandName = 'SillyTavern';
    try {
        if (fs.existsSync(brandJsonPath)) {
            const parsed = JSON.parse(fs.readFileSync(brandJsonPath, 'utf8'));
            if (parsed?.appName && String(parsed.appName).trim()) {
                brandName = String(parsed.appName).trim();
            }
        }
    } catch {}

    let clientVersion = syncedVersion || '1.1.0';
    try {
        if (fs.existsSync(pkgJsonPath)) {
            const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
            if (pkg?.version) clientVersion = String(pkg.version).trim();
        }
    } catch {}

    const tauriConfFile = path.resolve(appRoot, 'src-tauri/tauri.conf.json');
    if (fs.existsSync(tauriConfFile)) {
        try {
            const conf = JSON.parse(fs.readFileSync(tauriConfFile, 'utf8'));
            const desiredCode = computeAndroidVersionCode(process.env.RELEASE_TAG || conf.version || clientVersion);
            if (desiredCode && conf.bundle && typeof conf.bundle === 'object' && conf.bundle?.android?.versionCode !== desiredCode) {
                conf.bundle.android = {
                    ...(conf.bundle.android || {}),
                    versionCode: desiredCode,
                };
                fs.writeFileSync(tauriConfFile, `${JSON.stringify(conf, null, 2)}\n`, 'utf8');
            }
        } catch {}
    }

    let serverUrl = 'http://localhost:3000';
    let fallbackUrls = [];
    if (fs.existsSync(targetFile)) {
        const raw = fs.readFileSync(targetFile, 'utf8');
        const match = raw.match(/__ST_DEFAULT_SERVER_URL__\s*=\s*("([^"\\]|\\.)*")/);
        if (match) {
            try {
                const parsedPrimary = normalizeUrl(JSON.parse(match[1]));
                if (parsedPrimary) serverUrl = parsedPrimary;
            } catch {}
        }
        const fbMatch = raw.match(/__ST_FALLBACK_SERVER_URLS__\s*=\s*(\[[\s\S]*?\])\s*;/);
        if (fbMatch) {
            try {
                const parsed = JSON.parse(fbMatch[1]);
                if (Array.isArray(parsed)) {
                    fallbackUrls = parsed.map(normalizeUrl).filter(Boolean);
                }
            } catch {}
        }
    }

    const envUrl = String(process.env.DEFAULT_SERVER_URL || '').trim();
    if (envUrl) {
        const normalizedPrimary = normalizeUrl(envUrl);
        if (normalizedPrimary) {
            serverUrl = normalizedPrimary;
        }
    }

    if (process.env.FALLBACK_SERVER_URLS !== undefined) {
        const rawFallbacks = String(process.env.FALLBACK_SERVER_URLS || '').trim();
        fallbackUrls = rawFallbacks
            ? rawFallbacks.split(/[\s,;]+/).map(normalizeUrl).filter(Boolean)
            : [];
    }

    fallbackUrls = Array.from(new Set(fallbackUrls)).filter((u) => u && u !== serverUrl);

    const content = [
        '// Auto-managed configuration for multi-platform client',
        `window.__ST_DEFAULT_SERVER_URL__ = ${JSON.stringify(serverUrl)};`,
        `window.__ST_FALLBACK_SERVER_URLS__ = ${JSON.stringify(fallbackUrls)};`,
        `window.__ST_BRAND_NAME__ = ${JSON.stringify(brandName)};`,
        `window.__ST_CLIENT_VERSION__ = ${JSON.stringify(clientVersion)};`,
        '',
    ].join('\n');

    fs.writeFileSync(targetFile, content, 'utf8');

    const preconnectOrigins = Array.from(new Set([serverUrl, ...fallbackUrls].filter(Boolean)));
    if (fs.existsSync(indexHtmlFile)) {
        const rawHtml = fs.readFileSync(indexHtmlFile, 'utf8');
        let nextHtml = rawHtml;
        if (preconnectOrigins.length > 0) {
            const markerRe = /(<!--\s*ST_PRECONNECT_START\s*-->)[\s\S]*?(<!--\s*ST_PRECONNECT_END\s*-->)/;
            if (markerRe.test(nextHtml)) {
                const preconnectTags = preconnectOrigins
                    .map(
                        (origin) =>
                            `  <link rel="dns-prefetch" href="${escapeHtmlAttr(origin)}" />\n` +
                            `  <link rel="preconnect" href="${escapeHtmlAttr(origin)}" crossorigin />`,
                    )
                    .join('\n');
                nextHtml = nextHtml.replace(markerRe, `$1\n${preconnectTags}\n  $2`);
            }
        }
        nextHtml = nextHtml.replace(
            /(<span class="ver-badge" id="versionBadge">)LOCKED \/\/ v[^<]*(<\/span>)/,
            `$1LOCKED // v${escapeHtmlAttr(clientVersion)}$2`,
        );
        if (nextHtml !== rawHtml) {
            fs.writeFileSync(indexHtmlFile, nextHtml, 'utf8');
        }
    }

    console.info(
        `[sync-url] Server=${serverUrl} | Fallbacks=${fallbackUrls.join(',') || 'none'} | Brand=${brandName} | Version=${clientVersion}`,
    );
}

const isDirectRun =
    Boolean(process.argv[1]) &&
    pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
    runSyncUrl();
}
