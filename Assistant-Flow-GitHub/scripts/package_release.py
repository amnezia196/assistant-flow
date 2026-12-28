#!/usr/bin/env python3
"""Build Windows/macOS installers and one release ZIP using only stdlib tools."""
import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import stat
import struct
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ("main.js", "manifest.json", "styles.css")
SKIP = {".git", "node_modules", "__pycache__", ".DS_Store", "Thumbs.db"}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def payload_hashes():
    return {name: sha(ROOT / "dist" / "assistant-flow" / name) for name in ASSETS}


def native_hashes():
    paths = sorted((ROOT / "native-installer").glob("*.go"))
    paths.append(ROOT / "native-installer" / "go.mod")
    return {p.name: sha(p) for p in paths}


def inspect_macho(path):
    b = path.read_bytes()
    if b[:4] != b"\xcf\xfa\xed\xfe":
        raise ValueError(f"Not a 64-bit Mach-O: {path}")
    cpu, subtype = struct.unpack_from("<II", b, 4)
    commands = struct.unpack_from("<I", b, 16)[0]
    pos, min_os, signature = 32, None, False
    for _ in range(commands):
        cmd, size = struct.unpack_from("<II", b, pos)
        if size < 8 or pos + size > len(b):
            raise ValueError("Invalid Mach-O load command")
        if cmd == 0x32:
            platform, minimum = struct.unpack_from("<II", b, pos + 8)
            if platform != 1:
                raise ValueError("Expected macOS platform")
            min_os = f"{minimum >> 16}.{(minimum >> 8) & 255}.{minimum & 255}"
        if cmd == 0x1D:
            signature = True
        pos += size
    if min_os is None:
        raise ValueError("Mach-O is missing a minimum OS version")
    return {"cpu": cpu, "subtype": subtype, "minimum_os": min_os,
            "linker_signature_present": signature}


def inspect_pe(path):
    b = path.read_bytes()
    if b[:2] != b"MZ":
        raise ValueError("Missing DOS header")
    offset = struct.unpack_from("<I", b, 0x3C)[0]
    if b[offset:offset + 4] != b"PE\0\0":
        raise ValueError("Missing PE header")
    machine = struct.unpack_from("<H", b, offset + 4)[0]
    subsystem = struct.unpack_from("<H", b, offset + 24 + 68)[0]
    if machine != 0x8664 or subsystem != 2:
        raise ValueError("Expected x64 Windows GUI executable")
    return {"machine": "x64", "subsystem": "Windows GUI"}


def universal_macho(inputs, destination):
    parts = [(p.read_bytes(), inspect_macho(p)) for p in inputs]
    if {m["cpu"] for _, m in parts} != {0x01000007, 0x0100000C}:
        raise ValueError("Expected Intel x64 and Apple Silicon binaries")
    alignment = 1 << 14
    offset = alignment
    headers = []
    for data, metadata in parts:
        headers.append(struct.pack(">IIIII", metadata["cpu"], metadata["subtype"],
                                   offset, len(data), 14))
        offset = (offset + len(data) + alignment - 1) & ~(alignment - 1)
    result = bytearray(offset)
    result[:8] = struct.pack(">II", 0xCAFEBABE, len(parts))
    result[8:8 + 20 * len(parts)] = b"".join(headers)
    for (data, _), header in zip(parts, headers):
        _, _, start, size, _ = struct.unpack(">IIIII", header)
        result[start:start + size] = data
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(result)
    destination.chmod(0o755)
    for (data, _), header in zip(parts, headers):
        _, _, start, size, _ = struct.unpack(">IIIII", header)
        if result[start:start + size] != data:
            raise ValueError("Universal binary does not match input slices")


def build(go, output, version):
    subprocess.run(["node", "scripts/build.js"], cwd=ROOT, check=True)
    for name in ASSETS:
        shutil.copyfile(ROOT / "dist" / "assistant-flow" / name,
                        ROOT / "native-installer" / "plugin" / name)
    go_version = subprocess.check_output([go, "version"], text=True).strip()
    if not go_version.startswith("go version go"):
        raise ValueError("--go must point to the Go language compiler")
    built = output / ".build"
    built.mkdir(parents=True, exist_ok=True)
    targets = [("windows", "amd64", "windows-amd64.exe"),
               ("darwin", "amd64", "darwin-amd64"),
               ("darwin", "arm64", "darwin-arm64"),
               ("linux", "amd64", "linux-verification")]

    def compile_target(target):
        goos, arch, filename = target
        env = dict(os.environ, GOOS=goos, GOARCH=arch, CGO_ENABLED="0")
        flags = "-s -w" + (" -H windowsgui" if goos == "windows" else "")
        command = [go, "build", "-trimpath", "-buildvcs=false", "-ldflags", flags,
                   "-o", str(built / filename), "."]
        result = subprocess.run(command, cwd=ROOT / "native-installer", env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        (built / (filename + ".log")).write_text(result.stdout, encoding="utf-8")
        if result.returncode:
            raise RuntimeError(f"Build failed for {goos}/{arch}:\n{result.stdout}")
        print(f"Built {goos}/{arch}", flush=True)
        return filename

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        list(executor.map(compile_target, targets))
    formats = {"windows-amd64.exe": inspect_pe(built / "windows-amd64.exe"),
               "darwin-amd64": inspect_macho(built / "darwin-amd64"),
               "darwin-arm64": inspect_macho(built / "darwin-arm64")}
    if any(formats[p]["minimum_os"] != "13.0.0" for p in ("darwin-amd64", "darwin-arm64")):
        raise ValueError("Update supported OS documentation for this Go toolchain")
    receipt = {"version": version, "compiler": go_version,
               "plugin_sha256": payload_hashes(), "native_source_sha256": native_hashes(),
               "binaries_sha256": {name: sha(built / name) for _, _, name in targets},
               "binary_formats": formats,
               "signing": "No developer certificate; macOS app is not notarized."}
    (built / "build-info.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")


def package(output, version):
    built = output / ".build"
    receipt = json.loads((built / "build-info.json").read_text(encoding="utf-8"))
    if receipt["version"] != version or receipt["plugin_sha256"] != payload_hashes():
        raise ValueError("Payload changed since compilation; rebuild first")
    if receipt["native_source_sha256"] != native_hashes():
        raise ValueError("Native sources changed since compilation; rebuild first")
    for name, digest in receipt["binaries_sha256"].items():
        if sha(built / name) != digest:
            raise ValueError(f"Built binary changed: {name}")
    for name in ASSETS:
        if sha(ROOT / "native-installer" / "plugin" / name) != receipt["plugin_sha256"][name]:
            raise ValueError(f"Embedded payload changed: {name}")
    stage = output / f"Assistant-Flow-{version}-Windows-macOS"
    stage.mkdir(parents=True, exist_ok=True)
    (stage / "Windows").mkdir(exist_ok=True)
    shutil.copyfile(built / "windows-amd64.exe", stage / "Windows" / "Assistant-Flow-Installer.exe")
    app = stage / "macOS" / "Assistant-Flow-Installer.app" / "Contents"
    universal_macho([built / "darwin-amd64", built / "darwin-arm64"],
                    app / "MacOS" / "AssistantFlowInstaller")
    plist = {"CFBundleName": "Assistant Flow Installer", "CFBundleDisplayName": "Assistant Flow Installer",
             "CFBundleIdentifier": "local.assistantflow.obsidian.installer",
             "CFBundleExecutable": "AssistantFlowInstaller", "CFBundlePackageType": "APPL",
             "CFBundleShortVersionString": version, "CFBundleVersion": version,
             "LSMinimumSystemVersion": "13.0", "NSHighResolutionCapable": True}
    (app / "Info.plist").write_bytes(plistlib.dumps(plist))
    (app / "PkgInfo").write_bytes(b"APPL????")
    shutil.copytree(ROOT / "dist" / "assistant-flow", stage / "Plugin" / "assistant-flow", dirs_exist_ok=True)
    source = stage / "Source" / "Assistant-Flow-GitHub"
    if source.exists():
        shutil.rmtree(source)
    shutil.copytree(ROOT, source, ignore=shutil.ignore_patterns(*SKIP, "*.pyc", "*.log", ".env", ".env.*"))
    for name in ("START-HERE.txt", "TESTING.md"):
        shutil.copyfile(ROOT / name, stage / name)
    (stage / "BUILD-INFO.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    checksums = {p.relative_to(stage).as_posix(): sha(p) for p in sorted(stage.rglob("*"))
                 if p.is_file() and p.name != "CHECKSUMS.json"}
    (stage / "CHECKSUMS.json").write_text(json.dumps(checksums, indent=2) + "\n", encoding="utf-8")
    archive = output / (stage.name + ".zip")
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for path in sorted(stage.rglob("*")):
            if not path.is_file():
                continue
            info = zipfile.ZipInfo(path.relative_to(stage).as_posix())
            info.create_system = 3
            info.compress_type = zipfile.ZIP_DEFLATED
            executable = path.name == "AssistantFlowInstaller" or path.suffix in (".exe", ".command")
            info.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
            z.writestr(info, path.read_bytes(), compresslevel=9)
    with zipfile.ZipFile(archive) as z:
        if z.testzip() is not None:
            raise ValueError("ZIP integrity check failed")
        for name, digest in checksums.items():
            if hashlib.sha256(z.read(name)).hexdigest() != digest:
                raise ValueError(f"ZIP checksum mismatch: {name}")
        app_info = z.getinfo("macOS/Assistant-Flow-Installer.app/Contents/MacOS/AssistantFlowInstaller")
        if (app_info.external_attr >> 16) & 0o111 != 0o111:
            raise ValueError("macOS executable permission was not preserved")
    print(json.dumps({"archive": str(archive), "bytes": archive.stat().st_size,
                      "sha256": sha(archive), "files": len(checksums) + 1}, indent=2), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--go", default=shutil.which("go"))
    parser.add_argument("--output", type=Path, default=ROOT.parent / "release-artifacts")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--build-only", action="store_true")
    mode.add_argument("--package-only", action="store_true")
    args = parser.parse_args()
    output = args.output.resolve()
    if output == ROOT or ROOT in output.parents:
        parser.error("The output directory must be outside the source tree")
    output.mkdir(parents=True, exist_ok=True)
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    if not args.package_only:
        if not args.go:
            parser.error("Go compiler is required; set --go")
        build(args.go, output, version)
    if not args.build_only:
        package(output, version)


if __name__ == "__main__":
    main()
