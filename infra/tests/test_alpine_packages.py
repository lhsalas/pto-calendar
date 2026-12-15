"""Offline regressions for native Alpine rebuilds and the isolated reader."""

from contextlib import redirect_stdout
import hashlib
import io
from pathlib import Path
import re
import sys
import tarfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "infra/runtime-base-images/candidates"
sys.path.insert(0, str(SRC))
import alpine_packages as packages


ELF = b"\x7fELF\x02\x01\x01" + bytes(9) + b"\x03\x00\x3e\x00" + bytes(44)
META = b"""pkgname = busybox
pkgver = 1.37.0-r32
origin = busybox
license = GPL-2.0-only
arch = x86_64
depend = so:libc.musl-x86_64.so.1
"""


def archive(files):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as tar:
        for name, data in files.items():
            member = tarfile.TarInfo(name)
            if isinstance(data, str):
                member.type = tarfile.SYMTYPE
                member.linkname = data
            else:
                member.size = len(data)
            tar.addfile(member, io.BytesIO(data) if member.isfile() else None)
    stream.seek(0)
    return tarfile.open(fileobj=stream)


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.fields, self.paths = packages.installed(
            "P:busybox\nV:1.37.0-r32\no:busybox\nL:GPL-2.0-only\nD:so:libc.musl-x86_64.so.1\n"
            "F:bin\nR:busybox\nR:sh\nF:etc\nR:config")
        self.files = {"bin/busybox": ELF, "bin/sh": "busybox", "etc/config": b"settings"}

    def compare(self, changes):
        rebuilt = {".PKGINFO": META, **self.files, **changes}
        with archive(rebuilt) as apk, archive(self.files) as image:
            return packages.compare(apk, image, self.fields, self.paths, "x86_64")

    def test_report_binary_differences(self):
        self.assertEqual(self.compare({}), 0)
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(self.compare({"bin/busybox": ELF + b"different"}), 1)
        self.assertIn(hashlib.sha256(ELF).hexdigest(), output.getvalue())
        self.assertIn(hashlib.sha256(ELF + b"different").hexdigest(), output.getvalue())

    def test_reject_package_drift(self):
        for reason, changes in [
            ("runtime dependencies", {".PKGINFO": META + b"depend = so:libutmps.so.0.1\n"}),
            ("wrong arch", {".PKGINFO": META.replace(b"x86_64", b"noarch")}),
            ("wrong pkgver", {".PKGINFO": META.replace(b"r32", b"r31")}),
            ("wrong origin", {".PKGINFO": META + b"origin = other\n"}),
            ("payload paths", {"bin/extra": b""}),
            ("symlink target", {"bin/sh": "other"}),
            ("file type or mode", {"bin/sh": b"busybox"}),
            ("different data", {"etc/config": b"altered"}),
            ("wrong ELF platform", {"bin/busybox": ELF.replace(b"\x3e", b"\xb7")}),
            ("wrong ELF platform", {"bin/busybox": b"truncated"}),
        ]:
            with self.subTest(reason), self.assertRaisesRegex(ValueError, reason):
                self.compare(changes)

    def test_read_only_native_jobs(self):
        workflow = (ROOT / ".github/workflows/alpine-rebuild.yml").read_text()
        for marker in ("on:\n  pull_request:", "permissions:\n  contents: read",
                       "persist-credentials: false", "ubuntu-24.04-arm",
                       "arch: [amd64, arm64]", "group: [updates, both, gcc]"):
            self.assertIn(marker, workflow)
        self.assertEqual(len(re.findall(r"uses: actions/checkout@[0-9a-f]{40}", workflow)), 1)
        self.assertEqual(workflow.count("uses:"), 1)
        outer = (SRC / "rebuild-alpine.sh").read_text()
        self.assertIn('--network "container:$server" --user 10002:10002', outer)
        self.assertIn('cmp offer/alpine.tar proof/sources.tar', outer)
        self.assertIn('run --rm --network none --security-opt no-new-privileges', outer)
        for text in [workflow, outer, *((SRC / name).read_text() for name in (
                "abuild.sh", "alpine-builder.Dockerfile", "alpine-probe.sh", "alpine_packages.py"))]:
            self.assertNotRegex(text, r"workflow_dispatch|pull_request_target|secrets\.|: write|"
                                      r"upload-artifact|--privileged|docker\.sock|--network[= ]host|"
                                      r"\b(sudo|login|push|publish)\b|deploy\.sh|registry\.sh")


if __name__ == "__main__":
    unittest.main()
