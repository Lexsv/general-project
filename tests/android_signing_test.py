"""Offline checks. No real signing identity or GitHub credentials are required."""
import base64
import hashlib
import zipfile
import os
import pty
from pathlib import Path
import subprocess
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path("infrastructure").resolve()))
import mobile_release as mobile

PIN = "7E:5D:76:AC:AC:99:50:40:BC:D4:45:DA:8C:19:27:65:C4:13:02:C3:1B:24:1B:CE:18:C6:D1:8A:27:E4:70:7A"
REPORT = "Number of signers: 1\nV3.0 Signer: certificate SHA-256 digest: " + PIN + "\n"


class SigningTest(unittest.TestCase):
    def test_normalized_certificate_and_legacy_output(self):
        self.assertEqual(mobile.certificate(REPORT), PIN.replace(":", "").lower())
        self.assertEqual(mobile.certificate(REPORT.replace("V3.0 Signer:", "Signer #1")), mobile.EXPECTED_CERT)

    def test_unexpected_certificate(self):
        with self.assertRaises(ValueError):
            mobile.certificate(REPORT.replace(PIN, "0" * 64))

    def test_missing_or_ambiguous_signer(self):
        for text in ("", REPORT.replace(PIN, ""), REPORT.replace("signers: 1", "signers: 2"),
                     REPORT + REPORT.splitlines()[1], REPORT.replace(PIN, "unknown"),
                     REPORT.replace("V3.0 Signer:", "Signer #2"),
                     REPORT + "Signer #2 certificate SHA-256 digest: " + PIN):
            with self.subTest(length=len(text)), self.assertRaises(ValueError):
                mobile.certificate(text)

    def test_debug_and_release_are_not_interchangeable(self):
        version, code = mobile.versions()
        badging = (f"package: name='{mobile.PACKAGE}.testbed' versionCode='{code}' versionName='{version}' "
                   "\nsdkVersion:'33'\ntargetSdkVersion:'37'\napplication-debuggable\n"
                   "uses-permission: name='android.permission.INTERNET'\n")
        with patch.object(mobile, "tool", return_value="aapt"), patch.object(
                subprocess, "check_output", return_value=badging) as report:
            mobile.metadata(mobile.DEBUG, debug=True)
            with self.assertRaises(ValueError):
                mobile.metadata(mobile.UNSIGNED)
            for altered in (badging.replace(".testbed", ""), badging.replace("application-debuggable", ""),
                            badging.replace("INTERNET", "CAMERA"), badging.replace("versionCode='", "versionCode='9")):
                report.return_value = altered
                with self.assertRaises(ValueError):
                    mobile.metadata(mobile.DEBUG, debug=True)

    def test_missing_apk(self):
        with tempfile.TemporaryDirectory() as folder, self.assertRaises(ValueError):
            mobile.inspect("a"*40, Path(folder))

    def test_invalid_signature_stops_before_metadata(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / mobile.signing_output().name).touch()
            with patch.object(mobile, "tool", return_value="apksigner"), patch.object(
                    subprocess, "check_output", side_effect=subprocess.CalledProcessError(1, "verify")) as run:
                with self.assertRaises(subprocess.CalledProcessError):
                    mobile.inspect("a"*40, Path(folder))
                self.assertEqual(run.call_count, 1)

    def test_modified_checksum_and_unexpected_extra_apk(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(mobile, "VERIFIED", Path(folder)):
            apk = mobile.signing_output()
            apk.write_bytes(b"fixture")
            apk.with_suffix(".apk.sha256").write_text("invalid")
            with patch.object(mobile, "inspect", return_value={"sha256": hashlib.sha256(apk.read_bytes()).hexdigest()}):
                with self.assertRaises(ValueError):
                    mobile.verify_output()
                (Path(folder) / "extra.apk").touch()
                with self.assertRaises(ValueError):
                    mobile.verify_output()

    def test_ci_cleanup_on_success_and_failure(self):
        for result in (0, 1):
            with self.subTest(result=result), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                sdk = root / "sdk/build-tools/37.0.0"
                sdk.mkdir(parents=True)
                unsigned = root / mobile.UNSIGNED
                unsigned.parent.mkdir(parents=True)
                unsigned.write_bytes(b"unsigned fixture")
                for name in ("sign-ci.sh", "sign-apk.sh", "VERSION"):
                    shutil.copy(Path("mobile") / name, root / "mobile")
                signer = sdk / "apksigner"
                signer.write_text("""#!/bin/bash
set -eu
[[ -z ${KEYSTORE_BASE64+x}${KEYSTORE_PASSWORD+x}${KEY_PASSWORD+x}${KEY_ALIAS+x} ]]
read -r first
read -r second
[[ $first == example-input && $second == other-input ]]
python3 -c 'import os,stat;assert stat.S_IMODE(os.stat("gp-android-signing/release.jks").st_mode)==0o600'
touch invoked
exit """ + str(result))
                signer.chmod(0o700)
                (root / "infrastructure").mkdir()
                (root / "infrastructure/mobile_release.py").write_text("""import os
assert not any(k in os.environ for k in ("KEYSTORE_PASSWORD", "KEY_PASSWORD", "KEYSTORE_BASE64"))
assert not os.path.exists("gp-android-signing/release.jks")
""")
                env = dict(PATH=os.environ["PATH"], ANDROID_HOME=str(root / "sdk"),
                           RUNNER_TEMP=folder, KEY_ALIAS="fixture",
                           KEYSTORE_BASE64=base64.b64encode(b"invalid synthetic input").decode(),
                           KEYSTORE_PASSWORD="example-input", KEY_PASSWORD="other-input")
                run = subprocess.run(["bash", "-c", "source mobile/sign-ci.sh"], cwd=folder,
                                     env=env, capture_output=True)
                self.assertEqual(run.returncode, result)
                self.assertTrue((root / "invoked").exists())
                self.assertFalse((root / "gp-android-signing").exists())
                for password in (b"example-input", b"other-input"):
                    self.assertNotIn(password, run.stdout + run.stderr)

    def test_local_build_cannot_substitute_signing_code(self):
        for changed in ("mobile/sign-apk.sh", "infrastructure/mobile_release.py"):
            with self.subTest(changed=changed), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                for name in ("mobile/sign-local.sh", "mobile/sign-apk.sh", "mobile/env.sh",
                             "mobile/VERSION", "mobile/VERSION_CODE", "infrastructure/mobile_release.py"):
                    (root / name).parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy(name, root / name)
                tools = root / "sdk/build-tools/37.0.0"
                (tools / "lib").mkdir(parents=True)
                for name in ("apksigner", "lib/apksigner.jar", "aapt"):
                    (tools / name).write_text("#!/bin/bash\ntouch signer-invoked\n")
                    (tools / name).chmod(0o700)
                gradle = root / "mobile/android/gradlew"
                gradle.parent.mkdir()
                gradle.write_text("""#!/bin/bash
set -eu
[[ -z ${KEYSTORE_PATH+x}${KEY_ALIAS+x}${KEYSTORE_PASSWORD+x}${KEY_PASSWORD+x}${KEYSTORE_BASE64+x} ]]
touch ../../unsigned-task
echo 'touch substituted' >> ../../""" + changed)
                gradle.chmod(0o700)
                env = dict(PATH=os.environ["PATH"], GP_TOOLS=folder, KEYSTORE_PATH="/unused",
                           KEY_ALIAS="fixture", KEYSTORE_PASSWORD="dummy", KEY_PASSWORD="dummy",
                           KEYSTORE_BASE64="dummy")
                master, slave = pty.openpty()
                try:
                    result = subprocess.run(["bash", "mobile/sign-local.sh"], cwd=folder, env=env,
                                            stdin=slave, stdout=slave, stderr=subprocess.PIPE, timeout=10)
                finally:
                    os.close(master)
                    os.close(slave)
                self.assertTrue((root / "unsigned-task").exists())
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b"Signing inputs changed", result.stderr)
                self.assertFalse((root / "substituted").exists())
                self.assertFalse((root / "signer-invoked").exists())

    def test_unsigned_handoff(self):
        name = mobile.UNSIGNED.name
        data = b"disposable payload"
        digest = hashlib.sha256(data).hexdigest()
        line = f"{digest}  {name}\n".encode()
        with tempfile.TemporaryDirectory() as folder:
            incoming = Path(folder) / "incoming"
            incoming.mkdir()
            output = Path(folder) / "out" / name
            with patch.object(mobile, "UNSIGNED", output):
                for payload, checksum, extra, expected in [
                    (b"altered", line, "", digest), (data, b"bad", "", digest),
                    (data, line, "../sign-ci.sh", digest), (data, line, "mobile/env.sh", digest),
                    (data, None, "", digest), (data, line, "", "0"*64), (data, line, "", "")
                ]:
                    with zipfile.ZipFile(incoming / "archive", "w") as bundle:
                        bundle.writestr(name, payload)
                        if checksum is not None:
                            bundle.writestr(name + ".sha256", checksum)
                        if extra:
                            bundle.writestr(extra, "unexpected")
                    with self.assertRaises(ValueError):
                        mobile.receive_apk(incoming, expected)
                    self.assertFalse(output.exists())
                mobile.receive_apk(incoming, digest)
                self.assertEqual(output.read_bytes(), data)
                with self.assertRaises(FileExistsError):
                    mobile.receive_apk(incoming, digest)

    def test_signing_step_never_starts_gradle(self):
        workflow = Path(".github/workflows/android-release.yml").read_text()
        resolve, signing = workflow.split("\n  sign:\n")
        ci = Path(".github/workflows/ci.yml").read_text()
        self.assertIn(":app:prepareUnsignedApk", ci)
        self.assertNotIn("gradlew", workflow)
        self.assertNotIn("secrets.", ci)
        self.assertNotIn("environment:", ci)
        self.assertIn("signing-gate", resolve)
        self.assertIn("artifact-ids: ${{ needs.resolve.outputs.artifact }}", signing)
        self.assertLess(signing.index("signing-gate"), signing.index("--receive-apk"))
        self.assertNotIn("secrets.", resolve)
        self.assertNotIn("environment:", resolve)
        self.assertNotIn("gradlew", signing)
        self.assertNotIn("cache: gradle", signing)
        self.assertIn("environment: release", signing)
        self.assertIn("skip-decompress: 'true'", signing)
        self.assertIn("digest-mismatch: error", signing)
        self.assertLess(signing.index("--receive-apk"), signing.index("secrets."))
        for job in (resolve, signing):
            self.assertIn("ref: ${{ github.sha }}", job)
            self.assertIn("runs-on: ubuntu-24.04", job)
        for script in ("mobile/sign-ci.sh", "mobile/sign-apk.sh"):
            self.assertNotIn("gradlew", Path(script).read_text())


if __name__ == "__main__":
    unittest.main()
