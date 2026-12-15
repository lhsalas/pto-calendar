"""Generate review-locked notices in the isolated candidate build directory."""

from collections import defaultdict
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
        "amd64": "ec6033fc1e57cf3675fbf1ab566f7ec3cc135b4ca4c8c5b26aa1829baf4456b4",
        "arm64": "774db8ddde105d2854e4e1259c39c7bb82d6721626393470f8f32e8d70528f0d",
    },
    "node": "986dd2344967133bd483d5f2edfd9143472344e609e85a370a86d42f73c62cd4",
}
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
        module, root, directory = line.split("\t")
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


def main(kind, arch):
    if kind == "caddy":
        entries = caddy_notices(arch)
        expected = DIGESTS[kind][arch]
    elif kind == "node":
        entries = node_notices()
        expected = DIGESTS[kind]
    else:
        raise ValueError("unknown image")
    entries["BusyBox 1.37.0 / LICENSE"] = Path("busybox.LICENSE").read_bytes()
    entries["OpenSSL 3.5.9 and 3.5.10 / LICENSE.txt"] = Path("libssl.LICENSE").read_bytes()
    header = ((SRC / f"{kind}-changes.txt").read_bytes()
              + (SRC / "alpine-changes.txt").read_bytes()
              + (SRC / "alpine-sources.tsv").read_bytes())
    write_checked(Path(kind) / "NOTICE.txt", header + render(entries), expected)


if __name__ == "__main__":
    main(*sys.argv[1:])
