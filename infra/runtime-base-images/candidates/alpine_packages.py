"""Compare rebuilt APKs to installed package records and files in the pinned images."""

import hashlib
from pathlib import Path
import sys
import tarfile

NOARCH = {"alpine-baselayout", "alpine-baselayout-data", "alpine-release",
          "busybox-binsh", "ca-certificates-bundle", "mailcap"}
# Image accounts and container engine mounts override these default config files.
CONFIG = {"etc/hosts", "etc/hostname", "etc/group", "etc/passwd", "etc/shadow"}
MACHINE = {"x86_64": 62, "aarch64": 183}
# APK's installed Q1 record for the literal ../proc/mounts link in both base layers.
MTAB_CHECKSUM = "Q1aFfANMgcqDT9yYrvPxy5ePVsaZg="
REPRO = {"apk-tools": "sbin/apk", "libapk": "usr/lib/libapk.so.3.0.0",
         "busybox": "bin/busybox", "curl": "usr/bin/curl", "libcurl": "usr/lib/libcurl.so.4.8.0"}
# Prepared BusyBox 1.37.0 sources after applying Alpine's r34 patch series.
FIXED_SOURCES = {
    "shell/ash.c": "b549112b9d2ed86a63f926cfab351c47191750ca0bd672930e15c93d2874b44f",
    "editors/awk.c": "a2446ef34763f28c1a46484b2ffcb8e4c6d6348ca0c9b47a381255eec9409b47",
}


def installed(record):
    fields = {}
    paths = {}
    name = None
    for line in record.splitlines():
        key, value = line[0], line[2:]
        if key == "F":
            directory = value
            name = None
        elif key == "R":
            name = f"{directory}/{value}"
            if name in paths:
                raise ValueError("duplicate installed path")
            paths[name] = None
        elif key == "Z" and name is not None:
            if paths[name] is not None:
                raise ValueError("duplicate installed checksum")
            paths[name] = value
        elif key in ("P", "V", "o", "D", "L"):
            if key in fields:
                raise ValueError("duplicate installed field")
            fields[key] = value
    return fields, paths


def compare(apk, image, fields, paths, arch):
    name = fields["P"]
    metadata = apk.extractfile(".PKGINFO").read().decode().splitlines()
    expected = {"pkgname": name, "pkgver": fields["V"], "origin": fields["o"],
                "license": fields["L"], "arch": "noarch" if name in NOARCH else arch}
    for key, value in expected.items():
        if [s for s in metadata if s.startswith(key + " = ")] != [f"{key} = {value}"]:
            raise ValueError(f"{name}: wrong {key}")
    depends = sorted(s[9:] for s in metadata if s.startswith("depend = "))
    if depends != sorted(fields.get("D", "").split()):
        raise ValueError(f"{name}: different runtime dependencies")

    entries = [m for m in apk if not m.isdir() and not m.name.startswith(".")]
    if sorted(m.name for m in entries) != sorted(paths):
        raise ValueError(f"{name}: different payload paths")
    differences = []
    for member in entries:
        path = member.name
        original = image.getmember(path)
        if path == "etc/mtab":
            # Docker's init layer rewrites this link before the snapshot command.
            # Require Alpine's original target in the APK, even on Docker.
            if (name != "alpine-baselayout-data" or paths[path] != MTAB_CHECKSUM
                    or not member.issym() or member.linkname != "../proc/mounts"
                    or not original.issym() or original.linkname not in ("../proc/mounts", "/proc/mounts")):
                raise ValueError("unexpected Alpine mtab record or target")
            continue
        if member.issym() and original.issym():
            if original.linkname != member.linkname:
                raise ValueError(f"{path}: different symlink target")
            continue
        if not member.isfile() or not original.isfile() or member.mode != original.mode:
            raise ValueError(f"{path}: different file type or mode")
        data = apk.extractfile(member).read()
        reference = image.extractfile(original).read()
        if reference.startswith(b"\x7fELF"):
            # Require ELF64, little endian, native machine and the same object type.
            if (len(data) < 64 or data[:7] != b"\x7fELF\x02\x01\x01"
                    or data[16:20] != reference[16:20]
                    or int.from_bytes(data[18:20], "little") != MACHINE[arch]):
                raise ValueError(f"{path}: wrong ELF platform")
            if name == "libpsl" and b"d60ac92ab2057010278034ae502fe2b3d50f8068" not in data:
                raise ValueError("missing Public Suffix List identifier")
        elif data != reference and not (name == "alpine-baselayout-data" and path in CONFIG):
            raise ValueError(f"{path}: different data")
        if data != reference:
            differences.append(path)
            print(f"SHA-256 differs {path} image={hashlib.sha256(reference).hexdigest()} "
                  f"rebuilt={hashlib.sha256(data).hexdigest()}")
    return len(differences)


def check_busybox_fixes(packages, arch, folder, source):
    """Compare the offline r34 build with each signed ARM64 r32 snapshot."""
    if arch != "aarch64":
        raise ValueError("expected ARM64 for the BusyBox fixes")
    # Hash the prepared code, since a patch file in the archive alone is insufficient.
    for path, expected in FIXED_SOURCES.items():
        if hashlib.sha256((source / path).read_bytes()).hexdigest() != expected:
            raise ValueError(f"{path}: unexpected patched source")
    print("Verified patched BusyBox sources for CVE-2026-38754 and CVE-2026-38753")
    for kind in ("node", "caddy"):
        with tarfile.open(folder / f"{kind}-update.tar") as image:
            db = image.extractfile("lib/apk/db/installed").read().decode()
            pending = {"busybox", "busybox-binsh", "ssl_client"}
            for record in db.strip().split("\n\n"):
                fields, paths = installed(record)
                name = fields["P"]
                if fields["o"] != "busybox":
                    continue
                if name not in pending or fields["V"] != "1.37.0-r32":
                    raise ValueError(f"{kind}: unexpected BusyBox baseline")
                pending.remove(name)
                fields["V"] = "1.37.0-r34"
                if name == "busybox-binsh":
                    if fields.get("D") != "busybox=1.37.0-r32":
                        raise ValueError("unexpected shell dependency")
                    fields["D"] = "busybox=1.37.0-r34"
                with tarfile.open(packages / f"{name}-1.37.0-r34.apk", "r:gz", ignore_zeros=True) as apk:
                    changes = compare(apk, image, fields, paths, arch)
                    if changes != (1 if name == "busybox" else 0):
                        raise ValueError(f"{kind}: unexpected {name} payload changes")
                    if name == "busybox" and (apk.extractfile("bin/busybox").read() ==
                                              image.extractfile("bin/busybox").read()):
                        raise ValueError("expected rebuilt BusyBox binary")
            if pending:
                raise ValueError(f"{kind}: missing BusyBox packages {sorted(pending)}")
        print(f"Verified ARM64 {kind} r32 to r34 payloads, only bin/busybox changed")


def repro_targets(kind, stage):
    targets = REPRO.copy()
    if kind == "node":
        del targets["curl"], targets["libcurl"]
    if stage == "update":
        del targets["busybox"]
    return targets


def check(group, packages, arch, folder):
    if arch not in MACHINE:
        raise ValueError("expected native Alpine builder")
    matched = set()
    changed = total = 0
    for kind in ("node", "caddy"):
        for stage in ("base", "update"):
            with tarfile.open(folder / f"{kind}-{stage}.tar") as image:
                db = image.extractfile("lib/apk/db/installed").read().decode()
                expected = repro_targets(kind, stage) if group == "repro" else {}
                for record in db.strip().split("\n\n"):
                    fields, paths = installed(record)
                    origin = fields["o"]
                    scope = {"gcc": "gcc", "busybox": stage, "openssl": stage}.get(origin, "both")
                    if group == "repro":
                        if fields["P"] not in expected:
                            continue
                        target = expected.pop(fields["P"])
                        if target not in paths or not image.getmember(target).isfile():
                            raise ValueError(f"missing reproduction target {target}")
                    elif scope != group:
                        continue
                    package = f'{fields["P"]}-{fields["V"]}.apk'
                    # APK v2 has separate gzip/tar members for signature, metadata and payload.
                    with tarfile.open(packages / package, "r:gz", ignore_zeros=True) as apk:
                        differences = compare(apk, image, fields, paths, arch)
                    if group == "repro":
                        if differences:
                            raise ValueError(f"{package}: reproduction mismatch")
                        digest = hashlib.sha256(image.extractfile(target).read()).hexdigest()
                        print(f"Exact match {kind} {stage} {package} {target} {digest}")
                    changed += differences
                    matched.add(package)
                    total += len(paths)
                if expected:
                    raise ValueError(f"missing reproduction packages {sorted(expected)}")
    sizes = {"base": 5, "update": 5, "gcc": 3, "both": 27, "repro": len(REPRO)}
    if len(matched) != sizes[group]:
        raise ValueError("incomplete rebuilt package set")
    print(f"{arch} {group}: {len(matched)} distinct APKs, {total} file comparisons, "
          f"{changed} differences across image snapshots")


if __name__ == "__main__":
    args = (Path(sys.argv[2]), sys.argv[3], Path(__file__).parent)
    if sys.argv[1] == "busybox-fixes":
        check_busybox_fixes(*args, Path("aports/main/busybox/src/busybox-1.37.0"))
    else:
        check(sys.argv[1], *args)
