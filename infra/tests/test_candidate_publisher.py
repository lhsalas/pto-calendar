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
import textwrap
import unittest
from unittest.mock import patch

SRC = Path(__file__).resolve().parents[1] / "runtime-base-images" / "candidates"
sys.path.insert(0, str(SRC))
import handoff

REV = "a" * 40
CONTROLLER = {"id": 1498766540, "full_name": "lhsalas/pto-calendar-images", "private": True}
DB = "2026-12-15T13:08:55.247745082Z"
ARCHES = ("amd64", "arm64")
BUSYBOX = {"amd64": "1.37.0-r34", "arm64": "1.37.0-r32"}


def archive(folder, kind, arch, *, family=None, extra=(), base=None, user="1000:1000", overrides=None):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as files:
        for name, link in extra:
            item = tarfile.TarInfo(name)
            if link:
                item.type = tarfile.SYMTYPE
                item.linkname = link
            files.addfile(item)
        if kind == "node":
            for name in handoff.RUNTIME_FILES:
                item = tarfile.TarInfo(name)
                item.size = 1
                files.addfile(item, io.BytesIO(b"x"))
    layer = buf.getvalue()
    config = json.dumps({
        "os": "linux", "architecture": arch,
        "config": {"User": user if kind == "node" else "", "Labels": {
            "org.opencontainers.image.source": "https://github.com/lhsalas/pto-calendar-images",
            "org.opencontainers.image.url": "https://github.com/lhsalas/pto-calendar",
            "org.opencontainers.image.vendor": "PTO Calendar",
            "org.opencontainers.image.revision": REV,
            "io.pto-calendar.alpine-source-sha256": (handoff.HERE / "alpine.tar.sha256").read_text().strip(),
            "io.pto-calendar.notices": "/usr/share/doc/pto-calendar/NOTICE.txt",
            "io.pto-calendar.family": family or ("node-runtime" if kind == "node" else kind),
            **(overrides or {}),
        }},
        # The native archive verifier checks DiffIDs before creating a receipt.
        "rootfs": {"type": "layers", "diff_ids": ["sha256:" + (base or handoff.ALPINE_LAYER[arch])]},
    }).encode()
    manifest = json.dumps([{"Config": "config.json", "Layers": ["layer.tar"]}]).encode()
    path = folder / (kind + ".tar")
    with tarfile.open(path, "w") as output:
        for name, data in [("manifest.json", manifest), ("config.json", config), ("layer.tar", layer)]:
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            output.addfile(entry, io.BytesIO(data))
    return [handoff.sha256_file(path), "sha256:" + hashlib.sha256(config).hexdigest(), DB, BUSYBOX[arch]]


# The child process PATH contains only this stand-in and required local tools.
# Use distinct image configs and digests to detect family and platform swaps.
FAKE_DOCKER = r"""
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
with open(os.environ["TRACE"], "a") as out:
    print(*args, file=out)
assert "GHCR_TOKEN" not in os.environ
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
    assert args == ["login", "ghcr.io", "--username", "lhsalas", "--password-stdin"]
    config = Path(os.environ["DOCKER_CONFIG"]) / "config.json"
    assert json.loads(config.read_text()) == {"auths": {"ghcr.io": {}}}
    assert sys.stdin.read().strip() == "fake"
    if fault == "login":
        sys.exit(1)
    config.write_text("dummy-auth")
    if fault in ("login-TERM", "login-PIPE"):
        import signal
        os.kill(os.getppid(), getattr(signal, "SIG" + fault.split("-")[1]))
elif args[:3] == ["buildx", "imagetools", "inspect"]:
    ref = args[-1]
    if ":bootstrap-access-" in ref:
        expected = {
            "ghcr.io/lhsalas/pto-calendar-private-caddy:bootstrap-access-49730135652":
                "bc44a969d60e5ed9a6d4403ac6598ff70ba890038ca3eb0fe7193625f009682c",
            "ghcr.io/lhsalas/pto-calendar-private-node:bootstrap-access-49731984603":
                "dc0199a9a96e7b8324856bee4f2bac54fed4529b0af0c3741305c16882d66c97",
        }
        print("Digest: sha256:" + ("0" * 64 if fault == "marker" and "-node:" in ref else expected[ref]))
        if fault == "marker-command":
            sys.exit(1)
        sys.exit()
    kind = "caddy" if "pto-calendar-private-caddy" in ref else "node"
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


# Never use a real HTTP client. Authenticate the metadata requests only.
FAKE_CURL = r"""
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
url = args[-1]
assert args[0] == "-q" and "GHCR_TOKEN" not in os.environ and "fake" not in str(args)
assert "CONTROLLER_TOKEN" not in os.environ
fault = os.environ.get("FAULT")
trace = Path(os.environ["TRACE"])
with trace.open("a") as out:
    print(url, file=out)
repo = {"id": 1498766540, "full_name": "lhsalas/pto-calendar-images", "private": True}
if url.startswith("https://api.github.com/"):
    assert "Accept: application/vnd.github+json" in args and "X-GitHub-Api-Version: 2026-03-10" in args
    assert "@-" in args and sys.stdin.read() == "Authorization: Bearer fake\n"
    if url == "https://api.github.com/repos/lhsalas/pto-calendar-images":
        if fault == "changed":
            repo["private"] = False
        print(json.dumps(repo))
        sys.exit()
    prefix = "https://api.github.com/users/lhsalas/packages/container/"
    name = url.removeprefix(prefix)
    assert name in ("pto-calendar-private-caddy", "pto-calendar-private-node")
    package = dict(name=name, id=18028925 if name.endswith("caddy") else 18029179,
                   owner={"login": "lhsalas", "id": 26900968}, visibility="private",
                   package_type="container", repository=repo)
    if fault == "both-omitted":
        del package["repository"]
    if name.endswith("node"):
        if fault == "missing":
            raise SystemExit(22)
        if fault == "malformed":
            print("{")
            sys.exit()
        if fault in ("public", "internal"):
            package["visibility"] = fault
        if fault == "late" and "imagetools create" in trace.read_text():
            package["visibility"] = "public"
        if fault == "unlinked":
            package["repository"] = None
        if fault == "omitted":
            del package["repository"]
        if fault == "wrong-repo":
            repo["full_name"] = "lhsalas/pto-calendar"
        if fault == "recreated":
            repo["id"] += 1
        if fault == "public-repo":
            repo["private"] = False
        if fault == "wrong-owner":
            package["owner"]["login"] = "other"
        if fault == "wrong-owner-id":
            package["owner"]["id"] += 1
        if fault == "wrong-package-id":
            package["id"] += 1
        if fault == "wrong-name":
            package["name"] = "pto-calendar-node"
        if fault == "wrong-type":
            package["package_type"] = "npm"
    print(json.dumps(package))
else:
    assert url.startswith("https://ghcr.io/token?service=ghcr.io&scope=repository:lhsalas/pto-calendar-private-")
    assert url.endswith(("node:pull", "caddy:pull")) and "@-" not in args
    status = {"denied": "403", "mismatched403": "403", "anonymous": "200",
              "unknown": "404", "outage": "503"}.get(fault, "401")
    code = "DENIED" if fault in ("denied", "mismatched401") else "UNAUTHORIZED"
    reply = {"errors": [{"code": code}]}
    if fault in ("anonymous", "ambiguous"):
        reply["token"] = "public"
    if fault == "proxy":
        reply = {"errors": [{"code": "OTHER"}]}
    if fault == "offline":
        raise SystemExit(28)
    Path(args[args.index("--output") + 1]).write_text(json.dumps(reply))
    print(status)
"""


class PublisherTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name)
        self.trace = root / "trace"
        tools = root / "bin"
        tools.mkdir()
        for name in ("bash", "cat", "cmp", "cp", "dirname", "jq", "mkdir", "mktemp", "python3", "rm", "sed", "sha256sum"):
            (tools / name).symlink_to(shutil.which(name))
        for name, program in (("docker", FAKE_DOCKER), ("curl", FAKE_CURL),
                              ("git", f"print('{REV}')")):
            tool = tools / name
            tool.write_text(f"#!{sys.executable} -I\n" + program)
            tool.chmod(0o700)
        self.event = root / "event"
        self.event.write_text(json.dumps({"repository": CONTROLLER}))
        self.env = {
            "PATH": str(tools), "RUNNER_TEMP": str(root), "TRACE": str(self.trace),
            "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/master",
            "GITHUB_REPOSITORY": CONTROLLER["full_name"], "GITHUB_SHA": "c" * 40,
            "GITHUB_REPOSITORY_ID": str(CONTROLLER["id"]), "GITHUB_EVENT_PATH": str(self.event),
            "GITHUB_RUN_ID": "787", "GITHUB_RUN_ATTEMPT": "1", "GITHUB_ACTOR": "lhsalas",
            "GITHUB_ACTOR_ID": "26900968", "GITHUB_TRIGGERING_ACTOR": "lhsalas",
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
            self.folders[arch] = folder.rename(folder.parent / f"verified-1-{arch}-{digest}")
        self.env["CONFIGS"] = json.dumps(configs)

    def phase(self, phase, success, **changes):
        env = {**self.env, **changes}
        if phase == "push":
            env["GHCR_TOKEN"] = "fake"
        result = subprocess.run(["bash", SRC / "registry.sh", phase], env=env,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        self.assertNotIn("fake", result.stdout + result.stderr)
        return result

    def test_both_archives_must_have_the_native_busybox_before_sealing(self):
        for arch, other in (("amd64", "arm64"), ("arm64", "amd64")):
            folder = self.root / arch
            folder.mkdir()
            values = archive(folder, "caddy", arch) + archive(folder, "node", arch)
            for index in (3, 7):
                for version in (BUSYBOX[other], "1.37.0-r35", ""):
                    changed = values.copy()
                    changed[index] = version
                    with self.subTest(arch=arch, index=index, version=version), self.assertRaises(ValueError):
                        handoff.seal(folder, arch, REV, changed)
                    self.assertFalse((folder / handoff.RECEIPT).exists())

    def test_wrong_or_missing_busybox_rejected_even_with_matching_receipt_hash(self):
        for arch in ARCHES:
            folder = self.folders[arch]
            path = folder / handoff.RECEIPT
            receipt = json.loads(path.read_text())
            self.assertEqual(receipt["busybox"], BUSYBOX[arch])
            for version in (None, "1.37.0-r31", BUSYBOX["arm64" if arch == "amd64" else "amd64"]):
                receipt["busybox"] = version
                if version is None:
                    del receipt["busybox"]
                path.write_text(json.dumps(receipt))
                with self.subTest(arch=arch, version=version), self.assertRaises(ValueError):
                    handoff.check(folder, arch, REV, handoff.sha256_file(path))

    def test_exact_archives_before_credentials(self):
        self.phase("prepare", True)
        before = self.trace.read_text()
        self.assertEqual(before.count("load --input"), 4)
        self.assertNotIn("login", before)
        self.assertNotIn("https://", before)
        self.phase("push", True)
        trace = self.trace.read_text()
        self.assertEqual(trace.count("push ghcr.io/"), 4)
        self.assertNotIn("fake", trace)
        self.assertFalse(list(self.root.glob("ghcr.*")))
        self.assertEqual(trace.split("login ghcr.io")[0].count("https://ghcr.io/token?"), 2)
        for kind in handoff.KINDS:
            self.assertEqual(trace.count(f"/packages/container/pto-calendar-private-{kind}\n"), 5)
        self.assertEqual(trace.count("imagetools create"), 2)
        summary = (self.root / "summary").read_text()
        for kind, tag in [("caddy", "2.11.9-alpine"), ("node", "26.15.0-alpine3.24-runtime")]:
            pin = f"ghcr.io/lhsalas/pto-calendar-private-{kind}:{tag}-{REV[:12]}-787-1"
            self.assertIn(f"Verified {pin}@sha256:", summary)
            for arch in ARCHES:
                self.assertIn(f"push {pin}-{arch}\n", trace)
        self.assertEqual(summary.count("@sha256:"), 2)

    def test_approval_context_required_for_both_phases(self):
        for key, value in [
            ("PUBLISH", "false"), ("APPROVED_SHA", ""), ("APPROVED_SHA", "b" * 40),
            ("GITHUB_EVENT_NAME", "pull_request"), ("GITHUB_REF", "refs/heads/other"),
            ("GITHUB_REPOSITORY", "other/pto-calendar"), ("GITHUB_RUN_ATTEMPT", "0"),
            ("GITHUB_RUN_ATTEMPT", "2"), ("GITHUB_ACTOR_ID", "9"),
            ("GITHUB_ACTOR", "other"), ("GITHUB_TRIGGERING_ACTOR", "other"),
            ("GITHUB_REPOSITORY", "lhsalas/pto-calendar"), ("GITHUB_REPOSITORY_ID", "99"),
            ("APPROVED_SHA", self.env["GITHUB_SHA"]),
        ]:
            for phase in ("prepare", "push"):
                self.phase(phase, False, **{key: value})
        self.assertFalse(self.trace.exists())

    def test_only_private_controller_can_transfer_or_load(self):
        def transfer(expected, fault=""):
            result = subprocess.run(["bash", SRC / "private-controller.sh", "--transfer"],
                                    env={**self.env, "CONTROLLER_TOKEN": "fake", "FAULT": fault},
                                    capture_output=True, text=True, timeout=5)
            self.assertEqual(result.returncode == 0, expected, result.stderr)
            self.assertNotIn("fake", result.stderr + result.stdout)

        transfer(True)
        transfer(False, "changed")
        self.trace.unlink()
        for repo in ({}, {**CONTROLLER, "private": False}, {**CONTROLLER, "id": 88},
                     {**CONTROLLER, "full_name": "lhsalas/pto-calendar"}):
            self.event.write_text(json.dumps({"repository": repo}))
            transfer(False)
            self.phase("prepare", False)
        self.assertFalse(self.trace.exists())

    def test_master_gate_binds_both_checkouts_before_building(self):
        workflow = Path(".github/workflows/candidate-publisher.yml")
        source = (SRC.parents[2] / workflow).read_text()
        script = textwrap.dedent(source.split("        run: |\n", 1)[1].split("\n  verify:", 1)[0])
        installed = self.root / "controller" / workflow
        for path in (self.root / workflow, installed):
            path.parent.mkdir(parents=True)
            path.write_text(source)

        def gate(expected, **changes):
            output = self.root / "output"
            output.write_text("")
            env = {**self.env, "GITHUB_OUTPUT": str(output), **changes}
            result = subprocess.run(["bash", "-c", script], cwd=self.root, env=env,
                                    capture_output=True, text=True, timeout=5)
            self.assertEqual(result.returncode == 0, expected, result.stderr)
            self.assertEqual(output.read_text(), f"revision={REV}\n" if expected else "")

        gate(True)
        gate(False, APPROVED_SHA="")
        gate(False, APPROVED_SHA=self.env["GITHUB_SHA"])
        gate(True, PUBLISH="false", APPROVED_SHA="")
        installed.write_text("stale workflow")
        gate(False)
        public = {"GITHUB_REPOSITORY": "lhsalas/pto-calendar", "GITHUB_SHA": REV}
        gate(False, **public)
        gate(True, PUBLISH="false", **public)
        gate(False, PUBLISH="false", GITHUB_REPOSITORY="lhsalas/pto-calendar")

    def test_explicit_403_denial_also_requires_verified_private_metadata(self):
        self.phase("prepare", True)
        self.phase("push", True, FAULT="denied")
        before_login = self.trace.read_text().split("login ghcr.io")[0]
        self.assertEqual(before_login.count("/packages/container/"), 2)
        self.assertEqual(before_login.count("https://ghcr.io/token?"), 2)

    def test_private_package_with_omitted_repository_stops_before_login(self):
        self.phase("prepare", True)
        result = self.phase("push", False, FAULT="omitted")
        self.assertIn("missing repository for pto-calendar-private-node", result.stderr)
        trace = self.trace.read_text()
        self.assertNotIn("login", trace)
        self.assertNotIn("push ghcr.io/", trace)

    def review_links(self, revision=REV, publish="true"):
        self.event.write_text(json.dumps({
            "repository": CONTROLLER, "sender": {"id": 26900968},
            "inputs": {"publish": publish, "reviewed_links_sha": revision},
        }))

    def test_omitted_links_require_separate_current_owner_review(self):
        self.phase("prepare", True)
        self.review_links("b" * 40)
        self.phase("push", False, FAULT="both-omitted")
        self.review_links()
        self.phase("push", False, FAULT="omitted", GITHUB_TRIGGERING_ACTOR="other")
        self.phase("push", False, FAULT="omitted", GITHUB_ACTOR_ID="123")
        self.assertNotIn("login", self.trace.read_text())
        self.phase("push", False, FAULT="marker")
        self.phase("push", False, FAULT="marker-command")
        self.assertNotIn("push ghcr.io/", self.trace.read_text())
        self.phase("push", True, FAULT="both-omitted")
        self.assertEqual(self.trace.read_text().count("push ghcr.io/"), 4)

    def test_scan_has_no_write_authority_and_review_cannot_be_replayed(self):
        self.review_links()
        def check(mode, attempt, fault):
            return subprocess.run(["bash", SRC.parents[1] / "security/private-ghcr.sh", mode, "node"],
                                  input="fake\n", text=True, capture_output=True,
                                  env={**self.env, "FAULT": fault, "GITHUB_RUN_ATTEMPT": attempt})
        for value in (False, "false", 1, "1", "yes", None):
            self.review_links(publish=value)
            self.assertNotEqual(check("publish", "1", "omitted").returncode, 0)
        self.review_links(publish=True)
        self.assertEqual(check("publish", "1", "omitted").returncode, 0)
        self.assertNotEqual(check("publish", "2", "omitted").returncode, 0)
        self.assertEqual(check("scan", "2", "omitted").returncode, 0)
        for fault in ("public", "unlinked", "wrong-repo", "wrong-package-id", "anonymous"):
            self.assertNotEqual(check("scan", "1", fault).returncode, 0)
        self.assertNotIn("login", self.trace.read_text())

    def test_publisher_login_interruption_cleans_credentials(self):
        self.phase("prepare", True)
        for fault in ("login-TERM", "login-PIPE"):
            self.phase("push", False, FAULT=fault)
            self.assertFalse(list(self.root.glob("ghcr.*")))
            self.assertNotIn("push ghcr.io/", self.trace.read_text())

    def test_private_scan_login_uses_only_stdin_and_cleans_up(self):
        node = self.root / "bin/node"
        node.write_text(f"#!{sys.executable} -I\n" + r"""
import os, signal, sys
from pathlib import Path
env = os.environ
assert len(sys.argv) == 2 and sys.argv[1].endswith("/scan-production-images.mjs")
assert not {"GHCR_TOKEN", "DOCKER_CONFIG", "token"}.intersection(env)
auth = Path(env["PRIVATE_DOCKER_CONFIG"])
assert auth.parent == Path(env["RUNNER_TEMP"])
assert (auth / "config.json").read_text() == "dummy-auth"
assert env["IMAGE_SCAN_OUTPUT"] == str(auth.parent / "private-reports")
assert auth.stat().st_mode & 0o077 == 0
if env["FAULT"] in ("TERM", "PIPE"):
    os.kill(os.getppid(), getattr(signal, "SIG" + env["FAULT"]))
sys.exit(1 if env["FAULT"] == "scanner" else 0)
""")
        node.chmod(0o700)
        for fault in ("public", "wrong-package-id", "changed", "login", "scanner", "PIPE", "TERM", "both-omitted"):
            with self.subTest(fault=fault):
                result = subprocess.run(["bash", SRC.parents[1] / "security/scan-private.sh"],
                                        capture_output=True, text=True, env={
                                            **self.env, "GHCR_TOKEN": "fake", "FAULT": fault})
                self.assertEqual(result.returncode == 0, fault == "both-omitted", result.stderr)
                self.assertFalse(list(self.root.glob("private-auth.*")))
                self.assertNotIn("fake", result.stdout + result.stderr + self.trace.read_text())
                if fault in ("public", "wrong-package-id", "changed"):
                    self.assertNotIn("login", self.trace.read_text())
                else:
                    self.assertIn("login ghcr.io", self.trace.read_text())
                self.trace.unlink()

    def test_both_private_packages_and_anonymous_denial_required_before_login(self):
        self.phase("prepare", True)
        self.review_links()
        for fault in ("public", "internal", "missing", "malformed", "unlinked", "wrong-repo",
                      "recreated", "public-repo", "wrong-owner", "wrong-name", "wrong-type",
                      "wrong-owner-id", "wrong-package-id",
                      "anonymous", "unknown", "offline", "outage", "proxy", "ambiguous",
                      "mismatched401", "mismatched403"):
            with self.subTest(fault=fault):
                self.phase("push", False, FAULT=fault)
                trace = self.trace.read_text()
                self.assertIn("/packages/container/pto-calendar-private-caddy", trace)
                self.assertNotIn("login", trace)
                self.assertNotIn("push ghcr.io/", trace)
                self.assertFalse(list(self.root.glob("ghcr.*")))
                self.trace.unlink()

    def test_visibility_change_stops_remaining_writes_and_reporting(self):
        self.phase("prepare", True)
        self.phase("push", False, FAULT="late")
        trace = self.trace.read_text()
        self.assertEqual(trace.count("imagetools create"), 1)
        self.assertNotIn("push ghcr.io/lhsalas/pto-calendar-private-node", trace)
        self.assertFalse((self.root / "summary").exists())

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

    def test_changed_working_receipt_stops_before_credentials(self):
        self.phase("prepare", True)
        path = self.root / "checked-candidates" / "arm64.json"
        path.write_bytes(path.read_bytes() + b"\n")
        self.phase("push", False)
        self.assertNotIn("https://", self.trace.read_text())
        self.assertNotIn("login", self.trace.read_text())

    def rebind_receipt(self, path, receipt):
        # Exercise the receipt checks past the working receipt hash check.
        path.write_text(json.dumps(receipt))
        folder = self.folders["arm64"]
        digest = handoff.sha256_file(path)
        folder.rename(folder.parent / f"verified-1-arm64-{digest}")

    def test_swapped_busybox_stops_before_login_even_with_rebound_digest(self):
        self.phase("prepare", True)
        path = self.root / "checked-candidates" / "arm64.json"
        receipt = json.loads(path.read_text())
        receipt["busybox"] = BUSYBOX["amd64"]
        self.rebind_receipt(path, receipt)
        self.phase("push", False)
        self.assertNotIn("https://", self.trace.read_text())
        self.assertNotIn("login", self.trace.read_text())

    def test_inconsistent_base_tag_stops_before_login(self):
        self.phase("prepare", True)
        path = self.root / "checked-candidates" / "arm64.json"
        receipt = json.loads(path.read_text())
        image = receipt["images"]["node"]
        image["base"] = image["base"].replace("26.15.0", "26.15.1")
        self.rebind_receipt(path, receipt)
        self.phase("push", False)
        self.assertNotIn("login", self.trace.read_text())

    def test_inconsistent_runtime_root_stops_before_login(self):
        self.phase("prepare", True)
        path = self.root / "checked-candidates" / "arm64.json"
        receipt = json.loads(path.read_text())
        receipt["images"]["node"]["runtimeBase"] = receipt["images"]["node"]["base"]
        self.rebind_receipt(path, receipt)
        self.phase("push", False)
        self.assertNotIn("login", self.trace.read_text())

    def test_reject_stale_distribution_identity_even_with_matching_checksums(self):
        cases = [{"base": "b" * 64}, *({"overrides": {key: value}} for key, value in {
            "org.opencontainers.image.vendor": "Upstream",
            "org.opencontainers.image.source": "https://github.com/lhsalas/pto-calendar",
            "org.opencontainers.image.url": "https://github.com/other/application",
            "org.opencontainers.image.licenses": "Apache-2.0",
            "org.opencontainers.image.revision": "f" * 40,
            "io.pto-calendar.alpine-source-sha256": "0" * 64,
            "io.pto-calendar.notices": "/missing",
        }.items())]
        for kind in handoff.KINDS:
            for i, options in enumerate(cases):
                folder = self.root / f"stale-{kind}-{i}"
                folder.mkdir()
                values = []
                for name in handoff.KINDS:
                    values.extend(archive(folder, name, "amd64", **(options if kind == name else {})))
                digest = handoff.seal(folder, "amd64", REV, values)
                with self.subTest(kind=kind, options=options), self.assertRaisesRegex(ValueError, "invalid verification"):
                    handoff.check(folder, "amd64", REV, digest)

    def test_reject_private_builder_even_with_matching_checksums(self):
        for i, options in enumerate([{"family": "node"}, {"base": "b" * 64},
                                     {"user": "0:0"}, {"user": ""}, {"user": "1000:0"},
                                     {"extra": [("usr/local/bin/other", "")]},
                                     {"extra": [("usr/local/bin/node", "/bin/other")]}]):
            folder = self.root / f"private{i}"
            folder.mkdir()
            values = archive(folder, "caddy", "amd64") + archive(folder, "node", "amd64", **options)
            digest = handoff.seal(folder, "amd64", REV, values)
            with self.subTest(options=options), self.assertRaisesRegex(ValueError, "invalid verification"):
                handoff.check(folder, "amd64", REV, digest)

    def test_reject_hidden_build_paths_and_links(self):
        for i, entry in enumerate([("opt/node_modules/npm/cli.js", ""), ("opt/.wh.npm", ""),
                                   ("opt/cache/proxy-agent-negotiate", ""), ("usr/bin/alias", "../bin/npx"),
                                   ("tmp/@npmcli/agent/lib/index.js", ""), ("app/package.json", "")]):
            folder = self.root / f"hidden{i}"
            folder.mkdir()
            values = archive(folder, "caddy", "amd64") + archive(folder, "node", "amd64", extra=[entry])
            digest = handoff.seal(folder, "amd64", REV, values)
            with self.subTest(entry=entry), self.assertRaisesRegex(ValueError, "build-only path"):
                handoff.check(folder, "amd64", REV, digest)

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
