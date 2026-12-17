"""CD-02 adapters for the CD-01 lifecycle. No deployment or activation."""
import hashlib
import json
import json
from datetime import datetime, timezone, timedelta
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

import candidate as c
import mobile_release as mobile
import release as r
import reservation as ledger
import owner_policy as policy
import owner_pr
import scan
from release import COMPONENTS, output, require, run

JOBS = {"Source policy", "Web, API and images", "Android unsigned"}
IMAGE_FILES = {"images.json", "web.json", "backend.json", "web.tar", "backend.tar"}
WINDOW = timedelta(days=60)


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def retained_report(name, report, record):
    """Project existing gated Trivy results onto the public evidence allowlist."""
    config, layers = record["configs"][name], record["layers"][name]
    scan.check_report(name, report, config, layers)
    manifest = record["digests"][name]
    archive = record["checksums"][name + ".tar"]
    c.matches(manifest, r.SHA)
    c.matches(config, r.SHA)
    c.matches(archive, c.CHECKSUM)
    c.matches(record["source"], c.COMMIT)
    for layer in layers:
        c.matches(layer, r.SHA)

    def field(value, pattern=r"[a-zA-Z0-9_+.~:-]+"):
        require(isinstance(value, str) and 0 < len(value) <= 256, "Invalid public scan field")
        c.matches(value, pattern)
        return value

    def package(value):
        return field(value, r"(?:@[a-zA-Z0-9_.-]+/)?[a-zA-Z0-9_+.~-]+")

    results = []
    for item in report["Results"]:
        packages = item.get("Packages", [])
        findings = item.get("Vulnerabilities", [])
        if not packages and not findings:
            continue
        result = {"Class": field(item["Class"]), "Type": field(item["Type"])}
        if packages:
            result["Packages"] = [dict(Name=package(pkg["Name"]), Version=field(pkg["Version"]))
                                  for pkg in packages]
        result["Vulnerabilities"] = [
            dict(VulnerabilityID=field(row["VulnerabilityID"], r"[A-Za-z]+-[A-Za-z0-9-]+"),
                 PkgName=package(row["PkgName"]),
                 InstalledVersion=field(row["InstalledVersion"]), Severity=row["Severity"],
                 FixedVersion=field(row["FixedVersion"], r"[0-9A-Za-z_+.~:-]+(?:, *[0-9A-Za-z_+.~:-]+)*")
                 if row.get("FixedVersion") else "")
            for row in findings]
        results.append(result)
    return dict(SchemaVersion=2, ArtifactType="container_image",
                Metadata=dict(ImageID=config, DiffIDs=layers, OS=dict(Family="alpine")),
                Evidence=dict(component=name, source=record["source"], manifest=manifest, archiveSha256=archive),
                Results=results)


def images(source, web, backend):
    record = scan.images(source, web, backend, c.versions(source)[0])
    folder = Path(".release")
    record["digests"] = {n: c.load(folder / (n + "-build.json"))["containerimage.digest"]
                         for n in COMPONENTS}
    record["checksums"] = {n + ".tar": sha(folder / (n + ".tar")) for n in COMPONENTS}
    summary = {}
    for name in COMPONENTS:
        path = folder / (name + ".json")
        public = retained_report(name, c.load(path), record)
        path.write_text(json.dumps(public, sort_keys=True))
        record["checksums"][path.name] = sha(path)
        summary[name] = dict(public["Evidence"], config=public["Metadata"]["ImageID"],
                             findings=[dict(row, packageType=item["Type"]) for item in public["Results"]
                                       for row in item["Vulnerabilities"]])
    inspect_archives(folder, record)
    (folder / "images.json").write_text(json.dumps(record, sort_keys=True))
    # Never upload the raw scanner output or the image archives for a PR.
    (folder / "scan-evidence.json").write_text(json.dumps(summary, sort_keys=True))


def inspect_archives(folder, record):
    for filename in IMAGE_FILES - {"images.json"}:
        require(sha(folder / filename) == record["checksums"][filename], "Altered image or report")
    for name in COMPONENTS:
        config, layers = record["configs"][name], record["layers"][name]
        report = c.load(folder / (name + ".json"))
        require(report == retained_report(name, report, record), "Unbound or unsanitized scan report")
        digest = record["digests"][name]
        c.matches(digest, r.SHA)
        with tarfile.open(folder / (name + ".tar"), "r:") as archive:
            blob = archive.getmember("blobs/sha256/" + digest[7:])
            require(blob.isfile() and blob.size < 1024 * 1024, "Expected manifest")
            raw = archive.extractfile(blob).read()
            require(r.check_manifest(raw, config, len(layers)) == digest, "Wrong OCI identity")


def instant(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def workflow_run(number, workflow, revision, *, original=False):
    c.matches(number, r"[1-9][0-9]*")
    base = "actions/runs/" + number
    info = ledger.github(base)
    if original and info["run_attempt"] != 1:
        # A refused rerun must not strand the reservation or replace the first result.
        require(info["status"] == "completed", "Finish the rerun before termination")
        info = ledger.github(base + "/attempts/1")
    repo = info["repository"]
    require(repo["full_name"] == info["head_repository"]["full_name"] == ledger.REPO
            and repo["id"] == info["head_repository"]["id"] and info["id"] == int(number)
            and info["run_attempt"] == 1 and info["head_sha"] == revision
            and info["path"] == ".github/workflows/" + workflow, "Untrusted workflow run")
    return base, info


def dispatch(state, number, *, original=False):
    base, info = workflow_run(number, "ci.yml", state["workflow"], original=original)
    require(info["head_branch"] == "main" and info["event"] == "workflow_dispatch"
            and info["display_title"] == state["current"]["candidateId"], "Untrusted CI execution")
    return base, info


def bind_run(identifier, number):
    tip, state = ledger.read()
    m = state["current"]
    require(m["status"] == "DRAFT" and m["candidateId"] == identifier and state["run"] is None,
            "Attempt already bound or stale")
    ledger.eligible(state)
    _, info = dispatch(state, number)
    require(info["status"] in ("queued", "in_progress") and info["conclusion"] is None, "Inactive run")
    state["run"] = number
    state["current"] = c.advance(m, "BUILDING")
    return ledger.append(tip, state)


def failure_evidence(state):
    number = state["run"]
    base, info = dispatch(state, number, original=True)
    require(info["status"] == "completed", "Cancel or finish the bound run before termination")
    jobs = ledger.github(base + "/attempts/1/jobs")
    assets = ledger.github(base + "/artifacts")
    require(jobs["total_count"] == len(jobs["jobs"]) and assets["total_count"] == len(assets["artifacts"]),
            "Incomplete failure history")
    return dict(run=number, workflow=state["workflow"], conclusion=info["conclusion"],
                completed=info["updated_at"],
                checks=[{k: job[k] for k in ("id", "name", "conclusion")} for job in jobs["jobs"]],
                files=[{k: item[k] for k in ("id", "name", "digest")} for item in assets["artifacts"]])


def authenticated(state, number, *, building=False):
    """Authenticate the bound run at upload and again after validation."""
    require(state["run"] == number, "Wrong bound run")
    m = state["current"]
    base, run_info = dispatch(state, number)
    require((run_info["status"] == "in_progress" and run_info["conclusion"] is None) if building
            else run_info["status"] == "completed" and run_info["conclusion"] == "success", "Unexpected CI result")
    now = datetime.now(timezone.utc)
    require(timedelta(0) <= now - instant(run_info["created_at"]) < WINDOW, "Review window closed")
    assets = ledger.github(base + "/artifacts")
    require(assets["total_count"] == len(assets["artifacts"]) == 3, "Missing or extra artifact")
    files = {}
    for item in assets["artifacts"]:
        kind = item["name"].split("-")[0]
        require(kind in ("unsigned", "debug", "images") and kind not in files
                and item["name"] == kind + "-" + m["candidateId"] and not item["expired"]
                and instant(item["expires_at"]) > now and item["workflow_run"]["id"] == int(number)
                and item["workflow_run"]["head_sha"] == state["workflow"], "Expired or foreign artifact")
        c.matches(item["digest"], r.SHA)
        files[kind] = {k: item[k] for k in ("id", "digest", "expires_at")}
    require(len({item["id"] for item in files.values()}) == 3, "Duplicate artifact")
    proof = dict(repo=ledger.REPO, repositoryId=run_info["repository"]["id"], workflow=run_info["path"],
                 workflowCommit=state["workflow"], run=number, attempt=1, candidate=m["candidateId"],
                 source=m["source"], tree=m["sourceTree"], version=m["release"], files=files)
    if building:
        return proof
    jobs = ledger.github(base + "/attempts/1/jobs")
    require(jobs["total_count"] == len(JOBS) == len(jobs["jobs"])
            and {j["name"] for j in jobs["jobs"]} == JOBS
            and all(j["conclusion"] == "success" and j["run_id"] == int(number)
                    and j["head_sha"] == state["workflow"] for j in jobs["jobs"]), "Incomplete CI")
    return dict(build=proof, completed=run_info["updated_at"],
                checks={j["name"]: j["id"] for j in jobs["jobs"]})


def fetch(asset, path):
    require(type(asset["id"]) is int, "Invalid artifact id")
    with path.open("xb") as stream:
        subprocess.run(["gh", "api", "--hostname", "github.com",
                        f"repos/{ledger.REPO}/actions/artifacts/{asset['id']}/zip"],
                       stdout=stream, check=True)
    require("sha256:" + sha(path) == asset["digest"], "GitHub archive digest mismatch")


def unpack(evidence, folder):
    files = evidence["files"]
    bundle = folder / "images.zip"
    fetch(files["images"], bundle)
    with zipfile.ZipFile(bundle) as z:
        require(sorted(z.namelist()) == sorted(IMAGE_FILES), "Invalid image archive")
        for name in IMAGE_FILES:
            require(z.getinfo(name).file_size <= 2**31, "Oversized archive member")
            with z.open(name) as src, (folder / name).open("xb") as dst:
                shutil.copyfileobj(src, dst)
    record = c.load(folder / "images.json")
    require((record["source"], record["sourceTree"], record["release"]) ==
            (evidence["source"], evidence["tree"], evidence["version"]), "Image source mismatch")
    inspect_archives(folder, record)
    return record


def receive(proof, folder, expected=None, *, debug=False, stage=False):
    kind = "debug" if debug else "unsigned"
    target = mobile.DEBUG if debug else mobile.UNSIGNED
    folder.mkdir()
    archive = folder / (kind + ".zip")
    fetch(proof["files"][kind], archive)
    if not stage:
        target = folder / target.name
    expected = mobile.unpack_apk(archive, target, expected)
    mobile.metadata(target, debug=debug)
    if debug:
        run(mobile.tool("apksigner"), "verify", target)
    return expected


def record_build(identifier, number):
    tip, state = ledger.read()
    m = state["current"]
    require(m["status"] in ("BUILDING", "BUILT") and m["candidateId"] == identifier
            and state["run"] == number, "Stale build")
    ledger.eligible(state)
    require(output("git", "rev-parse", "HEAD") == m["source"] and not output("git", "status", "--porcelain"),
            "Expected clean candidate checkout")
    proof = authenticated(state, number, building=True)
    if m["status"] == "BUILT":
        require(state["result"]["build"] == proof and c.digest(state["result"]) == m["build"]["provenanceSha256"],
                "Changed build evidence")
    else:
        with tempfile.TemporaryDirectory() as temp:
            images = unpack(proof, Path(temp))
            unsigned = receive(proof, Path(temp) / "apk")
            debug = receive(proof, Path(temp) / "debug", debug=True)
        state["result"] = dict(build=proof, debugSha256=debug)
        m = built_snapshot(m, number, images, unsigned, state["result"])
        state["current"] = m
        tip = ledger.append(tip, state)
    state["current"] = c.advance(m, "VALIDATING")
    return ledger.append(tip, state)


def built_snapshot(m, number, images, unsigned, evidence):
    built = dict(m, android=dict(m["android"], unsignedSha256=unsigned))
    for name in COMPONENTS:
        built[name] = dict(m[name], digest=images["digests"][name])
    build = dict(source=m["source"], sourceTree=m["sourceTree"], candidateId=m["candidateId"],
                 run=number, provenanceSha256=c.digest(evidence), subject=c.build_subject(built))
    return c.advance(m, "BUILT", build=build, unsignedSha256=unsigned, **images["digests"])


def validation_evidence(state):
    m = state["current"]
    evidence = authenticated(state, m["build"]["run"])
    proof = dict(build=evidence["build"], debugSha256=state["result"]["debugSha256"])
    require(c.digest(proof) == m["build"]["provenanceSha256"], "Build evidence changed")
    return dict(evidence, debugSha256=proof["debugSha256"])


def validate_attempt(identifier, number):
    tip, state = ledger.read()
    m = state["current"]
    require(m["status"] == "VALIDATING" and m["candidateId"] == identifier and state["run"] == number,
            "Stale validation")
    ledger.eligible(state)
    evidence = validation_evidence(state)
    state["current"] = c.advance(m, "VALIDATED", subject=c.identity(m), receiptSha256=c.digest(evidence))
    state["result"] = evidence
    ledger.append(tip, state)
    return c.digest(state["current"]["validation"])


def release_pr(state, pr, merge=None):
    m = state["current"]
    c.matches(pr, r"[1-9][0-9]*")
    path = "pulls/" + pr
    details = ledger.github(path)
    require(details["head"]["sha"] == m["source"] and details["head"]["repo"]["full_name"] == ledger.REPO
            and details["head"]["ref"] == "release/" + m["release"] and details["base"]["ref"] == "main"
            and (details["merged"] and details["merge_commit_sha"] == merge if merge
                 else details["state"] == "open" and not details["merged"]), "Wrong release PR")
    return details


def reviews(state, pr, evidence, merge=None):
    m = state["current"]
    details = release_pr(state, pr, merge)
    path = "pulls/" + pr
    expected = [state["reviewer"].lower(), "lexsv"]
    require(details["user"]["login"].lower() not in expected, "Self-review")
    decisions = ledger.github(path + "/reviews?per_page=100")
    require(len(decisions) < 100, "Review history incomplete")
    latest = {}
    for review in decisions:
        if review["state"] != "COMMENTED":
            latest[review["user"]["login"].lower()] = review
    subject = c.digest(m["validation"])
    hashes = []
    previous = instant(evidence["completed"])
    for login in expected:
        item = latest.get(login)
        require(item and item["state"] == "APPROVED" and item["commit_id"] == m["source"]
                and instant(item["submitted_at"]) > previous
                and item["body"].strip() == "Approve " + subject, "Missing current independent/owner decision")
        previous = instant(item["submitted_at"])
        hashes.append(c.digest([pr, login, item["id"], item["submitted_at"], subject]))
    if merge:
        require(previous <= instant(details["merged_at"]), "Approval after merge")
    return dict(subject=subject, reviewSha256=hashes[0], ownerSha256=hashes[1])


def live_evidence(state, merge):
    ledger.eligible(state, merge)
    evidence = validation_evidence(state)
    require(state["result"] == evidence and c.digest(evidence) == state["current"]["validation"]["receiptSha256"],
            "CI evidence changed")
    return evidence


def owner_context(tip, state, pr, merge=None, *, historical=False, disposition=None):
    m = state["current"]
    require("approvalPolicy" in state and m["status"] in ("VALIDATED", "APPROVED") and not state["revoked"],
            "No active owner policy approval")
    if historical:
        evidence = state["result"]
        require(c.digest(evidence) == m["validation"]["receiptSha256"], "Changed validation history")
    else:
        evidence = live_evidence(state, merge)
    details = release_pr(state, pr, merge)
    subject = owner_pr.subject(state, pr, details, evidence, JOBS, merge, historical)
    if state["decisions"]:
        initial = state["decisions"][0]["decision"]["context"]
        subject["validationTip"] = initial["tip"]
        if merge:
            disposition = initial["subject"]["securitySha256"]
    else:
        subject["validationTip"] = tip
    c.matches(disposition, c.CHECKSUM)
    subject["securitySha256"] = disposition
    earliest = max(instant(evidence["completed"]), instant(subject["prCI"]["completed"]))
    if m["status"] == "APPROVED":
        require(state["pr"] == pr, "Wrong approved PR")
        merged_at = instant(details["merged_at"]) if merge else None
        policy.check_chain(state, tip, subject, earliest, merge, merged_at, historical=historical)
        if merge:
            earliest = max(earliest, merged_at)
    else:
        require(not merge and not state["decisions"] and state["pr"] is None, "Unexpected decisions")
    return subject, earliest


def approval_subject(identifier, pr, action, reference=None):
    tip, state = ledger.read()
    require(state["current"]["candidateId"] == identifier and action in ("merge", "sign", "publish", "recover"),
            "Wrong approval request")
    merge = None if action == "merge" else ledger.github("git/ref/heads/main")["object"]["sha"]
    require((reference is not None) == (action in ("merge", "publish")), "Wrong action reference")
    subject, _ = owner_context(tip, state, pr, merge, disposition=reference if not merge else None)
    count = len(state["decisions"])
    require((action == "recover") == bool(state["publication"]), "Wrong claim state")
    if action != "recover":
        require(count == ("merge", "sign", "publish").index(action), "Wrong decision order")
    signing = None
    if action == "publish":
        signing = signing_identity(merge, reference)
    elif action == "recover":
        signing = state["publication"]["proof"]["signing"]
    return policy.context(state, subject, tip, action, merge, signing)


def authorize(state, pr, merge=None, *, tip=None):
    m = state["current"]
    if "approvalPolicy" in state:
        require(merge and m["status"] == "APPROVED" and len(state["decisions"]) >= 2,
                "Missing signing authorization")
        owner_context(tip, state, pr, merge)
        require(ledger.read() == (tip, state), "Ledger changed during authorization")
        return state["result"], m["approval"]
    require(m["status"] == ("APPROVED" if merge else "VALIDATED"), "Unexpected release state")
    evidence = live_evidence(state, merge)
    approval = reviews(state, pr, evidence, merge)
    if merge:
        require(m["approval"] == approval, "Approval changed")
    return evidence, approval


def record_decision(tip, state, pr, path, merge=None, disposition=None):
    action = "sign" if merge else "merge"
    require(path and state["publication"] is None, "Explicit owner decision required")
    subject, earliest = owner_context(tip, state, pr, merge, disposition=disposition)
    history = state["decisions"]
    if history and history[-1] == c.load(path):
        policy.authenticate()
        require(history[-1]["decision"]["context"]["action"] == action, "Wrong approval replay")
        require(ledger.read() == (tip, state), "Ledger changed during authorization")
        return tip
    require(len(history) == int(bool(merge)), "Wrong approval order")
    policy.accept(state, path, policy.context(state, subject, tip, action, merge), earliest)
    if not merge:
        state["current"] = c.advance(state["current"], "APPROVED", **policy.approval(state))
        state["pr"] = pr
    return ledger.append(tip, state, "AUTHORIZED " + action + " " + state["current"]["candidateId"])


def authorize_signing(merge, path):
    c.matches(merge, c.COMMIT)
    tip, state = ledger.read()
    return record_decision(tip, state, state["pr"], path, merge)


def revoke(identifier):
    tip, state = ledger.read()
    require("approvalPolicy" in state and state["current"]["candidateId"] == identifier
            and state["current"]["status"] == "APPROVED", "Wrong authorization")
    policy.authenticate()
    if state["revoked"]:
        return tip
    state["revoked"] = True
    return ledger.append(tip, state, "REVOKED " + identifier)


def approve(identifier, pr, path=None, disposition=None):
    tip, state = ledger.read()
    m = state["current"]
    require(m["candidateId"] == identifier, "Stale approval")
    if "approvalPolicy" in state:
        return record_decision(tip, state, pr, path, disposition=disposition)
    require(path is None and disposition is None, "Unexpected legacy decision")
    _, approval = authorize(state, pr)
    state["pr"] = pr
    state["current"] = c.advance(m, "APPROVED", **approval)
    return ledger.append(tip, state)


def retire_tagged(identifier, merge, reason):
    """Consume an expired, protected identity without authorizing publication."""
    owner = ledger.owner()
    tip, state = ledger.read()
    m = state["current"]
    require(state["publication"] is None, "Publication in progress")
    require(m and m["status"] == "APPROVED" and m["candidateId"] == identifier, "Wrong tagged candidate")
    terminal = c.advance(m, "FAILED", reason=reason)
    ledger.eligible(state, merge)
    tag = "android-v" + m["release"]
    require(tag in ledger.synced_tags() and output("git", "rev-parse", "refs/tags/" + tag + "^{commit}") == merge,
            "Expected protected merge tag")
    evidence = state["result"]
    if "approvalPolicy" in state:
        policy.authenticate()
        # Only retirement may look through one withdrawal. The terminal append
        # still extends the revoked tip, never the old signed parent.
        signed_tip, signed_state = tip, state
        if state["revoked"]:
            signed_tip = output("git", "show", "-s", "--format=%P", tip)
            signed_state = ledger.snapshot(signed_tip)
            require(c.digest(signed_state) == c.digest(dict(state, revoked=False)),
                    "Revocation changed the signed snapshot")
        owner_context(signed_tip, signed_state, state["pr"], merge, historical=True)
    else:
        require(c.digest(evidence) == m["validation"]["receiptSha256"]
                and reviews(state, state["pr"], evidence, merge) == m["approval"], "Changed approval evidence")
    base, info = dispatch(state, state["run"], original=True)
    require(info["status"] == "completed" and info["conclusion"] == "success", "Unconfirmed CI history")
    now = datetime.now(timezone.utc)
    inventory = ledger.github(base + "/artifacts")
    assets = inventory["artifacts"]
    require(inventory["total_count"] == len(assets), "Incomplete artifact inventory")
    live = {item["id"] for item in assets if not item["expired"] and instant(item["expires_at"]) > now}
    missing = sorted(item["id"] for item in evidence["build"]["files"].values() if item["id"] not in live)
    require(now - instant(info["created_at"]) >= WINDOW or missing, "Candidate still eligible")
    tags = r.image_tags(m["release"], m["source"])
    for ref in tags.values():
        require(r.registry_config(ref) is None, "Reconcile existing image")
    state["retired"][m["release"]] = dict(versionCode=m["android"]["versionCode"], merge=merge)
    state["failure"] = dict(owner=owner, tag=tag, merge=merge, run=state["run"], created=info["created_at"],
                            checked=now.isoformat(), missingOrExpired=missing, absentImages=tags)
    state["current"] = terminal
    return ledger.append(tip, state, "RETIRED " + identifier)


def promote_images(m, images, folder, *, pilot=False):
    # Only from an isolated trusted worker. Registry re-encoding is not promotion.
    tags = r.image_tags(m["release"], m["source"])
    if pilot:
        tags = {name: r.repo(name) + ":pilot-" + m["source"] for name in COMPONENTS}
    # Reconcile both destinations before writing either, including after a lost push response.
    existing = set()
    for name, tag in tags.items():
        if r.existing_image(tag, images["configs"][name]):
            require(r.verify_registry(tag, name, m["release"], images) == m[name]["digest"], "Digest changed")
            existing.add(name)
    for name, tag in tags.items():
        digest = m[name]["digest"]
        require(images["digests"][name] == digest, "Unapproved image")
        if name in existing:
            continue
        run("docker", "load", "--input", str(folder / (name + ".tar")))
        image = images[name]
        c.matches(image, r.SHA)
        require(r.inspect_image(image, m["source"], name, m["release"]) ==
                (image, images["layers"][name]) and image in (digest, images["configs"][name]),
                "Missing tested image")
        run("docker", "tag", image, tag)
        run("docker", "push", "--platform", r.PLATFORM, tag)
        require(r.verify_registry(tag, name, m["release"], images) == digest, "Digest changed")


def signing_identity(merge, number):
    """Use only the protected workflow upload. Never substitute a local rebuild."""
    base, info = workflow_run(number, "android-release.yml", merge)
    tag = "android-v" + c.versions(merge)[0]
    require(info["head_branch"] == tag and info["event"] in ("push", "workflow_dispatch")
            and info["conclusion"] == "success", "Wrong signing run")
    approvals = ledger.github(base + "/approvals")
    require(any(item["state"] == "approved" and item["user"]["login"].lower() == "lexsv"
                and any(env["name"] == "release" for env in item["environments"])
                for item in approvals), "Missing release environment approval")
    assets = ledger.github(base + "/artifacts")
    asset, = assets["artifacts"]
    require(assets["total_count"] == 1 and not asset["expired"] and asset["name"] == "general-project-" + tag
            and asset["workflow_run"]["id"] == int(number), "Wrong signed upload")
    c.matches(asset["digest"], r.SHA)
    require(type(asset["id"]) is int and asset["id"] > 0, "Invalid signing artifact")
    return dict(run=number, artifact=asset["id"], digest=asset["digest"])


def signed_download(merge, number, folder, expected=None):
    signing = signing_identity(merge, number)
    require(expected is None or expected == signing, "Signing upload changed")
    bundle = folder / "signed.zip"
    fetch(dict(id=signing["artifact"], digest=signing["digest"]), bundle)
    name = mobile.signing_output().name
    mobile.unpack_apk(bundle, folder / name)
    return signing


def finalize(merge, pr, signing_run, decision=None):
    tip, state = ledger.read()
    require(state["publication"] is None and state["pr"] == pr, "Wrong PR or publication in progress")
    return finish(tip, state, merge, pr, signing_run, decision=decision)


def resume_publication(expected_tip, decision=None):
    owner = ledger.owner()
    tip, state = ledger.read()
    claim = state["publication"]
    if claim is None:
        result = state["result"]
        require(state["current"] and state["current"]["status"] == "PROMOTED" and result
                and expected_tip in result.get("publicationTips", []), "No matching completed publication")
        return handoff(state["current"], result)
    require(tip == expected_tip and claim["mode"] == "candidate" and "proof" in claim,
            "Stale or unsupported publication claim")
    proof = claim["proof"]
    require(claim["evidence"] == c.digest(proof) and claim["source"] == state["current"]["source"]
            and claim["release"] == state["current"]["release"] and proof["pr"] == state["pr"],
            "Changed publication claim")
    return finish(tip, state, proof["merge"], proof["pr"], proof["signing"]["run"], owner, decision)


def handoff(promoted, result):
    return dict(candidate=promoted, evidence=result["evidence"], signing=result["signing"],
                manifest=result["manifest"], publication="images-verified-apk-distribution-pending", active=False)


def finish(tip, state, merge, pr, signing_run, owner=None, decision=None):
    evidence, _ = authorize(state, pr, merge, tip=tip)
    m = state["current"]
    if "approvalPolicy" in state:
        require(decision, "Missing publication decision")
        require((owner is not None) == bool(state["publication"]), "Wrong claim state")
    else:
        require(decision is None, "Unexpected legacy decision")
    require(output("git", "rev-parse", "HEAD") == merge and not output("git", "status", "--porcelain") and
            output("git", "rev-parse", "refs/tags/android-v" + m["release"] + "^{commit}") == merge,
            "Expected the protected release tag")
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        record = unpack(evidence["build"], folder)
        unsigned = receive(evidence["build"], folder / "apk", m["android"]["unsignedSha256"], stage=True)
        debug = receive(evidence["build"], folder / "debug", evidence["debugSha256"], debug=True, stage=True)
        expected = state["publication"]["proof"] if owner else None
        signing = signed_download(merge, signing_run, folder, expected["signing"] if expected else None)
        signed = mobile.inspect(m["source"], folder)
        if expected:
            require(signing == expected["signing"] and signed == expected["signed"], "Publication proof changed")
        apk = folder / signed["filename"]
        mobile.scan(apk)
        # The existing API 36 gate still applies to the exact signed file.
        run(sys.executable, "mobile/acceptance.py", str(apk))
        require(sha(apk) == signed["sha256"] and signed == mobile.inspect(m["source"], folder)
                and sha(mobile.UNSIGNED) == unsigned and sha(mobile.DEBUG) == debug,
                "Artifact changed during acceptance")
        receipt = c.digest([unsigned, signed, merge, evidence, signing, mobile.CHECKS])
        android = dict(m["android"], sha256=signed["sha256"], certificateSha256=signed["certificateSha256"])
        promoted = c.advance(m, "PROMOTED", merge=merge, signed=signed, payloadReceiptSha256=receipt,
                             subject=c.digest([m["approval"], merge, android, receipt]))
        authorize(state, pr, merge, tip=tip)
        proof = dict(candidate=m["candidateId"], merge=merge, pr=pr, signing=signing, signed=signed,
                     unsignedSha256=unsigned, debugSha256=debug, images=record["digests"],
                     validationSha256=c.digest(evidence), checks=mobile.CHECKS, payloadReceiptSha256=receipt)
        if "approvalPolicy" in state:
            subject = state["decisions"][0]["decision"]["context"]["subject"]
            action = "recover" if owner else "publish"
            scope = policy.context(state, subject, tip, action, merge, signing)
            policy.accept(state, decision, scope, instant(evidence["completed"]))
        if owner is None:
            tip = ledger.claim(tip, state, "candidate", m["release"], m["source"], proof)
        else:
            claim = state["publication"]
            require(claim["proof"] == proof, "Publication proof changed")
            claim.setdefault("recoveries", []).append(dict(owner=owner, tip=tip))
            tip = ledger.append(tip, state, "RECOVERING " + m["candidateId"])
        if "approvalPolicy" in state:
            authorize(state, pr, merge, tip=tip)
        promote_images(m, record, folder)
    manifest = dict(c.server_projection(promoted), android=signed)
    authorize(state, pr, merge, tip=tip)
    state["current"] = promoted
    tips = [row["tip"] for row in state["publication"].get("recoveries", [])]
    result = dict(manifest=manifest, evidence=evidence, signing=signing, publicationTips=tips + [tip])
    ledger.complete(tip, state, signed, result)
    return handoff(promoted, result)


def signing_gate(merge, archive=None):
    tip, state = ledger.read()
    require(state["publication"] is None, "Publication in progress")
    m = state["current"]
    evidence, _ = authorize(state, state["pr"], merge, tip=tip)
    require(output("git", "rev-parse", "HEAD") == merge, "Wrong signing checkout")
    asset = evidence["build"]["files"]["unsigned"]
    if archive:
        file, = Path(archive).iterdir()
        require(file.is_file() and not file.is_symlink() and "sha256:" + sha(file) == asset["digest"],
                "Wrong signing archive")
    return "\n".join([f"run={evidence['build']['run']}", f"artifact={asset['id']}",
                      f"sha256={m['android']['unsignedSha256']}"])


def pilot_manifest(source):
    # Private server pilot only. Never create a release, candidate or Android receipt.
    folder = Path(".release")
    record = c.load(folder / "images.json")
    product, _ = c.versions(source)
    require(record["source"] == source == output("git", "rev-parse", "HEAD") and
            record["sourceTree"] == output("git", "rev-parse", "HEAD^{tree}") and
            record["release"] == product and not output("git", "status", "--porcelain"),
            "Unexpected pilot source")
    inspect_archives(folder, record)
    manifest = dict(release=product, source=source, status="pilot",
                    platform=r.PLATFORM, configVersion=r.CONFIG)
    for name in COMPONENTS:
        report = c.load(folder / (name + ".json"))
        require(not any(row.get("Vulnerabilities") for row in report["Results"]),
                "Pilot requires clean image reports")
        manifest[name] = dict(version=product, image=r.repo(name), digest=record["digests"][name])
    r.validate(manifest, pilot=True)
    promote_images(manifest, record, folder, pilot=True)
    return manifest


if __name__ == "__main__":
    if sys.argv[1] == "pilot":
        print(json.dumps(pilot_manifest(sys.argv[2])))
    elif sys.argv[1] == "check":
        folder = Path(".release")
        record = c.load(folder / "images.json")
        require([record[key] for key in ("source", *COMPONENTS)] == sys.argv[2:], "Changed test images")
        inspect_archives(folder, record)
    else:
        images(*sys.argv[1:])
