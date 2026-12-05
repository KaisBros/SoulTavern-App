# SoulTavern App

**SoulTavern App** is the official cross-platform desktop and mobile client for the personal, non-commercial **SoulTavern** community portal built around open-source [SillyTavern](https://github.com/SillyTavern/SillyTavern).

## Download Pre-Built Installers

Pre-built client binaries for all 5 platforms are published under [GitHub Releases](https://github.com/KaisBros/SoulTavern-App/releases):

- **Windows:** Setup installer (`.exe`), Portable executable (`.exe`), and `.msi`
- **macOS:** Apple Silicon (`arm64`) and Intel (`x64`) `.dmg`
- **Linux:** `.AppImage`, `.deb`, and `.rpm`
- **Android:** `arm64-v8a` and `armeabi-v7a` `.apk`
- **iOS:** Unsigned `arm64` `.ipa` (for sideloading)

## Highlights

- Clean native desktop and mobile shell connecting directly to your configured SoulTavern community gateway
- Built-in server URL selector with live connectivity check
- Discord OAuth2 sign-in handoff via system browser deep-link/ticket flow
- Custom branding (`config/brand.json`) and unified multi-platform icon assets

## Repository Structure

```text
SoulTavern-App/
├── app/
│   ├── scripts/             # Build-time server URL & brand sync helper
│   ├── src-tauri/           # Native wrapper manifest, Rust entrypoints, and platform icons
│   ├── ui/                  # Launcher interface (HTML/CSS/JS)
│   └── package.json
├── config/
│   └── brand.json           # Display brand name
└── README.md
```

## Building From Source

Prerequisites: Node.js 20+ and Rust stable toolchain.

```bash
cd app
npm install
DEFAULT_SERVER_URL="https://soultavern.is-local.org" npm run sync-url
npm run build
```

## Upstream Attribution

SoulTavern connects to an unmodified upstream [SillyTavern](https://github.com/SillyTavern/SillyTavern) core. All upstream licenses and credits remain with the SillyTavern authors.
