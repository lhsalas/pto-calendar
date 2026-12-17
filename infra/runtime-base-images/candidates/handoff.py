"""Bind a pair of scanned Docker archives to one native verification job."""

import json
import os
import re
import sys
import tarfile
from datetime import datetime
from pathlib import Path, PurePosixPath

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
from alpine_sources import BUSYBOX
from archive_scan_rootfs import collect_members, read_config, read_manifest_entry, safe_name, sha256_file

KINDS = ("caddy", "node")
RECEIPT = "verification.json"
ALPINE_LAYER = {
    "amd64": "75f1d9657d880da5f75298e8f40e9928bb6e260c50d26f97af196845307e3064",
    "arm64": "3d971ddbca237031066ab6609a11ae2e9e5b109da24d5c5d94d2e584dd94bd54",
}
RUNTIME_FILES = {"usr/local/bin/node", "usr/local/LICENSE", "usr/share/doc/pto-calendar/NOTICE.txt"}
BUILD_ONLY = {
    "node_modules", "package.json", "package-lock.json", "npm", "npx", "npm-cli.js", "npx-cli.js",
    ".npm", ".npmrc", "@npmcli", "proxy-agent-negotiate", "corepack", "yarn",
}


def require(condition):
    if not condition:
        raise ValueError("invalid verification bundle")


def identity(arch, revision):
    require(arch in ("amd64", "arm64") and re.fullmatch("[a-f0-9]{40}", revision))
    source = (HERE / "alpine.tar.sha256").read_text().strip()
    require(re.fullmatch("[a-f0-9]{64}", source))
    run = os.environ.get("GITHUB_RUN_ID", "local")
    attempt = os.environ.get("GITHUB_RUN_ATTEMPT", "local")
    if os.environ.get("GITHUB_ACTIONS") or (run, attempt) != ("local", "local"):
        require(all(re.fullmatch("[1-9][0-9]*", value) for value in (run, attempt)))
    return {
        "schema": 3,
        "busybox": BUSYBOX[arch][0],
        "alpineSourceSha256": source,
        "revision": revision,
        "run": run,
        "attempt": attempt,
        "platform": f"linux/{arch}",
        "checks": ["trivy-0.76.2-image", "merged-filesystem", "payload", "runtime", "stack",
                   "npm-free-layers", "inherited-layers", "caddy-library-replacement"],
    }


def image(kind, archive_sha, config, db):
    require(re.fullmatch("[a-f0-9]{64}", archive_sha))
    require(re.fullmatch("sha256:[a-f0-9]{64}", config))
    require(db.endswith("Z") and datetime.fromisoformat(db[:-1]).tzinfo is None)
    base = (HERE / f"{kind}.Dockerfile").read_text().splitlines()[0].removeprefix("FROM ")
    require(re.fullmatch(rf"docker\.io/library/{kind}:[\w.-]+@sha256:[a-f0-9]{{64}}", base))
    result = {"base": base, "archiveSha256": archive_sha, "config": config, "database": db}
    if kind == "node":
        # The official Node index supplies the binary and version, never the root filesystem.
        root = (HERE / "runtime.Dockerfile").read_text().splitlines()[0].removeprefix("FROM ")
        require(re.fullmatch(r"docker\.io/library/alpine:3\.24\.4@sha256:[a-f0-9]{64}", root))
        result["runtimeBase"] = root
    return result


def runtime_layers(archive, layers, members):
    # Inspect the original layers, including entries removed by later whiteouts.
    remaining = RUNTIME_FILES.copy()
    for layer in layers:
        with archive.extractfile(members[safe_name(layer)]) as data, \
                tarfile.open(fileobj=data, mode="r|*", ignore_zeros=True) as files:
            for entry in files:
                path = safe_name(entry.name)
                parts = path.parts + PurePosixPath(entry.linkname).parts
                if any(part.removeprefix(".wh.") in BUILD_ONLY for part in parts):
                    raise ValueError("build-only path in runtime layer")
                if str(path) in RUNTIME_FILES:
                    require(str(path) in remaining and entry.isreg() and entry.size > 0)
                    remaining.remove(str(path))
                elif path.is_relative_to("usr/local"):
                    require(entry.isdir())
    require(not remaining)


def seal(folder, arch, revision, values):
    require(len(values) == 4 * len(KINDS))
    receipt = identity(arch, revision)
    receipt["images"] = {}
    for i, kind in enumerate(KINDS):
        archive_sha, config, db, busybox = values[i * 4:i * 4 + 4]
        require(busybox == receipt["busybox"])
        receipt["images"][kind] = image(kind, archive_sha, config, db)
    with (folder / RECEIPT).open("x") as output:
        json.dump(receipt, output, sort_keys=True)
    return sha256_file(folder / RECEIPT)


def check_receipt(path, arch, revision, digest):
    # The digest comes from the immutable artifact name, outside the bundle.
    require(path.is_file() and not path.is_symlink() and sha256_file(path) == digest)
    receipt = json.loads(path.read_bytes())
    images = receipt.pop("images")
    require(receipt == identity(arch, revision) and set(images) == set(KINDS))
    for kind, item in images.items():
        require(item == image(kind, item["archiveSha256"], item["config"], item["database"]))
    return receipt, images


def check(folder, arch, revision, digest):
    require(not folder.is_symlink() and folder.is_dir())
    require({p.name for p in folder.iterdir()} == {RECEIPT, "caddy.tar", "node.tar"})
    require(all(p.is_file() and not p.is_symlink() for p in folder.iterdir()))
    receipt, images = check_receipt(folder / RECEIPT, arch, revision, digest)
    for kind in KINDS:
        item = images[kind]
        config = item["config"]
        path = folder / f"{kind}.tar"
        require(sha256_file(path) == item["archiveSha256"])
        # Earlier reconstruction checked every layer. The same archive hash
        # lets this offline reader check its config without executing it.
        with tarfile.open(path, "r:") as archive:
            name, layers = read_manifest_entry(archive)
            members = collect_members(archive, [name, *layers])
            raw, diff_ids = read_config(archive, members[safe_name(name)], config[7:], "linux", arch, len(layers))
            settings = json.loads(raw)["config"]
            labels = settings["Labels"]
            require(labels["io.pto-calendar.family"] == ("node-runtime" if kind == "node" else kind))
            require(labels["org.opencontainers.image.source"] == "https://github.com/lhsalas/pto-calendar-images")
            require(labels["org.opencontainers.image.url"] == "https://github.com/lhsalas/pto-calendar")
            require(labels.get("org.opencontainers.image.vendor") == "PTO Calendar")
            require(labels.get("org.opencontainers.image.licenses", "") == "")
            require(labels.get("org.opencontainers.image.revision") == revision)
            require(labels.get("io.pto-calendar.alpine-source-sha256") == receipt["alpineSourceSha256"])
            require(labels.get("io.pto-calendar.notices") == "/usr/share/doc/pto-calendar/NOTICE.txt")
            require(diff_ids[0] == ALPINE_LAYER[arch])
            if kind == "node":
                require(settings.get("User") == "1000:1000")
                runtime_layers(archive, layers, members)
                print(f"Verified npm-free Node runtime across {len(layers)} layers on linux/{arch}")
    return images


if __name__ == "__main__":
    try:
        command, directory, platform, commit, *args = sys.argv[1:]
        if command == "seal":
            print(seal(Path(directory), platform, commit, args))
        elif command == "check-receipt":
            require(len(args) == 1)
            check_receipt(Path(directory), platform, commit, args[0])
        else:
            require(command == "check" and len(args) == 1)
            check(Path(directory), platform, commit, args[0])
            print(f"Verified Caddy and Node archives for linux/{platform} at {commit} with BusyBox {BUSYBOX[platform][0]}")
    except Exception:
        sys.exit("Rejected candidate bundle or verification evidence")
