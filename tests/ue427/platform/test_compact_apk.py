import shutil
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch


sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tools/ue427/scripts/platform"))
from compact_apk import apk_payload, compact_apk


class CompactApkTest(unittest.TestCase):
    def setUp(self):
        self.directory = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(self.directory)
        self.source = self.root / "original.apk"
        self.output = self.root / "compacted.apk"
        self.settings = self.root / "signing.gradle"
        self.settings.write_text("""storeFile file('keystore.jks')
storePassword 'example-store-password'
keyAlias "fixture"
keyPassword "example-key-password"
""", encoding="utf-8-sig")
        (self.root / "keystore.jks").touch()
        with zipfile.ZipFile(self.source, "w") as archive:
            archive.comment = b"x" * 8000
            archive.writestr("META-INF/CERT.SF", "old signature")
            archive.writestr("META-INF/services/service", "service payload")
            archive.writestr("lib/arm64-v8a/libfixture.so", b"stored")
            archive.writestr("assets/value", b"compressed payload", compress_type=zipfile.ZIP_DEFLATED)
        self.original = self.source.read_bytes()

    def signing_tools(self, command, **kwargs):
        if "verify" in command:
            digest = self.signed_digest if Path(command[-1]).name == "signed.apk" else "a" * 64
            return subprocess.CompletedProcess(command, 0, f"Signer #1 certificate SHA-256 digest: {digest}\n")
        if "sign" in command:
            self.assertNotIn("example-store-password", command)
            self.assertNotIn("example-key-password", command)
            self.assertEqual(kwargs["env"]["APK_COMPACT_STORE_PASSWORD"], "example-store-password")
            self.assertEqual(kwargs["env"]["APK_COMPACT_KEY_PASSWORD"], "example-key-password")
            shutil.copyfile(command[-1], command[-2])
        elif "-c" in command:
            self.assertIn("16", command)
        else:
            shutil.copyfile(command[-2], command[-1])
        return subprocess.CompletedProcess(command, 0)

    def test_smaller_copy_preserves_payload_and_refuses_overwrite(self):
        self.signed_digest = "a" * 64
        with patch("compact_apk.subprocess.run", side_effect=self.signing_tools), redirect_stdout(StringIO()):
            compact_apk(self.source, self.output, self.root, self.settings)
            with self.assertRaises(FileExistsError):
                compact_apk(self.source, self.output, self.root, self.settings)
        payload = apk_payload(self.output)
        self.assertEqual(payload, apk_payload(self.source))
        self.assertIn("META-INF/services/service", payload)
        self.assertEqual(payload["lib/arm64-v8a/libfixture.so"][0], zipfile.ZIP_STORED)
        self.assertEqual(self.source.read_bytes(), self.original)
        self.assertLess(self.output.stat().st_size, len(self.original))

    def test_changed_signer_leaves_no_output(self):
        self.signed_digest = "b" * 64
        with patch("compact_apk.subprocess.run", side_effect=self.signing_tools):
            with self.assertRaisesRegex(ValueError, "certificate changed"):
                compact_apk(self.source, self.output, self.root, self.settings)
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.root.glob("apk-compact-*")), [])

    def test_duplicate_names_are_rejected(self):
        with warnings.catch_warnings(), zipfile.ZipFile(self.source, "a") as duplicate:
            warnings.simplefilter("ignore", UserWarning)
            duplicate.writestr("assets/value", "different")
        with self.assertRaisesRegex(ValueError, "Duplicate ZIP names"):
            apk_payload(self.source)
