# CPF to PPF Converter Changelog

[한국어](CHANGELOG.ko.md)

Changes in CPF to PPF Converter versions 1.0.0 through 1.0.9.

## 1.0.9

- Windows, macOS, and the web now convert protected CPI pack installation files to PPI pack installation files. Select or drop `.cpi` files beside `.cpf` files; each CPI produces a `.ppi` with the same base name.
- The PPI keeps the model (`XMDL`), text encoding (`XCCC`) and pack ID (`XPID`) from the CPI and preserves the `VWDL`, `VWST`, `VPRS` and `PACK` sections byte for byte. Against a PPI saved by Yamaha Expansion Manager 2.12.1 from the same pack, the result is identical except for that retained pack ID.
- Multi-pack CPIs with several `PACK` sections convert to one PPI carrying every pack in order. Pack-level fields such as `EEXT` (`cpf`) are preserved, and the result reports the combined pack titles with the total item count.
- Conversion results, output collision prompts, skip, cancel, retry, queue restore and downloads work for `.ppi` outputs as they do for `.ppf`.
- Protected CPI files that use other layouts or cannot be decoded are rejected with an error and leave existing outputs in place. Keyboard installation could not be tested in this release.
- Updated the app labels and all 30 languages for CPF or CPI input.

## 1.0.8

- Windows, macOS, and the web now convert packs with embedded WAV and MP3 audio and UTF-8 TXT entries, preserving their original names and contents.
- The converter keeps separately named waveforms that share an internal item ID. It assigns unique IDs in the PPF while preserving waveform data, names, and voice links.
- Click an empty area in a Windows or macOS file-list row to toggle its selection.
- Drag selected rows to reorder the Windows and macOS file lists before converting. The apps remember the order of queued files.

## 1.0.7

- The web app synchronizes CPF additions, removals, and clearing the list across tabs in the same browser profile.
- Added **Retry failed files** between **Error details** and **Convert** on Windows, macOS, and the web. Retry runs only failed entries and preserves successful results. **Convert** processes the full list.
- The Mac save-folder picker uses the app’s language for folder search, new folder, and cancel.
- Windows, macOS, and the web now share an icon menu for **System**, **Light**, and **Dark**. Hover over the monitor, sun, or moon to see the mode name. Each app remembers your choice, and System mode follows changes to the operating system’s appearance.
- The web app uses the desktop color palette and places the appearance and language controls below the title on the right in left-to-right layouts.
- Added **Remove** beside each CPF. Removing one file or clearing the list deletes the browser's local copies.
- The CPF list now survives a page reload or browser restart in the same profile. Restored files return as **Queued** and can be converted again.
- When the browser reports a file drop without a readable file, the converter asks you to extract the archive entry before adding it.

## 1.0.6

- Added a web converter. Select or drop CPF files in the browser and download the resulting PPF files. Conversion and downloads happen on your device. The web app supports all 30 languages listed below. It follows the browser's language preferences and remembers your selection. The project includes a manual deployment workflow for GitHub Pages.
- Added a macOS Universal app that runs natively on Intel and Apple Silicon Macs and shares the Windows conversion engine.
- On first launch, the Mac app uses the first supported language in your macOS language preferences. The Windows app uses the Windows display language. Both apps fall back to English when the system language is unsupported.
- Both desktop apps save the language you select and restore it at the next launch, along with the save folder and pending queue.
- Some legacy YTWV waveforms declare a slightly larger size in the FORM header than the payload contains. The converter accepts this variant without a warning when all PCM samples are present. Other size mismatches still produce warnings.
- Drag CPF files from your desktop, file manager, or an archive app that provides files through drag and drop. Drag the column dividers to resize **File**, **Status**, and **Details**.
- Added Turkish, Romanian, Persian, Polish, Greek, Hindi, Ukrainian, Hungarian, Czech, Thai, Dutch, Norwegian Bokmål, Swedish, Serbian, and Bulgarian, bringing support to 30 languages. The Persian interface uses a right-to-left layout.
- On Mac, Bandizip can provide a filename before it finishes extracting the CPF. The converter waits for the file to appear and for its size and timestamps to settle before adding it to the list. If you quit immediately after removing an entry, the app finishes cleaning up the temporary copy.
- Localized native Mac menus and app dialogs. Improved Hindi and Thai font support and the layout of longer labels in both desktop apps. Serbian is available in Cyrillic and Latin.

The 30 supported languages are English, German, French, Spanish, Italian, Simplified Chinese, Traditional Chinese, Japanese, Korean, Arabic, Portuguese (Portugal), Portuguese (Brazil), Vietnamese, Indonesian, Russian, Turkish, Romanian, Persian, Polish, Greek, Hindi, Ukrainian, Hungarian, Czech, Thai, Dutch, Norwegian Bokmål, Swedish, Serbian (Cyrillic and Latin), and Bulgarian.

## 1.0.5

- Reopening the app restores the last save folder and the CPF files still marked **Queued**, in their original order.
- Closing the window during conversion stops the active file and saves the rest of the queue for the next launch. Saved PPF files are preserved.
- Removing files or clearing the list is reflected the next time the app opens.

## 1.0.4

- The app remembers the last save folder. Deleting the app folder and extracting a fresh copy of the ZIP resets that setting.
- During conversion, **Error details** becomes **Skip file**. Use it to stop processing the current file and move on to the next one.
- During conversion, **Convert** becomes a red **Cancel** button. Cancelling stops the active file and the rest of the batch. Saved PPF files are preserved.
- Fixed repeated full-pack scans in some SX600 packs where repeating data was mistaken for a candidate chunk pattern. All 26 local SX600 CPF samples passed conversion validation.

## 1.0.3

- Added **Clear file list** next to **Remove selected**. Clearing the list preserves the source and output files.
- When a PPF with the same name exists, choose **Overwrite**, **Save with a number**, or **Skip this file** for each conflict. Numbered saves use the first available suffix, such as `(1)` or `(2)`.
- Added the creator credit `Made By KuroTan` to the window title.

## 1.0.2

- Moved the save folder field above the file list to give long paths more room. Moved **Convert** and **Error details** below the list.
- Added support for UVF 1.5 headers that place the version attribute between the two namespace declarations. The converter can produce a PPF with 18 voices, 12 styles, and 283 waveforms from `Vietnamese_SX600.cpf` alone.

## 1.0.1

This build was originally labeled 1.1.0.

- PPF validation applies the same rules to uppercase item types such as `STY`, `MID`, and `RGT` as to their lowercase equivalents. The output preserves the original EEXT values, item names, IDs, and FBIN bytes.
- Added **Error details** so users can read and copy the diagnostic for a failed file.
- Added light and dark modes with a sun and moon toggle and displayed the version in the window title.
- Added Arabic, Portuguese (Portugal), Portuguese (Brazil), Vietnamese, Indonesian, and Russian, bringing support to 15 languages. The Arabic interface uses a right-to-left layout.

## 1.0.0

- First offline Windows release. Select multiple CPF files and convert each to a separate PPF.
- Validates the PPF structure and waveform references for each file. If a file fails conversion, the app continues processing the batch and skips saving that result.
- Supports English, German, French, Spanish, Italian, Simplified Chinese, Traditional Chinese, Japanese, and Korean. The converter preserves original pack, voice, and style names.
- Included conversion and format notes, along with tests that use synthetic samples, in the source project.
