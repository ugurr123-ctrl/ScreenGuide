# Tavriqelo ScreenGuide – Step-by-Step Guide Maker

**Turn browser clicks into editable, step-by-step guides with screenshots.**

Tavriqelo ScreenGuide is a free, account-free, 100% local Chrome Manifest V3 extension. Click **Start recording** on any web page, complete your workflow normally, edit or mask sensitive areas directly in the screenshot pixels, and export a standalone offline HTML guide or Markdown text.

## Features

- **Single-tab local recording**: Uses minimal Chrome permissions (`storage`, `activeTab`, `scripting`) with no broad host permissions and no always-on content scripts.
- **Smart click capture**: Records trusted left clicks on interactive targets (`Click Settings`, etc.), skips keystrokes/scroll/hover/clipboard, deduplicates bounced events, and queues screenshot capture within Chrome's rate limits.
- **Navigation & tab-switch protection**: Pauses when you switch tabs or lose `activeTab` access (with one-click **Resume on this page**), and guards against capturing screenshots from the wrong page during navigation races.
- **Privacy & pixel-level masking**: Excludes password, OTP, payment, and user-marked private fields from steps; auto-masks visible sensitive regions before writing to IndexedDB (or skips the screenshot if masking cannot be verified); supports manual opaque pixel redaction in the editor.
- **Local persistence**: Stores guide metadata in `chrome.storage.local` and screenshot Blobs in IndexedDB with serialized write queuing and automatic orphan Blob cleanup.
- **Offline HTML & Markdown export**: Generates a self-contained HTML file with embedded pixel-masked PNGs, escaped plain-text content, strict CSP, zero remote resources, and zero executable JavaScript.

## Development Commands

```bash
npm install
npm run lint
npm test
npm run build
```

`npm run build` compiles the extension into `dist/`, validates `dist/manifest.json` and all local HTML asset references, and creates an installable ZIP package at `release/tavriqelo-screenguide.zip` with `manifest.json` at its root.

## Install in Chrome (Load unpacked)

1. Run `npm install` and `npm run build` (or extract `release/tavriqelo-screenguide.zip`).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `dist/` directory (or the extracted ZIP folder containing `manifest.json`).
5. Pin **Tavriqelo ScreenGuide** in the Chrome toolbar, open a regular website, and click **Start recording**.
