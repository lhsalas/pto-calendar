"""Check the packaged zstd libraries, then replay compiler profiles offline."""

import ctypes as c
import hashlib
import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import tarfile

LIB = "libzstd.so.1.5.7"
OUTPUT = Path("src/zstd-1.5.7/output")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def text_hash(path):
    # Compare the code independently of debug information and package stripping.
    binary = Path("code.bin")
    subprocess.run(["objcopy", "-O", "binary", "-j", ".text", path, binary], check=True)
    code = binary.read_bytes()
    if not code:
        raise ValueError("empty libzstd code section")
    return digest(code)


def interface(path):
    tags = subprocess.check_output(["readelf", "-Wd", path], text=True)
    names = re.findall(r"\((NEEDED|SONAME)\).*?\[(.*?)\]", tags)
    if ("SONAME", "libzstd.so.1") not in names or not any(t == "NEEDED" for t, _ in names):
        raise ValueError("missing libzstd dynamic tags")
    table = subprocess.check_output(["readelf", "--dyn-syms", "-W", path], text=True)
    symbols = []
    for line in table.splitlines():
        row = line.split()
        if not row or not re.fullmatch(r"[1-9]\d*:", row[0]):
            continue
        # Keep name, type, binding, visibility and import/export direction.
        _, _, size, kind, binding, visibility, index, name = row[:8]
        symbols.append((name, kind, binding, visibility, index == "UND",
                        size if kind == "OBJECT" else ""))
    if not any(s[0] == "ZSTD_decompress" and not s[4] for s in symbols):
        raise ValueError("missing libzstd exports")
    return sorted(names), sorted(symbols)


def library(path):
    lib = c.CDLL(str(path.resolve()))
    if lib.ZSTD_versionNumber() != 10507:
        raise ValueError("expected libzstd 1.5.7")
    lib.ZSTD_isError.argtypes = [c.c_size_t]
    lib.ZSTD_compressBound.argtypes = [c.c_size_t]
    lib.ZSTD_compressBound.restype = c.c_size_t
    args = [c.c_void_p, c.c_size_t, c.c_void_p, c.c_size_t]
    lib.ZSTD_compress.argtypes = args + [c.c_int]
    lib.ZSTD_decompress.argtypes = args
    lib.ZSTD_compress.restype = lib.ZSTD_decompress.restype = c.c_size_t
    return lib


def cross_check(paths):
    libraries = [library(path) for path in paths]
    if len({c.cast(lib.ZSTD_compress, c.c_void_p).value for lib in libraries}) != len(paths):
        raise ValueError("libzstd copies were not loaded independently")
    samples = [b"", bytes(262144), b"Alpine 3.24\n" * 24000, random.Random(247).randbytes(262144)]
    checks = identical = 0
    for data in samples:
        for level in (1, 3, 9, 15):
            frames = set()
            for encoder in libraries:
                capacity = encoder.ZSTD_compressBound(len(data))
                buf = c.create_string_buffer(capacity)
                size = encoder.ZSTD_compress(buf, capacity, data, len(data), level)
                if encoder.ZSTD_isError(size) or not 0 < size <= capacity:
                    raise ValueError("compression failed")
                frames.add(buf.raw[:size])
                for decoder in libraries:
                    if encoder is decoder:
                        continue
                    dest = c.create_string_buffer(len(data))
                    result = decoder.ZSTD_decompress(dest, len(data), buf, size)
                    if result != len(data) or dest.raw != data:
                        raise ValueError("libzstd cross-decoding mismatch")
                    result = decoder.ZSTD_decompress(dest, len(data), buf, size - 1)
                    if not decoder.ZSTD_isError(result):
                        raise ValueError("accepted truncated frame")
                    checks += 1
            identical += len(frames) == 1
    print(f"Verified {checks} cross-decodes and truncation rejections, {identical}/16 identical frames")


def profiles(output):
    if "-fprofile-use" not in (output / "build.ninja").read_text():
        raise ValueError("missing profile use")
    folder = output / "lib" / (LIB + ".p")
    files = {p.name: p for p in folder.glob("*.gcda")}
    # threading.c is empty under pthreads. All other C objects need training data.
    expected = {p.with_suffix(".gcda").name for p in folder.glob("*.c.o")
                if not p.name.endswith("_common_threading.c.o")}
    if not expected or set(files) != expected:
        raise ValueError("incomplete libzstd compiler profiles")
    for file in files.values():
        data = file.read_bytes()
        if len(data) <= 16 or not data.startswith(b"adcg"):
            raise ValueError("invalid compiler profile")
    return files


def replay(original, second, first_payload):
    a, b = profiles(original), profiles(second)
    if a.keys() != b.keys():
        raise ValueError("different profile inventory")
    for files in (a, b):
        # Skip the GCC 12+ magic, version and timestamp when comparing data.
        print("Profile data SHA-256", digest(b"".join(files[k].read_bytes()[12:] for k in sorted(files))))
    for name, file in a.items():
        shutil.copyfile(file, b[name])
    # Force recompilation of every object, not just a relink or a cached result.
    objects = second / "lib" / (LIB + ".p")
    saved = Path("previous-objects")
    saved.mkdir()
    for obj in objects.glob("*.o"):
        obj.rename(saved / obj.name)
    rebuilt = second / "lib" / LIB
    rebuilt.rename(saved / LIB)
    log = subprocess.run(["ninja", "-C", second, "-j", os.environ["JOBS"], "lib/" + LIB],
                         check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if "missing-profile" in log.stdout or "coverage-mismatch" in log.stdout:
        raise ValueError("replay ignored compiler profiles")
    if not rebuilt.is_file():
        raise ValueError("replay did not relink libzstd")
    # This APK strips unneeded symbols without a separate debug package.
    payload = saved / "replayed.so"
    subprocess.run(["strip", "--strip-unneeded", "-o", payload, rebuilt], check=True)
    if payload.read_bytes() != first_payload.read_bytes():
        raise ValueError("libzstd replay differs from the first packaged library")
    print(f"Replayed {len(a)} profiles, matched first library SHA-256 {digest(payload.read_bytes())}")
    print("Replay matched complete unstripped library:",
          rebuilt.read_bytes() == (original / "lib" / LIB).read_bytes())


def check(folder):
    if os.getuid() == 0:
        raise ValueError("expected unprivileged builder")
    ref = Path("reference.so")
    for stage in ("base", "update"):
        with tarfile.open(folder / f"caddy-{stage}.tar") as image:
            data = image.extractfile("usr/lib/" + LIB).read()
        if stage == "base":
            ref.write_bytes(data)
        elif data != ref.read_bytes():
            raise ValueError("libzstd changed between snapshots")
    inputs = [ref, Path("first/usr/lib") / LIB, Path("second/usr/lib") / LIB]
    outputs = [Path("first/zstd") / OUTPUT, Path("aports/main/zstd") / OUTPUT]
    tags, symbols = interface(ref)
    codes = []
    for path in inputs:
        if interface(path) != (tags, symbols):
            raise ValueError(f"libzstd dynamic interface mismatch in {path}")
        codes.append(text_hash(path))
        print(f"libzstd {path} SHA-256 {digest(path.read_bytes())} .text {codes[-1]}")
    for output, code in zip(outputs, codes[1:], strict=True):
        if text_hash(output / "lib" / LIB) != code:
            raise ValueError("packaged code differs from compiler output")
    print(f"Matched libzstd SONAME, dependencies and {len(symbols)} dynamic symbols")
    cross_check(inputs)
    replay(*outputs, inputs[1])


if __name__ == "__main__":
    check(Path(__file__).parent)
