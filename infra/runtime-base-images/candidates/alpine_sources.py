"""Check native APK inventories or prepare a private, offline Alpine source set."""

import csv
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

SRC = Path(__file__).resolve().parent
INDEX = SRC / "alpine-sources.tsv"
APORTS = "https://gitlab.alpinelinux.org/alpine/aports/-/archive"
GIT_MIRROR = "https://github.com/alpinelinux/aports.git"
MIRROR = "https://distfiles.alpinelinux.org/distfiles/v3.24"
COPIES = (INDEX, SRC / "caddy.Dockerfile", SRC / "runtime.Dockerfile",
          SRC.parent / "install-node-alpine-fixes.sh", SRC / "ALPINE.md")
# Signed native updates and the exact aports recipes used for their APKs.
BUSYBOX = {
    "amd64": ("1.37.0-r34", "6422f83c4def36e87e1f3dab6033284a72f85dae"),
    "arm64": ("1.37.0-r32", "b52cea3aa8201f39769a614bd1a3d422eafc8a1c"),
}


def inventory():
    with INDEX.open(encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream, delimiter="\t"))
    seen = set()
    for row in rows:
        key = row["origin"], row["version"]
        if (key in seen or not re.fullmatch(r"[a-z][a-z0-9-]*", key[0])
                or not re.fullmatch(r"[0-9.]+-r[0-9]+", key[1])
                or not re.fullmatch(r"[a-f0-9]{40}", row["aports"])
                or not re.fullmatch(r"[a-f0-9]{64}", row["recipe_sha256"])
                or row["stage"] not in ("base", "update", "update-x86_64", "update-aarch64", "both", "build")
                or (row["stage"] == "build") != (row["node"] == row["caddy"] == "-")):
            raise ValueError("invalid Alpine source index")
        seen.add(key)
    # Each recipe is archived once. The two native updates collapse into a
    # single row when both repositories serve the same BusyBox revision.
    busybox = sorted(r["stage"] for r in rows if r["origin"] == "busybox")
    if busybox not in (["base", "update"], ["base", "update-aarch64", "update-x86_64"]):
        raise ValueError("incomplete BusyBox source coverage")
    if len(rows) - len(busybox) != 25 or sum(r["stage"] == "build" for r in rows) != 4:
        raise ValueError("incomplete Alpine source index")
    return rows


def expected(rows, kind, stage, arch):
    platform = {"amd64": "x86_64", "arm64": "aarch64"}[arch]
    packages = {}
    for row in rows:
        if row["stage"] in ("both", stage, f"{stage}-{platform}") and row[kind] != "-":
            for name in row[kind].split(","):
                if not name or name in packages:
                    raise ValueError("invalid indexed package")
                packages[name] = (row["origin"], row["version"], row["aports"])
    return packages


def check_staging(rows):
    for arch, (version, commit) in BUSYBOX.items():
        for kind in ("node", "caddy"):
            packages = expected(rows, kind, "update", arch)
            for name in ("busybox", "busybox-binsh", "ssl_client"):
                if packages.get(name) != ("busybox", version, commit):
                    raise ValueError(f"expected {name} from BusyBox {version} for {kind} {arch}")


def check_image(db, arch, packages):
    # Alpine installed records carry the source package (o) and aports commit
    # (c) as well as the installed subpackage (P), version and architecture.
    platform = {"amd64": "x86_64", "arm64": "aarch64"}[arch]
    actual = {}
    for record in db.read_text().strip().split("\n\n"):
        fields = {}
        for line in record.splitlines():
            key, _, value = line.partition(":")
            if key in {"P", "V", "A", "o", "c"}:
                if key in fields:
                    raise ValueError("duplicate APK field")
                fields[key] = value
        if set(fields) != {"P", "V", "A", "o", "c"}:
            raise ValueError("incomplete APK record")
        # APK can write the native arch or the recipe's ::noarch for the
        # /bin/sh symlink package. The BusyBox executable must be native.
        binsh = fields["P"] == "busybox-binsh" and fields["A"] == "noarch"
        if (fields["A"] != platform and not binsh) or fields["P"] in actual:
            raise ValueError("wrong architecture or duplicate APK")
        actual[fields["P"]] = (fields["o"], fields["V"], fields["c"])
    if actual != packages:
        raise ValueError("APK inventory does not match reviewed Alpine sources")


def sha(path, algorithm):
    if path.is_symlink() or not path.is_file():
        raise ValueError("expected regular source file")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).hexdigest()


def obtain(path, url, algorithm, digest, download):
    if download:
        subprocess.run(["curl", "-q", "-fsSL", "--retry", "3", "--max-time", "300",
                        "--proto", "=https", "--proto-redir", "=https",
                        "--output", str(path), url], check=True)
    if sha(path, algorithm) != digest:
        raise ValueError(f"unexpected {algorithm} for {path.name}")


def recipe_inputs(path, row):
    # Only read the pinned files. Never extract a tar path or source an APKBUILD.
    origin, commit = row["origin"], row["aports"]
    root = f"aports-{commit}-main-{origin}/main/{origin}/"
    with tarfile.open(path, "r:gz") as archive:
        data = {m.name[len(root):]: archive.extractfile(m).read()
                for m in archive if m.name.startswith(root) and m.isfile()}
    build = data["APKBUILD"].decode()
    version, release = row["version"].split("-r")
    required = {f"pkgname={origin}", f"pkgver={version}", f"pkgrel={release}"}
    if not required.issubset(build.splitlines()):
        raise ValueError("wrong Alpine recipe")
    if origin == "alpine-base" and "source=" not in build:
        return {}  # alpine-release is generated directly by the recipe
    block = re.search(r'^sha512sums="\n([^"]+)\n"\s*\Z', build, re.M)
    if not block:
        raise ValueError("missing Alpine checksum list")
    remote = {}
    for line in block[1].splitlines():
        match = re.fullmatch(r"([0-9a-f]{128})  ([a-zA-Z0-9_][a-zA-Z0-9_.@+-]*)", line)
        if not match:
            raise ValueError("invalid Alpine checksum entry")
        digest, name = match.groups()
        if name not in data:
            remote[name] = digest
        elif hashlib.sha512(data[name]).hexdigest() != digest:
            raise ValueError(f"unexpected local input {name}")
    return remote


def git_recipes(folder, rows):
    # Alpine's GitLab archive service rejects requests from hosted runners.
    # Recreate the very same tar.gz files from the mirrored commits without
    # checking out the tree or using credentials from the caller's repository.
    env = {"PATH": os.environ["PATH"], "GIT_CONFIG_GLOBAL": os.devnull,
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0"}
    with tempfile.TemporaryDirectory() as repo:
        def git(*args):
            return subprocess.run(["git", *args], cwd=repo, env=env, check=True,
                                  stdout=subprocess.PIPE).stdout

        git("init", "--quiet", "--bare")
        commits = sorted({row["aports"] for row in rows})
        git("fetch", "--quiet", "--no-tags", "--depth=1", GIT_MIRROR, *commits)
        for row in rows:
            origin, commit = row["origin"], row["aports"]
            prefix = f"aports-{commit}-main-{origin}/"
            data = git("-c", "tar.umask=0002", "archive", "--format=tar",
                       f"--prefix={prefix}", commit, "--", f"main/{origin}")
            with (folder / f'aports-{origin}-{row["version"]}.tar.gz').open("xb") as out:
                subprocess.run(["gzip", "-n", "-6", "-c"], env=env,
                               input=data, stdout=out, check=True)


def bundle(folder, download, from_git=False):
    if download:
        folder.mkdir(mode=0o700)  # never overlay a previous collection
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("invalid collection directory")
    names = set()
    for source in COPIES:
        copy = folder / source.name
        names.add(copy.name)
        if download:
            copy.write_bytes(source.read_bytes())
        if sha(copy, "sha256") != sha(source, "sha256"):
            raise ValueError(f"changed source instructions or inputs in {copy.name}")

    rows = inventory()
    if download and from_git:
        git_recipes(folder, rows)
    remote = {}
    for row in rows:
        origin, commit = row["origin"], row["aports"]
        recipe = folder / f'aports-{origin}-{row["version"]}.tar.gz'
        names.add(recipe.name)
        url = f"{APORTS}/{commit}/aports-{commit}.tar.gz?path=main/{origin}"
        obtain(recipe, url, "sha256", row["recipe_sha256"], download and not from_git)
        for name, digest in recipe_inputs(recipe, row).items():
            if remote.setdefault(name, digest) != digest:
                raise ValueError("conflicting Alpine distfile hashes")
    if len(remote) != 25 or names.intersection(remote):
        raise ValueError("unexpected Alpine distfile set")
    for name, digest in remote.items():
        # Alpine no longer mirrors the older BusyBox build's skalibs source.
        base = "https://skarnet.org/software/skalibs" if name == "skalibs-2.14.5.0.tar.gz" else MIRROR
        obtain(folder / name, f"{base}/{name}", "sha512", digest, download)
    names.update(remote)
    sums = "".join(f"{sha(folder / n, 'sha256')}  {n}\n" for n in sorted(names))
    manifest = folder / "SHA256SUMS"
    if download:
        manifest.write_text(sums)
    if (manifest.is_symlink() or manifest.read_text() != sums
            or {p.name for p in folder.iterdir()} != names | {manifest.name}):
        raise ValueError("unexpected source collection contents")
    print(f"Verified {len(rows)} Alpine recipes and {len(remote)} external inputs")


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["check-staging"]:
            check_staging(inventory())
        case ["image", kind, arch, base, updated] if kind in ("node", "caddy", "runtime"):
            rows = inventory()
            column = "node" if kind == "runtime" else kind
            original = expected(rows, column, "base", arch)
            if kind == "runtime":
                for name in ("libgcc", "libatomic", "libstdc++"):
                    del original[name]
            check_image(Path(base), arch, original)
            check_image(Path(updated), arch, expected(rows, column, "update", arch))
            print(f"Verified {kind} {arch} base and updated Alpine source revisions")
        case ["collect" | "collect-git" | "verify" as mode, path]:
            bundle(Path(path), mode != "verify", from_git=mode == "collect-git")
        case _:
            sys.exit("Expected check-staging, collect DIR, collect-git DIR, verify DIR or image KIND ARCH BASE_DB UPDATED_DB")
