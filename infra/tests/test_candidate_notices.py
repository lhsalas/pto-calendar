"""Offline regressions for the notices generated during native image verification."""

from contextlib import chdir
import csv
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


def archive(path, files):
    with tarfile.open(path, "w:xz") as output:
        for name, data in files.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            output.addfile(entry, io.BytesIO(data))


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
            base = alpine.expected(rows, kind, "base", "arm64")
            final = alpine.expected(rows, kind, "update", "arm64")
            self.assertEqual(len(base), size)
            self.assertEqual(base.keys(), final.keys())
            self.assertEqual({name for name in base if base[name] != final[name]},
                             {"busybox", "busybox-binsh", "ssl_client", "libcrypto3", "libssl3"})
            self.assertEqual(base["busybox"][1], "1.37.0-r31")
            amd64 = alpine.expected(rows, kind, "update", "amd64")
            self.assertEqual(amd64.keys(), final.keys())
            for name in ("busybox", "busybox-binsh", "ssl_client"):
                self.assertEqual(final[name][1], "1.37.0-r32")
                self.assertEqual(amd64[name][1], "1.37.0-r34")
            with self.assertRaisesRegex(ValueError, "invalid indexed package"):
                alpine.expected(rows + [rows[0]], kind, "base", "arm64")

    def test_staging_requires_the_exact_native_packages_and_recipes(self):
        rows = alpine.inventory()
        alpine.check_staging(rows)
        for platform, arch, other in (("x86_64", "amd64", "aarch64"), ("aarch64", "arm64", "x86_64")):
            row = next(r for r in rows if r["stage"] == "update-" + platform)
            swapped = next(r for r in rows if r["stage"] == "update-" + other)
            for change in ({"version": "1.37.0-r35"}, {"aports": "0" * 40},
                           {"version": swapped["version"], "aports": swapped["aports"]}):
                with self.subTest(arch=arch, change=change), patch.dict(row, change):
                    with self.assertRaisesRegex(ValueError, f"expected busybox .* node {arch}"):
                        alpine.check_staging(rows)
            for kind in ("node", "caddy"):
                names = row[kind].split(",")
                for missing in names:
                    with patch.dict(row, {kind: ",".join(n for n in names if n != missing)}):
                        with self.assertRaisesRegex(ValueError, f"expected {missing} .* {kind} {arch}"):
                            alpine.check_staging(rows)

    def test_shared_recipe_is_parseable_but_cannot_replace_the_reviewed_pair(self):
        rows = alpine.inventory()
        without_arm = [row for row in rows if row["stage"] != "update-aarch64"]
        shared = [dict(row, stage="update") if row["stage"] == "update-x86_64" else row
                  for row in without_arm]

        def read_index(records):
            path = Path("sources.tsv")
            with path.open("w", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=rows[0].keys(), delimiter="\t")
                writer.writeheader()
                writer.writerows(records)
            with patch.object(alpine, "INDEX", path):
                return alpine.inventory()

        aligned = read_index(shared)
        self.assertEqual(len(aligned), 27)
        with self.assertRaisesRegex(ValueError, "expected busybox .* node arm64"):
            alpine.check_staging(aligned)
        shared_arm = [dict(row, stage="update") if row["stage"] == "update-aarch64" else row
                      for row in rows if row["stage"] != "update-x86_64"]
        with self.assertRaisesRegex(ValueError, "expected busybox .* node amd64"):
            alpine.check_staging(read_index(shared_arm))
        with self.assertRaisesRegex(ValueError, "incomplete BusyBox source coverage"):
            read_index(without_arm)
        with self.assertRaisesRegex(ValueError, "incomplete Alpine source index"):
            read_index([r for r in shared if r["origin"] != "musl"])
        with self.assertRaisesRegex(ValueError, "invalid Alpine source index"):
            read_index(rows + [next(r for r in shared if r["origin"] == "busybox" and r["stage"] == "update")])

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

    def test_source_collection_tracks_only_handoff_recipes(self):
        self.assertEqual({path.name for path in alpine.COPIES}, {
            "caddy.Dockerfile", "runtime.Dockerfile", "install-node-alpine-fixes.sh",
            "alpine-sources.tsv", "ALPINE.md",
        })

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
                with self.assertRaisesRegex(ValueError, "missing notice"):
                    notices.source_texts(archive, "LICENSE")
        self.assertFalse(Path("example-1").exists())

    def test_recipe_and_nested_credits(self):
        ranges = notices.notice_ranges()
        self.assertEqual(sum(len(blocks) for items in ranges.values() for blocks in items.values()), 217)
        self.assertEqual(sum(len(blocks) for name, items in ranges.items() if name in notices.COMMON
                             for blocks in items.values()), 99)
        for name in ("memcpy.S", "memset.S"):
            self.assertIn(f"musl-1.2.6/src/string/aarch64/{name}", ranges["musl-1.2.6.tar.gz"])
        self.assertIn("psx/License", notices.EXTRA["caddy"]["libcap-2.78.tar.xz"])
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
        with self.assertRaisesRegex(ValueError, "missing notice"):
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
        Path("dist.LICENSE").write_text("Distribution terms")
        with patch.object(notices, "go_credits", return_value={}):
            result = notices.caddy_notices("arm64")
        self.assertIn(b"Nested terms only", result.values())
        self.assertIn(b"Distribution terms", result.values())

    def test_go_comments_require_compiled_source_and_versioned_labels(self):
        root = Path("go")
        root.mkdir()
        source = root / "memmove_amd64.s"
        source.write_text("// Terms\n// Attribution\nCODE\n")
        versions = {"stdlib": "go1.27.5"}
        directories = {("stdlib", root, root)}
        header = "module\tfile\tfirst\tlast\n"
        with patch.object(notices, "SRC", Path(".")):
            def collect(name=source.name, last=2):
                Path("go-notices.tsv").write_text(header + f"stdlib\t{name}\t1\t{last}\n")
                return notices.go_credits(directories, {"stdlib": "go1.27.3"}, versions)

            Path("compiled.txt").write_text("")
            self.assertEqual(collect(), {})
            Path("compiled.txt").write_text(f"{source}\n")
            self.assertEqual(collect(), {
                "stdlib go1.27.5 (base go1.27.3) / memmove_amd64.s lines 1-2": b"// Terms\n// Attribution\n"
            })
            with self.assertRaisesRegex(ValueError, "Go notice selection"):
                collect(last=3)
            with self.assertRaisesRegex(ValueError, "Go notice path"):
                collect("../other.s")
            source.rename("outside.s")
            source.symlink_to("../outside.s")
            with self.assertRaisesRegex(ValueError, "Go notice path"):
                collect()

    def test_node_credits_exclude_source_programs_and_npm(self):
        selections = notices.node_selection()
        self.assertEqual(len(selections), 147)
        self.assertEqual(sum(end is not None for end in selections.values()), 18)
        for name in ("libffi/LICENSE", "nbytes/LICENSE", "v8/LICENSE.strongtalk",
                     "v8/third_party/utf8-decoder/LICENSE"):
            self.assertIsNone(selections[Path("deps") / name])
        with patch.object(notices, "SRC", Path(".")):
            for row, error in [
                ("deps/v8/copying-phase.cc\tall", "license file"),
                ("deps/openssl/copyright.pm\tall", "license file"),
                ("deps/npm/LICENSE\tall", "notice path"),
                ("deps/../LICENSE\tall", "notice path"),
                ("deps/pkg/LICENSE\tall\ndeps/pkg/LICENSE\tall", "notice path"),
                ("deps/libffi/code.c\t0", "header length"),
            ]:
                Path("node-notices.tsv").write_text("file\tlines\n" + row + "\n")
                with self.subTest(row=row), self.assertRaisesRegex(ValueError, error):
                    notices.node_selection()

    def test_runtime_reads_headers_only_and_binds_top_level_license(self):
        Path("runtime").mkdir()
        Path("runtime/LICENSE").write_bytes(b"Upstream")
        for name in ("cpu_features.LICENSE", "fast_float.LICENSE-MIT", "dragonbox.LICENSE-Boost",
                     "dragonbox.LICENSE-Apache2-LLVM"):
            Path(name).write_text("V8 terms")
        archive("node-source.tar.xz", {
            "node-v26.15.0/LICENSE": b"Upstream",
            "node-v26.15.0/deps/libffi/code.c": b"/* Attribution */\nint unused;\n",
            "node-v26.15.0/deps/nbytes/LICENSE": b"nbytes terms",
            "node-v26.15.0/deps/npm/bin/npm-cli.js": b"not part of the runtime",
        })
        header = Path("deps/libffi/code.c")
        selected = {header: 1, Path("deps/nbytes/LICENSE"): None}
        with patch.object(notices, "node_selection", return_value=selected), \
                patch.object(notices, "rust_credits", return_value={"Rust": b"Rust terms"}):
            data = notices.render(notices.runtime_credits("arm64"))
            for term in (b"Attribution", b"nbytes terms", b"Rust terms", b"V8 terms"):
                self.assertIn(term, data)
            for term in (b"int unused", b"npm-cli", b"not part of the runtime"):
                self.assertNotIn(term, data)
            self.assertFalse(Path("node-v26.15.0").exists())
            selected[header] = 2
            with self.assertRaisesRegex(ValueError, "attribution header"):
                notices.runtime_credits("arm64")
            Path("runtime/LICENSE").write_bytes(b"Unexpected")
            with self.assertRaisesRegex(ValueError, "source license"):
                notices.runtime_credits("arm64")

    def test_rust_license_cannot_cross_architectures_or_revisions(self):
        release, revision = notices.RUST["arm64"]
        contents = {f"{release}/{name}": b"Terms" for name in (
            "LICENSE-MIT", "LICENSE-APACHE", "COPYRIGHT", "rustc/share/doc/rust/COPYRIGHT-library.html"
        )}
        contents[f"{release}/git-commit-hash"] = revision.encode()
        archive("rustc.tar.xz", contents)
        self.assertEqual(len(notices.rust_credits("arm64")), 4)
        with self.assertRaisesRegex(ValueError, "missing notice"):
            notices.rust_credits("amd64")
        contents[f"{release}/git-commit-hash"] = b"changed"
        archive("rustc.tar.xz", contents)
        with self.assertRaisesRegex(ValueError, "Rust release revision"):
            notices.rust_credits("arm64")

    def test_supplements_keep_credits_separate_and_drop_the_deleted_patch_line(self):
        Path("alpine").mkdir()
        archive("netbase.tar.xz", {
            "netbase/debian/copyright": b"Netbase terms",
            "netbase/etc/services": b"services",
            "netbase/etc/protocols": b"protocols",
        })
        Path("alpine/services-6.4").write_bytes(b"services")
        Path("alpine/protocols-6.4").write_bytes(b"protocols")
        filename = "0018-depmod-support-generating-kmod-binary-index-files.patch"
        patch_data = b"\n" * 49 + b"  * A\n- * Old\n+ * Updated\n  * B\n  *\n  * GPL\n"
        for row in alpine.inventory():
            if row["origin"] == "busybox":
                member = f'aports-{row["aports"]}-main-busybox/main/busybox/{filename}'
                archive(f'alpine/aports-busybox-{row["version"]}.tar.gz', {member: patch_data})
        for name in ("MPL-2.0.txt", "tabler.LICENSE", "pygments.LICENSE", "pygments.AUTHORS"):
            Path(name).write_text(name)
        Path("MIT.txt").write_text("<placeholder>\nPermission is hereby granted")
        with patch.object(notices, "source_texts", return_value={}), \
                patch.object(notices, "runtime_credits", return_value={"Node.js": b"Node terms"}):
            runtime = notices.supplemental("runtime", "amd64")
            caddy = notices.supplemental("caddy", "amd64")
        for data in (runtime, caddy):
            for label in (b"Netbase terms", b"r31.tar.gz", b"r32.tar.gz", b"Permission is hereby granted"):
                self.assertIn(label, data)
            self.assertEqual(data.count(b"Updated"), 1)
            self.assertNotIn(b"Old", data)
            self.assertNotIn(b"<placeholder>", data)
        self.assertIn(b"Node terms", runtime)
        self.assertNotIn(b"Node terms", caddy)
        self.assertIn(b"tabler.LICENSE", caddy)
        self.assertNotIn(b"tabler.LICENSE", runtime)
        for name in ("services", "protocols"):
            path = Path(f"alpine/{name}-6.4")
            path.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, f"Alpine {name} differs from Debian"):
                notices.recipe_credits()
            path.write_bytes(name.encode())

    def test_private_builder_never_substitutes_for_runtime_notices(self):
        Path("node").mkdir()
        Path("runtime").mkdir()

        def inputs(archive, names):
            return {names: b"License"}

        with patch.object(notices, "source_texts", side_effect=inputs), \
                patch.object(notices, "node_notices", return_value={"npm": b"Private builder"}), \
                patch.object(notices, "supplemental", return_value=b"Runtime credit") as extra, \
                patch.object(notices, "write_checked") as write:
            notices.main("node", "amd64")
            extra.assert_not_called()
            self.assertIn(b"Private builder", write.call_args.args[1])
            self.assertNotIn(b"Alpine source recovery", write.call_args.args[1])
            self.assertEqual(write.call_args.args[2], notices.DIGESTS["node"])
            for arch in ("amd64", "arm64"):
                notices.main("runtime", arch)
                extra.assert_called_with("runtime", arch)
                path, data, digest = write.call_args.args
                self.assertEqual(path, Path("runtime/NOTICE.txt"))
                self.assertIn(b"Runtime credit", data)
                self.assertIn((SRC / "alpine.tar.sha256").read_bytes(), data)
                self.assertNotIn(b"Private builder", data)
                self.assertEqual(digest, notices.DIGESTS["runtime"][arch])
        self.assertNotEqual(notices.DIGESTS["runtime"]["amd64"], notices.DIGESTS["runtime"]["arm64"])

    def test_notice_filenames(self):
        for name in ["LICENSES", "NOTICES.md", "LICENSE-2.0.txt", "LICENSE-APACHE-2.0", "LICENSE-ISC", "MIT-LICENSE",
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
