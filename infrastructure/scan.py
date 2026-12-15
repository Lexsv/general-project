"""Fail closed on missing OS inventory, secret matches or critical vulnerabilities."""
from collections import Counter
import json
from pathlib import Path
import sys

from release import COMPONENTS, RECEIPT, inspect_image, require, version, verified_config

revision, web, backend = sys.argv[1:]
receipt = dict(source=revision, checks="passed", configs={})
blocked = False
for component, image in zip(COMPONENTS, (web, backend)):
    number = version(Path(component, "VERSION").read_text().strip())
    receipt[component] = inspect_image(image, revision, component, number)
    report = json.loads(Path(".release", component + ".json").read_text())
    build = json.loads(Path(".release", component + "-build.json").read_text())
    receipt["configs"][component] = verified_config(image, build, report["Metadata"]["ImageID"])
    require(report["Metadata"]["OS"]["Family"] == "alpine", "Missing OS scan")
    counts = Counter()
    secrets = 0
    for result in report["Results"]:
        counts.update(v["Severity"] for v in result.get("Vulnerabilities", []))
        secrets += len(result.get("Secrets", []))
    print(component, dict(counts), "secret matches:", secrets)
    blocked |= bool(secrets or counts["CRITICAL"])
require(not blocked, "Security gate failed. Inspect private local reports.")
RECEIPT.write_text(json.dumps(receipt, indent=2))
