"""Local APK gate. No signing secrets or Android tools on the deployment server."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

PACKAGE = "io.github.lexsv.generalproject"
CHECKS = ["lint", "unit", "uiAutomator36", "signature", "contents"]
ROOT = Path(".release")


def require(ok):
    if not ok:
        raise ValueError("Invalid Android artifact, evidence or signing identity")


def component(version, code, revision, checksum, signer):
    filename = f"general-project-{version}.apk"
    return dict(version=version, versionCode=code, source=revision, package=PACKAGE,
                filename=filename, sha256=checksum, certificateSha256=signer,
                minApi=33, testedApi=36,
                distribution=f"https://github.com/Lexsv/general-project/releases/download/android-v{version}/{filename}")


def validate(item):
    require(re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}", item["version"]))
    require(type(item["versionCode"]) is int and 1 <= item["versionCode"] <= 2100000000)
    require(re.fullmatch("[a-f0-9]{40}", item["source"]))
    for key in ("sha256", "certificateSha256"):
        require(re.fullmatch("[a-f0-9]{64}", item[key]))
    require(type(item["minApi"]) is int and type(item["testedApi"]) is int)
    require(item == component(item["version"], item["versionCode"], item["source"],
                              item["sha256"], item["certificateSha256"]))
    return item


def inspect(revision):
    version = Path("mobile/VERSION").read_text().strip()
    code = int(Path("mobile/VERSION_CODE").read_text())
    apk = ROOT / f"general-project-{version}.apk"
    tools = Path(os.environ["ANDROID_HOME"], "build-tools/37.0.0")
    signature = subprocess.check_output([tools / "apksigner", "verify", "--print-certs", apk], text=True)
    signer, = re.findall(r"^(?:V3\.0 Signer:|Signer #\d+) certificate SHA-256 digest: ([0-9a-f]{64})$", signature, re.M)
    metadata = subprocess.check_output([tools / "aapt", "dump", "badging", apk], text=True)
    require(metadata.startswith(f"package: name='{PACKAGE}' versionCode='{code}' versionName='{version}' "))
    require("sdkVersion:'33'" in metadata and "targetSdkVersion:'37'" in metadata)
    require("application-debuggable" not in metadata and
            re.findall(r"^uses-permission.*$", metadata, re.M) == ["uses-permission: name='android.permission.INTERNET'"])
    checksum = hashlib.sha256(apk.read_bytes()).hexdigest()
    return validate(component(version, code, revision, checksum, signer))


def scan(apk):
    unsigned = Path("mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk")
    with tempfile.TemporaryDirectory() as folder, zipfile.ZipFile(unsigned) as build, zipfile.ZipFile(apk) as signed:
        require(sorted(build.namelist()) == sorted(signed.namelist()) and
                len(set(signed.namelist())) == len(signed.namelist()))
        for index, name in enumerate(signed.namelist()):
            data = signed.read(name)
            require(build.read(name) == data)
            require(not re.search(r"(?i)(\.env|\.jks|\.keystore|\.pem|\.sqlite|\.db)$", name))
            # Scan printable strings even when the underlying file is binary.
            strings = re.findall(rb"[ -~]{5,}", data)
            require(not any(re.search(rb"(/Users/|\.ts\.net|\.tailscale\.|BEGIN .*PRIVATE KEY)", s) for s in strings))
            Path(folder, str(index) + ".txt").write_bytes(b"\n".join(strings))
        subprocess.run(["gitleaks", "dir", folder, "--redact", "--no-banner", "--ignore-gitleaks-allow"], check=True)


def checked(evidence, revision, official=True):
    item = validate(evidence["artifact"])
    require(evidence["checks"] == CHECKS and item["source"] == revision)
    if official:
        require(evidence["signing"] == "owner" and
                os.environ.get("ANDROID_RELEASE_CERT_SHA256") == item["certificateSha256"])
    require(inspect(revision) == item)
    return item


def verify(revision):
    evidence = ROOT / "mobile.json"
    evidence.unlink(missing_ok=True)
    item = inspect(revision)
    cert = os.environ.get("ANDROID_RELEASE_CERT_SHA256")
    require(not cert or cert == item["certificateSha256"])
    apk = ROOT / item["filename"]
    scan(apk)
    subprocess.run([sys.executable, "mobile/acceptance.py", apk], check=True)
    require(inspect(revision) == item)
    evidence.write_text(json.dumps(dict(artifact=item, checks=CHECKS, signing="owner" if cert else "temporary")))


if __name__ == "__main__":
    verify(sys.argv[1])
