# CPF to PPF Converter

An open-source utility for converting Yamaha CPF expansion packs to PPF and protected CPI pack installation files to PPI on Windows, macOS, and the web.

[Download the desktop apps](https://github.com/KuroTan-Music/CPF-to-PPF-Converter/releases) · [Open the web converter](https://kurotan-music.github.io/CPF-to-PPF-Converter/)

This project is open source so musicians and developers can inspect how a CPF becomes a PPF or a CPI becomes a PPI, and reproduce the process. The [format notes](docs/format-notes.md) explain how the converter reads protected CPF and CPI contents, rebuilds PPF items or PPI sections, and validates the result. The [conversion entry point](src/convert.mjs) follows the same steps in code.

## ❤️ Support Development
CPF to PPF Converter is a free and open-source project developed and maintained by KuroTan.

If you find this software helpful, please consider making a voluntary donation. Your support helps cover development costs, including software subscriptions and AI-assisted development tools, and supports future improvements.

All features are freely available to everyone. Donations are entirely optional.

[Donate via PayPal](https://paypal.me/kurotandonate)

Thank you for your support!

## Run on Windows

Extract the portable ZIP and double-click `Start.cmd`. The package uses Windows PowerShell 5.1 and includes the Node.js runtime. To run from a source checkout, install Node.js 24 and open `Start.cmd` from the project folder.

1. Select **Add CPF or CPI files** and choose one or more CPF or CPI files.
2. Choose a **Save folder**.
3. Select **Convert** and check the result beside each file.
4. To inspect a failure, select its row and choose **Error details**. Use **Retry failed files** to rerun the failed entries.

Every successful conversion produces a separate output with the input file's base name: `.ppf` for a CPF and `.ppi` for a CPI. When a validated result would use an existing filename, choose **Overwrite**, **Save with a number** or **Skip this file**. Numbered outputs use the first available suffix, such as `My Pack (1).ppf` or `My Install (1).ppi`. A failed conversion leaves any existing output in place, and the remaining files continue. **Clear file list** removes all queue entries while keeping the destination and its files. The app runs offline.

On Windows and macOS, you can also drag CPF or CPI files onto the file list from the desktop, file manager, or an archive app that supplies the selected entries through system drag and drop. On macOS, when an archive app such as Bandizip supplies a filename before extraction finishes, the converter waits for the file to appear and its size and timestamps to settle. Removing a queued archive entry also removes its private working copy. Drag a column header divider to adjust the width of **File**, **Status** or **Details**.

The app remembers the last save folder and CPF or CPI files still marked **Queued** in the extracted app folder. Reopening the same copy restores the folder and the queued files in order. Closing during conversion stops the active file and keeps the queued files for next time. A fresh extraction starts with a blank save folder and an empty list.

While conversion is running, **Skip file** stops the current file and starts the next one. The red **Cancel** button stops the current file and the rest of the batch. Completed outputs stay in place.

On first launch the app uses the Windows display language if supported, or English otherwise. The app remembers the language you select. Original pack and item names are preserved. Open the appearance icon to choose **System**, **Light**, or **Dark**. The app remembers your choice.

The converter validates supported CPF, CPI, PPF and PPI structures and waveform links. Yamaha Expansion Manager import and target-keyboard compatibility are separate checks. Format observations and sample coverage are recorded in the [format notes](docs/format-notes.md).

Version 1.0.8 preserves embedded WAV and MP3 audio and UTF-8 text. When two separately named waveforms share an internal item ID, the converter assigns a unique ID in the output so both waveforms and their voice links are retained.

Version 1.0.9 adds CPI to PPI conversion. The converter reads the pack model, text encoding and pack ID (`XPID`) from the CPI header, decrypts the `VWDL`, `VWST`, `VPRS` and `PACK` sections, and writes them to a PPI with the same pack ID. Multi-pack CPIs with several `PACK` sections become one PPI with every pack in order. The output matches a PPI saved by Yamaha Expansion Manager 2.12.1 from the same CPI pack in every byte except that retained pack ID. Older protected installation files with other section layouts are rejected with an error; see the format notes for coverage.

## Run on macOS

Extract the Universal ZIP to an APFS volume and open **CPF to PPF Converter.app**. The bundle includes native `x86_64` and `arm64` slices and runs offline. Select **Add CPF or CPI files**, choose a **Save folder**, then select **Convert** to write a validated `.ppf` or `.ppi` for each successful input. The Mac app stores the last save folder and queued paths in its Application Support folder. **Browse** opens a save-folder picker in the app’s language. You can filter the current folder’s subfolders, enter a path, open your home folder or mounted volumes, and create a directory.

On first launch the app uses the first supported language in your macOS preferred languages, with English as a fallback. The appearance icon opens the **System**, **Light**, and **Dark** modes. The app remembers both selections.

The macOS ZIP includes an ad-hoc-signed app.

The HTML in `mac/index.html` is the Electron interface. It runs inside the desktop app, which performs conversion offline through the bundled Node.js engine.

On Windows and macOS, click an empty area in a file row to toggle its selection. Select one or more rows and drag a selected row to move them together. Drop above or below another row to set their new position. The batch follows the displayed order, and reopening the app restores queued files in that order.

## Use the web converter

Open the [web converter](https://kurotan-music.github.io/CPF-to-PPF-Converter/). Add or drop CPF or CPI files, select **Convert**, then use **Download file** beside each successful result to download the `.ppf` or `.ppi`. The browser runs the shared converter in a Web Worker. CPF and CPI contents and converted results stay on the device. The browser manages the download location.

The web app keeps a local copy of each CPF or CPI in the current browser profile so the list survives reloading or closing the browser. Files reopen as **Queued**. Adding or removing a file or clearing the list updates other converter tabs in the same profile. A tab that is converting applies list changes when its batch ends. Use **Remove** beside a file or **Clear file list** to delete the saved copies. Saved downloads stay on your device. Clearing the site’s browser data also clears the list.

On all platforms, **Convert** processes the full list. **Retry failed files** processes the failed entries and preserves successful results. **Error details** remains available to inspect the failure.

Open the appearance icon to choose **System**, **Light**, or **Dark**. Hover over a mode icon to see its name. The web app uses the desktop color palette. System mode follows the operating system's appearance as reported by your browser. The browser remembers your selection.

You can drop extracted CPF or CPI files directly into the browser. Direct drops from Bandizip archive entries have been reported to work in Chrome and Edge on Windows and in Safari on macOS. If the drop does not reach the web app in Chrome or Edge on macOS, extract the file first and then drop or select it.

The web interface supports the same 30 languages listed below. It uses the first supported language from the browser’s preferences and remembers a manual choice.

### Build or publish the web converter

With Node.js 24 and npm installed, run these commands from the repository root.

```sh
npm ci --prefix web
npm test --prefix web
python3 -m http.server --bind 127.0.0.1 --directory web/dist 8080
```

Open `http://127.0.0.1:8080` to preview the build. To publish, select **Settings → Pages → Source → GitHub Actions** in the repository. In **Actions**, select **Deploy web converter → Run workflow** and choose the updated default branch. The workflow builds the static site and publishes the files in `web/dist`. [GitHub Pages workflow documentation](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

## Supported languages

The Windows, macOS, and web apps support English, German, French, Spanish, Italian, Simplified Chinese, Traditional Chinese, Japanese, Korean, Arabic, Portuguese (Portugal), Portuguese (Brazil), Vietnamese, Indonesian, Russian, Turkish, Romanian, Persian, Polish, Greek, Hindi, Ukrainian, Hungarian, Czech, Thai, Dutch, Norwegian Bokmål, Swedish, Serbian, and Bulgarian. Serbian is available in Cyrillic and Latin. Arabic and Persian use a right-to-left layout.

The language selector controls the converter's labels, menus, and messages. Built-in controls in native file pickers follow the operating system's language. Technical diagnostics are displayed as emitted by the conversion engine.

## Test from source

Run these commands from the project folder. The tests generate synthetic packs and exercise filename independence, waveform validation, output collisions, saved preferences, batch interruption and language switching.

```powershell
node --test test/convert.test.mjs test/cpi.test.mjs
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File .\test\windows-smoke.ps1
```

On macOS, run the shared engine and Mac queue tests with Node.js 24.

```sh
node --test test/convert.test.mjs test/cpi.test.mjs test/mac-conversions.test.mjs
```

## Build a portable ZIP

Download an official Node.js 24 Windows ZIP for x64 or ARM64 and the `SHASUMS256.txt` for the same release. The build checks the archive hash using that manifest and bundles `node.exe` and its license. [Node.js release archive and signed checksums](https://nodejs.org/en/download/archive/v24.18.0)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-portable.ps1 `
  -NodeArchive 'C:\Downloads\node-v24.18.0-win-x64.zip' `
  -Checksums 'C:\Downloads\SHASUMS256.txt'
```

The versioned ZIP is written under `dist` by default. Pass `-Output` to choose a different filename. Use the ZIP that matches the target Windows architecture.

## Build a macOS Universal ZIP

Put `electron-v45.7.0-darwin-x64.zip`, `electron-v45.7.0-darwin-arm64.zip` and the matching `SHASUMS256.txt` from the Electron release in `dist/mac-runtime`. Extract the official Node.js 24 headers archive and pass its `include/node` directory to the build. Apple Command Line Tools compile the Universal module for macOS archive drops. The Python build verifies both Electron archive hashes and checks the bundle signature before archiving the app. [Electron v45.7.0 release](https://github.com/electron/electron/releases/tag/v45.7.0) · [Node.js 24.18.0 archive](https://nodejs.org/en/download/archive/v24.18.0)

Run from the project folder on macOS. Use a temporary directory on APFS for bundle assembly, signing and extraction, including when the source lives on NTFS.

```sh
mac_work=$(mktemp -d /private/tmp/cpf-to-ppf-macos.XXXXXXXX)
archive="$mac_work/CPF-to-PPF-Converter-$(cat VERSION)-macOS-Universal.zip"
TMPDIR="$mac_work" python3 build-macos.py --cache dist/mac-runtime \
  --node-headers '/path/to/node-v24.18.0/include/node' --output "$archive"
ditto -x -k "$archive" "$mac_work"
codesign --verify --strict --deep "$mac_work/CPF to PPF Converter.app"
open "$mac_work/CPF to PPF Converter.app"
```

## Versions

Version 1.0.9 covers Windows, macOS, and the web app. Read the full version history in [English](CHANGELOG.md) or [Korean](CHANGELOG.ko.md). The web app reads `web/VERSION`, and desktop builds read the root `VERSION`. The earlier 1.1.0 desktop build is recorded as 1.0.1.

## License

Copyright (c) 2026 KuroTan

This project is licensed under GPL-3.0-only. See [LICENSE](LICENSE).

The runtime in a portable build uses its own license, included as `runtime/LICENSE`.
