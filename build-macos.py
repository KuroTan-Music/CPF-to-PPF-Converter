"""Build a macOS Universal .app from the two official Electron archives."""

import argparse
import hashlib
import os
import plistlib
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
from pathlib import Path, PurePosixPath
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
ELECTRON = "45.7.0"
PRODUCT = "CPF to PPF Converter"
BUNDLE_ID = "org.kurotanmusic.cpf-to-ppf-converter"
CPU_TYPES = (0x01000007, 0x0100000C)
THIN_MAGIC = b"\xcf\xfa\xed\xfe"
FAT_MAGIC = 0xCAFEBABE
APPLICATION_FILES = (
    "VERSION", "LICENSE", "app/locales.json", "app/themes.json",
    "app/appearance.json", "app/appearance.mjs", "app/appearance.css",
    "mac/conversions.mjs", "mac/drop-files.mjs", "mac/folders.mjs", "mac/folder-picker.mjs", "mac/index.html", "mac/locales.mjs", "mac/main.mjs", "mac/preload.cjs",
    "mac/menu-labels.json", "mac/start.mjs", "mac/window.css", "mac/window.mjs",
    "src/chunks.mjs", "src/convert.mjs", "src/cpi.mjs", "src/cpf-pattern.mjs", "src/cpf.mjs",
    "src/png.mjs", "src/ppf.mjs", "src/worker.mjs",
)


def checked_archives(cache):
    expected = {}
    for line in (cache / "SHASUMS256.txt").read_text(encoding="utf-8").splitlines():
        digest, file_name = line.split(maxsplit=1)
        expected[file_name.lstrip("*")] = digest
    paths = []
    for architecture in ("x64", "arm64"):
        archive = cache / f"electron-v{ELECTRON}-darwin-{architecture}.zip"
        checksum = hashlib.sha256()
        with archive.open("rb") as data:
            for block in iter(lambda: data.read(1024 * 1024), b""):
                checksum.update(block)
        if checksum.hexdigest() != expected.get(archive.name):
            raise ValueError(f"Electron archive checksum mismatch: {archive.name}")
        paths.append(archive)
    return paths


def members(archive):
    entries = {}
    for entry in archive.infolist():
        path = PurePosixPath(entry.filename)
        if entry.is_dir() or path.parts[0] != "Electron.app":
            continue
        if "\\" in entry.filename or any(part == ".." or ":" in part for part in path.parts):
            raise ValueError(f"Unexpected Electron path: {path}")
        entries[str(path.relative_to("Electron.app"))] = entry
    return entries


def merged_executable(destination, x64, arm, x64_size, arm_size):
    slices = []
    offset = 8 + 20 * 2
    for binary, expected_cpu, size, align in zip(
        (x64, arm), CPU_TYPES, (x64_size, arm_size), (12, 14)
    ):
        header = binary.read(12)
        if header[:4] != THIN_MAGIC:
            raise ValueError(f"Architecture-specific resource has no merge rule: {destination.name}")
        cpu, subtype = struct.unpack("<II", header[4:])
        if cpu != expected_cpu:
            raise ValueError(f"Unexpected Mach-O CPU in {destination.name}")
        alignment = 1 << align
        offset = (offset + alignment - 1) & ~(alignment - 1)
        slices.append((binary, header, (cpu, subtype, offset, size, align)))
        offset += size
    with destination.open("wb") as out:
        out.write(struct.pack(">II", FAT_MAGIC, len(slices)))
        for _, _, metadata in slices:
            out.write(struct.pack(">IIIII", *metadata))
        for binary, header, (_, _, start, _, _) in slices:
            out.seek(start)
            out.write(header)
            shutil.copyfileobj(binary, out)


def assemble_runtime(bundle, x64_path, arm_path):
    links = {}
    modes = {}
    executables = []
    with ZipFile(x64_path) as x64, ZipFile(arm_path) as arm:
        left, right = members(x64), members(arm)
        for name in sorted(left.keys() | right.keys()):
            a, b = left.get(name), right.get(name)
            entry = a or b
            archive = x64 if a else arm
            if not a or not b:
                if PurePosixPath(name).name not in (
                    "v8_context_snapshot.arm64.bin", "v8_context_snapshot.x86_64.bin"
                ):
                    raise ValueError(f"Unexpected single-architecture resource: {name}")
            if name.endswith("/default_app.asar"):
                continue
            mode = entry.external_attr >> 16
            if stat.S_ISLNK(mode):
                target = archive.read(entry).decode("utf-8")
                parts = PurePosixPath(target).parts
                if not a or not b or x64.read(a) != arm.read(b) or "/" in target[:1] or ".." in parts:
                    raise ValueError(f"Unexpected framework symlink: {name}")
                links[name] = target
                continue
            path = bundle.joinpath(*PurePosixPath(name).parts)
            path.parent.mkdir(parents=True, exist_ok=True)
            modes[name] = mode & 0o777 or 0o644
            if a and b and (a.CRC, a.file_size) != (b.CRC, b.file_size):
                with x64.open(a) as first, arm.open(b) as second:
                    merged_executable(path, first, second, a.file_size, b.file_size)
                executables.append(name)
            else:
                with archive.open(entry) as source, path.open("wb") as out:
                    shutil.copyfileobj(source, out)
            path.chmod(modes[name])
        for file in ("LICENSE", "LICENSES.chromium.html"):
            licenses = bundle / "Contents" / "Resources" / file
            licenses.write_bytes(x64.read(file))
    return links, modes, executables


def install_application(bundle, version):
    info_path = bundle / "Contents" / "Info.plist"
    with info_path.open("rb") as file:
        info = plistlib.load(file)
    info.update({
        "CFBundleIdentifier": BUNDLE_ID,
        "CFBundleName": PRODUCT,
        "CFBundleDisplayName": PRODUCT,
        "CFBundleVersion": version,
        "CFBundleShortVersionString": version,
        "NSHumanReadableCopyright": "Copyright (c) 2026 KuroTan",
    })
    with info_path.open("wb") as file:
        plistlib.dump(info, file)

    payload = bundle / "Contents" / "Resources" / "app"
    payload.mkdir()
    (payload / "package.json").write_text(
        '{\n  "name": "cpf-to-ppf-converter",\n  "version": "' + version +
        '",\n  "main": "mac/start.mjs",\n  "private": true\n}\n', encoding="utf-8"
    )
    for name in APPLICATION_FILES:
        destination = payload / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        # NTFS flags and extended attributes can prevent signing on APFS.
        shutil.copyfile(ROOT / name, destination)


def install_file_promises(bundle, node_headers, prebuilt):
    target = bundle / "Contents" / "Resources" / "app" / "mac" / "file-promises.node"
    if prebuilt:
        shutil.copyfile(prebuilt, target)
    else:
        if sys.platform != "darwin" or not node_headers or not (node_headers / "node_api.h").is_file():
            raise ValueError("Pass --node-headers pointing to include/node on macOS, or --file-promises-addon with a prebuilt Universal module.")
        subprocess.run([
            "/usr/bin/clang", "-arch", "x86_64", "-arch", "arm64", "-mmacosx-version-min=12.0",
            "-bundle", "-fobjc-arc", "-O2", "-undefined", "dynamic_lookup", "-framework", "AppKit",
            "-I", str(node_headers), str(ROOT / "mac" / "file-promises.m"), "-o", str(target),
        ], check=True)
    if sys.platform == "darwin":
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", str(target)], check=True)
    return target.relative_to(bundle).as_posix()


def sign_bundle(bundle, links, signer):
    if sys.platform == "darwin":
        for name, target in links.items():
            os.symlink(target, bundle / name)
        subprocess.run(["/usr/bin/codesign", "--force", "--deep", "--sign", "-", str(bundle)], check=True)
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep", str(bundle)], check=True)
        return
    if not signer:
        raise ValueError("Specify --signer with the rcodesign executable for this Windows build.")
    subprocess.run([str(signer), "sign", str(bundle)], check=True)


def archive_bundle(bundle, target, links, modes):
    with ZipFile(target, "x", compression=ZIP_DEFLATED, compresslevel=3) as archive:
        try:
            for path in sorted(bundle.rglob("*")):
                if path.is_symlink() or not path.is_file():
                    continue
                name = path.relative_to(bundle).as_posix()
                member = ZipInfo.from_file(path, f"{bundle.name}/{name}")
                member.create_system = 3
                member.external_attr = (stat.S_IFREG | modes.get(name, 0o644)) << 16
                member.compress_type = ZIP_DEFLATED
                with path.open("rb") as source, archive.open(member, "w") as out:
                    shutil.copyfileobj(source, out)
            for name, symlink in links.items():
                member = ZipInfo(f"{bundle.name}/{name}")
                member.create_system = 3
                member.external_attr = (stat.S_IFLNK | 0o777) << 16
                archive.writestr(member, symlink.encode("utf-8"))
        except Exception:
            archive.close()
            target.unlink(missing_ok=True)
            raise


def verify_universal(bundle, executables):
    if "Contents/MacOS/Electron" not in executables:
        raise ValueError("The application launcher was not merged.")
    for path in executables:
        with (bundle / path).open("rb") as file:
            magic, count = struct.unpack(">II", file.read(8))
            if magic != FAT_MAGIC or count != 2:
                raise ValueError(f"Expected a Universal executable: {path}")
            entries = [struct.unpack(">IIIII", file.read(20)) for _ in range(count)]
            if {entry[0] for entry in entries} != set(CPU_TYPES):
                raise ValueError(f"Invalid Universal architectures: {path}")
            for cpu, _, offset, size, _ in entries:
                file.seek(offset)
                if size < 32 or file.read(8) != THIN_MAGIC + struct.pack("<I", cpu):
                    raise ValueError(f"Invalid Universal slice: {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True, help="Directory with Electron zips and SHASUMS256.txt")
    parser.add_argument("--signer", type=Path, help="rcodesign executable when building from Windows")
    parser.add_argument("--node-headers", type=Path, help="Directory containing the official Node.js node_api.h header")
    parser.add_argument("--file-promises-addon", type=Path, help="Prebuilt Universal file-promises.node for cross-building")
    parser.add_argument("--output", type=Path, help="Output ZIP filename")
    args = parser.parse_args()

    version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    target = args.output or ROOT / "dist" / f"CPF-to-PPF-Converter-{version}-macOS-Universal.zip"
    target = target.resolve()
    if target.exists():
        raise FileExistsError(f"The output ZIP already exists: {target}")
    paths = checked_archives(args.cache)
    target.parent.mkdir(parents=True, exist_ok=True)
    work_parent = None if sys.platform == "darwin" else target.parent
    with tempfile.TemporaryDirectory(prefix="cpf-mac-", dir=work_parent) as temp:
        bundle = Path(temp) / (PRODUCT + ".app")
        links, modes, executables = assemble_runtime(bundle, *paths)
        install_application(bundle, version)
        executables.append(install_file_promises(bundle, args.node_headers, args.file_promises_addon))
        sign_bundle(bundle, links, args.signer.resolve() if args.signer else None)
        verify_universal(bundle, executables)
        archive_bundle(bundle, target, links, modes)
    print(f"{target} ({len(executables)} Universal Mach-O files)")


if __name__ == "__main__":
    main()
