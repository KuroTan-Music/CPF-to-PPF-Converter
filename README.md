# CPF to PPF Converter

An open-source Windows utility for converting Yamaha CPF expansion packs to PPF.

This project is open source so musicians and developers can inspect how a CPF becomes a PPF and reproduce the process. The [format notes](docs/format-notes.md) explain how the converter reads protected CPF chunks, rebuilds PPF items, and validates the result. The [conversion entry point](src/convert.mjs) follows the same steps in code.

## Run on Windows

Extract the portable ZIP and double-click `Start.cmd`. The package uses Windows PowerShell 5.1 and includes the Node.js runtime. To run from a source checkout, install Node.js 24 and open `Start.cmd` from the project folder.

1. Select **Add CPF files** and choose one or more CPF files.
2. Choose a **Save folder**.
3. Select **Convert** and check the result beside each file.
4. To inspect a failure, select its row and choose **Error details**. You can select and copy the original diagnostic.

Every successful conversion produces a separate `.ppf` with the input file's base name. When a validated result would use an existing filename, choose **Overwrite**, **Save with a number** or **Skip this file**. Numbered outputs use the first available suffix, such as `My Pack (1).ppf`. A failed conversion leaves any existing output in place, and the remaining files continue. **Clear file list** removes all queue entries while keeping the destination and its files. The app runs offline.

The app remembers the last save folder and CPF files still marked **Queued** in the extracted app folder. Reopening the same copy restores the folder and the queued files in order. Closing during conversion stops the active file and keeps the queued files for next time. A fresh extraction starts with a blank save folder and an empty list.

While conversion is running, **Skip file** stops the current file and starts the next one. The red **Cancel** button stops the current file and the rest of the batch. Completed outputs stay in place.

The language selector supports English, German, French, Spanish, Italian, Simplified Chinese, Traditional Chinese, Japanese, Korean, Arabic, Portuguese (Portugal), Portuguese (Brazil), Vietnamese, Indonesian and Russian. Original pack and item names are preserved. Use the sun or moon button to switch between light and dark modes.

The converter validates supported CPF and PPF structures and waveform links. Successful conversion is followed by separate YEM import and target-keyboard compatibility checks. Format observations and sample coverage are recorded in the [format notes](docs/format-notes.md).

## Test from source

Run these commands from the project folder. The tests generate synthetic packs and exercise filename independence, waveform validation, output collisions, saved preferences, batch interruption and language switching.

```powershell
node --test test/convert.test.mjs
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File .\test\windows-smoke.ps1
```

## Build a portable ZIP

Download an official Node.js 24 Windows ZIP for x64 or ARM64 and the `SHASUMS256.txt` for the same release. The build checks the archive hash using that manifest and bundles `node.exe` and its license. [Node.js release archive and signed checksums](https://nodejs.org/en/download/archive/v24.18.0)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-portable.ps1 `
  -NodeArchive 'C:\Downloads\node-v24.18.0-win-x64.zip' `
  -Checksums 'C:\Downloads\SHASUMS256.txt'
```

The versioned ZIP is written under `dist` by default. Pass `-Output` to choose a different filename. Use the ZIP that matches the target Windows architecture.

## Versions

See the [Korean release notes](CHANGELOG.md) for versions 1.0.0 through 1.0.5. The earlier 1.1.0 build is recorded as 1.0.1.

## License

Copyright (c) 2026 KuroTan

This project is licensed under GPL-3.0-only. See [LICENSE](LICENSE).

The runtime in a portable build uses its own license, included as `runtime/LICENSE`.
