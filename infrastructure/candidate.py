"""CD-01 contracts. No registry, signing, approval or deployment authority."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re

import mobile_release as mobile
from release import COMPONENTS, CONFIG, PLATFORM, SEMVER, SHA, output, repo, require, run, validate, version

MIRRORS = ("web/VERSION", "backend/VERSION", "mobile/VERSION")
CODE = "mobile/VERSION_CODE"
STAGES = ("DRAFT", "BUILDING", "BUILT", "VALIDATING", "VALIDATED", "APPROVED", "PROMOTED")
COMPATIBILITY = ("none", "backward-compatible")
COMMIT = r"[0-9a-f]{40}"
CHECKSUM = r"[0-9a-f]{64}"


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def matches(value, pattern):
    require(isinstance(value, str) and re.fullmatch(pattern, value), "Invalid identity")


def fields(data, *keys):
    require(type(data) is dict and set(data) == set(keys), "Unexpected or missing fields")


def loads(text):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "Duplicate manifest field")
        return dict(pairs)
    return json.loads(text, object_pairs_hook=unique)


def load(path):
    return loads(Path(path).read_text())


def android_code(value):
    matches(value, r"[1-9][0-9]{0,9}")
    require(int(value) <= 2100000000, "Android versionCode exhausted")
    return int(value)


def versions(revision=None):
    def read(path):
        return (output("git", "show", revision + ":" + path) if revision
                else Path(path).read_text().strip())
    product = version(read("VERSION"))
    require(all(read(p) == product for p in MIRRORS), "Component version drift")
    return product, android_code(read(CODE))


def version_key(value):
    return tuple(map(int, version(value).split(".")))


def require_newer(product, code, previous, number=None):
    require(version_key(product) > version_key(previous), "Release version already reserved")
    if number is not None:
        require(type(number) is int and 0 < number < code, "Android versionCode must increase")


def increment(current, part):
    require(part in ("major", "minor", "patch"), "Choose major, minor or patch")
    values = list(version_key(current))
    index = ("major", "minor", "patch").index(part)
    values[index] += 1
    return ".".join(map(str, values[:index+1] + [0]*(2-index)))


def release_tag(tag):
    """Only the three canonical release namespaces consume product versions."""
    match = re.fullmatch(r"(?:android-v|v)?(" + SEMVER + ")", tag)
    if match:
        return match[1]
    require(not re.match(r"android-v|v?[0-9]+\.", tag), "Malformed release tag")
    return None


def available(product, code, tag_commit=None):
    """Use a complete checkout with all protected tags. No network access."""
    version(product)
    require(type(code) is int and 0 < code <= 2100000000, "Invalid versionCode")

    for path in Path("releases").glob("*/manifest.yml"):
        old = load(path)
        require(old["release"] == path.parent.name, "Manifest path mismatch")
        if old["status"] == "draft":
            continue
        require(old["status"] == "verified", "Unexpected historical release state")
        artifact = mobile.validate(old["android"])
        require(artifact["version"] == old["release"] and artifact["certificateSha256"] == mobile.EXPECTED_CERT,
                "Historical APK identity mismatch")
        require_newer(product, code, old["release"], artifact["versionCode"])
    require(output("git", "rev-parse", "--is-shallow-repository") == "false",
            "Full history and protected tags required")
    tags = output("git", "tag", "--list").splitlines()
    require("android-v0.0.1" in tags, "Missing initial protected Android tag")
    for tag in tags:
        previous = release_tag(tag)
        if previous is None:
            continue
        if not tag.startswith("android-v"):
            require_newer(product, code, previous)
            continue
        if tag == "android-v" + product and tag_commit is not None:
            require(output("git", "rev-parse", "refs/tags/" + tag + "^{commit}") == tag_commit,
                    "Wrong signing tag")
            continue
        require_newer(product, code, previous, android_code(output("git", "show", "refs/tags/" + tag + ":" + CODE)))


def prepare(part):
    current, code = versions()
    product = increment(current, part)
    available(product, code + 1)
    for path in ("VERSION", *MIRRORS):
        Path(path).write_text(product + "\n")
    Path(CODE).write_text(str(code + 1) + "\n")
    return versions()


def draft(source, tree, product, code, attempt, migration):
    record = dict(schemaVersion=1, release=product, source=source, sourceTree=tree,
                  candidateId=f"{product}-{source}-{attempt}", attempt=attempt,
                  configVersion=CONFIG, migration=migration, platform=PLATFORM,
                  status="DRAFT", build=None, validation=None, approval=None, promotion=None,
                  android=dict(version=product, versionCode=code, package=mobile.PACKAGE,
                               unsignedSha256=None, sha256=None, certificateSha256=None))
    for name in COMPONENTS:
        record[name] = dict(image=repo(name), version=product, digest=None)
    return check(record)


def identity(m):
    # Final APK signatures are deliberately outside the unsigned validation subject.
    return digest({k: v for k, v in m.items() if k not in
                   ("status", "validation", "approval", "promotion", "android")} |
                  {"android": dict(m["android"], sha256=None, certificateSha256=None)})


def build_subject(m):
    return digest([m["candidateId"], m["sourceTree"], m["platform"], m["web"], m["backend"],
                   m["android"]["package"], m["android"]["versionCode"], m["android"]["unsignedSha256"]])


def check(m):
    fields(m, "schemaVersion", "release", "source", "sourceTree", "candidateId", "attempt",
           "configVersion", "migration", "platform", "status", "build", "validation",
           "approval", "promotion", "android", *COMPONENTS)
    for key in ("schemaVersion", "configVersion", "attempt"):
        require(type(m[key]) is int and m[key] > 0, "Invalid " + key)
    require(m["schemaVersion"] == 1 and m["configVersion"] == CONFIG and
            m["migration"] in COMPATIBILITY and m["platform"] == PLATFORM, "Incompatible release")
    product = version(m["release"])
    for key in ("source", "sourceTree"):
        matches(m[key], COMMIT)
    require(m["candidateId"] == f"{product}-{m['source']}-{m['attempt']}", "Wrong candidate")
    stage = STAGES.index(m["status"])
    a = m["android"]
    fields(a, "package", "versionCode", "version", "unsignedSha256", "sha256", "certificateSha256")
    require(a["package"] == mobile.PACKAGE and a["version"] == product and
            type(a["versionCode"]) is int and 0 < a["versionCode"] <= 2100000000, "Android mismatch")
    for name in COMPONENTS:
        item = m[name]
        fields(item, "image", "version", "digest")
        require(item["image"] == repo(name) and item["version"] == product, "Wrong component")
        if stage >= 2:
            matches(item["digest"], SHA)
        else:
            require(item["digest"] is None, "Unexpected image")
    if stage >= 2:
        matches(a["unsignedSha256"], CHECKSUM)
        fields(m["build"], "source", "sourceTree", "candidateId", "run", "provenanceSha256", "subject")
        for key in ("source", "sourceTree", "candidateId"):
            require(m["build"][key] == m[key], "Build source mismatch")
        require(m["build"]["subject"] == build_subject(m), "Wrong build artifacts")
        matches(m["build"]["run"], r"[A-Za-z0-9._-]{1,96}")
        matches(m["build"]["provenanceSha256"], CHECKSUM)
    else:
        require(m["build"] is None and a["unsignedSha256"] is None, "Unexpected build")
    if stage >= 4:
        fields(m["validation"], "subject", "receiptSha256")
        matches(m["validation"]["receiptSha256"], CHECKSUM)
        require(m["validation"]["subject"] == identity(m), "Stale validation")
    else:
        require(m["validation"] is None, "Unexpected validation")
    if stage >= 5:
        fields(m["approval"], "subject", "reviewSha256", "ownerSha256")
        require(m["approval"]["subject"] == digest(m["validation"]), "Stale approval")
        for key in ("reviewSha256", "ownerSha256"):
            matches(m["approval"][key], CHECKSUM)
        require(m["approval"]["reviewSha256"] != m["approval"]["ownerSha256"], "Separate decisions required")
    else:
        require(m["approval"] is None, "Unexpected approval")
    if stage == 6:
        p = m["promotion"]
        fields(p, "merge", "payloadReceiptSha256", "subject")
        matches(p["merge"], COMMIT)
        matches(p["payloadReceiptSha256"], CHECKSUM)
        matches(a["sha256"], CHECKSUM)
        require(a["sha256"] != a["unsignedSha256"] and a["certificateSha256"] == mobile.EXPECTED_CERT,
                "Invalid signed artifact")
        require(p["subject"] == digest([m["approval"], p["merge"], a, p["payloadReceiptSha256"]]), "Stale promotion")
    else:
        require(m["promotion"] is None and a["sha256"] is None and a["certificateSha256"] is None,
                "Premature signing metadata")
    return m


def source_check(m, merge=None, base=None):
    """Check the actual Git objects, independently of any claimed tree."""
    check(m)
    source = m["source"]
    require(output("git", "cat-file", "-t", source) == "commit", "Expected source commit")
    require(output("git", "rev-parse", source + "^{tree}") == m["sourceTree"], "Wrong source tree")
    require(versions(source) == (m["release"], m["android"]["versionCode"]), "Source version mismatch")
    if merge is not None:
        matches(merge, COMMIT)
        require(output("git", "cat-file", "-t", merge) == "commit", "Expected merge commit")
        run("git", "merge-base", "--is-ancestor", source, merge)
        require(output("git", "rev-parse", merge + "^{tree}") == m["sourceTree"],
                "Merge changed the reviewed tree")
        parents = output("git", "show", "-s", "--format=%P", merge).split()
        require(len(parents) == 2 and parents[1] == source and (base is None or parents[0] == base),
                "Expected two parents in main, candidate order")
    return m


def advance(record, state, **evidence):
    """Return a new record. External CI must authenticate evidence before calling."""
    check(record)
    current = record["status"]
    require(current != "PROMOTED", "Terminal attempt")
    if state in ("FAILED", "REJECTED"):
        fields(evidence, "reason")
        matches(evidence["reason"], r"[a-z][a-z0-9-]{0,63}")
        return dict(status=state, last=deepcopy(record), reason=evidence["reason"])
    require(STAGES.index(state) == STAGES.index(current) + 1, "Illegal lifecycle transition")
    m = deepcopy(record)
    m["status"] = state
    if state == "BUILT":
        fields(evidence, "build", "web", "backend", "unsignedSha256")
        m["build"] = deepcopy(evidence["build"])
        for name in COMPONENTS:
            m[name]["digest"] = evidence[name]
        m["android"]["unsignedSha256"] = evidence["unsignedSha256"]
    elif state == "VALIDATED":
        m["validation"] = evidence
    elif state == "APPROVED":
        m["approval"] = evidence
    elif state == "PROMOTED":
        fields(evidence, "merge", "payloadReceiptSha256", "signed", "subject")
        signed = mobile.validate(evidence["signed"])
        require((signed["source"], signed["version"], signed["versionCode"]) ==
                (m["source"], m["release"], m["android"]["versionCode"]), "Signed APK mismatch")
        source_check(record, evidence["merge"])
        available(m["release"], signed["versionCode"], evidence["merge"])
        for key in ("sha256", "certificateSha256"):
            m["android"][key] = signed[key]
        m["promotion"] = dict(merge=evidence["merge"], payloadReceiptSha256=evidence["payloadReceiptSha256"],
                              subject=evidence["subject"])
    else:
        fields(evidence)
    return check(m)


def server_projection(m):
    """CD-02 handoff shape only. Never send a candidate record to the VPS."""
    check(m)
    require(m["status"] == "PROMOTED", "Not promoted")
    source_check(m, m["promotion"]["merge"])
    return validate(dict(status="verified", **{key: m[key] for key in
                         ("source", "release", "configVersion", "platform", *COMPONENTS)}))


def new_candidate(attempt, migration):
    require(not output("git", "status", "--porcelain"), "Commit the candidate first")
    source = output("git", "rev-parse", "HEAD")
    tree = output("git", "rev-parse", source + "^{tree}")
    product, code = versions(source)
    available(product, code)
    matches(attempt, r"[1-9][0-9]{0,9}")
    return draft(source, tree, product, code, int(attempt), migration)


def inspect_candidate(path, merge=None):
    record = load(path)
    if record["status"] in ("FAILED", "REJECTED"):
        fields(record, "status", "last", "reason")
        advance(record["last"], record["status"], reason=record["reason"])
        require(merge is None, "Terminal attempt")
        source_check(record["last"])
        raise ValueError("Terminal attempt: " + record["status"])
    if merge is not None:
        require(record["status"] in ("APPROVED", "PROMOTED"), "Missing approval")
    if record["status"] == "PROMOTED":
        require(merge is None or merge == record["promotion"]["merge"], "Unexpected merge")
        merge = record["promotion"]["merge"]
    source_check(record, merge)
    if record["status"] != "PROMOTED":
        available(record["release"], record["android"]["versionCode"], merge)
    if merge is None:
        require(output("git", "rev-parse", "HEAD") == record["source"] and
                not output("git", "status", "--porcelain"), "Candidate checkout changed")
    return record["status"]
