"""CD-02 tests use local Git objects and synthetic GitHub control-plane responses."""
import contextlib
from datetime import datetime, timezone, timedelta
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path("infrastructure").resolve()))
import candidate as c
import ci_checks
import mobile_release as mobile
import promotion as p
import owner_policy as policy
import release as r
import reservation as ledger


def ci_run(state, number=99, conclusion="success"):
    now = datetime.now(timezone.utc)
    def date(days):
        return (now + timedelta(days=days)).isoformat()
    repo = dict(full_name=ledger.REPO, id=policy.REPOSITORY if "approvalPolicy" in state else 11)
    identifier = state["current"]["candidateId"]
    run = dict(repository=repo, head_repository=repo, id=number, run_attempt=1,
               head_sha=state["workflow"], head_branch="main", event="workflow_dispatch",
               path=".github/workflows/ci.yml", display_title=identifier,
               status="completed" if conclusion else "in_progress",
               conclusion=conclusion, created_at=date(-10), updated_at=date(-8))
    jobs = [dict(name=name, id=i, conclusion=conclusion, run_id=number, head_sha=run["head_sha"])
            for i, name in enumerate(sorted(p.JOBS))]
    files = [dict(id=i+1, digest="sha256:"+str(i)*64, expires_at=date(20), expired=False,
                  name=kind+"-"+identifier, workflow_run=dict(id=number, head_sha=run["head_sha"]))
             for i, kind in enumerate(("images", "unsigned", "debug"))]
    base = f"actions/runs/{number}"
    return {base: run, base+"/attempts/1/jobs": dict(total_count=len(jobs), jobs=jobs),
            base+"/artifacts": dict(total_count=len(files), artifacts=files)}


class Policy(unittest.TestCase):
    def test_jobs(self):
        text = Path(".github/workflows/ci.yml").read_text()
        self.assertIn("branches: [develop, main]", text)
        self.assertIn("permissions:\n  contents: read", text)
        for marker in ("pull_request_target", "secrets.", ": write", "environment:", "docker push"):
            self.assertNotIn(marker, text)
        for job in p.JOBS:
            self.assertIn("name: " + job, text)
        for action in text.split("uses: ")[1:]:
            self.assertRegex(action.splitlines()[0], r"^actions/[-a-z]+@[0-9a-f]{40}$")
        self.assertEqual(text.count("retention-days: 90"), 3)
        self.assertEqual(text.count("persist-credentials: false"), 3)
        self.assertIn("release-ledger", text)
        self.assertEqual(text.count('test "$GITHUB_RUN_ATTEMPT" = 1'), 2)
        self.assertLess(text.index("ci-wait.sh BUILDING"), text.index("--ci-build"))
        for section, upload, test in (("server", "images-", "--ci-test"),
                                      ("android", "debug-", ":app:testDebugUnitTest")):
            job = text.split("  " + section + ":")[1]
            self.assertLess(job.index(upload), job.index("ci-wait.sh VALIDATING"))
            self.assertLess(job.index("ci-wait.sh VALIDATING"), job.index(test))
        self.assertIn(":app:assembleDebug", text)

    def test_pr_report_only_after_screening(self):
        job = Path(".github/workflows/ci.yml").read_text().split("  server:")[1].split("  android:")[0]
        start = job.index("      - name: Retain digest-bound")
        end = job.index("      - if:", start)
        upload = job[start:end]
        self.assertLess(job.index("--ci-build"), job.index("gitleaks stdin"))
        self.assertLess(job.index("gitleaks stdin"), start)
        self.assertIn("if: github.event_name == 'pull_request'", upload)
        self.assertIn("retention-days: 14", upload)
        self.assertEqual(upload.split("path: ")[1].strip(), ".release/scan-evidence.json")
        self.assertIn("if: github.event_name == 'workflow_dispatch'", job[end:])
        self.assertNotIn("scan-evidence.json", job[end:])

    def test_host_pdf_prerequisite(self):
        server = Path(".github/workflows/ci.yml").read_text().split("  server:")[1].split("  android:")[0]
        self.assertLess(server.index("apt-get install -y --no-install-recommends mupdf-tools"),
                        server.index("mutool -v"))
        self.assertLess(server.index("mutool -v"), server.index("--ci-test"))

    def test_exclusive_writer(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, HOME=home):
            with r.single_writer(), self.assertRaises(BlockingIOError), r.single_writer():
                self.fail("two writers")
            with r.single_writer():
                pass

    def test_cli_json_and_child_diagnostics(self):
        program = """
import runpy, sys
sys.path.insert(0, "infrastructure")
import promotion as p
def finish():
    p.run(sys.executable, "-c", "print('child progress')")
    report = dict(SchemaVersion=2, ArtifactType="container_image",
        Metadata=dict(ImageID="image", DiffIDs=[], OS=dict(Family="alpine")),
        Results=[{"Class":"os-pkgs", "Type":"alpine", "Packages":[{"Name":"pkg","Version":"1"}]}])
    p.scan.check_report("web", report, "image", [])
    if fail:
        raise ValueError("interrupted")
    return dict(publication="pending", active=False)
p.finalize = finish
fail = sys.argv[1] == "failure"
sys.argv = ["release.py", "finalize"]
runpy.run_path("infrastructure/release.py", run_name="__main__")
"""
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, HOME=home):
            for mode in ("success", "failure"):
                result = subprocess.run([sys.executable, "-B", "-c", program, mode], text=True, capture_output=True)
                self.assertIn("child progress", result.stderr)
                self.assertIn("secret matches:", result.stderr)
                if mode == "success":
                    self.assertEqual(result.returncode, 0)
                    self.assertEqual(json.loads(result.stdout), dict(active=False, publication="pending"))
                else:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, "")

    def test_owner_and_registry_fail_closed(self):
        with patch.object(ledger, "output", return_value="other"), self.assertRaisesRegex(ValueError, "owner"):
            ledger.owner()
        with patch.object(subprocess, "run") as inspect:
            inspect.return_value = subprocess.CompletedProcess([], 1, stderr="credential helper not found")
            with self.assertRaisesRegex(ValueError, "availability"):
                r.registry_config("image:v1")
            inspect.return_value.stderr = "ERROR: image:v1: not found"
            self.assertIsNone(r.registry_config("image:v1"))

    def test_live_dispatch_barrier(self):
        script = Path("infrastructure/ci-wait.sh").resolve()
        with tempfile.TemporaryDirectory() as temp:
            gh = Path(temp, "gh")
            gh.write_text("""#!/bin/bash
if [[ $2 == */branches/* ]]; then echo '{"protected": true}'
else echo "$STATE" | base64
fi
""")
            gh.chmod(0o700)
            state = dict(workflow="sha", current=dict(candidateId="id", status="BUILDING"), run="99")
            for number, attempt, allowed in (("99","1",True), ("100","1",False), ("99","2",False)):
                env = dict(PATH=temp+":"+os.environ["PATH"], GITHUB_SHA="sha", GITHUB_RUN_ID=number,
                           GITHUB_RUN_ATTEMPT=attempt, GITHUB_REF="refs/heads/main", GITHUB_REF_PROTECTED="true",
                           CANDIDATE="id", STATE=json.dumps(state))
                result = subprocess.run(["bash", script, "BUILDING"], env=env, capture_output=True)
                self.assertEqual(result.returncode == 0, allowed)

    def test_documentation(self):
        ci_checks.docs()

    def test_browser_sessions(self):
        for file in ("routing-ui-smoke.cjs", "mcp-catalog-browser.mjs"):
            text = Path("scripts", file).read_text()
            self.assertIn("port: 0", text)
            self.assertNotIn(":5198", text)
            self.assertIn("/api/access", text)
        self.assertIn("sessions.current(", Path("scripts/routing-ui-smoke.cjs").read_text())


class ReportRetention(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        root = stack.enter_context(tempfile.TemporaryDirectory())
        stack.callback(os.chdir, Path.cwd())
        os.chdir(root)
        self.folder = Path(".release")
        self.folder.mkdir()
        self.source = "a" * 40
        self.record = dict(source=self.source, configs={}, layers={})
        self.manifests = {}
        for name, mark in zip(r.COMPONENTS, "bc"):
            config = self.record["configs"][name] = "sha256:" + mark * 64
            layers = self.record["layers"][name] = ["sha256:" + "d" * 64]
            media = "application/vnd.oci.image."
            raw = json.dumps(dict(schemaVersion=2, mediaType=media + "manifest.v1+json",
                config=dict(size=123, mediaType=media + "config.v1+json", digest=config),
                layers=[dict(size=234, mediaType=media + "layer.v1.tar", digest=layers[0])])).encode()
            digest = hashlib.sha256(raw).hexdigest()
            self.manifests[name] = "sha256:" + digest
            self.write(name + "-build", {"containerimage.digest": self.manifests[name]})
            with tarfile.open(self.folder / (name + ".tar"), "w") as bundle:
                blob = tarfile.TarInfo("blobs/sha256/" + digest)
                blob.size = len(raw)
                bundle.addfile(blob, io.BytesIO(raw))
            packages = [dict(Name="fixture", Version="1.0", FilePath="private-fixture-path")]
            results = [{"Class": "os-pkgs", "Type": "alpine", "Packages": packages}]
            if name == "backend":
                row = dict(VulnerabilityID="TEST-001", PkgName="@example/fixture", Severity="HIGH",
                           InstalledVersion="1.0", FixedVersion="1.1", Description="private-fixture-text")
                results.append({"Class": "lang-pkgs", "Type": "node-pkg", "Packages": packages,
                                "Target": "private-fixture-target", "Vulnerabilities": [row]})
            self.write(name, dict(SchemaVersion=2, ArtifactType="container_image", Results=results,
                                  Metadata=dict(ImageID=config, DiffIDs=layers, OS=dict(Family="alpine"),
                                                ImageConfig="private-fixture-config")))

    def write(self, name, data):
        (self.folder / (name + ".json")).write_text(json.dumps(data))

    def build(self):
        with patch.object(p.scan, "images", return_value=self.record), patch.object(c, "versions", return_value=("0.0.1", 1)):
            p.images(self.source, "web", "backend")

    def test_bound_allowlist_and_replay(self):
        self.build()
        summary = c.load(self.folder / "scan-evidence.json")
        self.assertEqual(set(summary), set(r.COMPONENTS))
        self.assertEqual(summary["web"]["findings"], [])
        self.assertEqual(summary["backend"]["findings"], [dict(
            VulnerabilityID="TEST-001", PkgName="@example/fixture", InstalledVersion="1.0",
            FixedVersion="1.1", Severity="HIGH", packageType="node-pkg")])
        for name in r.COMPONENTS:
            self.assertEqual(summary[name]["source"], self.source)
            self.assertEqual(summary[name]["manifest"], self.manifests[name])
            self.assertEqual(summary[name]["config"], self.record["configs"][name])
            self.assertEqual(summary[name]["archiveSha256"], p.sha(self.folder / (name + ".tar")))
            self.assertNotIn("private-fixture", (self.folder / (name + ".json")).read_text())
        self.assertNotIn("private-fixture", json.dumps(summary))
        p.inspect_archives(self.folder, c.load(self.folder / "images.json"))

    def test_wrong_report_binding_even_with_new_sidecar(self):
        self.build()
        path = self.folder / "backend.json"
        report = c.load(path)
        report["Evidence"]["manifest"] = self.manifests["web"]
        self.write("backend", report)
        self.record["checksums"]["backend.json"] = p.sha(path)
        with self.assertRaisesRegex(ValueError, "Unbound"):
            p.inspect_archives(self.folder, self.record)

    def test_original_gate_blocks_upload(self):
        report = c.load(self.folder / "backend.json")
        item = report["Results"][1]
        for change in (dict(Secrets=[{}]), dict(Errors=["fixture"]), dict(Packages=[]),
                       dict(Vulnerabilities=[dict(Severity="CRITICAL")])):
            with self.subTest(change=change), patch.dict(item, change):
                self.write("backend", report)
                with self.assertRaises(ValueError):
                    self.build()
                self.assertFalse((self.folder / "scan-evidence.json").exists())

    def test_unsafe_field_rejected(self):
        report = c.load(self.folder / "backend.json")
        report["Results"][1]["Vulnerabilities"][0]["PkgName"] = "/private/fixture"
        self.write("backend", report)
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse((self.folder / "scan-evidence.json").exists())

    def test_wrong_archive_manifest_stops_summary(self):
        self.write("backend-build", {"containerimage.digest": self.manifests["web"]})
        with self.assertRaises((KeyError, ValueError)):
            self.build()
        self.assertFalse((self.folder / "scan-evidence.json").exists())


class GitFixture(unittest.TestCase):
    def configure(self, root):
        pass

    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        old = Path.cwd()
        self.stack.callback(os.chdir, old)
        os.chdir(root)
        self.stack.enter_context(patch.dict(os.environ, dict(GIT_CONFIG_NOSYSTEM="1",
            GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL="file", PATH=os.environ["PATH"]), clear=True))
        self.git("init", "--bare", "remote")
        self.git("init", "-b", "main", "work")
        os.chdir("work")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("remote", "add", "origin", str(root / "remote"))
        self.main = self.commit("0.0.1", 1)
        self.git("tag", "android-v0.0.1")
        self.git("push", "origin", "--tags")
        self.git("switch", "-c", "release/0.0.2")
        self.source = self.commit("0.0.2", 2)
        self.state = dict(current=None, workflow=self.main, reviewer="reviewer", sequence=0,
                          published={}, pr=None, result=None)
        self.configure(root)
        Path("ledger.json").write_text(json.dumps(self.state))
        self.git("add", "ledger.json")
        tree = self.git("write-tree")
        self.git("restore", "--staged", "ledger.json")
        Path("ledger.json").unlink()
        self.tip = self.git("commit-tree", tree, "-m", "Fixture")
        self.git("push", "origin", self.tip + ":" + ledger.REF)
        self.api = {"releases?per_page=100": [], "git/ref/heads/main": {"object": {"sha": self.main}}}
        self.stack.enter_context(patch.object(ledger, "github", side_effect=self.lookup))

    def lookup(self, path):
        if path == "branches/release-ledger":
            sha = self.git("ls-remote", "origin", ledger.REF).split()[0]
            return dict(protected=True, commit=dict(sha=sha))
        return self.api[path]

    def git(self, *args):
        return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout.strip()

    def commit(self, version, code):
        for name in ["VERSION", *c.MIRRORS, c.CODE]:
            file = Path(name)
            file.parent.mkdir(exist_ok=True)
            file.write_text((str(code) if name == c.CODE else version) + "\n")
            self.git("add", name)
        self.git("commit", "-m", version)
        return self.git("rev-parse", "HEAD")

    def merge(self):
        self.git("switch", "main")
        self.git("merge", "--no-ff", self.source, "-m", "Merge")
        self.merge_sha = self.git("rev-parse", "HEAD")
        self.api["git/ref/heads/main"]["object"]["sha"] = self.merge_sha
        return self.merge_sha

    def prepare_build(self, identifier):
        self.api.update(ci_run(ledger.read()[1], conclusion=None))
        p.bind_run(identifier, "99")
        self.record = dict(digests={name: "sha256:" + mark*64 for name, mark in zip(r.COMPONENTS, "de")})
        def download(asset, path):
            kind = {2: "unsigned", 3: "debug"}[asset["id"]]
            name = (mobile.DEBUG if kind == "debug" else mobile.UNSIGNED).name
            checksum = hashlib.sha256(kind.encode()).hexdigest()
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr(name, kind.encode())
                archive.writestr(name + ".sha256", f"{checksum}  {name}\n")
        self.stack.enter_context(patch.object(p, "unpack", return_value=self.record))
        self.stack.enter_context(patch.object(p, "fetch", side_effect=download))
        self.stack.enter_context(patch.object(mobile, "metadata"))
        self.stack.enter_context(patch.object(mobile, "tool", return_value="apksigner"))
        with patch.object(p, "run"):
            p.record_build(identifier, "99")
        self.api["actions/runs/99"].update(status="completed", conclusion="success")
        for job in self.api["actions/runs/99/attempts/1/jobs"]["jobs"]:
            job["conclusion"] = "success"

    def mock_acceptance(self, signed):
        def download(merge, run, folder, expected=None):
            (folder / signed["filename"]).write_bytes(b"signed")
            return dict(run=run, artifact=77, digest="sha256:" + "7"*64)

        def acceptance(*args):
            if args[0] == "docker":
                return self.docker(*args[1:])
            if args[0] == "apksigner":
                return
            self.assertEqual(args[:2], (sys.executable, "mobile/acceptance.py"))
            self.assertEqual(mobile.DEBUG.read_bytes(), b"debug")
            self.assertEqual(mobile.UNSIGNED.read_bytes(), b"unsigned")
            self.assertEqual(Path(args[2]).read_bytes(), b"signed")
            self.accepted = True

        self.download = self.stack.enter_context(patch.object(p, "signed_download", side_effect=download))
        self.stack.enter_context(patch.object(mobile, "inspect", return_value=signed))
        self.stack.enter_context(patch.object(mobile, "scan"))
        self.stack.enter_context(patch.object(p, "run", side_effect=acceptance))
        self.stack.enter_context(patch.object(ledger, "owner", return_value="Lexsv"))


class History(GitFixture):
    def test_retry(self):
        first = ledger.reserve(self.source)
        with self.assertRaises(ValueError):
            ledger.reserve(self.source)
        failed = ledger.terminate(first, "FAILED", "tests")
        second = ledger.reserve(self.source)
        self.assertNotEqual(first, second)
        self.assertTrue(second.endswith("-2"))
        ledger.terminate(second, "REJECTED", "review")
        self.assertEqual(json.loads(self.git("show", failed + ":ledger.json"))["current"]["status"], "FAILED")
        self.assertEqual(ledger.read()[1]["current"]["status"], "REJECTED")

    def test_racing_writers(self):
        tip, state = ledger.read()
        first = ledger.reserve(self.source)
        state["current"] = dict(candidateId="collision", status="BUILDING")
        with self.assertRaises(subprocess.CalledProcessError):
            ledger.append(tip, state)
        self.assertEqual(ledger.read()[1]["current"]["candidateId"], first)

    def test_numeric_version_order_in_ledger(self):
        tip, state = ledger.read()
        state["published"] = {"0.0.9": dict(versionCode=7, sha256="a"*64)}
        ledger.append(tip, state, "Prior releases")
        with self.assertRaisesRegex(ValueError, "reserved"):
            ledger.reserve(self.commit("0.0.8", 8))
        with self.assertRaisesRegex(ValueError, "versionCode"):
            ledger.reserve(self.commit("0.0.10", 7))
        self.assertTrue(ledger.reserve(self.commit("0.0.10", 8)).startswith("0.0.10-"))

    def test_protected_tag(self):
        with self.assertRaises(ValueError):
            ledger.reserve(self.main)

    def test_unseen_tag(self):
        self.git("push", "origin", self.source + ":refs/tags/v0.0.2")
        with self.assertRaisesRegex(ValueError, "Refresh"):
            ledger.reserve(self.source)

    def test_published(self):
        self.api["releases?per_page=100"] = [dict(tag_name="v0.0.2", draft=False)]
        with self.assertRaises(ValueError):
            ledger.reserve(self.source)

    def test_code_progression(self):
        with self.assertRaisesRegex(ValueError, "versionCode"):
            ledger.reserve(self.commit("0.0.3", 1))

    def history(self):
        tip, _ = ledger.read()
        commits = self.git("rev-list", "--reverse", self.tip + ".." + tip).splitlines()
        return [json.loads(self.git("show", sha + ":ledger.json"))["current"]["status"] for sha in commits]

    def test_one_dispatch_and_failed_retry(self):
        identifier = ledger.reserve(self.source)
        self.api.update(ci_run(ledger.read()[1], conclusion=None))
        self.api.update(ci_run(ledger.read()[1], number=100, conclusion=None))
        p.bind_run(identifier, "99")
        with self.assertRaises(ValueError):
            p.bind_run(identifier, "100")
        with self.assertRaises(ValueError):
            p.record_build(identifier, "100")
        with self.assertRaisesRegex(ValueError, "finish"):
            ledger.terminate(identifier, "FAILED", "running")
        self.api["actions/runs/99"].update(status="completed", conclusion="failure")
        ledger.terminate(identifier, "FAILED", "build")
        new = ledger.reserve(self.source)
        with self.assertRaises(ValueError):
            p.bind_run(new, "100")
        self.api.update(ci_run(ledger.read()[1], number=101, conclusion=None))
        p.bind_run(new, "101")
        self.assertEqual(ledger.read()[1]["run"], "101")

    def test_validation_failure_history(self):
        identifier = ledger.reserve(self.source)
        self.prepare_build(identifier)
        before = ledger.read()[1]
        self.assertEqual(self.history(), ["DRAFT", "BUILDING", "BUILT", "VALIDATING"])
        self.api["actions/runs/99"].update(conclusion="failure")
        self.api["actions/runs/99/attempts/1/jobs"]["jobs"][0]["conclusion"] = "failure"
        with self.assertRaises(ValueError):
            p.validate_attempt(identifier, "99")
        failed = ledger.terminate(identifier, "FAILED", "validation")
        ledger.reserve(self.source)
        record = json.loads(self.git("show", failed + ":ledger.json"))
        self.assertEqual(record["current"]["last"], before["current"])
        self.assertEqual(record["result"], before["result"])
        self.assertEqual(record["failure"]["checks"][0]["conclusion"], "failure")
        self.assertEqual(len(record["failure"]["files"]), 3)
        self.assertIsNone(ledger.read()[1]["result"])

    def test_interrupted_built_snapshot_can_resume_once(self):
        identifier = ledger.reserve(self.source)
        append = ledger.append
        def stop(tip, state, *args):
            if state["current"]["status"] == "VALIDATING":
                raise RuntimeError("interrupted")
            return append(tip, state, *args)
        with patch.object(ledger, "append", side_effect=stop), self.assertRaisesRegex(RuntimeError, "interrupted"):
            self.prepare_build(identifier)
        snapshot = ledger.read()[1]
        self.assertEqual(snapshot["current"]["status"], "BUILT")
        with patch.object(p, "unpack") as unpack:
            p.record_build(identifier, "99")
            unpack.assert_not_called()
        resumed = ledger.read()[1]
        self.assertEqual(resumed["current"]["status"], "VALIDATING")
        self.assertEqual(resumed["result"], snapshot["result"])
        with self.assertRaises(ValueError):
            p.record_build(identifier, "99")

    def test_changed_debug_archive_invalidates_build(self):
        identifier = ledger.reserve(self.source)
        self.prepare_build(identifier)
        self.api["actions/runs/99/artifacts"]["artifacts"][2]["digest"] = "sha256:"+"e"*64
        with self.assertRaisesRegex(ValueError, "Build evidence changed"):
            p.validate_attempt(identifier, "99")

    def test_terminal_reader(self):
        for status in ("FAILED", "REJECTED"):
            identifier = ledger.reserve(self.source)
            tip = ledger.terminate(identifier, status, "fixture")
            self.assertEqual(self.git("show", "-s", "--format=%s", tip), status+" "+identifier)
            Path("terminal.json").write_text(json.dumps(ledger.read()[1]["current"]))
            with self.assertRaisesRegex(ValueError, "Terminal attempt: "+status):
                c.inspect_candidate("terminal.json")

    def test_remote_tag_blocks_termination(self):
        identifier = ledger.reserve(self.source)
        self.git("push", "origin", self.source + ":refs/tags/android-v0.0.2")
        with self.assertRaisesRegex(ValueError, "Refresh"):
            ledger.terminate(identifier, "REJECTED", "stale")
        self.git("fetch", "--tags", "origin")
        with self.assertRaisesRegex(ValueError, "tagged"):
            ledger.terminate(identifier, "FAILED", "tag")

    def test_manual_reservation_and_partial_publication(self):
        identifier = ledger.reserve(self.source)
        receipt = dict(release="0.0.2", android=dict(artifact=dict(versionCode=2)))
        with self.assertRaisesRegex(ValueError, "Active reservation"):
            ledger.claim_manual(self.source, receipt)
        ledger.terminate(identifier, "REJECTED", "fixture")
        tip, state = ledger.read()
        state["workflow"] = self.api["git/ref/heads/main"]["object"]["sha"] = self.source
        ledger.append(tip, state, "Pin")
        tip, state = ledger.claim_manual(self.source, receipt)
        with self.assertRaisesRegex(ValueError, "Active reservation"):
            ledger.reserve(self.source)
        with self.assertRaisesRegex(ValueError, "Active reservation"):
            ledger.claim_manual(self.source, receipt)
        ledger.complete(tip, state, dict(source=self.source, version="0.0.2", versionCode=2, sha256="f"*64), {})
        with self.assertRaisesRegex(ValueError, "already reserved"):
            ledger.reserve(self.source)

    def test_stale_publication_loses_to_termination(self):
        identifier = ledger.reserve(self.source)
        tip, stale = ledger.read()
        ledger.terminate(identifier, "REJECTED", "fixture")
        with self.assertRaises(subprocess.CalledProcessError):
            ledger.claim(tip, stale, "candidate", "0.0.2", self.source, "proof")

    def test_published_apk_identity(self):
        asset = dict(id=60, name="general-project-0.0.2.apk", digest="sha256:"+"a"*64, state="uploaded", size=8)
        self.api["releases?per_page=100"] = [dict(tag_name="android-v0.0.1", id=8, draft=False, assets=[asset])]
        self.api["releases/8/assets?per_page=100"] = [asset]
        with self.assertRaisesRegex(ValueError, "identity mismatch"):
            ledger.reserve(self.source)
        asset["name"] = "general-project-0.0.1.apk"
        with self.assertRaisesRegex(ValueError, "differs from ledger"):
            ledger.inventory("0.0.2", 2, {"0.0.1": dict(versionCode=1, sha256="f"*64)})
        ledger.reserve(self.source)

    def test_unknown_release_assets(self):
        extra = dict(id=8, name="unreviewed.txt")
        apk = dict(id=6, name="general-project-0.0.1.apk", digest="sha256:"+"a"*64, state="uploaded", size=8)
        self.git("tag", "v0.0.1", self.main)
        self.git("push", "origin", "--tags")
        for tag, assets in (("android-v0.0.1", [apk, extra]), ("v0.0.1", [extra])):
            self.api["releases?per_page=100"] = [dict(tag_name=tag, id=8, draft=False, assets=assets)]
            self.api["releases/8/assets?per_page=100"] = assets
            with self.assertRaisesRegex(ValueError, "Unexpected release assets"):
                ledger.reserve(self.source)

    def test_identical_claims_have_only_one_winner(self):
        tip, first = ledger.read()
        _, second = ledger.read()
        ledger.claim(tip, first, "manual", "0.0.2", self.source, "same")
        with self.assertRaises(subprocess.CalledProcessError):
            ledger.claim(tip, second, "manual", "0.0.2", self.source, "same")

    def test_exact_ordered_parents(self):
        ledger.reserve(self.source)
        _, state = ledger.read()
        tree = state["current"]["sourceTree"]
        third = self.git("commit-tree", tree, "-m", "Third")
        for parents in [(self.main, self.source, third), (self.source, self.main), (third, self.source), (self.source,)]:
            commit = self.git("commit-tree", tree, *[v for parent in parents for v in ("-p", parent)], "-m", "Bad")
            self.api["git/ref/heads/main"]["object"]["sha"] = commit
            with self.assertRaisesRegex(ValueError, "two parents"):
                ledger.eligible(state, commit)

    def approved_merge(self):
        identifier = ledger.reserve(self.source)
        self.prepare_build(identifier)
        self.assertFalse(mobile.DEBUG.exists())
        self.assertFalse(mobile.UNSIGNED.exists())
        signed = mobile.component("0.0.2", 2, self.source, hashlib.sha256(b"signed").hexdigest(), mobile.EXPECTED_CERT)
        subject = p.validate_attempt(identifier, "99")
        pr = self.api["pulls/7"] = dict(head=dict(sha=self.source, repo=dict(full_name=ledger.REPO),
            ref="release/0.0.2"), base=dict(ref="main"), user=dict(login="author"), state="open", merged=False)
        self.api["pulls/7/reviews?per_page=100"] = [
            dict(user=dict(login=login), id=i, state="APPROVED", commit_id=self.source,
                 submitted_at=(datetime.now(timezone.utc) - timedelta(days=4-i)).isoformat(), body="Approve " + subject)
            for i, login in enumerate(("reviewer", "Lexsv"))]
        p.approve(identifier, "7")
        merge = self.merge()
        pr.update(merged=True, merge_commit_sha=merge, merged_at=datetime.now(timezone.utc).isoformat())
        self.git("tag", "android-v0.0.2")
        self.git("push", "origin", "--tags")
        gate = p.signing_gate(merge)
        self.assertIn("artifact=2", gate)
        self.assertIn("sha256=" + hashlib.sha256(b"unsigned").hexdigest(), gate)

        self.mock_acceptance(signed)
        return identifier, merge, signed

    def test_full_handoff(self):
        identifier, merge, signed = self.approved_merge()

        def publish(*args):
            self.assertTrue(self.accepted)
            self.assertEqual(ledger.read()[1]["publication"]["mode"], "candidate")
            with self.assertRaisesRegex(ValueError, "Publication"):
                ledger.terminate(identifier, "FAILED", "race")
            with self.assertRaisesRegex(ValueError, "publication"):
                p.finalize(merge, "7", "100")

        with patch.object(p, "promote_images", side_effect=publish) as promote:
            result = p.finalize(merge, "7", "100")
            promote.assert_called_once()
        self.assertEqual(self.history(), ["DRAFT", "BUILDING", "BUILT", "VALIDATING", "VALIDATED",
                                          "APPROVED", "APPROVED", "PROMOTED"])
        self.assertFalse(result["active"])
        self.assertEqual(result["candidate"]["promotion"]["merge"], merge)
        self.assertEqual(result["candidate"]["source"], self.source)
        self.assertEqual(result["manifest"]["android"], signed)
        self.assertEqual(ledger.read()[1]["published"], {"0.0.2": dict(versionCode=2, sha256=signed["sha256"])})
        self.assertEqual(c.server_projection(result["candidate"])["web"]["digest"], self.record["digests"]["web"])
        with self.assertRaises(ValueError):
            p.finalize(merge, "7", "100")

    def test_expired_before_tag(self):
        identifier = ledger.reserve(self.source)
        self.prepare_build(identifier)
        self.api["actions/runs/99"]["created_at"] = (datetime.now(timezone.utc) - timedelta(days=61)).isoformat()
        with self.assertRaisesRegex(ValueError, "window"):
            p.validate_attempt(identifier, "99")
        ledger.terminate(identifier, "FAILED", "expired")
        self.assertNotEqual(identifier, ledger.reserve(self.source))

    def test_retire_expired_tag(self):
        identifier, merge, _ = self.approved_merge()
        before, approved = ledger.read()
        with self.assertRaisesRegex(ValueError, "still eligible"):
            p.retire_tagged(identifier, merge, "expired")
        self.api["actions/runs/99"]["created_at"] = (datetime.now(timezone.utc) - timedelta(days=61)).isoformat()
        with self.assertRaisesRegex(ValueError, "window"):
            p.finalize(merge, "7", "100")
        with self.assertRaisesRegex(ValueError, "tagged"):
            ledger.terminate(identifier, "FAILED", "expired")
        with patch.object(r, "registry_config", side_effect=[None, "sha256:" + "1"*64]), self.assertRaisesRegex(
                ValueError, "existing image"):
            p.retire_tagged(identifier, merge, "expired")
        self.assertEqual(ledger.read()[0], before)
        with patch.object(r, "registry_config", return_value=None) as lookup:
            tip = p.retire_tagged(identifier, merge, "expired")
            self.assertEqual(lookup.call_count, 2)
        _, retired = ledger.read()
        self.assertEqual(retired["current"], dict(status="FAILED", reason="expired", last=approved["current"]))
        self.assertEqual(retired["result"], approved["result"])
        self.assertEqual(retired["failure"]["owner"], "Lexsv")
        self.assertEqual(self.git("rev-parse", "android-v0.0.2"), merge)
        with self.assertRaises(subprocess.CalledProcessError):
            ledger.claim(before, approved, "candidate", "0.0.2", self.source, {})
        retired["workflow"] = merge
        ledger.append(tip, retired, "Separately reviewed main pin")
        with self.assertRaisesRegex(ValueError, "reserved"):
            ledger.reserve(merge)
        with self.assertRaisesRegex(ValueError, "versionCode"):
            ledger.reserve(self.commit("0.0.3", 2))
        self.assertTrue(ledger.reserve(self.commit("0.0.3", 3)).startswith("0.0.3-"))

    def test_early_artifact_expiration(self):
        identifier, merge, _ = self.approved_merge()
        assets = self.api["actions/runs/99/artifacts"]
        assets["artifacts"].pop()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            p.retire_tagged(identifier, merge, "missing-upload")
        assets["total_count"] -= 1
        with patch.object(r, "registry_config", return_value=None):
            p.retire_tagged(identifier, merge, "missing-upload")
        self.assertEqual(ledger.read()[1]["failure"]["missingOrExpired"], [3])

    def test_release_tag_namespaces(self):
        self.git("tag", "vendor-docs")
        self.git("push", "origin", "--tags")
        ledger.inventory("0.0.2", 2, {})
        release = dict(id=1, tag_name="vendor-docs", draft=False, assets=[])
        self.api["releases?per_page=100"] = [release]
        for draft in (True, False):
            release["draft"] = draft
            with self.assertRaisesRegex(ValueError, "Unrecognized"):
                ledger.inventory("0.0.2", 2, {})
        for tag, number in (("0.0.2", 2), ("v0.0.3", 3), ("android-v0.0.4", 4)):
            self.git("tag", tag)
            self.git("push", "origin", "--tags")
            release["tag_name"] = tag
            for records in ([], [release]):
                self.api["releases?per_page=100"] = records
                with self.assertRaisesRegex(ValueError, "reserved"):
                    ledger.inventory("0.0." + str(number), number, {})

    def test_recover_interrupted_publication(self):
        identifier, merge, signed = self.approved_merge()
        record = self.record
        record.update(record["digests"])
        record.update(configs=record["digests"], layers=dict(web=["web"], backend=["backend"]))
        tags = r.image_tags("0.0.2", self.source)
        written = []
        def interrupt(command, *args):
            if command == "push":
                written.append(args[-1])
                raise RuntimeError("lost push response")
        self.docker = interrupt
        def inspect(image, source, name, version):
            return image, record["layers"][name]
        def check(tag, name, version, images):
            self.assertIn(tag, written)
            return record["digests"][name]
        self.stack.enter_context(patch.object(r, "inspect_image", side_effect=inspect))
        self.stack.enter_context(patch.object(r, "verify_registry", side_effect=check))
        self.stack.enter_context(patch.object(r, "existing_image", side_effect=lambda tag, _: tag in written))
        with patch.object(p, "promote_images", side_effect=RuntimeError("before write")), self.assertRaises(RuntimeError):
            p.finalize(merge, "7", "100")
        initial = tip = ledger.read()[0]
        with self.assertRaisesRegex(ValueError, "Publication"):
            p.retire_tagged(identifier, merge, "expired")
        with self.assertRaisesRegex(ValueError, "Publication"):
            p.signing_gate(merge)
        with self.assertRaisesRegex(ValueError, "Active"):
            ledger.idle()
        with self.assertRaisesRegex(ValueError, "Stale"):
            p.resume_publication("f"*40)
        def fresh():
            mobile.UNSIGNED.unlink()
            mobile.DEBUG.unlink()
        fresh()
        self.accepted = False
        download = self.download.side_effect
        self.download.side_effect = lambda *args: dict(download(*args), artifact=78)
        with self.assertRaisesRegex(ValueError, "proof changed"):
            p.resume_publication(tip)
        self.download.side_effect = download
        self.assertFalse(self.accepted)
        fresh()
        with patch.object(mobile, "inspect", return_value=dict(signed, sha256="8"*64)), self.assertRaisesRegex(
                ValueError, "proof changed"):
            p.resume_publication(tip)
        self.assertFalse(self.accepted)
        self.assertFalse(written)
        for count in range(3):
            fresh()
            # Fresh Git process reading the durable remote snapshot, independent of controller objects.
            self.assertEqual(self.git("ls-remote", "origin", ledger.REF).split()[0], tip)
            claim = json.loads(self.git("show", tip + ":ledger.json"))["publication"]
            proof = claim["proof"]
            self.assertEqual(c.digest(proof), claim["evidence"])
            self.assertEqual(proof["signed"], signed)
            self.assertEqual(proof["signing"], dict(run="100", artifact=77, digest="sha256:"+"7"*64))
            self.assertEqual(proof["merge"], merge)
            self.assertEqual(proof["images"], record["digests"])
            self.assertEqual(len(proof["payloadReceiptSha256"]), 64)
            self.assertEqual(written, list(tags.values())[:count])
            if count < 2:
                with self.assertRaisesRegex(RuntimeError, "lost push"):
                    p.resume_publication(tip)
                with self.assertRaisesRegex(ValueError, "Stale"):
                    p.resume_publication(tip)
                tip = ledger.read()[0]
        complete = ledger.complete
        def lost(*args):
            complete(*args)
            raise RuntimeError("lost ledger response")
        with patch.object(ledger, "complete", side_effect=lost), self.assertRaisesRegex(RuntimeError, "lost ledger"):
            p.resume_publication(tip)
        result = p.resume_publication(tip)
        self.assertEqual(p.resume_publication(initial), result)
        self.assertEqual(result["candidate"]["status"], "PROMOTED")
        self.assertEqual(written, list(tags.values()))
        self.assertIsNone(ledger.read()[1]["publication"])

    def test_source_tree(self):
        ledger.reserve(self.source)
        m = ledger.read()[1]["current"]
        merge = self.merge()
        self.assertNotEqual(merge, self.source)
        ledger.eligible(ledger.read()[1], merge)
        unrelated = self.git("commit-tree", m["sourceTree"], "-m", "Unrelated")
        with self.assertRaises(subprocess.CalledProcessError):
            c.source_check(m, unrelated)
        changed = self.commit("0.0.3", 3)
        with self.assertRaisesRegex(ValueError, "Merge changed"):
            c.source_check(m, changed)


class OwnerIdentity(unittest.TestCase):
    def test_authenticated_owner_is_numeric_and_human(self):
        for number, kind in ((1, "User"), (policy.OWNER, "Bot")):
            with patch.object(policy, "output", return_value=json.dumps(dict(id=number, login="Lexsv", type=kind))), \
                    self.assertRaises(ValueError):
                policy.authenticate()
        with patch.object(policy, "output", return_value=json.dumps(dict(id=policy.OWNER, login="Lexsv", type="User"))):
            policy.authenticate()


class OwnerPolicy(GitFixture):
    def configure(self, root):
        self.root = root
        self.key = root / "disposable"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(self.key)], check=True)
        public = " ".join(self.key.with_suffix(".pub").read_text().split()[:2])
        del self.state["reviewer"]
        self.state.update(run=None, publication=None, failure=None, retired={}, decisions=[], revoked=False,
                          approvalPolicy=dict(mode=policy.MODE, ownerId=policy.OWNER,
                                              repositoryId=policy.REPOSITORY, verifier=public))

    def stamp(self, days):
        return (datetime.now(timezone.utc) + timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")

    def setUp(self):
        super().setUp()
        self.auth = self.stack.enter_context(patch.object(policy, "authenticate"))
        self.stack.enter_context(patch.object(ledger, "owner", return_value="Lexsv"))
        self.disposition = c.digest("reviewed disposition")
        self.identifier = ledger.reserve(self.source)
        self.prepare_build(self.identifier)
        p.validate_attempt(self.identifier, "99")
        repo = dict(full_name=ledger.REPO, id=policy.REPOSITORY, owner=dict(id=policy.OWNER))
        preview = "a"*40
        self.details = self.api["pulls/7"] = dict(head=dict(sha=self.source, repo=repo, ref="release/0.0.2"),
            base=dict(ref="main", sha=self.main, repo=repo), user=dict(id=policy.OWNER),
            state="open", merged=False, draft=False, mergeable_state="clean", merge_commit_sha=preview)
        self.api["git/commits/" + preview] = dict(sha=preview, tree=dict(sha=self.git("rev-parse", "HEAD^{tree}")),
                                                parents=[dict(sha=self.main), dict(sha=self.source)])
        self.ci = dict(id=98, repository=repo, head_repository=repo, run_attempt=1, head_sha=self.source,
                       event="pull_request", path=".github/workflows/ci.yml", updated_at=self.stamp(-9),
                       conclusion="success", status="completed", pull_requests=[
                           dict(number=7, head=dict(sha=self.source), base=dict(sha=self.main))])
        self.api["actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + self.source] = dict(
            total_count=1, workflow_runs=[self.ci])
        self.api["actions/runs/98/attempts/1/jobs"] = dict(total_count=3, jobs=[
            dict(name=name, id=i, run_id=98, head_sha=self.source, conclusion="success")
            for i, name in enumerate(sorted(p.JOBS), 10)])

    def decision(self, action="merge"):
        reference = {"merge": self.disposition, "publish": "100"}.get(action)
        scope = p.approval_subject(self.identifier, "7", action, reference)
        bundle = None
        if action == "merge":
            bundle = dict(developer="developer-run")
            for role in policy.ROLES:
                bundle[role] = dict(run=role, verdict="PASS", blockers=0, subject=c.digest(scope["subject"]),
                                    reportSha256=c.digest(role), limitationsSha256=c.digest([]),
                                    confirmedAt=self.stamp(-7))
        return dict(id=action, context=scope, verdict="APPROVE", reports=bundle,
                    issuedAt=self.stamp(dict(merge=-6, sign=-4, publish=-3, recover=-2)[action]),
                    expiresAt=self.stamp(2))

    def signed(self, decision):
        signature = subprocess.run(["ssh-keygen", "-Y", "sign", "-q", "-f", str(self.key),
                                    "-n", "general-project-cd02-v1"], input=c.digest(decision),
                                   text=True, capture_output=True, check=True).stdout
        path = self.root / (decision["id"] + ".json")
        path.write_text(json.dumps(dict(decision=decision, signature=signature)))
        return path

    def approve(self, path):
        return p.approve(self.identifier, "7", path, self.disposition)

    def test_changed_security_disposition(self):
        path = self.signed(self.decision())
        with self.assertRaises(ValueError):
            p.approve(self.identifier, "7", path)
        self.approve(path)
        with self.assertRaises(ValueError):
            p.approve(self.identifier, "7", path, c.digest("superseded"))

    def approved(self):
        file = self.signed(self.decision())
        tip = self.approve(file)
        self.assertEqual(self.approve(file), tip)
        merge = self.merge()
        self.details.update(merged=True, state="closed", merged_at=self.stamp(-5), merge_commit_sha=merge)
        self.ci["pull_requests"] = []
        return merge

    def sign(self):
        merge = self.approved()
        file = self.signed(self.decision("sign"))
        tip = p.authorize_signing(merge, file)
        self.assertEqual(p.authorize_signing(merge, file), tip)
        return merge

    def test_separate_owner_and_engineering_evidence(self):
        merge = self.approved()
        with self.assertRaisesRegex(ValueError, "signing authorization"):
            p.signing_gate(merge)
        p.authorize_signing(merge, self.signed(self.decision("sign")))
        self.assertIn("artifact=2", p.signing_gate(merge))
        p.revoke(self.identifier)
        with self.assertRaises(ValueError):
            p.signing_gate(merge)

    def test_missing_and_failed_receipts(self):
        d = self.decision()
        for role in policy.ROLES:
            with self.subTest(role=role):
                for edit in (None, dict(verdict="FAIL"), dict(blockers=1), dict(run="developer-run"),
                             dict(confirmedAt=self.stamp(-10)), dict(subject=c.digest("foreign"))):
                    bundle = dict(d["reports"])
                    if edit:
                        bundle[role] = dict(bundle[role], **edit)
                    else:
                        del bundle[role]
                    with self.assertRaises(ValueError):
                        self.approve(self.signed(dict(d, reports=bundle)))
        self.assertEqual(ledger.read()[1]["current"]["status"], "VALIDATED")

    def test_no_implicit_owner_or_replay(self):
        with self.assertRaises(ValueError):
            p.approve(self.identifier, "7")
        d = self.decision()
        path = self.signed(d)
        self.auth.side_effect = ValueError("Unauthenticated")
        with self.assertRaisesRegex(ValueError, "Unauthenticated"):
            self.approve(path)
        self.auth.side_effect = None
        envelope = c.load(path)
        envelope["decision"]["reports"]["qa"]["reportSha256"] = c.digest("changed")
        path.write_text(json.dumps(envelope))
        with self.assertRaisesRegex(ValueError, "signature"):
            self.approve(path)
        with self.assertRaisesRegex(ValueError, "expired"):
            self.approve(self.signed(dict(d, expiresAt=self.stamp(-1))))
        tip, state = ledger.read()
        ledger.append(tip, state, "Changed tip")
        with self.assertRaisesRegex(ValueError, "stale"):
            self.approve(self.signed(d))

    def test_changed_live_inputs(self):
        path = self.signed(self.decision())
        assets = self.api["actions/runs/99/artifacts"]["artifacts"]
        for obj, key, value in [(self.details["head"], "sha", self.main),
                                (assets[1], "digest", "sha256:"+"d"*64),
                                (self.ci, "run_attempt", 2), (self.ci, "conclusion", "failure"),
                                (self.details["base"], "sha", self.source),
                                (self.details, "mergeable_state", "blocked")]:
            with self.subTest(key=key), patch.dict(obj, {key: value}), self.assertRaises(ValueError):
                self.approve(path)
        merge = self.sign()
        with patch.dict(assets[0], expired=True), self.assertRaises(ValueError):
            p.signing_gate(merge)
        tip, state = ledger.read()
        ledger.append(tip, state, "Unreviewed descendant")
        with self.assertRaisesRegex(ValueError, "history"):
            p.signing_gate(merge)

    def test_policy_downgrade_and_manual_path(self):
        with patch.object(ledger, "idle", return_value=ledger.read()), self.assertRaisesRegex(ValueError, "Manual"):
            ledger.claim_manual(self.source, {})
        tip, state = ledger.read()
        del state["approvalPolicy"]
        del state["decisions"]
        del state["revoked"]
        state["reviewer"] = "reviewer"
        ledger.append(tip, state)
        with self.assertRaises(ValueError):
            ledger.read()

    def test_replay_rechecks_live_tip_after_concurrent_withdrawal(self):
        file = self.signed(self.decision())
        self.approve(file)
        def withdraw():
            self.auth.side_effect = None
            p.revoke(self.identifier)
        self.auth.side_effect = withdraw
        with self.assertRaisesRegex(ValueError, "Ledger changed"):
            self.approve(file)
        self.assertTrue(ledger.read()[1]["revoked"])

    def tagged(self):
        merge = self.sign()
        self.git("tag", "android-v0.0.2")
        self.git("push", "origin", "--tags")
        return merge

    def retire(self, revoked):
        merge = self.tagged()
        if revoked:
            p.revoke(self.identifier)
            with self.assertRaises(ValueError):
                p.signing_gate(merge)
        previous, original = ledger.read()
        with self.assertRaisesRegex(ValueError, "still eligible"):
            p.retire_tagged(self.identifier, merge, "expired")
        self.api["actions/runs/99"]["created_at"] = self.stamp(-61)
        with patch.object(r, "registry_config", return_value=None) as check:
            tip = p.retire_tagged(self.identifier, merge, "expired")
            self.assertEqual(check.call_count, 2)
        self.assertEqual(self.git("rev-parse", tip+"^"), previous)
        _, retired = ledger.read()
        self.assertEqual(retired["revoked"], revoked)
        self.assertEqual(retired["decisions"], original["decisions"])
        self.assertEqual(retired["current"]["status"], "FAILED")
        retired["workflow"] = merge
        ledger.append(tip, retired, "Reviewed workflow pin")
        self.assertTrue(ledger.reserve(self.commit("0.0.3", 3)).startswith("0.0.3-"))
        self.assertEqual(ledger.read()[1]["decisions"], [])

    def test_retire_revoked_tag_preserves_revocation(self):
        self.retire(True)

    def test_retire_unclaimed_owner_tag(self):
        self.retire(False)

    def test_retirement_rejects_extra_revocation_child(self):
        merge = self.tagged()
        tip = p.revoke(self.identifier)
        ledger.append(tip, ledger.read()[1], "Unexpected extra child")
        self.api["actions/runs/99"]["created_at"] = self.stamp(-61)
        with self.assertRaisesRegex(ValueError, "Revocation changed"):
            p.retire_tagged(self.identifier, merge, "expired")

    def test_replaced_verifier(self):
        tip, state = ledger.read()
        state["approvalPolicy"]["verifier"] = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI" + "A"*43
        ledger.append(tip, state, "Changed verifier")
        with self.assertRaisesRegex(ValueError, "approval policy"):
            ledger.read()

    def test_wrong_key_and_action(self):
        d = self.decision()
        other = self.root / "other"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(other)], check=True)
        with patch.object(self, "key", other), self.assertRaisesRegex(ValueError, "signature"):
            self.approve(self.signed(d))
        d["context"]["action"] = "sign"
        with self.assertRaisesRegex(ValueError, "scope"):
            self.approve(self.signed(d))

    def test_signed_publication_recovery(self):
        merge = self.tagged()
        self.mock_acceptance(mobile.component("0.0.2", 2, self.source, hashlib.sha256(b"signed").hexdigest(),
                                              mobile.EXPECTED_CERT))
        signing = dict(run="100", artifact=77, digest="sha256:" + "7"*64)
        with patch.object(p, "signing_identity", return_value=signing):
            publish = self.signed(self.decision("publish"))
        with self.assertRaises(ValueError):
            p.finalize(merge, "7", "100")
        with patch.object(p, "promote_images", side_effect=RuntimeError("interrupted")), self.assertRaises(
                RuntimeError):
            p.finalize(merge, "7", "100", publish)
        tip, state = ledger.read()
        self.assertEqual(state["publication"]["proof"]["signing"], signing)
        with self.assertRaisesRegex(ValueError, "Publication"):
            ledger.terminate(self.identifier, "FAILED", "race")
        with self.assertRaisesRegex(ValueError, "publication decision"):
            p.resume_publication(tip)
        recover = self.signed(self.decision("recover"))
        mobile.UNSIGNED.unlink()
        mobile.DEBUG.unlink()
        with patch.object(p, "promote_images") as promote:
            result = p.resume_publication(tip, recover)
            self.assertEqual(result, p.resume_publication(tip))
            promote.assert_called_once()
        self.assertFalse(result["active"])


class Evidence(unittest.TestCase):
    def setUp(self):
        self.m = c.advance(c.draft("a"*40, "b"*40, "0.0.2", 2, 4, "none"), "BUILDING")
        self.state = dict(current=self.m, workflow="c"*40, reviewer="reviewer")
        self.now = datetime.now(timezone.utc)
        self.state["run"] = "99"
        self.api = ci_run(self.state)
        self.run = self.api["actions/runs/99"]
        mock = patch.object(ledger, "github", side_effect=self.api.__getitem__)
        mock.start()
        self.addCleanup(mock.stop)

    def time(self, days):
        return (self.now + timedelta(days=days)).isoformat()

    def auth(self):
        return p.authenticated(self.state, "99")

    def test_provenance(self):
        self.assertEqual(self.auth()["build"]["tree"], self.m["sourceTree"])
        for field, bad in dict(head_sha="f"*40, head_branch="develop", run_attempt=2, display_title="other",
                               event="pull_request", path="untrusted", conclusion="failure").items():
            with self.subTest(field=field), patch.dict(self.run, {field: bad}), self.assertRaises(ValueError):
                self.auth()

    def test_refused_rerun_preserves_original_failure(self):
        self.api["actions/runs/99/attempts/1"] = dict(self.run, conclusion="cancelled")
        self.run.update(run_attempt=2, conclusion="failure")
        with self.assertRaises(ValueError):
            self.auth()
        self.assertEqual(p.failure_evidence(self.state)["conclusion"], "cancelled")

    def test_missing_checks(self):
        self.api["actions/runs/99/attempts/1/jobs"]["jobs"][0]["conclusion"] = "skipped"
        with self.assertRaises(ValueError):
            self.auth()

    def test_retention(self):
        files = self.api["actions/runs/99/artifacts"]["artifacts"]
        for field, bad in dict(expired=True, expires_at=self.time(-1), digest="invalid", name="foreign").items():
            with self.subTest(field=field), patch.dict(files[0], {field: bad}), self.assertRaises(ValueError):
                self.auth()
        files.pop()
        with self.assertRaises(ValueError):
            self.auth()

    def test_expired_window(self):
        self.run["created_at"] = self.time(-61)
        with self.assertRaises(ValueError):
            self.auth()

    def test_approval_subject(self):
        evidence = self.auth()
        self.m["validation"] = {"receiptSha256": c.digest(evidence)}
        self.api["pulls/8"] = dict(head=dict(sha=self.m["source"], repo=dict(full_name=ledger.REPO),
                                            ref="release/0.0.2"), base=dict(ref="main"), user=dict(login="author"),
                                   state="open", merged=False)
        decisions = [dict(user=dict(login=login), id=i, state="APPROVED", commit_id=self.m["source"],
                          submitted_at=self.time(i-4), body="Approve " + c.digest(self.m["validation"]))
                     for i, login in enumerate(("reviewer", "Lexsv"))]
        self.api["pulls/8/reviews?per_page=100"] = decisions
        p.reviews(self.state, "8", evidence)
        for key, bad in dict(state="DISMISSED", commit_id="d"*40, submitted_at=self.time(-5)).items():
            with patch.dict(decisions[1], {key: bad}), self.assertRaises(ValueError):
                p.reviews(self.state, "8", evidence)
        self.m["validation"]["receiptSha256"] = "e"*64
        with self.assertRaises(ValueError):
            p.reviews(self.state, "8", evidence)

    def test_retained_payload(self):
        data = b"synthetic payload"
        digest = hashlib.sha256(data).hexdigest()
        with tempfile.TemporaryDirectory() as folder:
            archive = io.BytesIO()
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr(mobile.UNSIGNED.name, data)
                z.writestr(mobile.UNSIGNED.name + ".sha256", digest + "  " + mobile.UNSIGNED.name + "\n")
            evidence = self.auth()["build"]
            evidence["files"]["unsigned"]["digest"] = "sha256:" + hashlib.sha256(archive.getvalue()).hexdigest()
            def download(*args, stdout, **kwargs):
                stdout.write(archive.getvalue())
            with patch("subprocess.run", side_effect=download), patch.object(mobile, "metadata"), \
                    patch.object(mobile, "UNSIGNED", Path(folder) / mobile.UNSIGNED.name):
                p.receive(evidence, Path(folder) / "first", digest, stage=True)
                self.assertEqual(mobile.UNSIGNED.read_bytes(), data)
                with self.assertRaises(ValueError):
                    p.receive(evidence, Path(folder) / "second", "0"*64)
                evidence["files"]["unsigned"]["digest"] = "sha256:" + "f"*64
                with self.assertRaises(ValueError):
                    p.receive(evidence, Path(folder) / "changed", digest)

    def test_malformed_archives_leave_no_apk(self):
        name = mobile.UNSIGNED.name
        checksum = hashlib.sha256(b"apk").hexdigest()
        evidence = self.auth()["build"]
        for defect in ("unexpected", "symlink", "oversized", "sidecar"):
            with self.subTest(defect=defect), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                folder = root / "incoming"
                folder.mkdir()
                bundle = folder / "artifact.zip"
                entry = zipfile.ZipInfo(name)
                if defect == "symlink":
                    entry.external_attr = 0o120777 << 16
                with zipfile.ZipFile(bundle, "w") as z:
                    z.writestr(entry, b"apk")
                    value = "0"*64 if defect == "sidecar" else checksum
                    z.writestr(name + ".sha256", f"{value}  {name}\n")
                    if defect == "unexpected":
                        z.writestr("extra", b"x")
                if defect == "oversized":
                    data = bytearray(bundle.read_bytes())
                    offset = data.index(b"PK\x01\x02") + 24
                    data[offset:offset+4] = (129 * 1024**2).to_bytes(4, "little")
                    bundle.write_bytes(data)
                target = root / name
                with self.assertRaises(ValueError):
                    mobile.receive_apk(folder, checksum, target)
                self.assertFalse(target.exists())
                def download(asset, dest):
                    dest.write_bytes(bundle.read_bytes())
                with patch.object(p, "fetch", side_effect=download), patch.object(mobile, "UNSIGNED", target), \
                        self.assertRaises(ValueError):
                    p.receive(evidence, root / "receive", checksum, stage=True)
                self.assertFalse(target.exists())

    def test_reconcile_backend_before_writing_web(self):
        with patch.object(r, "existing_image", side_effect=[False, True]), \
                patch.object(r, "verify_registry", return_value="sha256:" + "f"*64), patch.object(p, "run") as docker:
            with self.assertRaisesRegex(ValueError, "Digest changed"):
                p.promote_images(self.m, dict(configs=dict(web="web", backend="backend")), Path("."))
            docker.assert_not_called()

    def test_signed_upload_requires_protected_run(self):
        tag = "android-v0.0.2"
        info = dict(self.run, head_branch=tag, event="push", path=".github/workflows/android-release.yml")
        self.api["actions/runs/99"] = info
        approvals = self.api["actions/runs/99/approvals"] = []
        asset = self.api["actions/runs/99/artifacts"]["artifacts"][0]
        asset["name"] = "general-project-" + tag
        self.api["actions/runs/99/artifacts"] = dict(total_count=1, artifacts=[asset])
        with tempfile.TemporaryDirectory() as folder, patch.object(c, "versions", return_value=("0.0.2", 2)), \
                patch.object(mobile, "signing_output", return_value=Path("fixture.apk")):
            with self.assertRaisesRegex(ValueError, "environment"):
                p.signed_download(info["head_sha"], "99", Path(folder))
            approvals.append(dict(state="approved", user=dict(login="Lexsv"), environments=[dict(name="release")]))
            def download(item, target):
                with zipfile.ZipFile(target, "w") as z:
                    z.writestr("fixture.apk", b"sample")
                    z.writestr("fixture.apk.sha256", hashlib.sha256(b"sample").hexdigest() + "  fixture.apk\n")
            with patch.object(p, "fetch") as fetch:
                with self.assertRaisesRegex(ValueError, "Signing upload changed"):
                    p.signed_download(info["head_sha"], "99", Path(folder), dict(run="99", artifact=99))
                fetch.assert_not_called()
            with patch.object(p, "fetch", side_effect=download):
                self.assertEqual(p.signed_download(info["head_sha"], "99", Path(folder))["run"], "99")
            with self.assertRaises(ValueError):
                p.signed_download("f"*40, "99", Path(folder))

    def test_pilot_publication_rejects_drift_and_findings(self):
        source = "a"*40
        record = dict(source=source, sourceTree="b"*40, release="0.0.1",
                      digests={k: "sha256:" + "c"*64 for k in r.COMPONENTS})
        report = dict(Results=[dict(Vulnerabilities=[])])
        def load(path):
            return record if path.name == "images.json" else report

        with patch.object(c, "versions", return_value=("0.0.1", 1)), patch.object(c, "load", side_effect=load), \
                patch.object(p, "inspect_archives") as inspect, patch.object(p, "promote_images") as promote, \
                patch.object(p, "output", side_effect=[source, record["sourceTree"], ""] * 3):
            with self.assertRaises(ValueError):
                p.pilot_manifest("f"*40)
            report["Results"][0]["Vulnerabilities"].append({"Severity": "HIGH"})
            with self.assertRaises(ValueError):
                p.pilot_manifest(source)
            promote.assert_not_called()
            report["Results"][0]["Vulnerabilities"].clear()
            manifest = p.pilot_manifest(source)
            self.assertEqual(manifest["status"], "pilot")
            with self.assertRaises(ValueError):
                r.validate(manifest)
            promote.assert_called_once_with(manifest, record, Path(".release"), pilot=True)
            inspect.assert_called_with(Path(".release"), record)

    def test_digest_promotion(self):
        digest = "sha256:" + "d"*64
        record = dict(digests={}, configs={}, layers={})
        for name in r.COMPONENTS:
            self.m[name]["digest"] = record[name] = record["digests"][name] = digest
            record["configs"][name] = "sha256:" + "a"*64
            record["layers"][name] = ["sha256:" + "b"*64]
        with patch.object(p, "run") as docker, patch.object(r, "inspect_image", return_value=(digest, record["layers"]["web"])), \
                patch.object(r, "existing_image", return_value=False), patch.object(r, "verify_registry", return_value=digest) as verify:
            p.promote_images(self.m, record, Path("."))
            self.assertEqual([call.args[1] for call in docker.call_args_list], ["load", "tag", "push"]*2)
            verify.return_value = "sha256:" + "f"*64
            with self.assertRaises(ValueError):
                p.promote_images(self.m, record, Path("."))


if __name__ == "__main__":
    unittest.main()
