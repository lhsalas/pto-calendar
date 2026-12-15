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
from archive_scan_rootfs import collect_members, read_config, read_manifest_entry, sha256_file

KINDS = ("caddy", "node")
RECEIPT = "verification.json"


def require(condition):
    if not condition:
        raise ValueError("invalid verification bundle")


def identity(arch, revision):
    require(arch in ("amd64", "arm64") and re.fullmatch("[a-f0-9]{40}", revision))
    run = os.environ.get("GITHUB_RUN_ID", "local")
    attempt = os.environ.get("GITHUB_RUN_ATTEMPT", "local")
    if os.environ.get("GITHUB_ACTIONS") or (run, attempt) != ("local", "local"):
        require(all(re.fullmatch("[1-9][0-9]*", value) for value in (run, attempt)))
    return {
        "schema": 1,
        "revision": revision,
        "run": run,
        "attempt": attempt,
        "platform": f"linux/{arch}",
        "checks": ["trivy-0.76.2-image", "merged-filesystem", "payload", "runtime", "stack"],
    }


def image(kind, archive_sha, config, db):
    require(re.fullmatch("[a-f0-9]{64}", archive_sha))
    require(re.fullmatch("sha256:[a-f0-9]{64}", config))
    require(db.endswith("Z") and datetime.fromisoformat(db[:-1]).tzinfo is None)
    base = (HERE / f"{kind}.Dockerfile").read_text().splitlines()[0].removeprefix("FROM ")
    require(re.fullmatch(rf"docker\.io/library/{kind}:[\w.-]+@sha256:[a-f0-9]{{64}}", base))
    return {"base": base, "archiveSha256": archive_sha, "config": config, "database": db}


def seal(folder, arch, revision, values):
    require(len(values) == 6)
    receipt = identity(arch, revision)
    receipt["images"] = {
        kind: image(kind, *values[i * 3:i * 3 + 3]) for i, kind in enumerate(KINDS)
    }
    with (folder / RECEIPT).open("x") as output:
        json.dump(receipt, output, sort_keys=True)
    return sha256_file(folder / RECEIPT)


def check(folder, arch, revision, digest):
    require(not folder.is_symlink() and folder.is_dir())
    require({p.name for p in folder.iterdir()} == {RECEIPT, "caddy.tar", "node.tar"})
    require(all(p.is_file() and not p.is_symlink() for p in folder.iterdir()))
    # The digest comes from the immutable artifact name, outside the bundle.
    require(sha256_file(folder / RECEIPT) == digest)
    receipt = json.loads((folder / RECEIPT).read_bytes())
    images = receipt.pop("images")
    require(receipt == identity(arch, revision) and set(images) == set(KINDS))
    for kind in KINDS:
        item = images[kind]
        config = item["config"]
        require(item == image(kind, item["archiveSha256"], config, item["database"]))
        path = folder / f"{kind}.tar"
        require(sha256_file(path) == item["archiveSha256"])
        # Earlier reconstruction checked every layer. The same archive hash
        # lets this offline reader check its config without executing it.
        with tarfile.open(path, "r:") as archive:
            name, layers = read_manifest_entry(archive)
            member = collect_members(archive, [name])[PurePosixPath(name)]
            raw, _ = read_config(archive, member, config[7:], "linux", arch, len(layers))
            labels = json.loads(raw)["config"]["Labels"]
            require(labels["io.pto-calendar.family"] == kind)
            require(labels["org.opencontainers.image.source"] == "https://github.com/lhsalas/pto-calendar")
    return images


if __name__ == "__main__":
    try:
        command, directory, platform, commit, *args = sys.argv[1:]
        if command == "seal":
            print(seal(Path(directory), platform, commit, args))
        else:
            require(command == "check" and len(args) == 1)
            check(Path(directory), platform, commit, args[0])
            print(f"Verified Caddy and Node archives for linux/{platform} at {commit}")
    except Exception:
        sys.exit("Rejected candidate bundle or verification evidence")
