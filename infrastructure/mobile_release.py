"""Local APK gate. No signing secrets or Android tools on the deployment server."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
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


EXPECTED_CERT = "7e5d76acac995040bcd445da8c192765c41302c31b241bce18c6d18a27e4707a"
BUILD = Path("mobile/android/app/build")
DEBUG = BUILD / "outputs/apk/debug/app-debug.apk"
UNSIGNED = BUILD / "outputs/apk/release/app-release-unsigned.apk"
VERIFIED = BUILD / "verified"


def tool(name):
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if sdk:
        path = Path(sdk, "build-tools/37.0.0", name)
        if os.access(path, os.X_OK):
            return str(path)
    path = shutil.which(name)
    if not path:
        raise ValueError(f"Missing Android Build Tools 37.0.0 executable: {name}")
    return path


def receive_apk(folder, expected, target=None):
    """Read only the two fixed archive members. Never extract build-runner paths."""
    require(re.fullmatch("[a-f0-9]{64}", expected))
    archive, = folder.iterdir()
    return unpack_apk(archive, target or UNSIGNED, expected)


def unpack_apk(archive, target, expected=None):
    """Validate the complete ZIP before creating any output path."""
    require(archive.is_file() and not archive.is_symlink())
    name = target.name
    with zipfile.ZipFile(archive) as bundle:
        require(sorted(bundle.namelist()) == [name, name + ".sha256"])
        for entry in bundle.infolist():
            require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG))
        require(bundle.getinfo(name + ".sha256").file_size == 64 + len(name.encode()) + 3)
        require(0 < bundle.getinfo(name).file_size <= 128 * 1024 * 1024)
        payload = bundle.read(name)
        checksum = hashlib.sha256(payload).hexdigest()
        require(expected is None or checksum == expected)
        require(bundle.read(name + ".sha256") == f"{checksum}  {name}\n".encode())
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as dest:
        dest.write(payload)
    return checksum


def certificate(output):
    require(re.findall(r"^Number of signers: (.+)$", output, re.M) == ["1"])
    lines = [line for line in output.splitlines() if "certificate sha-256 digest:" in line.lower()]
    require(len(lines) == 1)
    match = re.fullmatch(
        r"(?:V3\.\d+ Signer:|Signer #1) certificate SHA-256 digest: ([a-f0-9:]+)",
        lines[0], re.I)
    require(match is not None)
    digest = match[1].replace(":", "").lower()
    require(re.fullmatch("[a-f0-9]{64}", digest))
    if digest != EXPECTED_CERT:
        raise ValueError("Unexpected signing certificate")
    return digest


def versions():
    return Path("mobile/VERSION").read_text().strip(), int(Path("mobile/VERSION_CODE").read_text())


def inspect(revision, folder=ROOT):
    version, code = versions()
    apk = folder / f"general-project-{version}.apk"
    require(apk.is_file() and not apk.is_symlink())
    signature = subprocess.check_output(
        [tool("apksigner"), "verify", "--verbose", "--print-certs", apk],
        text=True, stderr=subprocess.DEVNULL)
    signer = certificate(signature)
    metadata(apk, (version, code))
    checksum = hashlib.sha256(apk.read_bytes()).hexdigest()
    return validate(component(version, code, revision, checksum, signer))


def metadata(apk, expected=None, *, debug=False):
    version, code = expected or versions()
    package = PACKAGE + ".testbed" if debug else PACKAGE
    metadata = subprocess.check_output([tool("aapt"), "dump", "badging", apk], text=True)
    require(metadata.startswith(f"package: name='{package}' versionCode='{code}' versionName='{version}' "))
    require("sdkVersion:'33'" in metadata and "targetSdkVersion:'37'" in metadata)
    require(("application-debuggable" in metadata) == debug and
            re.findall(r"^uses-permission.*$", metadata, re.M) == ["uses-permission: name='android.permission.INTERNET'"])


def scan(apk, *, gitleaks=True, reference=None):
    unsigned = reference or UNSIGNED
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
        if gitleaks:
            subprocess.run(["gitleaks", "dir", folder, "--redact", "--no-banner", "--ignore-gitleaks-allow"], check=True, stdout=sys.stderr)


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
    require(cert == item["certificateSha256"] == EXPECTED_CERT)
    apk = ROOT / item["filename"]
    unsigned = hashlib.sha256(UNSIGNED.read_bytes()).hexdigest()
    scan(apk)
    subprocess.run([sys.executable, "mobile/acceptance.py", apk], check=True)
    require(inspect(revision) == item)
    require(unsigned == hashlib.sha256(UNSIGNED.read_bytes()).hexdigest())
    evidence.write_text(json.dumps(dict(artifact=item, checks=CHECKS, signing="owner", unsignedSha256=unsigned)))


def signing_output():
    version = Path("mobile/VERSION").read_text().strip()
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version))
    return VERIFIED / f"general-project-{version}.apk"


def accept_signed_apk(folder):
    target = signing_output()
    item = inspect(revision_for_build(), folder)
    apk = folder / target.name
    scan(apk, gitleaks=False)
    target.parent.mkdir(parents=True, exist_ok=True)
    # Copy across filesystems only after verifying the signature and payload.
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        staged = Path(temp) / target.name
        shutil.copyfile(apk, staged)
        require(hashlib.sha256(staged.read_bytes()).hexdigest() == item["sha256"])
        staged.replace(target)
    target.with_suffix(".apk.sha256").write_text(f"{item['sha256']}  {target.name}\n")


def revision_for_build():
    return subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()


def verify_output():
    apk = signing_output()
    require(list(VERIFIED.glob("*.apk")) == [apk])
    item = inspect(revision_for_build(), VERIFIED)
    require(apk.with_suffix(".apk.sha256").read_text() == f"{item['sha256']}  {apk.name}\n")
    lines = ["## Verified Android APK", "", "| Field | Value |", "|---|---|",
             f"| Application ID | {item['package']} |", f"| Version name | {item['version']} |",
             f"| Version code | {item['versionCode']} |", f"| Filename | {apk.name} |",
             f"| Size | {apk.stat().st_size} bytes |", "| Signature | Verified, one signer |",
             f"| Certificate SHA-256 | {item['certificateSha256']} |",
             f"| APK SHA-256 | {item['sha256']} |"]
    print("\n".join(lines))


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--receive-apk":
        receive_apk(Path(sys.argv[2]), sys.argv[3])
    elif len(sys.argv) == 3 and sys.argv[1] == "--accept-apk":
        accept_signed_apk(Path(sys.argv[2]))
    elif sys.argv[1:] == ["--verify-apk"]:
        verify_output()
    else:
        verify(sys.argv[1])
