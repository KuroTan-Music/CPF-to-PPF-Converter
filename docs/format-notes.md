# CPF and PPF format notes

These observations describe the formats as seen in working samples and synthetic fixtures. The original packs, generated PPF files, instrument information and analysis dumps are kept outside the source tree.

## Pack and item boundaries

- CPF starts with an XPFH header, an ENCI field and a CSEC field. The parser recognizes the observed 104-byte prefix. CPF sections use 16-byte alignment and reset the phase of a 128-byte XOR pattern at section boundaries.
- The converter recovers a candidate pattern from a known UVF XML prefix or a repeating content block. It checks the decoded pack ID and looks for aligned item headers. Some CPF files contain neither recoverable pattern with these methods.
- Repeated waveform data in some PSR-SX600 packs produced many false UVF matches. Checking the fixed EUID header and the pack ID before searching for items rejects those candidates without repeatedly scanning the pack for each possible phase.
- Some older UVF 1.5 headers place the version between the two namespace declarations. The converter recognizes both orders. The Vietnamese PSR-SX600 CPF uses the older order and converts directly from its CPF. The result passed structural and waveform-reference validation with 18 voices, 12 styles and 283 waveforms.
- The ETIT header carries its padded extent. The last byte of its data is the original UTF-8 byte length modulo 16. A title whose length is already divisible by 16 still has a full padding block. The parser compares the available prefix of the fill bytes with the EUID padding.
- An optional EICQ contains a PNG. The converter verifies chunk CRCs and keeps the image through IEND. This accounts for the small icon-tail difference observed in the Genos2 C-POP comparison.
- PPF uses an empty XPFH marker, EUID and ETIT pack fields, optional EICQ and one BLOB per item. Chunk sizes are big-endian and PPF chunk data is aligned to four bytes. Item data includes EUID, ETIT, optional EEXT and EICO, and FBIN.

## Waveform typing and validation

The Back In Time analysis found waveform entries with FORM/YTWV/APCp payloads and a missing EEXT. The converter adds APCp only when those signatures and the FORM length agree. It preserves the existing metadata values and payload bytes.

Some already-typed YTWV entries begin with a COMM subchunk. A final, aligned waveform can have its own full 16-byte CPF padding block.

The independent PPF validator checks chunk boundaries, ID uniqueness, recognized payload signatures and UVF waveform references. Some older mono 16-bit YTWV payloads declare a FORM extent 2, 4 or 6 bytes larger than the FBIN payload. The validator accepts this variant when the subchunks fit the FBIN extent and the final SSND contains exactly the unpadded PCM samples declared in COMM. The converter preserves the original waveform bytes. Other FORM-size discrepancies still produce warnings. An unresolved reference or an unrecognized item type fails conversion. Referenced filenames are compared as stored after XML entity decoding.

Some packs assign the same EUID to differently named YTWV waveforms. The converter retains the first ID and assigns an unused ID of the same shape to each later waveform in that group. UVF links use waveform filenames, so the original waveform names, payloads, and UVF data are preserved. Duplicate IDs involving other item types or repeated waveform names still fail validation.

## Embedded media

Packs can include standalone WAV and MP3 audio and TXT notes. WAV validation checks the RIFF extent, subchunk boundaries, format, and data. MP3 validation checks Layer III frame boundaries and allows an optional leading ID3v2 tag and trailing ID3v1 tag. TXT validation accepts UTF-8 and rejects binary control characters. The converter copies these payloads into the PPF byte for byte.

## Evidence and compatibility

- The current engine converted 42 local CPF samples and passed PPF structural and waveform-reference validation on all 42. They included the older Superior Pack, all seven Middle Eastern packs and the 24 packs from the earlier SX720/SX920 batch.
- The Genos2 C-POP comparison matched the metadata and content of 6,004 entries byte for byte. The PNG tail accounts for the whole-file difference.
- The repaired Genos2 Back In Time output opened in Yamaha Expansion Manager (YEM) in the earlier manual test. The original conversion had 515 waves lacking EEXT and 40 voices affected by the missing waveform type. The SX920 C-POP output from the earlier work also opened in YEM.
- YEM import and device playback coverage varied in the earlier manual checks.
- The Genos2 DX7 pack illustrates a separate compatibility question. Its prior SX920 YEM installation attempt stopped at the installation stage.
- The successful samples used CPF alone. They provide no coverage for variants that might need other inputs. Two additional small CPF samples failed pattern recovery and produced no PPF.
- PPF validation, YEM import, USB install-file creation, and playback on the target keyboard are separate checks. The automated tests exercise PPF validation with generated samples.
