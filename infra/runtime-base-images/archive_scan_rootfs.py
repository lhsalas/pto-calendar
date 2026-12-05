#!/usr/bin/env python3
"""Reconstruct the merged root filesystem of an already hashed Docker-save
archive and project only regular bytes into a private scan tree.

Offline and unprivileged. Archive members are streamed, not extracted by
name. The checksum-pinned Umoci unpacker applies ordered Docker/OCI whiteout
and opaque semantics inside a private bundle that is never executed. Link
nodes are not followed into the separate regular-file scan tree.
"""

import argparse
import gzip
import hashlib
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tarfile
from pathlib import PurePosixPath

GZIP_MAGIC = b"\x1f\x8b"
ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
CHUNK = 1 << 16
ANCHOR_PATHS = ("etc/hosts", "etc/hostname")
LAYER_MEDIA_GZIP = "application/vnd.oci.image.layer.v1.tar+gzip"
LAYER_MEDIA_TAR = "application/vnd.oci.image.layer.v1.tar"
CONFIG_MEDIA = "application/vnd.oci.image.config.v1+json"
MANIFEST_MEDIA = "application/vnd.oci.image.manifest.v1+json"


class Fail(Exception):
    """Fail-closed reason code; the message itself stays private."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


def fail(code):
    raise Fail(code)


class _ChainedRaw(io.RawIOBase):
    """Serve a peeked prefix followed by the remaining member stream."""

    def __init__(self, prefix, source):
        self._prefix = prefix
        self._source = source

    def readable(self):
        return True

    def read(self, size=-1):
        if self._prefix:
            data = self._prefix
            self._prefix = b""
            if size is not None and size >= 0 and len(data) > size:
                self._prefix = data[size:]
                data = data[:size]
            return data
        return self._source.read(size)


class _Tap(io.RawIOBase):
    """Hash (and optionally copy) every byte that passes through."""

    def __init__(self, inner, hasher, sink=None):
        self._inner = inner
        self._hasher = hasher
        self._sink = sink

    def readable(self):
        return True

    def read(self, size=-1):
        chunk = self._inner.read(size)
        if chunk:
            self._hasher.update(chunk)
            if self._sink is not None:
                self._sink.write(chunk)
        return chunk


def safe_name(name):
    """Return a validated relative archive member path."""
    if not name or name.startswith("/") or "\\" in name:
        fail("unsafe-member-name")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        fail("unsafe-member-name")
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts or "." in path.parts:
        fail("unsafe-member-name")
    return path


def sha256_file(path):
    hasher = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def parse_digest(value, code):
    if not isinstance(value, str) or not value.startswith("sha256:"):
        fail(code)
    digest = value[len("sha256:"):]
    if len(digest) != 64 or any(ch not in "0123456789abcdef" for ch in digest):
        fail(code)
    return digest


def read_manifest_entry(archive):
    """Return the single Docker-save manifest entry."""
    member = collect_members(archive, ["manifest.json"])[PurePosixPath("manifest.json")]
    try:
        raw = archive.extractfile(member).read()
        entries = json.loads(raw.decode("utf-8"))
    except Exception:
        fail("unreadable-archive-manifest")
    if not isinstance(entries, list) or len(entries) != 1:
        fail("archive-manifest-not-single-entry")
    entry = entries[0]
    if not isinstance(entry, dict):
        fail("archive-manifest-not-single-entry")
    config = entry.get("Config")
    layers = entry.get("Layers")
    if not isinstance(config, str) or not config:
        fail("archive-manifest-missing-config")
    if not isinstance(layers, list) or not layers or not all(isinstance(x, str) and x for x in layers):
        fail("archive-manifest-missing-layers")
    return config, layers


def collect_members(archive, wanted):
    """Map every wanted name to a unique regular archive member."""
    names = {safe_name(name): name for name in wanted}
    if len(names) != len(wanted) or any(not key.parts for key in names):
        fail("duplicate-or-invalid-archive-member")
    members = {}
    for member in archive.getmembers():
        key = PurePosixPath(member.name)
        if key not in names:
            continue
        if key in members or names[key] != member.name:
            fail("duplicate-or-invalid-archive-member")
        if not member.isreg():
            fail("archive-member-not-regular")
        members[key] = member
    if len(members) != len(names):
        fail("missing-archive-member")
    return members


def read_config(archive, member, expected_sha, platform_os, platform_arch, layer_count):
    try:
        raw = archive.extractfile(member).read()
    except Exception:
        fail("unreadable-archive-config")
    if hashlib.sha256(raw).hexdigest() != expected_sha:
        fail("archive-config-digest-mismatch")
    try:
        config = json.loads(raw.decode("utf-8"))
    except Exception:
        fail("unreadable-archive-config")
    if (
        not isinstance(config, dict)
        or config.get("os") != platform_os
        or config.get("architecture") != platform_arch
    ):
        fail("archive-config-platform-mismatch")
    rootfs = config.get("rootfs")
    if not isinstance(rootfs, dict) or rootfs.get("type") != "layers":
        fail("archive-config-rootfs-invalid")
    diff_ids = rootfs.get("diff_ids")
    if not isinstance(diff_ids, list) or len(diff_ids) != layer_count:
        fail("archive-config-diffids-invalid")
    return raw, [parse_digest(value, "archive-config-diffids-invalid") for value in diff_ids]


def scan_layer(archive, member, index, diff_id, blob_dir, anchors):
    """Verify one layer against its ordered DiffID and record anchor facts."""
    try:
        source = archive.extractfile(member)
    except Exception:
        fail("unreadable-archive-layer")
    prefix = source.read(4)
    if prefix[:4] == ZSTD_MAGIC:
        fail("unsupported-layer-encoding")
    raw_hasher = hashlib.sha256()
    blob_tmp = os.path.join(blob_dir, ".layer-%d" % index)
    with open(blob_tmp, "wb") as sink:
        raw_tap = _Tap(_ChainedRaw(prefix, source), raw_hasher, sink)
        if prefix[:2] == GZIP_MAGIC:
            media = LAYER_MEDIA_GZIP
            decoded = gzip.GzipFile(fileobj=raw_tap, mode="rb")
        else:
            media = LAYER_MEDIA_TAR
            decoded = raw_tap
        plain_hasher = hashlib.sha256()
        plain_tap = _Tap(decoded, plain_hasher)
        try:
            stream = tarfile.open(fileobj=plain_tap, mode="r|")
        except Exception:
            fail("unsupported-layer-encoding")
        try:
            for entry in stream:
                path = safe_name(entry.name)
                record_anchor(anchors, path, entry, stream, index)
        except Fail:
            raise
        except Exception:
            fail("unreadable-archive-layer")
        finally:
            try:
                stream.close()
            except Exception:
                pass
        while plain_tap.read(CHUNK):
            pass
        if decoded is not raw_tap:
            try:
                decoded.close()
            except Exception:
                pass
    if plain_hasher.hexdigest() != diff_id:
        fail("archive-layer-diffid-mismatch")
    raw_digest = raw_hasher.hexdigest()
    os.replace(blob_tmp, os.path.join(blob_dir, raw_digest))
    return media, raw_digest, os.path.getsize(os.path.join(blob_dir, raw_digest))


def record_anchor(anchors, path, entry, stream, index):
    """Record facts that decide whether an inherited anchor is uniquely sourced."""
    text = str(path)
    for anchor in anchors:
        target = anchor["path"]
        parent = str(PurePosixPath(target).parent)
        if text == parent and not entry.isdir():
            anchor["parent_replaced"] = True
        if text == target:
            if entry.isreg():
                try:
                    anchor["providers"].append((index, stream.extractfile(entry).read()))
                except Exception:
                    fail("unreadable-archive-layer")
            else:
                anchor["invalid_provider"] = True
        elif text in (".wh..wh..opq", parent + "/.wh..wh..opq"):
            anchor["opaque"] = True
        elif text in (".wh." + parent, parent + "/.wh." + PurePosixPath(target).name):
            anchor["whiteout"] = True


def resolve_anchors(anchors):
    """Require a single regular source and no applicable later replacement."""
    expected = {}
    for anchor in anchors:
        if anchor["invalid_provider"] or len(anchor["providers"]) != 1:
            fail("anchor-not-uniquely-sourced")
        if anchor["whiteout"] or anchor["opaque"] or anchor["parent_replaced"]:
            fail("anchor-replaced-by-later-layer")
        expected[anchor["path"]] = anchor["providers"][0][1]
    return expected


def write_layout(layout, config_raw, config_digest, layers):
    blob_dir = os.path.join(layout, "blobs", "sha256")
    os.makedirs(blob_dir, exist_ok=True)
    with open(os.path.join(blob_dir, config_digest), "wb") as handle:
        handle.write(config_raw)
    descriptors = [
        {
            "mediaType": media,
            "digest": "sha256:" + digest,
            "size": size,
        }
        for media, digest, size in layers
    ]
    manifest = {
        "schemaVersion": 2,
        "mediaType": MANIFEST_MEDIA,
        "config": {
            "mediaType": CONFIG_MEDIA,
            "digest": "sha256:" + config_digest,
            "size": len(config_raw),
        },
        "layers": descriptors,
    }
    manifest_raw = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    manifest_digest = hashlib.sha256(manifest_raw).hexdigest()
    with open(os.path.join(blob_dir, manifest_digest), "wb") as handle:
        handle.write(manifest_raw)
    index = {
        "schemaVersion": 2,
        "manifests": [
            {
                "mediaType": MANIFEST_MEDIA,
                "digest": "sha256:" + manifest_digest,
                "size": len(manifest_raw),
                "annotations": {"org.opencontainers.image.ref.name": "proof"},
            }
        ],
    }
    with open(os.path.join(layout, "index.json"), "wb") as handle:
        handle.write(json.dumps(index, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    with open(os.path.join(layout, "oci-layout"), "wb") as handle:
        handle.write(b'{"imageLayoutVersion":"1.0.0"}')
    blobs = sorted(os.listdir(blob_dir))
    if len(blobs) != len(layers) + 2 or any(name.startswith(".") for name in blobs):
        fail("oci-layout-unexpected-content")


def unpack(umoci, layout, bundle, log_path):
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": os.path.dirname(bundle),
        "TMPDIR": os.path.dirname(bundle),
        "LANG": "C",
        "LC_ALL": "C",
        "TZ": "UTC",
    }
    with open(log_path, "ab") as log:
        try:
            completed = subprocess.run(
                [umoci, "unpack", "--rootless", "--image", layout + ":proof", bundle],
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=log,
                check=False,
            )
        except Exception:
            fail("umoci-unpack-failed")
    if completed.returncode != 0:
        fail("umoci-unpack-failed")
    rootfs = os.path.join(bundle, "rootfs")
    if not os.path.isdir(rootfs) or os.path.islink(rootfs):
        fail("umoci-unpack-failed")
    return rootfs


def project(rootfs, scan_root):
    counts = {"regular": 0, "links": 0, "specials": 0}
    stack = [("", rootfs)]
    while stack:
        relative, directory = stack.pop()
        try:
            entries = sorted(os.scandir(directory), key=lambda item: item.name)
        except OSError:
            fail("unreadable-merged-directory")
        for entry in entries:
            target_relative = os.path.join(relative, entry.name)
            try:
                mode = entry.stat(follow_symlinks=False).st_mode
            except OSError:
                fail("unreadable-merged-entry")
            if stat.S_ISLNK(mode):
                counts["links"] += 1
                continue
            if stat.S_ISDIR(mode):
                destination = os.path.join(scan_root, target_relative)
                try:
                    os.makedirs(destination, mode=0o700, exist_ok=False)
                except OSError:
                    fail("unreadable-merged-directory")
                stack.append((target_relative, entry.path))
                continue
            if not stat.S_ISREG(mode):
                counts["specials"] += 1
                continue
            destination = os.path.join(scan_root, target_relative)
            try:
                source_fd = os.open(entry.path, os.O_RDONLY | os.O_NOFOLLOW)
            except OSError:
                fail("unreadable-merged-regular-file")
            try:
                with os.fdopen(source_fd, "rb") as source, open(destination, "xb") as sink:
                    shutil.copyfileobj(source, sink, CHUNK)
            except OSError:
                fail("unreadable-merged-regular-file")
            counts["regular"] += 1
    if counts["regular"] == 0:
        fail("empty-merged-filesystem")
    return counts


def compare_anchors(scan_root, expected):
    results = {}
    for path, payload in expected.items():
        destination = os.path.join(scan_root, path)
        try:
            mode = os.lstat(destination).st_mode
        except OSError:
            fail("anchor-missing-from-merged-filesystem")
        if not stat.S_ISREG(mode):
            fail("anchor-not-regular-in-merged-filesystem")
        if sha256_file(destination) != hashlib.sha256(payload).hexdigest():
            fail("anchor-bytes-mismatch")
        results[path] = True
    return results


def main():
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--archive", required=True)
    parser.add_argument("--archive-sha256", required=True)
    parser.add_argument("--config-sha256", required=True)
    parser.add_argument("--platform", required=True)
    parser.add_argument("--umoci", required=True)
    parser.add_argument("--umoci-sha256", required=True)
    parser.add_argument("--workdir", required=True)
    parser.add_argument("--scan-root", required=True)
    parser.add_argument("--metadata", required=True)
    parser.add_argument("--log", default="")
    args = parser.parse_args()

    try:
        if os.geteuid() == 0:
            fail("unprivileged-user-required")
        platform_os, _, platform_arch = args.platform.partition("/")
        if platform_os != "linux" or platform_arch not in ("amd64", "arm64"):
            fail("unsupported-platform")
        for value, code in (
            (args.archive_sha256, "archive-digest-invalid"),
            (args.config_sha256, "archive-config-digest-invalid"),
        ):
            parse_digest("sha256:" + value, code)
        if not os.path.isabs(args.umoci) or not os.access(args.umoci, os.X_OK):
            fail("umoci-not-executable")
        parse_digest("sha256:" + args.umoci_sha256, "umoci-digest-invalid")
        if sha256_file(args.umoci) != args.umoci_sha256:
            fail("umoci-digest-mismatch")
        if sha256_file(args.archive) != args.archive_sha256:
            fail("archive-digest-mismatch")

        layout = os.path.join(args.workdir, "layout")
        bundle = os.path.join(args.workdir, "bundle")
        blob_dir = os.path.join(layout, "blobs", "sha256")
        os.makedirs(blob_dir, exist_ok=True)
        os.makedirs(bundle, exist_ok=True)

        anchors = [
            {
                "path": path,
                "providers": [],
                "whiteout": False,
                "opaque": False,
                "parent_replaced": False,
                "invalid_provider": False,
            }
            for path in ANCHOR_PATHS
        ]

        with tarfile.open(args.archive, "r:*") as archive:
            config_name, layer_names = read_manifest_entry(archive)
            wanted = ["manifest.json", config_name, *layer_names]
            members = collect_members(archive, wanted)
            config_raw, diff_ids = read_config(
                archive,
                members[safe_name(config_name)],
                args.config_sha256,
                platform_os,
                platform_arch,
                len(layer_names),
            )
            layers = []
            for index, name in enumerate(layer_names):
                layers.append(
                    scan_layer(
                        archive,
                        members[safe_name(name)],
                        index,
                        diff_ids[index],
                        blob_dir,
                        anchors,
                    )
                )
        expected = resolve_anchors(anchors)
        write_layout(layout, config_raw, args.config_sha256, layers)
        rootfs = unpack(args.umoci, layout, bundle, args.log or os.devnull)
        counts = project(rootfs, args.scan_root)
        compare_anchors(args.scan_root, expected)
        # Dispose of all OCI scratch (including the never-used bundle config)
        # before invoking the scanner on the separate regular-file tree.
        shutil.rmtree(layout)
        shutil.rmtree(bundle)

        metadata = {
            "layers": len(layers),
            "regularFiles": counts["regular"],
            "linksNotMaterialized": counts["links"],
            "specialsNotMaterialized": counts["specials"],
            "configShaVerified": True,
            "diffIdsVerified": True,
            "anchors": {"etcHosts": True, "etcHostname": True},
        }
        with open(args.metadata, "w", encoding="utf-8") as handle:
            json.dump(metadata, handle, sort_keys=True)
            handle.write("\n")
    except Fail as exc:
        sys.stderr.write("archive_scan_rootfs: FAIL %s\n" % exc.code)
        return 1
    except Exception:
        sys.stderr.write("archive_scan_rootfs: FAIL unexpected-error\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
