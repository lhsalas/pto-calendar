"""Generate review-locked notices in the isolated candidate build directory."""

from collections import defaultdict
import csv
import hashlib
import json
from pathlib import Path
import re
import stat
import sys
import tarfile

SRC = Path(__file__).resolve().parent
# Reconcile the inventories and review the actual text before changing these.
DIGESTS = {
    "caddy": {
        "amd64": "5f4ae863fbec38dae648d29743e88c5c532134e5b816a481ed3d21dccce3dd7f",
        "arm64": "1f5e2afcd46be044faea4d8068ad57311b11d7b5d86a07b4cb879dcf18a2606d",
    },
    "node": "986dd2344967133bd483d5f2edfd9143472344e609e85a370a86d42f73c62cd4",
    "runtime": "5d090249ec57019edb04bcfdaabfff4aea3a55d40e859a95bb643e9bc1edb687",
}
EMBEDDED = "5d68ae63d4a11275842a158c8b32644592d7c0334d27d3db1ea81ce62a417a8f"
TERMS = re.compile(
    r"(?:(?:[a-z0-9]+[-_])?(?:un)?licen[cs]e|copying|notice)"
    r"(?:[-_.][\w.-]+)?", re.I
)
CREDITS = re.compile(
    r"(?:copyright|authors|contributors|patents|third[-_]party)(?:[-_.][\w.-]+)?", re.I
)
# These exact packages lack a top-level file. Additional credits and
# outstanding questions are documented separately in node-changes.txt.
SPDX_DATA = {"spdx-exceptions@2.5.0", "spdx-license-ids@3.0.23"}
BASE_MISSING = SPDX_DATA | {"@npmcli/agent@4.0.2", "@sigstore/verify@3.1.1"}
MODIFIED_MISSING = SPDX_DATA | {
    "@npmcli/agent@5.0.2", "@sigstore/verify@4.1.0", "proxy-agent-negotiate@1.1.0",
}


def is_notice(path):
    # In particular, npm includes license.js source files.
    if path.suffix.lower() in {".js", ".mjs", ".cjs", ".ts", ".go", ".py", ".c", ".h"}:
        return False
    return TERMS.fullmatch(path.name) or CREDITS.fullmatch(path.name)


def regular_input(path):
    info = path.lstat()
    if stat.S_ISDIR(info.st_mode):
        return False
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("linked or special notice input")
    return True


def go_dependencies(info, arch):
    settings = {item["Key"]: item["Value"] for item in info["Settings"]}
    required = {"GOOS": "linux", "GOARCH": arch, "CGO_ENABLED": "0",
                "-tags": "nobadger,nomysql,nopgx"}
    if not required.items() <= settings.items():
        raise ValueError("unexpected Caddy build settings")
    versions = {"stdlib": info["GoVersion"]}
    for module in info["Deps"]:
        name = module["Path"]
        if "Replace" in module or name in versions or not module["Sum"].startswith("h1:"):
            raise ValueError("unexpected Go dependency")
        versions[name] = module["Version"]
    return versions


def caddy_notices(arch):
    stock = go_dependencies(json.loads(Path("base-caddy.json").read_bytes()), arch)
    rebuilt = go_dependencies(json.loads(Path("rebuilt.json").read_bytes()), arch)
    if stock.keys() != rebuilt.keys() or len(rebuilt) != 148:  # 147 modules plus Go
        raise ValueError("linked Go modules differ from the reviewed base")
    # Collect only linked packages and their ancestors up to each module
    # root. A full module cache also includes unrelated drivers and tests.
    directories = set()
    for line in Path("packages.tsv").read_text().splitlines():
        module, root, directory, *_ = line.split("\t")
        if module == "pto.local/verify":
            continue  # unchanged entry point from the Caddy module
        root, directory = Path(root), Path(directory)
        directory.relative_to(root)
        while (module, root, directory) not in directories:
            directories.add((module, root, directory))
            if directory == root:
                break
            directory = directory.parent
    result = {}
    covered = set()
    for module, root, directory in directories:
        version = f"{module} {rebuilt[module]} (base {stock[module]})"
        for path in directory.iterdir():
            if is_notice(path) and regular_input(path):
                result[f"{version} / {path.relative_to(root)}"] = path.read_bytes()
                if directory == root and TERMS.fullmatch(path.name):
                    covered.add(module)
    if covered != rebuilt.keys():
        raise ValueError("missing Go module notices")
    result["Go embedded time zone data"] = Path("go/lib/time/README").read_bytes()
    return result


def check_embedded():
    rows = []
    for line in Path("packages.tsv").read_text().splitlines():
        module, root, directory, *names = line.split("\t")
        for name in names:
            path = Path(directory) / name
            relative = path.relative_to(root)
            if ".." in relative.parts or not regular_input(path):
                raise ValueError("invalid embedded file")
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            rows.append(f"{module}\t{relative}\t{digest}\n")
    if hashlib.sha256("".join(sorted(rows)).encode()).hexdigest() != EMBEDDED:
        raise ValueError("unreviewed embedded inventory")
    print(f"Verified {len(rows)} embedded Caddy dependency files")


def npm_input(path):
    return path.name == "package.json" or is_notice(path)


def base_npm():
    # Read regular files only. Never extract paths or follow links from the tar.
    files = {}
    with tarfile.open("base-npm.tar", "r:") as archive:
        for member in archive:
            path = Path(member.name)
            if not member.isdir() and npm_input(path):
                if not member.isfile() or path.is_absolute() or ".." in path.parts or path in files:
                    raise ValueError("invalid base npm path")
                files[path] = archive.extractfile(member).read()
    return files


def npm_notices(files, layer, expected_missing):
    packages = {}
    for path, data in files.items():
        if path.name == "package.json":
            manifest = json.loads(data)
            if "name" in manifest and "version" in manifest:
                packages[path.parent] = f'{manifest["name"]}@{manifest["version"]}'
    covered = {path.parent for path in files if is_notice(path) and TERMS.fullmatch(path.name)}
    missing = sorted(name for path, name in packages.items() if path not in covered)
    if missing != sorted(expected_missing):
        raise ValueError(f"unexpected {layer} packages without notices")
    # Keep packages with missing notices visible in the locked inventory.
    inventory = [f"{name} / {path}" for path, name in packages.items()]
    result = {f"{layer} package list": "\n".join(sorted(inventory)).encode()}
    for path, data in files.items():
        if is_notice(path):
            package = next(packages[p] for p in path.parents if p in packages)
            result[f"{layer} {package} / {path}"] = data
    return result


def node_notices():
    npm = Path("node/npm")
    files = {p.relative_to(npm): p.read_bytes() for p in npm.rglob("*")
             if npm_input(p) and regular_input(p)}
    result = npm_notices(base_npm(), "Base npm", BASE_MISSING)
    result.update(npm_notices(files, "Modified npm", MODIFIED_MISSING))
    result["Modified npm inputs (SHA-256)"] = (SRC / "npm.sha256").read_bytes()
    result["@sigstore/verify 3.1.1 and 4.1.0 / Apache 2.0"] = files[
        Path("node_modules/@sigstore/tuf/LICENSE")]
    mit = Path("llhttp.LICENSE").read_bytes()
    result["llhttp 8.1.0 and 9.3.1 / LICENSE-MIT"] = mit
    # Same MIT terms, with the credit from qrcode-terminal/vendor/QRCode.
    result["QRCode for JavaScript / MIT"] = (
        b"Copyright (c) 2009 Kazuhiko Arase\n\n" + mit[mit.index(b"Permission is hereby granted"):]
    )
    return result


def render(entries):
    # Keep every attribution label even when the original texts are identical.
    labels = defaultdict(list)
    for label, data in entries.items():
        if not data.strip():
            raise ValueError("empty notice")
        labels[data].append(label)
    blocks = [("\n".join(sorted(names)), data) for data, names in labels.items()]
    return b"".join(b"\n-----\n" + names.encode() + b"\n\n" + data + b"\n"
                    for names, data in sorted(blocks))


def write_checked(path, data, expected):
    digest = hashlib.sha256(data).hexdigest()
    if digest != expected:
        raise ValueError(f"unreviewed {path} SHA-256 {digest}")
    path.write_bytes(data)
    path.chmod(0o644)
    print(f"Verified {path} SHA-256 {digest}")


# Read the license and attribution files directly from the checked Alpine
# source collection. Never extract archive paths or execute package recipes.
COMMON = {
    "aports-musl-1.2.6-r3.tar.gz": "",  # musl-utils notices are in the recipe, outside upstream musl
    "apk-tools-v3.0.9.tar.gz": "AUTHORS LICENSE",
    "busybox-1.37.0.tar.bz2": "AUTHORS archival/libarchive/bz/LICENSE",
    "ca-certificates-20261020.tar.bz2": "certdata.txt",
    "musl-1.2.6.tar.gz": "COPYRIGHT",
    "openssl-3.5.9.tar.gz": "AUTHORS.md",
    "openssl-3.5.10.tar.gz": "AUTHORS.md",
    "pax-utils-1.3.9.tar.xz": "COPYING",
    "skalibs-2.14.5.0.tar.gz": "AUTHORS COPYING",
    "skalibs-2.15.0.0.tar.gz": "AUTHORS COPYING",
    "utmps-0.1.3.2.tar.gz": "AUTHORS COPYING",
    "utmps-0.1.3.3.tar.gz": "AUTHORS COPYING",
    "zlib-1.3.2.tar.gz": "LICENSE",
}
EXTRA = {
    "runtime": {"gcc-15.2.0.tar.xz": "COPYING COPYING3 COPYING.LIB COPYING3.LIB COPYING.RUNTIME "
                "libatomic/gload.c libgcc/libgcc2.c libstdc++-v3/include/bits/stl_vector.h"},
    "caddy": {
        "brotli-1.2.1.tar.gz": "LICENSE",
        "c-ares-1.34.9.tar.gz": "AUTHORS LICENSE.md",
        "ca-certificates-20261020.tar.bz2": "certdata.txt c_rehash.c",
        "curl-8.23.0.tar.xz": "COPYING",
        "libcap-2.78.tar.xz": "License",
        "libidn2-2.3.8.tar.gz": "AUTHORS COPYING COPYING.LESSERv3 COPYING.unicode",
        "libpsl-0.21.5.tar.gz": "AUTHORS COPYING LICENSE src/LICENSE.chromium list/public_suffix_list.dat",
        "libunistring-1.4.2.tar.xz": "AUTHORS COPYING COPYING.LIB",
        "mailcap-2.1.54.tar.xz": "COPYING",
        "nghttp2-1.70.0.tar.xz": "AUTHORS COPYING",
        "zstd-1.5.7.tar.gz": "COPYING LICENSE",
    },
}
HEADERS = {"certdata.txt": 4, "list/public_suffix_list.dat": 3, "c_rehash.c": 9,
           "libatomic/gload.c": 23, "libgcc/libgcc2.c": 24, "libstdc++-v3/include/bits/stl_vector.h": 49}


def notice_ranges():
    # These are reviewed, one-based inclusive comment ranges. Identical
    # blocks in the same source tree need just one representative path.
    known = COMMON.keys() | EXTRA["runtime"].keys() | EXTRA["caddy"].keys()
    ranges = defaultdict(lambda: defaultdict(list))
    with (SRC / "notice-ranges.tsv").open(encoding="utf-8") as rows:
        for row in csv.DictReader(rows, delimiter="\t"):
            archive, member = row["archive"], row["member"]
            first, last = int(row["first"]), int(row["last"])
            blocks = ranges[archive][member]
            if archive not in known or first < 1 or first > last or (blocks and first <= blocks[-1][1]):
                raise ValueError("invalid Alpine notice range")
            blocks.append((first, last))
    return ranges


def source_texts(archive, names, ranges=None):
    prefix = archive.split(".tar.")[0]
    wanted = {f"{prefix}/{name}": name for name in names.split()}
    ranges = ranges or {}
    pending = set(wanted) | set(ranges)
    result = {}
    with tarfile.open(Path("alpine") / archive, "r|*") as files:
        for entry in files:
            if entry.name not in wanted and entry.name not in ranges:
                continue
            if entry.name not in pending or not entry.isreg():
                raise ValueError("linked or duplicate Alpine notice")
            pending.remove(entry.name)
            data = files.extractfile(entry).read()
            lines = data.splitlines(keepends=True)
            if entry.name in wanted:
                name = wanted[entry.name]
                result[name] = b"".join(lines[:HEADERS[name]]) if name in HEADERS else data
            for first, last in ranges.get(entry.name, []):
                block = b"".join(lines[first - 1:last])
                if (last > len(lines) or block.count(b"*/") != 1
                        or not re.fullmatch(rb"\s*/\*.*?\*/\s*", block, re.S)):
                    raise ValueError("incomplete Alpine license comment")
                result[f"{entry.name} lines {first}-{last}"] = block
    if pending:
        raise ValueError("missing Alpine notice")
    return result


def supplemental(kind):
    entries = {"Mozilla Public License 2.0": Path("MPL-2.0.txt").read_bytes()}
    ranges = notice_ranges()
    for archive, names in (COMMON | EXTRA[kind]).items():
        for name, data in source_texts(archive, names, ranges.get(archive)).items():
            label = f"Alpine / {archive} / {name}"
            entries[label + (" (header)" if name in HEADERS else "")] = data
    if kind == "caddy":
        entries["Caddy file browser / Tabler Icons / LICENSE"] = Path("tabler.LICENSE").read_bytes()
        for name in ("LICENSE", "AUTHORS"):
            entries[f"Chroma / Pygments / {name}"] = Path(f"pygments.{name}").read_bytes()
        mit = Path("llhttp.LICENSE").read_bytes()
        entries["Alpine ca-certificates / c_rehash.c / MIT terms"] = mit[mit.index(b"Permission is hereby granted"):]
    return render(entries)


def main(kind, arch):
    if kind == "caddy":
        check_embedded()
        entries = caddy_notices(arch)
        expected = DIGESTS[kind][arch]
    elif kind in ("node", "runtime"):
        entries = node_notices() if kind == "node" else {}
        expected = DIGESTS[kind]
    else:
        raise ValueError("unknown image")
    entries["BusyBox 1.37.0 / LICENSE"] = source_texts("busybox-1.37.0.tar.bz2", "LICENSE")["LICENSE"]
    old = source_texts("openssl-3.5.9.tar.gz", "LICENSE.txt")["LICENSE.txt"]
    if old != source_texts("openssl-3.5.10.tar.gz", "LICENSE.txt")["LICENSE.txt"]:
        raise ValueError("OpenSSL terms changed")
    entries["OpenSSL 3.5.9 and 3.5.10 / LICENSE.txt"] = old
    header = ((SRC / f"{kind}-changes.txt").read_bytes()
              + (SRC / "alpine-changes.txt").read_bytes()
              + (SRC / "alpine-sources.tsv").read_bytes())
    extra = b"" if kind == "node" else supplemental(kind)
    write_checked(Path(kind) / "NOTICE.txt", header + render(entries) + extra, expected)


if __name__ == "__main__":
    main(*sys.argv[1:])
