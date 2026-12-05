import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(appRoot, '..');
const targetFile = path.resolve(appRoot, 'ui/server-config.js');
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

let clientVersion = '1.0.0';
try {
    if (fs.existsSync(pkgJsonPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        if (pkg?.version) clientVersion = String(pkg.version).trim();
    }
} catch {}

let serverUrl = 'http://localhost:3000';
if (fs.existsSync(targetFile)) {
    const raw = fs.readFileSync(targetFile, 'utf8');
    const match = raw.match(/__ST_DEFAULT_SERVER_URL__\s*=\s*("([^"\\]|\\.)*")/);
    if (match) {
        try {
            serverUrl = JSON.parse(match[1]);
        } catch {}
    }
}

const envUrl = String(process.env.DEFAULT_SERVER_URL || '').trim();
if (envUrl) {
    serverUrl = envUrl.replace(/\/+$/, '');
}

const content = [
    '// Auto-managed configuration for multi-platform client',
    `window.__ST_DEFAULT_SERVER_URL__ = ${JSON.stringify(serverUrl)};`,
    `window.__ST_BRAND_NAME__ = ${JSON.stringify(brandName)};`,
    `window.__ST_CLIENT_VERSION__ = ${JSON.stringify(clientVersion)};`,
    '',
].join('\n');

fs.writeFileSync(targetFile, content, 'utf8');
console.info(`[sync-url] Server=${serverUrl} | Brand=${brandName} | Version=${clientVersion}`);
