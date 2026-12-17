"""Single release lane. Only the protected ledger writer may append events."""
import json
import subprocess
from uuid import uuid4

import candidate as c
from release import output, require, run

REPO = "Lexsv/general-project"
REF = "refs/heads/release-ledger"


def github(path):
    return json.loads(output("gh", "api", "--hostname", "github.com", f"repos/{REPO}/{path}"))


def owner():
    login = output("gh", "api", "--hostname", "github.com", "user", "--jq", ".login")
    require(login.lower() == "lexsv", "Repository owner required")
    return login


def synced_tags():
    remote = output("git", "ls-remote", "--tags", "--refs", "origin")
    local = output("git", "for-each-ref", "--format=%(objectname)%09%(refname)", "refs/tags")
    require(sorted(remote.splitlines()) == sorted(local.splitlines()), "Refresh protected tags")
    return set(output("git", "tag", "--list").splitlines())


def inventory(product, code, published, target=None, *, retired=None):
    c.available(product, code, target)
    tags = synced_tags()
    for old, identity in (retired or {}).items():
        tag = "android-v" + old
        require(tag in tags and output("git", "rev-parse", "refs/tags/" + tag + "^{commit}") == identity["merge"],
                "Missing or changed retired tag")
        c.require_newer(product, code, old, identity["versionCode"])
    for old, identity in published.items():
        c.require_newer(product, code, old, identity["versionCode"])
    releases = github("releases?per_page=100")
    require(len(releases) < 100, "Review complete release inventory")
    for item in releases:
        tag = item["tag_name"]
        old = c.release_tag(tag)
        require(old is not None, "Unrecognized release tag")
        if item["draft"] and not item["assets"]:
            require(not target or tag != "android-v" + product, "Reconcile existing draft Release")
            continue
        require(tag in tags, "Missing published tag")
        c.require_newer(product, code, old)
        assets = github(f"releases/{item['id']}/assets?per_page=100")
        require(len(assets) < 100 and len(assets) == len(item["assets"])
                and {a["id"] for a in assets} == {a["id"] for a in item["assets"]}, "Incomplete release assets")
        if tag.startswith("android-") or assets:
            require(tag == "android-v" + old and len(assets) == 1, "Unexpected release assets")
            apk, = assets
            require(apk["name"] == f"general-project-{old}.apk" and apk["state"] == "uploaded"
                    and apk["size"] > 0 and output("git", "show", "refs/tags/" + tag + ":mobile/VERSION") == old,
                    "Published APK identity mismatch")
            c.matches(apk["digest"], r"sha256:" + c.CHECKSUM)
            if old in published:
                require(apk["digest"] == "sha256:" + published[old]["sha256"]
                        and str(published[old]["versionCode"]) == output("git", "show", "refs/tags/" + tag + ":" + c.CODE),
                        "Published APK differs from ledger")
    main = github("git/ref/heads/main")["object"]["sha"]
    c.matches(main, c.COMMIT)
    for path in output("git", "ls-tree", "-r", "--name-only", main, "releases").splitlines():
        if path.endswith("/manifest.yml"):
            old = json.loads(output("git", "show", main + ":" + path))
            if old["status"] != "draft":
                require(old["status"] == "verified", "Conflicts with main history")
                c.require_newer(product, code, old["release"], old["android"]["versionCode"])
    return main


def eligible(state, merge=None):
    m = state["current"]
    c.source_check(m, merge, state["workflow"])
    main = inventory(m["release"], m["android"]["versionCode"], state["published"], merge, retired=state["retired"])
    require(main == (merge or state["workflow"]), "Unexpected main revision")
    if not merge:
        run("git", "merge-base", "--is-ancestor", main, m["source"])


def snapshot(tip):
    c.matches(tip, c.COMMIT)
    return c.loads(output("git", "show", tip + ":ledger.json"))


def read():
    # An absent ledger is never automatically initialized by a worker.
    branch = github("branches/release-ledger")
    require(branch["protected"] is True, "Protected release ledger required")
    tip = branch["commit"]["sha"]
    c.matches(tip, c.COMMIT)
    run("git", "fetch", "--no-tags", "origin", REF)
    require(output("git", "rev-parse", "FETCH_HEAD") == tip, "Stale ledger")
    state = snapshot(tip)
    # The original protected root selects the policy. A later child cannot
    # replace the verifier, migrate a legacy ledger or fall back to it.
    root = output("git", "rev-list", "--max-parents=0", tip)
    original = snapshot(root)
    keys = ("sequence", "current", "workflow", "published", "result", "pr",
            "run", "publication", "failure", "retired")
    c.matches(state["workflow"], c.COMMIT)
    require(type(state["sequence"]) is int and state["sequence"] >= 0, "Invalid sequence")
    if "approvalPolicy" in original or "approvalPolicy" in state:
        import owner_policy
        c.fields(state, *keys, "approvalPolicy", "decisions", "revoked")
        owner_policy.check_policy(original, state)
        return tip, state
    for key in ("run", "publication", "failure"):
        state.setdefault(key, None)
    state.setdefault("retired", {})
    c.fields(state, *keys, "reviewer")
    require(state["reviewer"] and state["reviewer"].lower() != "lexsv", "Independent reviewer required")
    return tip, state


def append(tip, state, title=None):
    def write(args, content):
        return subprocess.check_output(["git", *args], input=content, text=True).strip()
    blob = write(["hash-object", "-w", "--stdin"], json.dumps(state, sort_keys=True))
    tree = write(["mktree"], f"100644 blob {blob}\tledger.json\n")
    event = state["current"]
    if title is None:
        title = event["status"] + " " + event.get("last", event)["candidateId"]
    # Even identical simultaneous claims must create distinct children of tip.
    commit = output("git", "commit-tree", tree, "-p", tip, "-m", title, "-m", uuid4().hex)
    # A competing child of tip cannot fast-forward. Never force or retry silently.
    run("git", "push", "origin", commit + ":" + REF)
    return commit


def idle():
    tip, state = read()
    require(state["publication"] is None and (not state["current"] or
            state["current"]["status"] in ("FAILED", "REJECTED", "PROMOTED")), "Active reservation")
    return tip, state


def claim(tip, state, mode, product, source, evidence):
    require(state["publication"] is None, "Publication already claimed")
    state["publication"] = dict(mode=mode, release=product, source=source, evidence=c.digest(evidence))
    if mode == "candidate":
        state["publication"]["proof"] = evidence
    return append(tip, state, "PUBLISHING " + mode + " " + product)


def claim_manual(revision, receipt):
    tip, state = idle()
    require("approvalPolicy" not in state, "Manual publication disabled under owner policy")
    product, code = c.versions(revision)
    require(product == receipt["release"] and code == receipt["android"]["artifact"]["versionCode"],
            "Manual release differs from source")
    main = inventory(product, code, state["published"], retired=state["retired"])
    require(main == revision == state["workflow"], "Expected reviewed main")
    return claim(tip, state, "manual", product, revision, receipt), state


def complete(tip, state, signed, result):
    product = signed["version"]
    claim = state["publication"]
    require(claim["release"] == product and claim["source"] == signed["source"], "Wrong publication")
    state["published"][product] = dict(versionCode=signed["versionCode"], sha256=signed["sha256"])
    state["publication"] = None
    state["result"] = result
    return append(tip, state, "PUBLISHED " + product if claim["mode"] == "manual" else None)


def reserve(source, migration="none"):
    c.matches(source, c.COMMIT)
    tip, state = idle()
    product, code = c.versions(source)
    # Changes to privileged and validation code require a separate trusted bootstrap.
    run("git", "diff", "--exit-code", "--quiet", state["workflow"], source, "--",
        ".github/workflows", "infrastructure", "mobile/*.sh", "mobile/acceptance.py",
        "tests/*_test.py", "tests/disposable_apk.py")
    state["pr"] = state["result"] = state["run"] = state["failure"] = None
    if "approvalPolicy" in state:
        state.update(decisions=[], revoked=False)
    state["sequence"] += 1
    m = c.draft(source, output("git", "rev-parse", source + "^{tree}"), product, code,
                state["sequence"], migration)
    state["current"] = m
    eligible(state)
    append(tip, state)
    return m["candidateId"]


def terminate(identifier, status, reason):
    tip, state = read()
    m = state["current"]
    require(state["publication"] is None, "Publication in progress")
    require(m and m.get("candidateId") == identifier and status in ("FAILED", "REJECTED"),
            "Wrong termination")
    terminal = c.advance(m, status, reason=reason)
    require("android-v" + m["release"] not in synced_tags(), "Review tagged attempt manually")
    if state["run"]:
        import promotion
        state["failure"] = promotion.failure_evidence(state)
    state["current"] = terminal
    return append(tip, state)
