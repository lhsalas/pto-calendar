#!/usr/bin/env python3
"""Deterministic offline regression fixtures for archive_scan_rootfs.py.

Synthetic archives only: no network, no host state, no vulnerability content.
Requires a checksum-verified official Umoci binary supplied through UMOCI_BIN.
"""

import gzip
import hashlib
import io
import json
import os
import platform
import subprocess
import sys
import tarfile
import tempfile

HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "archive_scan_rootfs.py")
UMOCI_VERSION = "0.6.0"
UMOCI_SHA = {
    "amd64": "b51c267ec394499e42c6fde47f240b7b7dba57ea49df0b5acd304378b82a3b71",
    "arm64": "5cfd17f2e7a4bcf9ed67ea1b955ca893d200349b9ce6a3d3707dba415f458a1f",
}
HOSTS = b"127.0.0.1 localhost\n"
HOSTNAME = b"pto-verify\n"


def normalize_arch(value):
    return {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}.get(value)


def sha256_file(path):
    hasher = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 16), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def tar_bytes(entries):
    """Build a deterministic uncompressed layer tar from (name, kind, payload)."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.GNU_FORMAT) as archive:
        for name, kind, payload in entries:
            info = tarfile.TarInfo(name)
            info.mtime = 0
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            if kind == "dir":
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                archive.addfile(info)
            elif kind == "file":
                info.type = tarfile.REGTYPE
                info.mode = 0o644
                info.size = len(payload)
                archive.addfile(info, io.BytesIO(payload))
            elif kind == "sym":
                info.type = tarfile.SYMTYPE
                info.mode = 0o777
                info.linkname = payload
                archive.addfile(info)
            elif kind == "link":
                info.type = tarfile.LNKTYPE
                info.mode = 0o644
                info.linkname = payload
                archive.addfile(info)
            else:
                raise AssertionError("unsupported fixture entry kind")
    return buffer.getvalue()


def build_archive(path, layers, compress=True, diff_ids=None, layer_names=None):
    """Write a synthetic Docker-save archive and return (config digest, names)."""
    blobs = [gzip.compress(layer, mtime=0) if compress else layer for layer in layers]
    if diff_ids is None:
        diff_ids = ["sha256:" + hashlib.sha256(layer).hexdigest() for layer in layers]
    config = {
        "architecture": "amd64",
        "os": "linux",
        "rootfs": {"type": "layers", "diff_ids": diff_ids},
        "config": {},
    }
    config_raw = json.dumps(config, sort_keys=True, separators=(",", ":")).encode("utf-8")
    config_digest = hashlib.sha256(config_raw).hexdigest()
    config_name = config_digest + ".json"
    if layer_names is None:
        layer_names = ["blobs/sha256/" + hashlib.sha256(blob).hexdigest() for blob in blobs]
    manifest = [{"Config": config_name, "RepoTags": [], "Layers": list(layer_names)}]
    manifest_raw = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    with tarfile.open(path, "w", format=tarfile.GNU_FORMAT) as archive:
        for name, payload in [("manifest.json", manifest_raw), (config_name, config_raw)] + list(
            zip(layer_names, blobs)
        ):
            info = tarfile.TarInfo(name)
            info.mtime = 0
            info.uid = 0
            info.gid = 0
            info.mode = 0o644
            info.size = len(payload)
            archive.addfile(info, io.BytesIO(payload))
    return config_digest, layer_names


def base_layer():
    return tar_bytes(
        [
            ("etc", "dir", None),
            ("bin", "dir", None),
            ("etc/hosts", "file", HOSTS),
            ("etc/hostname", "file", HOSTNAME),
            ("bin/busybox", "file", b"busybox-r31"),
        ]
    )


def run_helper(root, archive, config_digest):
    workdir = os.path.join(root, "work")
    scan_root = os.path.join(root, "scan")
    metadata = os.path.join(root, "metadata.json")
    os.makedirs(workdir, exist_ok=True)
    os.makedirs(scan_root, exist_ok=True)
    command = [
        sys.executable,
        "-I",
        HELPER,
        "--archive",
        archive,
        "--archive-sha256",
        sha256_file(archive),
        "--config-sha256",
        config_digest,
        "--platform",
        "linux/amd64",
        "--umoci",
        SUITE.umoci,
        "--umoci-sha256",
        UMOCI_SHA[normalize_arch(platform.machine())],
        "--workdir",
        workdir,
        "--scan-root",
        scan_root,
        "--metadata",
        metadata,
        "--log",
        os.path.join(root, "helper.log"),
    ]
    completed = subprocess.run(command, capture_output=True, text=True, check=False)
    payload = {}
    if completed.returncode == 0 and os.path.exists(metadata):
        with open(metadata, encoding="utf-8") as handle:
            payload = json.load(handle)
    return completed, payload, scan_root


def read_file(scan_root, relative):
    with open(os.path.join(scan_root, relative), "rb") as handle:
        return handle.read()


def has_symlink(scan_root):
    for directory, _dirs, files in os.walk(scan_root):
        for name in files + _dirs:
            if os.path.islink(os.path.join(directory, name)):
                return True
    return False


class Suite:
    def __init__(self):
        self.umoci = None
        self.passed = 0
        self.failed = 0

    def case(self, name, function):
        try:
            with tempfile.TemporaryDirectory(prefix="archive-scan-rootfs-test.") as root:
                function(root)
        except AssertionError as error:
            self.failed += 1
            print("FAIL %s (%s)" % (name, error))
        else:
            self.passed += 1
            print("PASS %s" % name)


def expect_code(completed, code):
    if completed.returncode == 0:
        raise AssertionError("helper unexpectedly succeeded")
    if code not in completed.stderr:
        raise AssertionError("expected %s, got %s" % (code, completed.stderr.strip()))


def test_valid_reconstruction(root):
    archive = os.path.join(root, "image.tar")
    layers = [
        base_layer(),
        tar_bytes(
            [
                ("etc/apk", "dir", None),
                ("etc/apk/world", "file", b"busybox\n"),
                ("bin/busybox", "file", b"busybox-r32"),
            ]
        ),
    ]
    config_digest, _ = build_archive(archive, layers)
    completed, payload, scan_root = run_helper(root, archive, config_digest)
    if completed.returncode != 0:
        raise AssertionError("helper failed: %s" % completed.stderr.strip())
    if payload.get("layers") != 2 or payload.get("regularFiles") != 4:
        raise AssertionError("unexpected metadata: %r" % payload)
    if payload.get("anchors") != {"etcHosts": True, "etcHostname": True}:
        raise AssertionError("anchors not verified: %r" % payload.get("anchors"))
    if read_file(scan_root, "bin/busybox") != b"busybox-r32":
        raise AssertionError("later layer did not replace ordinary data")
    if read_file(scan_root, "etc/hosts") != HOSTS or read_file(scan_root, "etc/hostname") != HOSTNAME:
        raise AssertionError("inherited anchor bytes changed")
    if has_symlink(scan_root):
        raise AssertionError("scan tree contains a link")


def test_whiteout_and_opaque(root):
    archive = os.path.join(root, "image.tar")
    layers = [
        tar_bytes(
            [
                ("etc", "dir", None),
                ("bin", "dir", None),
                ("var", "dir", None),
                ("var/lib", "dir", None),
                ("etc/hosts", "file", HOSTS),
                ("etc/hostname", "file", HOSTNAME),
                ("etc/keep", "file", b"old"),
                ("bin/busybox", "file", b"busybox-r31"),
                ("var/lib/a", "file", b"a"),
                ("var/lib/b", "file", b"b"),
            ]
        ),
        tar_bytes(
            [
                ("etc", "dir", None),
                ("var", "dir", None),
                ("var/lib", "dir", None),
                ("etc/.wh.keep", "file", b""),
                ("var/lib/.wh..wh..opq", "file", b""),
                ("var/lib/c", "file", b"c"),
            ]
        ),
    ]
    config_digest, _ = build_archive(archive, layers)
    completed, _payload, scan_root = run_helper(root, archive, config_digest)
    if completed.returncode != 0:
        raise AssertionError("helper failed: %s" % completed.stderr.strip())
    if os.path.exists(os.path.join(scan_root, "etc/keep")):
        raise AssertionError("ordinary whiteout was not applied")
    for removed in ("var/lib/a", "var/lib/b"):
        if os.path.exists(os.path.join(scan_root, removed)):
            raise AssertionError("opaque whiteout did not clear %s" % removed)
    if read_file(scan_root, "var/lib/c") != b"c":
        raise AssertionError("opaque whiteout dropped same-layer content")
    if read_file(scan_root, "etc/hosts") != HOSTS:
        raise AssertionError("anchor bytes changed under whiteout fixture")


def test_no_external_link_following(root):
    archive = os.path.join(root, "image.tar")
    canary = os.path.join(root, "canary")
    with open(canary, "wb") as handle:
        handle.write(b"host-only")
    layer = tar_bytes(
        [
            ("etc", "dir", None),
            ("etc/hosts", "file", HOSTS),
            ("etc/hostname", "file", HOSTNAME),
            ("regular", "file", b"include-in-scan"),
            ("alias", "link", "regular"),
            ("external", "sym", canary),
            ("dirlink", "sym", root),
            ("relative", "sym", "../.."),
        ]
    )
    config_digest, _ = build_archive(archive, [layer], compress=False)
    completed, payload, scan_root = run_helper(root, archive, config_digest)
    if completed.returncode != 0:
        raise AssertionError("helper failed: %s" % completed.stderr.strip())
    if payload.get("linksNotMaterialized") != 3:
        raise AssertionError("links were not counted: %r" % payload)
    for name in ("external", "dirlink", "relative"):
        if os.path.exists(os.path.join(scan_root, name)) or os.path.islink(os.path.join(scan_root, name)):
            raise AssertionError("link %s was materialized" % name)
    if has_symlink(scan_root):
        raise AssertionError("scan tree contains a link")
    if read_file(scan_root, "alias") != b"include-in-scan":
        raise AssertionError("missing regular content reached by an image hardlink")
    if read_file(root, "canary") != b"host-only":
        raise AssertionError("host file was modified")


def test_rejects_config_digest(root):
    archive = os.path.join(root, "image.tar")
    config_digest, _ = build_archive(archive, [base_layer()])
    completed, _payload, _scan = run_helper(root, archive, "0" * 64)
    expect_code(completed, "archive-config-digest-mismatch")


def test_rejects_layer_diffid(root):
    archive = os.path.join(root, "image.tar")
    layer = base_layer()
    wrong = ["sha256:" + "1" * 64]
    config_digest, _ = build_archive(archive, [layer], diff_ids=wrong)
    completed, _payload, _scan = run_helper(root, archive, config_digest)
    expect_code(completed, "archive-layer-diffid-mismatch")


def test_rejects_unsupported_encoding(root):
    archive = os.path.join(root, "image.tar")
    layer = base_layer()
    config_digest, _ = build_archive(archive, [layer], compress=False)
    # Replace the single layer member with zstd-magic bytes that are not a tar.
    with tarfile.open(archive, "r") as source:
        members = [(member, source.extractfile(member).read()) for member in source]
    rewritten = os.path.join(root, "rewritten.tar")
    with tarfile.open(rewritten, "w", format=tarfile.GNU_FORMAT) as sink:
        for member, payload in members:
            if member.name.endswith(".tar") or member.name.startswith("blobs/"):
                payload = b"\x28\xb5\x2f\xfd" + b"not-a-tar"
            info = tarfile.TarInfo(member.name)
            info.mtime = 0
            info.mode = 0o644
            info.size = len(payload)
            sink.addfile(info, io.BytesIO(payload))
    completed, _payload, _scan = run_helper(root, rewritten, config_digest)
    expect_code(completed, "unsupported-layer-encoding")


def test_rejects_unsafe_member_name(root):
    archive = os.path.join(root, "image.tar")
    layer = tar_bytes(
        [
            ("etc", "dir", None),
            ("etc/hosts", "file", HOSTS),
            ("etc/hostname", "file", HOSTNAME),
            ("../escape", "file", b"nope"),
        ]
    )
    config_digest, _ = build_archive(archive, [layer])
    completed, _payload, _scan = run_helper(root, archive, config_digest)
    expect_code(completed, "unsafe-member-name")


def test_rejects_anchor_whiteout(root):
    archive = os.path.join(root, "image.tar")
    layers = [
        base_layer(),
        tar_bytes([("etc", "dir", None), ("etc/.wh.hosts", "file", b"")]),
    ]
    config_digest, _ = build_archive(archive, layers)
    completed, _payload, _scan = run_helper(root, archive, config_digest)
    expect_code(completed, "anchor-replaced-by-later-layer")


def test_rejects_anchor_second_source(root):
    archive = os.path.join(root, "image.tar")
    layers = [
        base_layer(),
        tar_bytes([("etc", "dir", None), ("etc/hosts", "file", b"replaced\n")]),
    ]
    config_digest, _ = build_archive(archive, layers)
    completed, _payload, _scan = run_helper(root, archive, config_digest)
    expect_code(completed, "anchor-not-uniquely-sourced")


def test_rejects_missing_manifest(root):
    archive = os.path.join(root, "image.tar")
    config_digest, _ = build_archive(archive, [base_layer()])
    stripped = os.path.join(root, "stripped.tar")
    with tarfile.open(archive, "r") as source, tarfile.open(stripped, "w") as sink:
        for member in source:
            if member.name == "manifest.json":
                continue
            payload = source.extractfile(member).read()
            info = tarfile.TarInfo(member.name)
            info.mtime = 0
            info.mode = 0o644
            info.size = len(payload)
            sink.addfile(info, io.BytesIO(payload))
    completed, _payload, _scan = run_helper(root, stripped, config_digest)
    expect_code(completed, "missing-archive-member")


def test_rejects_duplicate_layer_member(root):
    archive = os.path.join(root, "image.tar")
    config_digest, (layer_name,) = build_archive(archive, [base_layer()])
    with tarfile.open(archive, "a") as sink:
        sink.addfile(tarfile.TarInfo(layer_name))
    completed, _payload, _scan = run_helper(root, archive, config_digest)
    expect_code(completed, "duplicate-or-invalid-archive-member")


def test_rejects_linked_manifest(root):
    archive = os.path.join(root, "image.tar")
    with tarfile.open(archive, "w") as sink:
        item = tarfile.TarInfo("manifest.json")
        item.type = tarfile.SYMTYPE
        item.linkname = "other.json"
        sink.addfile(item)
    completed, _payload, _scan = run_helper(root, archive, "0" * 64)
    expect_code(completed, "archive-member-not-regular")


def verified_umoci():
    path = os.environ.get("UMOCI_BIN", "")
    if not path:
        raise SystemExit("FAIL UMOCI_BIN is required")
    arch = normalize_arch(platform.machine())
    if arch not in UMOCI_SHA:
        raise SystemExit("FAIL unsupported host architecture for Umoci verification")
    if not os.path.isabs(path) or not os.access(path, os.X_OK):
        raise SystemExit("FAIL UMOCI_BIN must be an absolute executable path")
    if sha256_file(path) != UMOCI_SHA[arch]:
        raise SystemExit("FAIL UMOCI_BIN checksum does not match the verified Umoci binary")
    version = subprocess.run([path, "--version"], capture_output=True, text=True, check=False).stdout
    if ("umoci version %s" % UMOCI_VERSION) not in version:
        raise SystemExit("FAIL UMOCI_BIN is not Umoci %s" % UMOCI_VERSION)
    return path


SUITE = Suite()


def main():
    SUITE.umoci = verified_umoci()
    SUITE.case("valid reconstruction preserves ordinary data and inherited anchors", test_valid_reconstruction)
    SUITE.case("OCI ordinary and opaque whiteout semantics", test_whiteout_and_opaque)
    SUITE.case("links are not followed and hardlinked regular data is preserved", test_no_external_link_following)
    SUITE.case("rejects non-matching archive config digest", test_rejects_config_digest)
    SUITE.case("rejects non-matching ordered layer DiffID", test_rejects_layer_diffid)
    SUITE.case("rejects unsupported layer encoding", test_rejects_unsupported_encoding)
    SUITE.case("rejects unsafe archive member names", test_rejects_unsafe_member_name)
    SUITE.case("rejects an anchor removed by a later whiteout", test_rejects_anchor_whiteout)
    SUITE.case("rejects an anchor sourced from two layers", test_rejects_anchor_second_source)
    SUITE.case("rejects an archive without a manifest entry", test_rejects_missing_manifest)
    SUITE.case("rejects duplicate layer entries", test_rejects_duplicate_layer_member)
    SUITE.case("rejects linked manifest entries", test_rejects_linked_manifest)
    total = SUITE.passed + SUITE.failed
    print(
        "archive_scan_rootfs tests: %d total, %d passed, %d failed, 0 skipped"
        % (total, SUITE.passed, SUITE.failed)
    )
    return 1 if SUITE.failed else 0


if __name__ == "__main__":
    sys.exit(main())
