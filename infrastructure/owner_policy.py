"""Opt-in owner policy. Engineering receipts are attestations, never GitHub votes."""
from datetime import datetime, timezone
from pathlib import Path
import subprocess
import tempfile

import candidate as c
import reservation as ledger
from release import output, require

MODE = "owner-agent-evidence-v1"
OWNER = 26341566
REPOSITORY = 1497034530
ROLES = ("standards", "spec", "qa")
ID = r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}"


def check_policy(root, state):
    policy = state["approvalPolicy"]
    c.fields(policy, "mode", "repositoryId", "ownerId", "verifier")
    require(policy == root.get("approvalPolicy") and "reviewer" not in root
            and policy["mode"] == MODE and policy["repositoryId"] == REPOSITORY
            and policy["ownerId"] == OWNER, "Unknown or changed approval policy")
    # One raw OpenSSH public key. No signer options, aliases or certificate authorities.
    c.matches(policy["verifier"], r"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}")
    require(type(state["decisions"]) is list and type(state["revoked"]) is bool,
            "Missing decision history")


def authenticate():
    user = c.loads(output("gh", "api", "--hostname", "github.com", "user", "--jq",
                          "{id,login,type}"))
    require(user["id"] == OWNER and user["login"].lower() == "lexsv" and user["type"] == "User",
            "Authenticated repository owner required")


def instant(value):
    c.matches(value, r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def verify_signature(policy, decision, signature):
    c.matches(signature, r"-----BEGIN SSH SIGNATURE-----\n[A-Za-z0-9+/=\n]{1,2048}-----END SSH SIGNATURE-----\n?")
    with tempfile.TemporaryDirectory() as directory:
        allowed, proof = Path(directory, "allowed"), Path(directory, "proof")
        allowed.write_text(f"owner {policy['verifier']}\n")
        proof.write_text(signature)
        result = subprocess.run(
            ["ssh-keygen", "-Y", "verify", "-f", str(allowed), "-I", "owner",
             "-n", "general-project-cd02-v1", "-s", str(proof)],
            input=c.digest(decision).encode("ascii"), capture_output=True, timeout=10)
        require(result.returncode == 0, "Invalid owner signature")


def reviews(bundle, subject, completed, issued):
    c.fields(bundle, "developer", *ROLES)
    c.matches(bundle["developer"], ID)
    runs, reports = {bundle["developer"]}, set()
    for role in ROLES:
        item = bundle[role]
        c.fields(item, "run", "reportSha256", "limitationsSha256", "subject", "confirmedAt",
                 "verdict", "blockers")
        c.matches(item["run"], ID)
        for field in ("reportSha256", "limitationsSha256"):
            c.matches(item[field], c.CHECKSUM)
        require(item["run"] not in runs and item["reportSha256"] not in reports,
                "Independent runs and distinct reports required")
        require(item["verdict"] == "PASS" and type(item["blockers"]) is int and item["blockers"] == 0
                and item["subject"] == c.digest(subject)
                and completed < instant(item["confirmedAt"]) < issued, "Missing current independent PASS")
        runs.add(item["run"])
        reports.add(item["reportSha256"])


def context(state, subject, tip, action, merge=None, signing=None):
    return dict(subject=subject, action=action, tip=tip, merge=merge, signing=signing,
                previous=c.digest(state["decisions"]))


def verify(state, envelope, expected, earliest, *, historical=False):
    c.fields(envelope, "decision", "signature")
    decision = envelope["decision"]
    c.fields(decision, "context", "id", "issuedAt", "expiresAt", "verdict", "reports")
    c.matches(decision["id"], ID)
    require(decision["verdict"] == "APPROVE" and c.digest(decision["context"]) == c.digest(expected),
            "Wrong approval scope or stale evidence")
    issued, expires = instant(decision["issuedAt"]), instant(decision["expiresAt"])
    now = datetime.now(timezone.utc)
    require(earliest < issued <= now and issued < expires and (historical or now < expires),
            "Stale or expired owner decision")
    if expected["action"] == "merge":
        reviews(decision["reports"], expected["subject"], earliest, issued)
    else:
        require(decision["reports"] is None, "Reports cannot be replaced")
    verify_signature(state["approvalPolicy"], decision, envelope["signature"])
    return issued


def approval(state):
    first = state["decisions"][0]
    return dict(subject=c.digest(state["current"]["validation"]),
                reviewSha256=c.digest(first["decision"]["reports"]), ownerSha256=c.digest(first))


def accept(state, path, expected, earliest):
    authenticate()
    envelope = c.load(path)
    history = state["decisions"]
    if history:
        earliest = max(earliest, instant(history[-1]["decision"]["issuedAt"]))
    verify(state, envelope, expected, earliest)
    require(all(e["decision"]["id"] != envelope["decision"]["id"] for e in history),
            "Reused owner decision")
    history.append(envelope)


def check_chain(state, tip, subject, completed, merge, merged_at, *, historical=False):
    """One signed decision per Git child, from validation through each recovery."""
    entries = state["decisions"]
    claim = state["publication"]
    actions = ["merge"]
    if claim:
        actions += ["sign", "publish"] + ["recover"] * len(claim.get("recoveries", []))
    elif len(entries) == 2:
        actions.append("sign")
    require(not state["revoked"] and len(entries) == len(actions), "Revoked or incomplete decisions")
    first = subject["validationTip"]
    c.matches(first, c.COMMIT)
    original = ledger.snapshot(first)
    validated = dict(state["current"], status="VALIDATED", approval=None)
    require(original["current"] == validated and original["result"] == state["result"]
            and original["workflow"] == state["workflow"] and not original["decisions"]
            and not original["revoked"] and original["publication"] is None, "Invalid validation snapshot")
    parents = output("git", "rev-list", "--parents", "--reverse", first + ".." + tip).splitlines()
    require(len(parents) == len(actions), "Unexpected ledger history")
    earlier = completed
    cursor = first
    seen = set()
    for index, (action, entry, line) in enumerate(zip(actions, entries, parents)):
        child, parent = line.split()
        require(parent == cursor and entry["decision"]["id"] not in seen, "Discontinuous owner history")
        recorded = ledger.snapshot(child)
        require(recorded["decisions"] == entries[:index+1] and not recorded["revoked"]
                and recorded["current"] == state["current"] and recorded["pr"] == state["pr"],
                "Altered decision history")
        seen.add(entry["decision"]["id"])
        partial = dict(state, decisions=entries[:index])
        signing = claim["proof"]["signing"] if action in ("publish", "recover") else None
        expected = context(partial, subject, cursor, action, None if not index else merge, signing)
        if index == 1:
            require(merged_at is not None, "Signing without a merge")
            earlier = max(earlier, merged_at)
        earlier = verify(state, entry, expected, earlier, historical=historical)
        if not index and merged_at:
            require(earlier <= merged_at < instant(entry["decision"]["expiresAt"]),
                    "Merge outside approval window")
        cursor = child
    require(cursor == tip and approval(state) == state["current"]["approval"], "Changed approval evidence")
    return approval(state)
