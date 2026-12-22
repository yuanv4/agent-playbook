#!/usr/bin/env python3
"""Reassemble, align and re-sign an APK, publishing only a smaller verified copy."""

import argparse
from contextlib import nullcontext
import copy
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile


SIGNATURE_ENTRY = re.compile(r"META-INF/(?:MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC))", re.I)
SIGNER_DIGEST = re.compile(r"^Signer #[0-9]+ certificate SHA-256 digest: ([0-9a-fA-F]{64})$", re.M)


def signing_credentials(path):
    signing = path.read_text(encoding="utf-8-sig")
    credentials = {}
    for key in ("storeFile", "storePassword", "keyAlias", "keyPassword"):
        literal = r'''(["'])((?:(?!\1).)*)\1'''
        value = rf"file\(\s*{literal}\s*\)" if key == "storeFile" else literal
        matches = re.findall(rf"^[ \t]*{key}[ \t]+{value}[ \t]*;?[ \t]*(?://.*)?$", signing, re.M)
        if len(matches) != 1 or not matches[0][1]:
            raise ValueError(f"Expected one nonempty literal {key} in signing Gradle file.")
        credentials[key] = matches[0][1]
    keystore = path.parent / credentials["storeFile"]
    if not keystore.is_file():
        raise ValueError("Signing keystore does not exist.")
    return keystore, credentials


def apk_payload(apk, target=None):
    payload = {}
    with zipfile.ZipFile(apk) as source:
        entries = source.infolist()
        if len({entry.filename for entry in entries}) != len(entries):
            raise ValueError("Duplicate ZIP names are not supported.")
        for entry in entries:
            if SIGNATURE_ENTRY.fullmatch(entry.filename):
                continue
            if entry.flag_bits & 1:
                raise ValueError("Encrypted ZIP entries are not supported.")
            digest = hashlib.sha256()
            copied = copy.copy(entry)
            copied.extra = b""
            with (source.open(entry) as reader,
                  (target.open(copied, "w") if target is not None else nullcontext()) as writer):
                while block := reader.read(1024 * 1024):
                    digest.update(block)
                    if writer is not None:
                        writer.write(block)
            payload[entry.filename] = (entry.compress_type, digest.hexdigest())
    return payload


def verified_signer(apksigner, apk):
    result = subprocess.run(apksigner + ["verify", "--verbose", "--print-certs", str(apk)],
                            check=True, capture_output=True, text=True, errors="replace")
    certificates = SIGNER_DIGEST.findall(result.stdout)
    if len(certificates) != 1:
        raise ValueError("This tool requires one verified APK signer.")
    return certificates[0].lower()


def compact_apk(apk, output, build_tools, signing_gradle):
    if output.exists() or output.is_symlink():
        raise FileExistsError("Output already exists; choose a new path.")
    keystore, credentials = signing_credentials(signing_gradle)
    apksigner = ["java", "-jar", str(build_tools / "lib" / "apksigner.jar")]
    zipalign = str(build_tools / ("zipalign.exe" if os.name == "nt" else "zipalign"))
    original = apk.stat()
    certificate = verified_signer(apksigner, apk)

    # Stage on the output volume so the verified file can be published without overwriting.
    with tempfile.TemporaryDirectory(prefix="apk-compact-", dir=output.parent) as directory:
        work = Path(directory)
        unsigned, aligned, signed = (work / name for name in ("unsigned.apk", "aligned.apk", "signed.apk"))
        with zipfile.ZipFile(unsigned, "w") as rebuilt:
            expected = apk_payload(apk, rebuilt)
        subprocess.run([zipalign, "-P", "16", "4", str(unsigned), str(aligned)], check=True)
        signing_env = {**os.environ, "APK_COMPACT_STORE_PASSWORD": credentials["storePassword"],
                       "APK_COMPACT_KEY_PASSWORD": credentials["keyPassword"]}
        subprocess.run(apksigner + ["sign", "--ks", str(keystore),
                       "--ks-key-alias", credentials["keyAlias"],
                       "--ks-pass", "env:APK_COMPACT_STORE_PASSWORD",
                       "--key-pass", "env:APK_COMPACT_KEY_PASSWORD",
                       "--out", str(signed), str(aligned)], check=True, env=signing_env,
                       capture_output=True)
        if verified_signer(apksigner, signed) != certificate:
            raise ValueError("Signing certificate changed.")
        subprocess.run([zipalign, "-c", "-P", "16", "4", str(signed)], check=True)
        if apk_payload(signed) != expected:
            raise ValueError("APK payload or compression method changed.")
        signed_size = signed.stat().st_size
        if signed_size >= original.st_size:
            raise ValueError("Reassembled APK is not smaller.")
        current = apk.stat()
        if (not os.path.samestat(original, current) or original.st_size != current.st_size
                or original.st_mtime_ns != current.st_mtime_ns):
            raise ValueError("Original APK changed during compaction.")
        if os.name == "nt":
            signed.rename(output)
        else:
            os.link(signed, output)
    print(f"Original bytes: {original.st_size}")
    print(f"Output bytes: {signed_size}")
    print(f"Unchanged payload entries: {len(expected)}")
    print(f"Unchanged signer SHA-256: {certificate}")
    print(f"Verified output: {output.resolve()}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--build-tools", required=True, type=Path)
    parser.add_argument("--signing-gradle", required=True, type=Path)
    args = parser.parse_args()
    try:
        compact_apk(args.apk, args.output, args.build_tools, args.signing_gradle)
    except subprocess.CalledProcessError as error:
        parser.exit(1, f"APK compaction failed: {Path(error.cmd[0]).name} exited {error.returncode}.\n")
    except (OSError, ValueError, zipfile.BadZipFile, NotImplementedError) as error:
        parser.exit(1, f"APK compaction failed: {error}\n")


if __name__ == "__main__":
    main()
