# Session Switcher Pro

A modern Chrome MV3 multi-account session manager engineered for strict single-page apps (**Meta / Facebook / Instagram / Threads / Muse.ai**, SSO portals, SaaS dashboards) with a **macOS Tahoe (Liquid Glass)** Side Panel & Popup UI and built-in **GitHub Releases OTA Update Checker**.

## Key Features

### High-Compatibility Session Engine
- **Cross-Domain SSO Site Groups**: Switch linked domains together in one atomic operation (includes built-in **Meta & Muse** group covering `muse.ai`, `facebook.com`, `meta.com`, `messenger.com`, `instagram.com`, `threads.net`, `fb.com`).
- **Full Cookie Fidelity (CHIPS)**: Captures & restores `HttpOnly`, `Secure`, `SameSite`, `__Host-` / `__Secure-`, and partitioned CHIPS (`partitionKey`) cookies.
- **Lossless IndexedDB + Storage**: Captures and restores `localStorage`, `sessionStorage`, and `IndexedDB` (preserving `Date`, `Uint8Array`, `ArrayBuffer`, `Map`, `Set`, `Blob`, `RegExp`).
- **Tab Parking + Atomic `document_start` Restore Gate**: Parks all sibling tabs in the site group during a switch so active SPAs cannot race or overwrite cookies/IndexedDB while restoring.
- **Auto-Save Before Switching**: Optionally saves active session changes before switching to another profile.
- **AES-256-GCM Encrypted Backups**: Password-protected backup/restore (plus legacy v1.x import compatibility).

### macOS Tahoe UI & Power Tools
- **Native Chrome Side Panel + Popup Toggle**: Dock in the browser sidebar (`chrome.sidePanel`) or switch to classic popup mode anytime.
- **Side-by-Side Private Window**: Launch any saved account into an isolated Incognito window (cookies + `localStorage` + `sessionStorage` + `IndexedDB`) so you can run **2 accounts of the same site simultaneously** without affecting your normal window.
- **Light & Dark Liquid Glass Themes**: Auto-follows system appearance or toggle manually.
- **All-Sites Vault & Jump-and-Switch**: Search and switch saved accounts across all domains from one place.
- **Quick Swap Shortcut**: Press `Alt+Shift+Q` (macOS: `Option+Shift+Q`) to instantly swap between your two most recent accounts.
- **Session Health & Live Drift**: Detects expired cookies, expiring tokens, and live session drift.
- **Pin, Tags, Duplicate & 24h Undo Trash**: Organize accounts and recover accidental deletes.
- **Live Cookie & JWT Inspector + Shield Lock**: Inspect live cookies, decode JWT payloads/expiry, lock protected cookies from Clean Slate wipes, export as JSON / Netscape `cookies.txt` / cURL / `Cookie:` header, and paste-import raw cookie headers.

### Built-in OTA Update Checker (GitHub Releases)
- Checks `https://api.github.com/repos/kaylaradf/session-switcher-pro/releases/latest` automatically every 12 hours via `chrome.alarms` (toggleable in Preferences) and on demand via **⋯ → Check for Updates…**.
- Displays a floating update banner and a **Software Update** sheet with release notes, 1-click `.zip` download, and 3-step reload instructions (all saved sessions in `chrome.storage.local` are preserved).
- Automated GitHub Actions workflow (`.github/workflows/release.yml`) builds, tests, packages `session-switcher-vX.Y.Z-chrome.zip`, and publishes a GitHub Release on every `v*` tag push.

## Installation (Unpacked)

1. Download the latest `session-switcher-v*-chrome.zip` from [GitHub Releases](https://github.com/kaylaradf/session-switcher-pro/releases/latest).
2. Extract the ZIP to a folder on your computer.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder.

### Updating via OTA
When an update is available:
1. Click **Review Update** in the banner (or **⋯ → Check for Updates…**).
2. Click **Download Update ZIP** and extract it over your existing extension folder.
3. Click the **Reload (↻)** button on `chrome://extensions`. Your saved accounts and settings stay intact.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run test:e2e
```

To release a new version:
1. Bump `"version"` in `manifest.json` and `package.json`.
2. Commit, tag `vX.Y.Z`, and push the tag (`git push origin vX.Y.Z`) — GitHub Actions will automatically build, test, and attach the Chrome ZIP to the GitHub Release.
