"""Require scanner coverage independently of the number of vulnerability findings."""
from collections import Counter
import hashlib
import candidate
import json
from pathlib import Path
import sys

from release import output, COMPONENTS, RECEIPT, inspect_image, require, version, verified_config


def check_report(component, report, config, layers):
    require(report.get("SchemaVersion") == 2 and report.get("ArtifactType") == "container_image",
            "Unexpected scanner report")
    metadata = report["Metadata"]
    require(metadata["ImageID"] == config and metadata["DiffIDs"] == layers, "Incorrect scan identity")
    require(metadata["OS"]["Family"] == "alpine", "Missing OS metadata")
    results = report.get("Results")
    require(isinstance(results, list) and results, "Missing scan results")
    required = {("os-pkgs", "alpine")}
    if component == "backend":
        required.add(("lang-pkgs", "node-pkg"))
    counts = Counter()
    secrets = 0
    for item in [report, *results]:
        require(isinstance(item, dict) and not (item.get("Error") or item.get("Errors")), "Incomplete scan")
    for result in results:
        kind = (result.get("Class"), result.get("Type"))
        if kind in (("os-pkgs", "alpine"), ("lang-pkgs", "node-pkg")):
            packages = result.get("Packages")
            require(isinstance(packages, list) and packages and all(
                isinstance(pkg, dict) and all(isinstance(pkg.get(k), str) and pkg[k].strip()
                                              for k in ("Name", "Version")) for pkg in packages),
                "Missing or malformed package inventory")
            required.discard(kind)
        findings = result.get("Vulnerabilities", [])
        matches = result.get("Secrets", [])
        require(isinstance(findings, list) and isinstance(matches, list), "Malformed scan findings")
        for finding in findings:
            severity = finding["Severity"]
            require(severity in ("UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"), "Malformed severity")
            counts[severity] += 1
        secrets += len(matches)
    require(not required, "Required package inventory missing")
    print(component, dict(counts), "secret matches:", secrets, file=sys.stderr)
    require(not (secrets or counts["CRITICAL"]), "Security gate failed. Inspect private local reports.")


def images(revision, web, backend, product):
    receipt = dict(source=revision, release=product, configs={}, layers={},
                   sourceTree=output("git", "rev-parse", revision + "^{tree}"))
    for name, image in zip(COMPONENTS, (web, backend)):
        number = version(Path(name, "VERSION").read_text().strip())
        require(number == product, "Image version drift")
        local, layers = inspect_image(image, revision, name, product)
        require(local == image, "Wrong local image")
        report = json.loads(Path(".release", name + ".json").read_text())
        build = json.loads(Path(".release", name + "-build.json").read_text())
        config = verified_config(local, build, report["Metadata"]["ImageID"])
        check_report(name, report, config, layers)
        receipt[name] = local
        receipt["configs"][name] = config
        receipt["layers"][name] = layers
    return receipt


def main(revision, web, backend):
    product, code = candidate.versions(revision)
    receipt = images(revision, web, backend, product)
    import mobile_release
    evidence = json.loads(Path(".release/mobile.json").read_text())
    temporary = evidence["signing"] == "temporary"
    mobile_release.checked(evidence, revision, official=not temporary)
    require((evidence["artifact"]["version"], evidence["artifact"]["versionCode"]) == (product, code),
            "Android product mismatch")
    receipt["unsignedSha256"] = hashlib.sha256(mobile_release.UNSIGNED.read_bytes()).hexdigest()
    require(evidence["unsignedSha256"] == receipt["unsignedSha256"], "Stale unsigned APK evidence")
    receipt["android"] = evidence
    receipt["checks"] = "passed"
    destination = RECEIPT
    if temporary:
        destination = Path(".release/candidate.json")
        receipt["checks"] = "test-only"
        print("Temporary certificate. Official publication blocked.")
    pending = destination.with_suffix(".tmp")
    pending.write_text(json.dumps(receipt, indent=2))
    pending.replace(destination)


if __name__ == "__main__":
    main(*sys.argv[1:])
