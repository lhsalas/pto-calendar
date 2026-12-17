"""Offline regressions for native Alpine rebuilds and the isolated reader."""

from contextlib import chdir, redirect_stdout
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "infra/runtime-base-images/candidates"
sys.path.insert(0, str(SRC))
import alpine_packages as packages
import alpine_sources as sources
import alpine_zstd as zstd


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
    def test_git_collection_uses_pinned_commit_and_requires_original_hash(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "fixture"
            recipe = repo / "main/example/APKBUILD"
            recipe.parent.mkdir(parents=True)
            env = {"PATH": os.environ["PATH"], "GIT_CONFIG_GLOBAL": os.devnull,
                   "GIT_CONFIG_NOSYSTEM": "1"}

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=repo, env=env)

            git("init", "--quiet")
            recipe.write_bytes(b"original")
            git("add", ".")
            git("-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
                "commit", "--quiet", "-m", "fixture")
            commit = git("rev-parse", "HEAD").decode().strip()
            recipe.write_bytes(b"unreviewed")
            row = {"origin": "example", "aports": commit,
                   "version": "1-r0", "recipe_sha256": "0" * 64}
            target = Path(tmp) / "alpine"
            with patch.object(sources, "inventory", return_value=[row]), \
                    patch.object(sources, "GIT_MIRROR", repo.as_uri()), \
                    self.assertRaisesRegex(ValueError, "unexpected sha256 for aports-example"):
                sources.bundle(target, True, from_git=True)
            with tarfile.open(target / "aports-example-1-r0.tar.gz") as archive:
                path = f"aports-{commit}-main-example/main/example/APKBUILD"
                self.assertEqual(archive.extractfile(path).read(), b"original")
                self.assertEqual(archive.pax_headers["comment"], commit)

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

    def test_arm64_fixes_require_prepared_sources_and_a_narrow_package_delta(self):
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()) as output:
            root = Path(tmp)
            arm = ELF.replace(b"\x3e", b"\xb7")
            self.assertEqual(set(packages.FIXED_SOURCES), {"shell/ash.c", "editors/awk.c"})
            fixed = {}
            for path in packages.FIXED_SOURCES:
                (root / path).parent.mkdir()
                (root / path).write_text("unpatched")
                fixed[path] = hashlib.sha256(path.encode()).hexdigest()

            def check(arch="aarch64"):
                with patch.object(packages, "FIXED_SOURCES", fixed):
                    packages.check_busybox_fixes(root, arch, root, root)

            def fixture(binary=arm + b"fixed", client=arm, shell="/bin/busybox", omit=None):
                db, files = [], {}
                for name, target, before, after in [
                    ("busybox", "bin/busybox", arm, binary),
                    ("busybox-binsh", "bin/sh", "/bin/busybox", shell),
                    ("ssl_client", "usr/bin/ssl_client", arm, client),
                ]:
                    if name == omit:
                        continue
                    parent, file = target.rsplit("/", 1)
                    dep = "busybox=1.37.0-r32" if name == "busybox-binsh" else "so:libc.musl-aarch64.so.1"
                    db.append(f"P:{name}\nV:1.37.0-r32\no:busybox\nL:GPL-2.0-only\nD:{dep}\nF:{parent}\nR:{file}")
                    files[target] = before
                    arch = "noarch" if name == "busybox-binsh" else "aarch64"
                    metadata = (f"pkgname = {name}\npkgver = 1.37.0-r34\norigin = busybox\n"
                                f"license = GPL-2.0-only\narch = {arch}\ndepend = {dep.replace('r32', 'r34')}\n")
                    with archive({".PKGINFO": metadata.encode(), target: after}) as apk:
                        (root / f"{name}-1.37.0-r34.apk").write_bytes(gzip.compress(apk.fileobj.getvalue()))
                files["lib/apk/db/installed"] = "\n\n".join(db).encode()
                with archive(files) as image:
                    for kind in ("node", "caddy"):
                        (root / f"{kind}-update.tar").write_bytes(image.fileobj.getvalue())

            fixture()
            with self.assertRaisesRegex(ValueError, "expected ARM64"):
                check("x86_64")
            for path in fixed:
                with self.assertRaisesRegex(ValueError, "unexpected patched source"):
                    check()
                (root / path).write_text(path)
            check()
            self.assertEqual(output.getvalue().count("only bin/busybox changed"), 2)
            for change, message in [
                ({"binary": arm}, "busybox payload changes"),
                ({"binary": ELF}, "wrong ELF platform"),
                ({"client": arm + b"changed"}, "ssl_client payload changes"),
                ({"shell": "/bin/other"}, "different symlink"),
                ({"omit": "busybox-binsh"}, "missing BusyBox packages"),
            ]:
                fixture(**change)
                with self.assertRaisesRegex(ValueError, message):
                    check()

    def test_repro_requires_all_five_exact_binaries_in_each_relevant_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()) as output:
            root = Path(tmp)

            def save(name, files):
                with archive(files) as tar:
                    data = tar.fileobj.getvalue()
                    (root / name).write_bytes(gzip.compress(data) if name.endswith(".apk") else data)

            def snapshot(kind, stage, omit=None, changed=None):
                names = ["apk-tools", "libapk"]
                if kind == "caddy":
                    names.extend(["curl", "libcurl"])
                if stage == "base":
                    names.append("busybox")
                db, files = [], {}
                for name in names:
                    if name == omit:
                        continue
                    target = packages.REPRO[name]
                    parent, file = target.rsplit("/", 1)
                    db.append(f"P:{name}\nV:1.37.0-r32\no:{name}\nL:GPL-2.0-only\n"
                              f"D:so:libc.musl-x86_64.so.1\nF:{parent}\nR:{file}")
                    files[target] = ELF + (b"changed" if changed == name else b"")
                    save(name + "-1.37.0-r32.apk", {
                        ".PKGINFO": META.replace(b"busybox", name.encode()), target: ELF})
                files["lib/apk/db/installed"] = "\n\n".join(db).encode()
                save(f"{kind}-{stage}.tar", files)

            for kind in ("node", "caddy"):
                for stage in ("base", "update"):
                    snapshot(kind, stage)
            packages.check("repro", root, "x86_64", root)
            self.assertEqual(output.getvalue().count("Exact match "), 14)
            snapshot("caddy", "update", omit="libcurl")
            with self.assertRaisesRegex(ValueError, "missing reproduction packages.*libcurl"):
                packages.check("repro", root, "x86_64", root)
            snapshot("caddy", "update", changed="libcurl")
            with self.assertRaisesRegex(ValueError, "libcurl.*reproduction mismatch"):
                packages.check("repro", root, "x86_64", root)

    def test_zstd_requires_training_profiles_for_c_objects(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            objects = root / "lib" / (zstd.LIB + ".p")
            objects.mkdir(parents=True)
            (root / "build.ninja").write_text("-fprofile-generate")
            with self.assertRaisesRegex(ValueError, "missing profile use"):
                zstd.profiles(root)
            (root / "build.ninja").write_text("-fprofile-use")
            (objects / ".._lib_compress.c.o").touch()
            with self.assertRaisesRegex(ValueError, "incomplete"):
                zstd.profiles(root)
            profile = objects / ".._lib_compress.c.gcda"
            profile.write_bytes(b"adcg")
            with self.assertRaisesRegex(ValueError, "invalid compiler profile"):
                zstd.profiles(root)
            profile.write_bytes(b"adcg" + bytes(32))
            self.assertEqual(zstd.profiles(root), {profile.name: profile})
            (objects / "unexpected.gcda").touch()
            with self.assertRaisesRegex(ValueError, "incomplete"):
                zstd.profiles(root)

    def test_zstd_requires_dynamic_interface(self):
        tags = "(SONAME) [libzstd.so.1]\n(NEEDED) [libc.so]"
        symbol = " 1: 1234 55 FUNC GLOBAL DEFAULT 11 ZSTD_decompress"
        with patch.object(subprocess, "check_output", side_effect=[tags, symbol, tags, symbol]):
            self.assertEqual(zstd.interface("image"), zstd.interface("rebuilt"))
        with patch.object(subprocess, "check_output", return_value="(NEEDED) [libc.so]"), \
                self.assertRaisesRegex(ValueError, "dynamic tags"):
            zstd.interface("missing soname")
        with patch.object(subprocess, "check_output", side_effect=[tags, symbol.replace("11", "UND")]), \
                self.assertRaisesRegex(ValueError, "missing libzstd exports"):
            zstd.interface("import only")

    def test_zstd_replay_rejects_stale_and_different_outputs(self):
        for failure, message in [("stale", "did not relink"), ("other", "first packaged library")]:
            with self.subTest(failure), tempfile.TemporaryDirectory() as tmp, chdir(tmp), \
                    redirect_stdout(io.StringIO()), patch.dict(os.environ, JOBS="1"):
                first, second = Path("first"), Path("second")
                for folder in (first, second):
                    objects = folder / "lib" / (zstd.LIB + ".p")
                    objects.mkdir(parents=True)
                    (folder / "build.ninja").write_text("-fprofile-use")
                    (objects / "test.c.o").touch()
                    (objects / "test.c.gcda").write_bytes(b"adcg" + bytes(32) + folder.name.encode())
                payload = Path("original.so")
                payload.write_bytes(b"original")
                lib = second / "lib" / zstd.LIB
                lib.write_bytes(payload.read_bytes())

                def build(command, **kwargs):
                    if command[0] == "ninja":
                        self.assertFalse(lib.exists())
                        self.assertFalse((objects / "test.c.o").exists())
                        self.assertTrue((objects / "test.c.gcda").read_bytes().endswith(b"first"))
                        if failure != "stale":
                            lib.write_bytes(b"changed")
                    elif command[0] == "strip":
                        command[-2].write_bytes(lib.read_bytes())
                    return subprocess.CompletedProcess(command, 0, stdout="")

                with patch.object(subprocess, "run", side_effect=build), \
                        self.assertRaisesRegex(ValueError, message):
                    zstd.replay(first, second, payload)

    def test_mtab_requires_packaged_link_even_when_docker_replaces_it(self):
        checksum = "Q1aFfANMgcqDT9yYrvPxy5ePVsaZg="
        record = ("P:alpine-baselayout-data\nV:3.7.2-r1\no:alpine-baselayout\nL:GPL-2.0-only\n"
                  "F:etc\nR:mtab\na:0:0:777\n")
        meta = (b"pkgname = alpine-baselayout-data\npkgver = 3.7.2-r1\norigin = alpine-baselayout\n"
                b"license = GPL-2.0-only\narch = noarch\n")

        def compare(target, runtime, suffix="Z:" + checksum):
            fields, paths = packages.installed(record + suffix)
            with archive({".PKGINFO": meta, "etc/mtab": target}) as apk, \
                    archive({"etc/mtab": runtime}) as image:
                return packages.compare(apk, image, fields, paths, "aarch64")

        for runtime in ("../proc/mounts", "/proc/mounts"):
            self.assertEqual(compare("../proc/mounts", runtime), 0)
        for args in [("/proc/mounts", "/proc/mounts"), ("../proc/mounts", "/other"),
                     (b"regular file", "/proc/mounts"), ("../proc/mounts", b"file"),
                     ("../proc/mounts", "/proc/mounts", ""),
                     ("../proc/mounts", "/proc/mounts", "Z:other")]:
            with self.subTest(args), self.assertRaisesRegex(ValueError, "unexpected Alpine mtab"):
                compare(*args)
        _, paths = packages.installed(record + "Z:other\nR:next\nZ:" + checksum)
        self.assertEqual(paths["etc/mtab"], "other")
        with self.assertRaisesRegex(ValueError, "duplicate installed checksum"):
            packages.installed(record + "Z:other\nZ:" + checksum)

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
                       "arch: [amd64, arm64]", "group: [updates, both, gcc, repro]"):
            self.assertIn(marker, workflow)
        self.assertEqual(len(re.findall(r"uses: actions/checkout@[0-9a-f]{40}", workflow)), 1)
        self.assertEqual(workflow.count("uses:"), 1)
        outer = (SRC / "rebuild-alpine.sh").read_text()
        self.assertIn('if [[ $arch == arm64 ]]; then stages+=(busybox-fixes)', outer)
        fix = (SRC / "abuild.sh").read_text().split("  busybox-fixes)\n")[1].split("exit 0 ;;")[0]
        for marker in ('test "$platform" = aarch64', 'rebuild busybox 1.37.0-r34',
                       'alpine_packages.py busybox-fixes', 'apk --no-network extract',
                       'cmp fixed.applets /proof/node-update.applets',
                       'cmp fixed.applets /proof/caddy-update.applets',
                       'fixed/bin/busybox ash', 'fixed/bin/busybox awk'):
            self.assertIn(marker, fix)
        self.assertNotIn(" add ", fix)
        self.assertIn('--network "container:$server" --user 10002:10002', outer)
        self.assertIn('cmp offer/alpine.tar proof/sources.tar', outer)
        self.assertIn('run --rm --network none --security-opt no-new-privileges', outer)
        for text in [workflow, outer, *((SRC / name).read_text() for name in (
                "abuild.sh", "alpine-builder.Dockerfile", "alpine-probe.sh", "alpine_packages.py",
                "alpine_zstd.py"))]:
            self.assertNotRegex(text, r"workflow_dispatch|pull_request_target|secrets\.|: write|"
                                      r"upload-artifact|--privileged|docker\.sock|--network[= ]host|"
                                      r"\b(sudo|login|push|publish)\b|deploy\.sh|registry\.sh")


if __name__ == "__main__":
    unittest.main()
