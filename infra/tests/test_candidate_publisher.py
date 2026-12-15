"""Offline publisher regressions. No registry, daemon, or real credentials."""

import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SRC = Path(__file__).resolve().parents[1] / "runtime-base-images" / "candidates"
sys.path.insert(0, str(SRC))
import handoff

REV = "a" * 40
DB = "2026-12-15T13:08:55.247745082Z"
ARCHES = ("amd64", "arm64")


def archive(folder, kind, arch):
    layer = b"fixture"
    config = json.dumps({
        "os": "linux", "architecture": arch,
        "config": {"Labels": {
            "org.opencontainers.image.source": "https://github.com/lhsalas/pto-calendar",
            "io.pto-calendar.family": kind,
        }},
        "rootfs": {"type": "layers", "diff_ids": ["sha256:" + hashlib.sha256(layer).hexdigest()]},
    }).encode()
    manifest = json.dumps([{"Config": "config.json", "Layers": ["layer.tar"]}]).encode()
    path = folder / (kind + ".tar")
    with tarfile.open(path, "w") as output:
        for name, data in [("manifest.json", manifest), ("config.json", config), ("layer.tar", layer)]:
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            output.addfile(entry, io.BytesIO(data))
    return [handoff.sha256_file(path), "sha256:" + hashlib.sha256(config).hexdigest(), DB]


# The child process PATH contains only this stand-in and required local tools.
# Use distinct image configs and digests to detect family and platform swaps.
FAKE_DOCKER = r"""
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
with open(os.environ["TRACE"], "a") as out:
    print(*args, file=out)
configs = json.loads(os.environ["CONFIGS"])
fault = os.environ.get("FAULT")
def loaded(config):
    return Path(os.environ["RUNNER_TEMP"]) / ("loaded-" + config[7:])
if args[:2] == ["load", "--input"]:
    path = Path(args[2])
    arch = path.parent.name.split("-")[2]
    if fault != "noop":
        loaded(configs[arch][path.stem]).touch()
elif args[:2] == ["image", "inspect"]:
    config = "sha256:" + args[2].removeprefix("sha256:")
    if fault != "preloaded" and not loaded(config).exists():
        raise SystemExit(1)
    arch = next(a for a in configs if config in configs[a].values())
    print(config, "linux/" + ("wrong" if fault == "loaded" else arch))
elif args[0] == "login":
    assert sys.stdin.read().strip() == "fake"
elif args[:3] == ["buildx", "imagetools", "inspect"]:
    ref = args[-1]
    kind = "caddy" if "pto-calendar-caddy" in ref else "node"
    ids = {a: "sha256:" + c * 64 for a, c in zip(configs, "12" if kind == "caddy" else "34")}
    index = "sha256:" + ("5" if kind == "caddy" else "6") * 64
    if "--raw" not in args:
        digest = next((d for a, d in ids.items() if ref.endswith("-" + a)), index)
        print("Digest: " + ("bad" if fault == "digest" else digest))
    elif ref.endswith("@" + index):
        entries = [{"digest": d, "platform": {"os": "linux", "architecture": a}} for a, d in ids.items()]
        print(json.dumps({"schemaVersion": 2, "manifests": entries[:1] if fault == "index" else entries}))
    else:
        arch = next(a for a, d in ids.items() if ref.endswith("@" + d))
        config = "wrong" if fault == "child" else configs[arch][kind]
        print(json.dumps({"schemaVersion": 2, "config": {"digest": config}, "layers": [{}]}))
elif args[:3] != ["buildx", "imagetools", "create"] and args[0] not in ("tag", "push"):
    raise SystemExit(1)
"""


class PublisherTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name)
        self.trace = root / "trace"
        tools = root / "bin"
        tools.mkdir()
        for name in ("bash", "cp", "dirname", "jq", "mkdir", "mktemp", "python3", "rm", "sed"):
            (tools / name).symlink_to(shutil.which(name))
        docker = tools / "docker"
        docker.write_text(f"#!{sys.executable} -I\n" + FAKE_DOCKER)
        docker.chmod(0o700)
        self.env = {
            "PATH": str(tools), "RUNNER_TEMP": str(root), "TRACE": str(self.trace),
            "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/master",
            "GITHUB_REPOSITORY": "lhsalas/pto-calendar", "GITHUB_SHA": REV,
            "GITHUB_RUN_ID": "787", "GITHUB_RUN_ATTEMPT": "2", "GITHUB_ACTOR": "fixture",
            "GITHUB_STEP_SUMMARY": str(root / "summary"), "GITHUB_ACTIONS": "true",
            "PUBLISH": "true", "APPROVED_SHA": REV,
        }
        context = patch.dict(os.environ, self.env, clear=True)
        context.start()
        self.addCleanup(context.stop)
        self.folders = {}
        configs = {}
        for arch in ARCHES:
            folder = root / "candidates" / arch
            folder.mkdir(parents=True)
            receipts = [archive(folder, kind, arch) for kind in handoff.KINDS]
            configs[arch] = {k: r[1] for k, r in zip(handoff.KINDS, receipts)}
            digest = handoff.seal(folder, arch, REV, receipts[0] + receipts[1])
            self.folders[arch] = folder.rename(folder.parent / f"verified-2-{arch}-{digest}")
        self.env["CONFIGS"] = json.dumps(configs)

    def phase(self, phase, success, **changes):
        env = {**self.env, **changes}
        if phase == "push":
            env["GHCR_TOKEN"] = "fake"
        result = subprocess.run(["bash", SRC / "registry.sh", phase], env=env,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        self.assertNotIn("fake", result.stdout + result.stderr)

    def test_exact_archives_before_credentials(self):
        self.phase("prepare", True)
        before = self.trace.read_text()
        self.assertEqual(before.count("load --input"), 4)
        self.assertNotIn("login", before)
        self.phase("push", True)
        trace = self.trace.read_text()
        self.assertEqual(trace.count("push ghcr.io/"), 4)
        self.assertEqual(trace.count("imagetools create"), 2)
        summary = (self.root / "summary").read_text()
        for kind, tag in [("caddy", "2.11.9-alpine"), ("node", "26.15.0-alpine3.24")]:
            pin = f"ghcr.io/lhsalas/pto-calendar-{kind}:{tag}-{REV[:12]}-787-2"
            self.assertIn(f"Verified {pin}@sha256:", summary)
            for arch in ARCHES:
                self.assertIn(f"push {pin}-{arch}\n", trace)
        self.assertEqual(summary.count("@sha256:"), 2)

    def test_approval_context_required_for_both_phases(self):
        for key, value in [
            ("PUBLISH", "false"), ("APPROVED_SHA", ""), ("APPROVED_SHA", "b" * 40),
            ("GITHUB_EVENT_NAME", "pull_request"), ("GITHUB_REF", "refs/heads/other"),
            ("GITHUB_REPOSITORY", "other/pto-calendar"), ("GITHUB_RUN_ATTEMPT", "0"),
        ]:
            for phase in ("prepare", "push"):
                self.phase(phase, False, **{key: value})
        self.assertFalse(self.trace.exists())

    def test_changed_archive_fails_before_load(self):
        (self.folders["amd64"] / "node.tar").write_bytes(b"different")
        self.phase("prepare", False)
        self.assertFalse(self.trace.exists())

    def test_changed_receipt_fails_before_load(self):
        (self.folders["amd64"] / handoff.RECEIPT).write_text("{}")
        self.phase("prepare", False)
        self.assertFalse(self.trace.exists())

    def test_missing_architecture_fails_before_login(self):
        shutil.rmtree(self.folders["arm64"])
        self.phase("prepare", False)
        self.assertNotIn("login", self.trace.read_text())

    def test_wrong_loaded_platform(self):
        self.phase("prepare", False, FAULT="loaded")
        self.assertNotIn("login", self.trace.read_text())

    def test_preloaded_config_cannot_mask_a_failed_reload(self):
        self.phase("prepare", False, FAULT="preloaded")
        self.assertNotIn("load --input", self.trace.read_text())

    def test_noop_load_does_not_pass(self):
        self.phase("prepare", False, FAULT="noop")
        self.assertIn("load --input", self.trace.read_text())
        self.assertNotIn("login", self.trace.read_text())

    def test_inconsistent_base_tag_stops_before_login(self):
        self.phase("prepare", True)
        path = self.root / "checked-candidates" / "arm64.json"
        receipt = json.loads(path.read_text())
        image = receipt["images"]["node"]
        image["base"] = image["base"].replace("26.15.0", "26.15.1")
        path.write_text(json.dumps(receipt))
        self.phase("push", False)
        self.assertNotIn("login", self.trace.read_text())

    def test_reject_unexpected_bundled_files_or_links(self):
        folder = self.folders["amd64"]
        digest = folder.name.split("-")[-1]
        extra = folder / "raw-scan.json"
        extra.write_text("{}")
        with self.assertRaises(ValueError):
            handoff.check(folder, "amd64", REV, digest)
        extra.unlink()
        archive_path = folder / "node.tar"
        archive_path.symlink_to(archive_path.rename(self.root / "real.tar"))
        with self.assertRaises(ValueError):
            handoff.check(folder, "amd64", REV, digest)

    def test_reject_wrong_source_platform_and_run(self):
        folder = self.folders["amd64"]
        digest = folder.name.split("-")[-1]
        for arch, revision in [("amd64", "b" * 40), ("arm64", REV)]:
            with self.assertRaises(ValueError):
                handoff.check(folder, arch, revision, digest)
        for key in ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"):
            with patch.dict(os.environ, {key: "123"}), self.assertRaises(ValueError):
                handoff.check(folder, "amd64", REV, digest)

    def test_reject_declared_family_swap_even_with_matching_checksums(self):
        folder = self.root / "swapped"
        folder.mkdir()
        values = archive(folder, "node", "amd64") + archive(folder, "caddy", "amd64")
        (folder / "caddy.tar").rename(folder / "tmp")
        (folder / "node.tar").rename(folder / "caddy.tar")
        (folder / "tmp").rename(folder / "node.tar")
        digest = handoff.seal(folder, "amd64", REV, values)
        with self.assertRaises(ValueError):
            handoff.check(folder, "amd64", REV, digest)

    def test_registry_response_must_match_before_reporting(self):
        self.phase("prepare", True)
        for fault in ("digest", "child", "index"):
            self.phase("push", False, FAULT=fault)
        self.assertFalse((self.root / "summary").exists())


if __name__ == "__main__":
    unittest.main()
