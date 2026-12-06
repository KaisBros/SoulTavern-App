import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(appRoot, '..');
const targetFile = path.resolve(appRoot, 'ui/server-config.js');
const indexHtmlFile = path.resolve(appRoot, 'ui/index.html');
const brandJsonPath = path.resolve(projectRoot, 'config/brand.json');
const pkgJsonPath = path.resolve(appRoot, 'package.json');

let brandName = 'SillyTavern';
try {
    if (fs.existsSync(brandJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(brandJsonPath, 'utf8'));
        if (parsed?.appName && String(parsed.appName).trim()) {
            brandName = String(parsed.appName).trim();
        }
    }
} catch {}

let clientVersion = '1.0.6';
try {
    if (fs.existsSync(pkgJsonPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        if (pkg?.version) clientVersion = String(pkg.version).trim();
    }
} catch {}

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
if (fs.existsSync(indexHtmlFile) && preconnectOrigins.length > 0) {
    const rawHtml = fs.readFileSync(indexHtmlFile, 'utf8');
    const markerRe = /(<!--\s*ST_PRECONNECT_START\s*-->)[\s\S]*?(<!--\s*ST_PRECONNECT_END\s*-->)/;
    if (markerRe.test(rawHtml)) {
        const preconnectTags = preconnectOrigins
            .map(
                (origin) =>
                    `  <link rel="dns-prefetch" href="${escapeHtmlAttr(origin)}" />\n` +
                    `  <link rel="preconnect" href="${escapeHtmlAttr(origin)}" crossorigin />`,
            )
            .join('\n');
        const nextHtml = rawHtml.replace(markerRe, `$1\n${preconnectTags}\n  $2`);
        if (nextHtml !== rawHtml) {
            fs.writeFileSync(indexHtmlFile, nextHtml, 'utf8');
        }
    }
}

console.info(
    `[sync-url] Server=${serverUrl} | Fallbacks=${fallbackUrls.join(',') || 'none'} | Brand=${brandName} | Version=${clientVersion}`,
);
