"""Offline documentation and Android package checks for read-only CI."""
from pathlib import Path
import re
import subprocess
import sys
from xml.etree import ElementTree

import mobile_release as mobile
from release import require


def docs():
    for page in [Path("README.md"), *Path("docs").glob("*.md")]:
        for url in re.findall(r'\]\(([^) ]+)\)', page.read_text()):
            target = url.split("#")[0]
            if target and not target.startswith(("https://", "http://", "mailto:")):
                require((page.parent / target).exists(), f"Broken link in {page}: {target}")
    for diagram in ("system-architecture", "cicd-pipeline"):
        svg = Path("docs/diagrams", diagram + ".svg")
        require(svg.with_suffix(".mmd").stat().st_size > 0, "Missing diagram source")
        root = ElementTree.parse(svg).getroot()
        require(root.tag == "{http://www.w3.org/2000/svg}svg", "Expected SVG")
        for node in root.iter():
            require(node.tag.split("}")[-1] not in ("script", "foreignObject", "image")
                    and not any(k.startswith("on") or k.endswith("href") for k in node.attrib),
                    "Unexpected active SVG content")


def unsigned():
    apk = mobile.UNSIGNED
    require(apk.is_file() and not apk.is_symlink(), "Missing APK")
    mobile.metadata(apk)
    result = subprocess.run([mobile.tool("apksigner"), "verify", apk], capture_output=True)
    require(result.returncode == 1 and b"DOES NOT VERIFY" in result.stderr, "Expected unsigned APK")
    mobile.scan(apk)
    debug = mobile.DEBUG
    require(debug.is_file() and not debug.is_symlink(), "Missing debug testbed")
    mobile.metadata(debug, debug=True)
    subprocess.run([mobile.tool("apksigner"), "verify", debug], check=True)
    mobile.scan(debug, reference=debug)


if __name__ == "__main__":
    {"docs": docs, "unsigned": unsigned}[sys.argv[1]]()
