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


def check(group, packages, arch, folder):
    if arch not in MACHINE:
        raise ValueError("expected native Alpine builder")
    matched = set()
    changed = total = 0
    for kind in ("node", "caddy"):
        for stage in ("base", "update"):
            with tarfile.open(folder / f"{kind}-{stage}.tar") as image:
                db = image.extractfile("lib/apk/db/installed").read().decode()
                for record in db.strip().split("\n\n"):
                    fields, paths = installed(record)
                    origin = fields["o"]
                    scope = {"gcc": "gcc", "busybox": stage, "openssl": stage}.get(origin, "both")
                    if scope != group:
                        continue
                    package = f'{fields["P"]}-{fields["V"]}.apk'
                    # APK v2 has separate gzip/tar members for signature, metadata and payload.
                    with tarfile.open(packages / package, "r:gz", ignore_zeros=True) as apk:
                        changed += compare(apk, image, fields, paths, arch)
                    matched.add(package)
                    total += len(paths)
    sizes = {"base": 5, "update": 5, "gcc": 3, "both": 27}
    if len(matched) != sizes[group]:
        raise ValueError("incomplete rebuilt package set")
    print(f"{arch} {group}: {len(matched)} distinct APKs, {total} file comparisons, "
          f"{changed} differences across image snapshots")


if __name__ == "__main__":
    check(sys.argv[1], Path(sys.argv[2]), sys.argv[3], Path(__file__).parent)
