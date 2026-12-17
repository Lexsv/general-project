"""Sign the compiled intermediate offline. Never read a release signing input."""
import hashlib
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import zipfile
from unittest.mock import patch

sys.path.insert(0, str(Path("infrastructure").resolve()))
import mobile_release as mobile


def disposable():
    unsigned = mobile.UNSIGNED
    before = hashlib.sha256(unsigned.read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory() as folder:
        directory = Path(folder)
        incoming = directory / "incoming"
        incoming.mkdir()
        with zipfile.ZipFile(incoming / "artifact.zip", "w") as bundle:
            bundle.write(unsigned, unsigned.name)
            bundle.writestr(unsigned.name + ".sha256", f"{before}  {unsigned.name}\n")
        retained = directory / unsigned.name
        with patch.object(mobile, "UNSIGNED", retained):
            mobile.receive_apk(incoming, before)
        password = secrets.token_hex(32)
        key = str(directory / "fixture.jks")
        options = ["-keystore", key, "-storetype", "JKS", "-alias", "fixture",
                   "-storepass:env", "TEST_PASS"]
        env = dict(PATH=os.environ["PATH"], JAVA_HOME=os.environ["JAVA_HOME"],
                   TEST_PASS=password)
        subprocess.run(["keytool", "-genkeypair", *options, "-keypass:env", "TEST_PASS",
                        "-keyalg", "RSA", "-keysize", "4096", "-validity", "2",
                        "-dname", "CN=Disposable"], env=env, capture_output=True, check=True)
        cert = subprocess.check_output(["keytool", "-exportcert", *options], env=env,
                                       stderr=subprocess.DEVNULL)
        fingerprint = hashlib.sha256(cert).hexdigest()
        apk = directory / mobile.signing_output().name
        subprocess.run(["bash", "-ec", 'source mobile/sign-apk.sh; "${signer[@]}" --ks-pass stdin --key-pass stdin "$1"', "fixture", str(retained)],
                       env=dict(PATH=env["PATH"], JAVA_HOME=env["JAVA_HOME"],
                                ANDROID_HOME=os.environ["ANDROID_HOME"], KEY_ALIAS="fixture",
                                KEYSTORE_PATH=key, dir=folder),
                       input=(password + "\n" + password + "\n").encode(), check=True, capture_output=True)
        # A test certificate must fail the real pin before testing the remaining checks.
        try:
            mobile.inspect(mobile.revision_for_build(), directory)
        except ValueError as error:
            mobile.require(str(error) == "Unexpected signing certificate")
        else:
            raise AssertionError("Disposable certificate accepted")
        with patch.object(mobile, "EXPECTED_CERT", fingerprint):
            item = mobile.inspect(mobile.revision_for_build(), directory)
            mobile.require(item["sha256"] != before)
            mobile.scan(apk)
        mobile.require(hashlib.sha256(unsigned.read_bytes()).hexdigest() == before)
    mobile.require(not directory.exists())
    print("PASS disposable signing, production pin rejection, payload, checksum and cleanup")


if __name__ == "__main__":
    disposable()
