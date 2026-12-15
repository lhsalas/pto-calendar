"""Offline regressions for the notices generated during native image verification."""

from contextlib import chdir
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SRC = Path(__file__).resolve().parents[1] / "runtime-base-images" / "candidates"
sys.path.insert(0, str(SRC))
import alpine_sources as alpine
import notices


def binary():
    settings = {"GOOS": "linux", "GOARCH": "arm64", "CGO_ENABLED": "0",
                "-tags": "nobadger,nomysql,nopgx"}
    return {
        "GoVersion": "go1.27.5",
        "Settings": [{"Key": key, "Value": value} for key, value in settings.items()],
        "Deps": [{"Path": f"example/{i}", "Sum": "h1:fixture", "Version": "v1.0.0"}
                 for i in range(147)],
    }


class AlpineSourceTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(chdir(self.enterContext(tempfile.TemporaryDirectory())))

    def test_original_and_updated_inventories(self):
        rows = alpine.inventory()
        for kind, size in [("node", 19), ("caddy", 32)]:
            base = alpine.expected(rows, kind, "base")
            final = alpine.expected(rows, kind, "update")
            self.assertEqual(len(base), size)
            self.assertEqual(base.keys(), final.keys())
            self.assertEqual({name for name in base if base[name] != final[name]},
                             {"busybox", "busybox-binsh", "ssl_client", "libcrypto3", "libssl3"})
            self.assertEqual(base["busybox"][1], "1.37.0-r31")
            self.assertEqual(final["busybox"][1], "1.37.0-r32")
            with self.assertRaisesRegex(ValueError, "invalid indexed package"):
                alpine.expected(rows + [rows[0]], kind, "base")

    def test_apk_revision_and_origin_are_required(self):
        record = "P:ssl_client\nV:1.37.0-r31\nA:aarch64\no:busybox\nc:original\n\n"
        wanted = {"ssl_client": ("busybox", "1.37.0-r31", "original")}
        path = Path("installed")
        path.write_text(record)
        alpine.check_image(path, "arm64", wanted)
        path.write_text(record.replace("ssl_client", "busybox-binsh").replace("aarch64", "noarch"))
        alpine.check_image(path, "arm64", {"busybox-binsh": wanted["ssl_client"]})
        for changed, message in [(record.replace("original", "other"), "inventory"),
                                 (record.replace("busybox", "other"), "inventory"),
                                 (record.replace("r31", "r32"), "inventory"),
                                 (record.replace("c:original\n", ""), "incomplete APK"),
                                 (record.replace("aarch64", "noarch"), "architecture"),
                                 (record.replace("aarch64", "x86_64"), "architecture"),
                                 ("c:stale\n" + record, "duplicate APK field"),
                                 (record * 2, "duplicate APK")]:
            path.write_text(changed)
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, message):
                alpine.check_image(path, "arm64", wanted)

    def test_pinned_recipe_and_external_checksum_list(self):
        row = {"origin": "test", "version": "2-r1", "aports": "a" * 40}
        path = Path("recipe.tar.gz")
        digest = hashlib.sha512(b"data").hexdigest()

        def recipe(external, patch=b"data"):
            build = ('pkgname=test\npkgver=2\npkgrel=1\ntouch executed\nsha512sums="\n'
                     f'{digest}  fix.patch\n{digest}  {external}\n"\n').encode()
            with tarfile.open(path, "w:gz") as archive:
                for name, data in [("APKBUILD", build), ("fix.patch", patch)]:
                    entry = tarfile.TarInfo(f'aports-{row["aports"]}-main-test/main/test/{name}')
                    entry.size = len(data)
                    archive.addfile(entry, io.BytesIO(data))

        recipe("test.tar.gz")
        self.assertEqual(alpine.recipe_inputs(path, row), {"test.tar.gz": digest})
        self.assertFalse(Path("executed").exists())
        with self.assertRaisesRegex(ValueError, "wrong Alpine recipe"):
            alpine.recipe_inputs(path, dict(row, version="2-r2"))
        recipe("../outside")
        with self.assertRaisesRegex(ValueError, "invalid Alpine checksum"):
            alpine.recipe_inputs(path, row)
        recipe("test.tar.gz", b"changed")
        with self.assertRaisesRegex(ValueError, "unexpected local input"):
            alpine.recipe_inputs(path, row)

    def test_offline_check_rejects_changed_and_linked_files(self):
        path = Path("input")
        path.write_bytes(b"original")
        digest = hashlib.sha512(b"original").hexdigest()
        alpine.obtain(path, "", "sha512", digest, False)
        path.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "unexpected sha512"):
            alpine.obtain(path, "", "sha512", digest, False)
        Path("alias").symlink_to(path)
        with self.assertRaisesRegex(ValueError, "regular source file"):
            alpine.obtain(Path("alias"), "", "sha512", digest, False)
        with self.assertRaises(FileExistsError):
            alpine.bundle(Path("."), True)


class NoticeTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(chdir(self.enterContext(tempfile.TemporaryDirectory())))

    def test_embedded_sources_are_bound_to_paths_and_bytes(self):
        Path("root/pkg").mkdir(parents=True)
        asset = Path("root/pkg/browse.html")
        asset.write_bytes(b"icons")
        digest = hashlib.sha256(b"icons").hexdigest()
        expected = hashlib.sha256(f"example\tpkg/browse.html\t{digest}\n".encode()).hexdigest()
        row = "example\troot\troot/pkg\tbrowse.html\n"
        Path("packages.tsv").write_text(row)
        with patch.object(notices, "EMBEDDED", expected):
            notices.check_embedded()
            for data, line in [(b"changed", row), (b"icons", ""), (b"icons", row * 2),
                               (b"icons", row.replace("example", "other"))]:
                asset.write_bytes(data)
                Path("packages.tsv").write_text(line)
                with self.assertRaisesRegex(ValueError, "embedded inventory"):
                    notices.check_embedded()

    def test_alpine_notice_files_are_read_without_extraction(self):
        Path("alpine").mkdir()
        archive = "example-1.tar.gz"
        for extra in [None, tarfile.SYMTYPE, tarfile.REGTYPE]:
            with tarfile.open(Path("alpine") / archive, "w:gz") as output:
                entry = tarfile.TarInfo("example-1/certdata.txt")
                data = b"1\n2\n3\n4\ncertificate data\n"
                entry.size = len(data)
                output.addfile(entry, io.BytesIO(data))
                if extra:
                    item = tarfile.TarInfo("example-1/certdata.txt" if extra == tarfile.REGTYPE
                                           else "example-1/LICENSE")
                    item.type = extra
                    output.addfile(item)
            if extra:
                with self.assertRaisesRegex(ValueError, "linked or duplicate"):
                    notices.source_texts(archive, "certdata.txt LICENSE")
            else:
                self.assertEqual(notices.source_texts(archive, "certdata.txt"),
                                 {"certdata.txt": b"1\n2\n3\n4\n"})
                with self.assertRaisesRegex(ValueError, "missing Alpine notice"):
                    notices.source_texts(archive, "LICENSE")
        self.assertFalse(Path("example-1").exists())

    def test_recipe_and_nested_credits(self):
        ranges = notices.notice_ranges()
        self.assertEqual(sum(len(blocks) for items in ranges.values() for blocks in items.values()), 161)
        musl = ranges["aports-musl-1.2.6-r3.tar.gz"]
        self.assertEqual({Path(p).name for p in musl}, {"getent.c", "getconf.c", "iconv.c"})
        self.assertIn("src/LICENSE.chromium", notices.EXTRA["caddy"]["libpsl-0.21.5.tar.gz"])

        Path("alpine").mkdir()
        archive = "example-1.tar.gz"
        data = b"/* first\n * notice */\nint unused;\n/* second */\n"
        with tarfile.open(Path("alpine") / archive, "w:gz") as output:
            entry = tarfile.TarInfo("example-1/demo.c")
            entry.size = len(data)
            output.addfile(entry, io.BytesIO(data))
        read = lambda spans: notices.source_texts(archive, "", {entry.name: spans})
        self.assertEqual(list(read([(1, 2), (4, 4)]).values()),
                         [b"/* first\n * notice */\n", b"/* second */\n"])
        for invalid in [(1, 1), (2, 2), (1, 4), (4, 5)]:
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "incomplete Alpine"):
                read([invalid])
        with self.assertRaisesRegex(ValueError, "missing Alpine"):
            notices.source_texts(archive, "", {"missing.c": [(1, 2)]})

    def test_ranges_reject_unknown_sources_and_overlapping_credits(self):
        filename = "musl-1.2.6.tar.gz"
        header = "archive\tmember\tfirst\tlast\n"
        with patch.object(notices, "SRC", Path(".")):
            for rows in ["unknown\tfile\t1\t2", f"{filename}\tfile\t0\t2",
                         f"{filename}\tfile\t3\t2", f"{filename}\tfile\t1\t2\n{filename}\tfile\t2\t3"]:
                Path("notice-ranges.tsv").write_text(header + rows + "\n")
                with self.assertRaisesRegex(ValueError, "invalid Alpine notice range"):
                    notices.notice_ranges()

    def test_go_build_metadata(self):
        self.assertEqual(len(notices.go_dependencies(binary(), "arm64")), 148)
        for key, value in [("-tags", "nobadger,nopgx"), ("GOARCH", "amd64"),
                           ("CGO_ENABLED", "1"), ("GOOS", "darwin")]:
            info = binary()
            next(s for s in info["Settings"] if s["Key"] == key)["Value"] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "build settings"):
                notices.go_dependencies(info, "arm64")

    def test_dependency_swap_even_at_the_same_count(self):
        Path("base-caddy.json").write_text(json.dumps(binary()))
        changed = binary()
        changed["Deps"][0]["Path"] = "github.com/go-sql-driver/mysql"
        Path("rebuilt.json").write_text(json.dumps(changed))
        with self.assertRaisesRegex(ValueError, "linked Go modules"):
            notices.caddy_notices("arm64")

    def test_unexpected_dependency_metadata(self):
        for change in [{"Replace": {}}, {"Path": "example/1"}, {"Sum": "invalid"}]:
            info = binary()
            info["Deps"][0].update(change)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "Go dependency"):
                notices.go_dependencies(info, "arm64")

    def test_missing_module_notices(self):
        for name in ("base-caddy.json", "rebuilt.json"):
            Path(name).write_text(json.dumps(binary()))
        modules = notices.go_dependencies(binary(), "arm64")
        Path("packages.tsv").write_text("".join(f"{m}\troot\troot/pkg\n" for m in modules))
        Path("root/pkg").mkdir(parents=True)
        Path("root/AUTHORS").write_text("Example authors")
        Path("root/pkg/LICENSE").write_text("Nested terms only")
        with self.assertRaisesRegex(ValueError, "missing Go module notices"):
            notices.caddy_notices("arm64")
        Path("root/LICENSE").write_text("Module terms")
        Path("go/lib/time").mkdir(parents=True)
        Path("go/lib/time/README").write_text("Time zone credits")
        self.assertIn(b"Nested terms only", notices.caddy_notices("arm64").values())

    def test_notice_filenames(self):
        for name in ["LICENSE-2.0.txt", "LICENSE-APACHE-2.0", "LICENSE-ISC", "MIT-LICENSE",
                     "LICENSE-BSD-3-Clause", "COPYING.LESSER", "UNLICENSE", "THIRD_PARTY_NOTICES.txt"]:
            with self.subTest(name=name):
                self.assertTrue(notices.is_notice(Path(name)))
        self.assertFalse(notices.is_notice(Path("license.js")))

    def test_linked_inputs(self):
        Path("original").write_text("Terms")
        Path("LICENSE").symlink_to("original")
        Path("package.json").hardlink_to("original")
        for name in ("LICENSE", "package.json"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "linked or special"):
                notices.regular_input(Path(name))

    def test_invalid_base_npm_members(self):
        for name, kind in [("../LICENSE", tarfile.REGTYPE), ("/LICENSE", tarfile.REGTYPE),
                           ("./LICENSE", tarfile.REGTYPE), ("NOTICE", tarfile.LNKTYPE),
                           ("package.json", tarfile.SYMTYPE)]:
            with tarfile.open("base-npm.tar", "w") as archive:
                archive.addfile(tarfile.TarInfo("LICENSE"))
                entry = tarfile.TarInfo(name)
                entry.type = kind
                archive.addfile(entry)
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "invalid base npm"):
                notices.base_npm()

    def test_base_npm_inventory_and_nested_notice(self):
        with tarfile.open("base-npm.tar", "w") as archive:
            for name, data in [
                ("./package.json", b'{"name":"npm","version":"11.21.3"}'),
                ("./node_modules/dep/package.json", b'{"name":"dep","version":"1"}'),
                ("./node_modules/dep/vendor/LICENSE-MIT.txt", b"Nested terms"),
                ("./node_modules/dep/license.js", b"ignored"),
            ]:
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
        files = notices.base_npm()
        # A nested license cannot stand in for the package's own license.
        with self.assertRaisesRegex(ValueError, "unexpected Base npm packages without notices"):
            notices.npm_notices(files, "Base npm", {"npm@11.21.3"})
        records = notices.npm_notices(files, "Base npm", {"npm@11.21.3", "dep@1"})
        self.assertEqual(len(records), 2)
        self.assertIn(b"npm@11.21.3 / .", records["Base npm package list"])
        self.assertEqual(records["Base npm dep@1 / node_modules/dep/vendor/LICENSE-MIT.txt"],
                         b"Nested terms")
        self.assertFalse(Path("node_modules").exists())

    def test_notice_order_and_shared_text(self):
        first = {"Caddy": b"Shared", "Go": b"Other", "npm": b"Shared"}
        data = notices.render(first)
        self.assertEqual(data, notices.render(dict(reversed(first.items()))))
        self.assertIn(b"Caddy\nnpm\n\nShared", data)
        self.assertEqual(data.count(b"Shared"), 1)
        with self.assertRaisesRegex(ValueError, "empty notice"):
            notices.render({"lib": b" "})

    def test_review_digest_and_non_root_readability(self):
        path = Path("NOTICE.txt")
        data = notices.render({"lib": b"Original", "nested": b"Nested"})
        digest = hashlib.sha256(data).hexdigest()
        for entries in [{"lib": b"Original"}, {"lib": b"Edited", "nested": b"Nested"}]:
            with self.assertRaisesRegex(ValueError, "unreviewed"):
                notices.write_checked(path, notices.render(entries), digest)
            self.assertFalse(path.exists())
        notices.write_checked(path, data, digest)
        self.assertEqual(path.read_bytes(), data)
        self.assertEqual(path.stat().st_mode & 0o777, 0o644)


if __name__ == "__main__":
    unittest.main()
