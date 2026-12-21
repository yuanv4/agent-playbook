import os
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


@unittest.skipUnless(os.getenv("UE427_TEST_ANDROID_TOOLS"), "Set UE427_TEST_ANDROID_TOOLS for the SDK test")
class CompactApkSdkTest(unittest.TestCase):
    def test_signed_apk_with_real_sdk(self):
        tools = Path(os.environ["UE427_TEST_ANDROID_TOOLS"])
        sdk_platform = Path(os.environ["UE427_TEST_ANDROID_PLATFORM"])
        keytool = Path(os.environ["JAVA_HOME"]) / "bin/keytool"
        aapt2 = tools / "aapt2"
        zipalign = tools / "zipalign"
        if os.name == "nt":
            keytool, aapt2, zipalign = (tool.with_suffix(".exe") for tool in (keytool, aapt2, zipalign))
        signer = ["java", "-jar", tools / "lib/apksigner.jar"]
        cli = Path(__file__).resolve().parents[3] / "tools/ue427/scripts/platform/compact_apk.py"

        def run(*command, **options):
            result = subprocess.run([str(part) for part in command], capture_output=True, text=True, **options)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result.stdout

        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            manifest, unsigned, aligned, original, output, keys, gradle = (work / name for name in (
                "AndroidManifest.xml", "unsigned.apk", "aligned.apk", "original.apk", "compact.apk",
                "temporary.jks", "signing.gradle"))
            manifest.write_text('''<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="local.fixture.compact"
          android:versionCode="1" android:versionName="1">
    <uses-sdk android:minSdkVersion="23" android:targetSdkVersion="35" />
    <application android:hasCode="false" />
</manifest>
''', encoding="utf-8")
            run(aapt2, "link", "-I", sdk_platform / "android.jar", "--manifest", manifest, "-o", unsigned)
            with zipfile.ZipFile(unsigned, "a") as archive:
                archive.writestr("lib/arm64-v8a/libfixture.so", b"uncompressed library fixture")
                entry = zipfile.ZipInfo("assets/fixture.txt")
                entry.compress_type = zipfile.ZIP_DEFLATED
                entry.extra = struct.pack("<HH", 0xA777, 60000) + bytes(60000)
                archive.writestr(entry, "abc" * 5000)
            run(zipalign, "-P", "16", "4", unsigned, aligned)
            password = "synthetic-fixture-only"
            env = {**os.environ, "TEST_APK_PASSWORD": password}
            run(keytool, "-genkeypair", "-noprompt", "-storetype", "JKS", "-keystore", keys,
                "-storepass:env", "TEST_APK_PASSWORD", "-alias", "fixture", "-keypass:env", "TEST_APK_PASSWORD",
                "-dname", "CN=fixture", "-keyalg", "RSA", "-keysize", "2048", "-validity", "30", env=env)
            run(*signer, "sign", "--ks", keys, "--ks-key-alias", "fixture", "--ks-pass", "env:TEST_APK_PASSWORD",
                "--key-pass", "env:TEST_APK_PASSWORD", "--out", original, aligned, env=env)
            gradle.write_text(f"""storeFile file('temporary.jks')
storePassword '{password}'
keyAlias 'fixture'
keyPassword '{password}'
""", encoding="utf-8")
            original_bytes = original.read_bytes()
            run(sys.executable, "-B", cli, "--apk", original, "--output", output,
                "--build-tools", tools, "--signing-gradle", gradle)
            run(zipalign, "-c", "-P", "16", "4", output)
            self.assertEqual(run(*signer, "verify", "--print-certs", original),
                             run(*signer, "verify", "--print-certs", output))
            self.assertLess(output.stat().st_size, len(original_bytes))
            self.assertEqual(original.read_bytes(), original_bytes)
            self.assertFalse(list(work.glob("apk-compact-*")))
            print(f"Verified SDK APK {len(original_bytes)} -> {output.stat().st_size} bytes")
