"""Live PR evidence for the single-owner policy. Candidate dispatch is checked separately."""
import candidate as c
import owner_policy as policy
import reservation as ledger
from release import require


def preview_checks(pr, source, base, jobs, merged):
    runs = ledger.github("actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + source)
    require(runs["total_count"] == len(runs["workflow_runs"]) == 1, "Ambiguous or missing PR run")
    info, = runs["workflow_runs"]
    require(info["repository"]["id"] == info["head_repository"]["id"] == policy.REPOSITORY
            and info["event"] == "pull_request" and info["path"] == ".github/workflows/ci.yml"
            and info["head_sha"] == source and info["run_attempt"] == 1
            and info["status"] == "completed" and info["conclusion"] == "success", "Invalid PR checks")
    # GitHub can clear pull_requests after merge. The signed run ID is then rechecked.
    if not merged:
        require(any(str(row["number"]) == pr and row["base"]["sha"] == base
                    and row["head"]["sha"] == source for row in info["pull_requests"]), "Stale PR run")
    result = ledger.github(f"actions/runs/{info['id']}/attempts/1/jobs")
    checks = result["jobs"]
    require(result["total_count"] == len(checks) == len(jobs) and {j["name"] for j in checks} == jobs
            and all(j["conclusion"] == "success" and j["run_id"] == info["id"]
                    and j["head_sha"] == source for j in checks), "Incomplete PR checks")
    return dict(run=info["id"], attempt=1, completed=info["updated_at"],
                checks={j["name"]: j["id"] for j in checks})


def subject(state, pr, details, evidence, jobs, merge, historical):
    m = state["current"]
    base = state["workflow"]
    repo = details["base"]["repo"]
    require(repo["full_name"] == ledger.REPO and repo["owner"]["id"] == policy.OWNER
            and repo["id"] == details["head"]["repo"]["id"] == evidence["build"]["repositoryId"]
            == policy.REPOSITORY and details["user"]["id"] == policy.OWNER, "Owner PR required")
    if merge:
        original = state["decisions"][0]["decision"]["context"]["subject"]
        preview = original["preview"]
    else:
        preview = details["merge_commit_sha"]
        c.matches(preview, c.COMMIT)
        commit = ledger.github("git/commits/" + preview)
        require(details["base"]["sha"] == base and not details["draft"]
                and details["mergeable_state"] == "clean" and commit["sha"] == preview
                and [p["sha"] for p in commit["parents"]] == [base, m["source"]]
                and commit["tree"]["sha"] == m["sourceTree"], "Wrong or unready PR preview")
    ci = original["prCI"] if historical else preview_checks(pr, m["source"], base, jobs, merge)
    return dict(policy=c.digest(state["approvalPolicy"]), repository=policy.REPOSITORY, owner=policy.OWNER,
                pr=pr, base=base, preview=preview, head=m["source"], tree=m["sourceTree"], prCI=ci,
                candidate=m["candidateId"], validation=c.digest(m["validation"]),
                receipt=c.digest(evidence), build=c.build_subject(m))
